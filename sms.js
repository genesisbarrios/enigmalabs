// Twilio opt-in SMS: inbound webhook, public opt-in form, and admin-only
// campaign sending. Ported from the Flask version (app.py / sender.py / db.py).
//
// Env: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM (E.164),
//      SMS_BUSINESS_NAME (default "Enigma Labs"), SMS_OPTIN_KEYWORD (default JOIN),
//      PUBLIC_URL (e.g. https://www.enigma-labs.com, used for signature checks),
//      CRM_ADMIN_PASSWORD (admin routes).
//
// Twilio console -> number -> Messaging -> "A message comes in" -> Webhook (POST):
//   https://www.enigma-labs.com/api/sms/inbound
const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');

const router = express.Router();

const env = (k, d = '') => (process.env[k] || d).trim();
const cfg = () => {
  const name = env('SMS_BUSINESS_NAME', 'Enigma Labs');
  const keyword = env('SMS_OPTIN_KEYWORD', 'JOIN').toUpperCase();
  const from = env('TWILIO_FROM');
  return {
    sid: env('TWILIO_ACCOUNT_SID'),
    token: env('TWILIO_AUTH_TOKEN'),
    from,
    name,
    keyword,
    publicUrl: env('PUBLIC_URL').replace(/\/+$/, ''),
    validateSignature: env('VALIDATE_TWILIO_SIGNATURE', 'true').toLowerCase() === 'true',
    consentText:
      `By checking this box, I agree to receive recurring marketing text messages from ${name} at the number provided. ` +
      'Consent is not a condition of purchase. Msg frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.',
    keywordConsentText: `Texted keyword ${keyword} to ${from || 'our number'}`,
    confirmMsg: `${name}: You're subscribed to updates. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.`,
    doubleOptinMsg: `${name}: Reply YES to confirm you want to receive texts from us. Msg & data rates may apply. Reply STOP to opt out.`,
    helpMsg: `${name}: For help, reply here or contact us. Reply STOP to opt out.`,
    stopMsg: `${name}: You're unsubscribed and won't receive more messages. Reply ${keyword} to rejoin.`
  };
};

const MAX_PER_RECIPIENT_PER_DAY = 1;
const SEND_DELAY_MS = 1000;
// 6am-11pm ET, per Gen. Note: federal (TCPA) quiet hours for marketing texts
// are 8am-9pm in the recipient's local time; this window goes past both ends.
const SEND_WINDOW_ET = [6, 23];
// Stay under the 60s Vercel function limit; the rest go out on the next run
// (the per-campaign dedupe makes re-running safe).
const CAMPAIGN_TIME_BUDGET_MS = 45000;

// Under FCC rules people can revoke consent "by any reasonable means".
const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT', 'OPT OUT']);
const STOP_PHRASES = /\b(stop texting|don'?t text|do not text|remove me|take me off|leave me alone)\b/i;
const HELP_WORDS = new Set(['HELP', 'INFO']);
const YES_WORDS = new Set(['YES', 'Y', 'START', 'UNSTOP']);

const SmsContact =
  mongoose.models.SmsContact ||
  mongoose.model(
    'SmsContact',
    new mongoose.Schema({
      phone: { type: String, required: true, unique: true },
      status: { type: String, enum: ['pending', 'active', 'opted_out'], required: true },
      consentSource: String, // keyword | web_form
      consentText: String,
      consentIp: String,
      consentAt: Date,
      optedOutAt: Date,
      createdAt: { type: Date, default: Date.now }
    }),
    'sms_contacts'
  );

const SmsMessage =
  mongoose.models.SmsMessage ||
  mongoose.model(
    'SmsMessage',
    new mongoose.Schema({
      phone: { type: String, required: true, index: true },
      direction: { type: String, enum: ['in', 'out'], required: true },
      body: String,
      campaign: String,
      sid: String,
      handled: { type: Boolean, default: false },
      createdAt: { type: Date, default: Date.now, index: true }
    }),
    'sms_messages'
  );

function normalizeUs(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) digits = `1${digits}`;
  return digits.length === 11 && digits.startsWith('1') ? `+${digits}` : null;
}

const xmlEscape = (s) =>
  String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);

const twiml = (message) =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${message ? `<Message>${xmlEscape(message)}</Message>` : ''}</Response>`;

// https://www.twilio.com/docs/usage/security#validating-requests
function twilioSignatureOk(req, c) {
  if (!c.validateSignature) return true;
  if (!c.token) return false;
  const url = c.publicUrl ? c.publicUrl + req.originalUrl : `https://${req.headers.host}${req.originalUrl}`;
  const params = req.body || {};
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  const expected = crypto.createHmac('sha1', c.token).update(Buffer.from(data, 'utf-8')).digest('base64');
  const given = String(req.headers['x-twilio-signature'] || '');
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function inSendWindow(now = new Date()) {
  const hour = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(now)
  );
  return hour >= SEND_WINDOW_ET[0] && hour < SEND_WINDOW_ET[1];
}

function withFooter(body, c = cfg()) {
  let out = String(body || '').trim();
  if (!out.toUpperCase().includes('STOP')) out = `${out}\nReply STOP to opt out`;
  if (!out.startsWith(c.name)) out = `${c.name}: ${out}`;
  return out;
}

async function twilioSend(to, body, c) {
  if (!c.sid || !c.token || !c.from) throw new Error('Twilio is not configured (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM).');
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(c.sid)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${c.sid}:${c.token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ To: to, From: c.from, Body: body })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Twilio error ${res.status}`);
  return data.sid;
}

const logMessage = (phone, direction, body, campaign, sid) =>
  SmsMessage.create({ phone, direction, body, campaign: campaign || undefined, sid: sid || undefined });

async function activate(phone, source, consentText) {
  return SmsContact.findOneAndUpdate(
    { phone },
    {
      $set: { status: 'active', consentSource: source, consentText, consentAt: new Date() },
      $unset: { optedOutAt: 1 },
      $setOnInsert: { createdAt: new Date() }
    },
    { upsert: true, new: true }
  );
}

// opts: { campaign, transactional, dryRun, raw } — raw skips the footer (manual replies
// to someone who texted us first; still never sent to opted-out numbers).
async function sendOne(phone, body, opts = {}, c = cfg()) {
  const contact = await SmsContact.findOne({ phone }).lean();
  let text = body;
  if (!opts.transactional) {
    if (!contact || contact.status !== 'active') return 'skip: not opted in';
    if (opts.campaign && (await SmsMessage.exists({ phone, campaign: opts.campaign, direction: 'out' })))
      return 'skip: already sent this campaign';
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recent = await SmsMessage.countDocuments({
      phone,
      direction: 'out',
      createdAt: { $gte: since },
      campaign: { $nin: ['double_optin', 'reply', 'auto', 'lead_cold', 'lead_followup'] }
    });
    if (recent >= MAX_PER_RECIPIENT_PER_DAY) return 'skip: daily limit';
    text = withFooter(body, c);
  } else if (contact && contact.status === 'opted_out') {
    return 'skip: opted out';
  }
  if (opts.dryRun) return 'would send';
  const sid = await twilioSend(phone, text, c);
  await logMessage(phone, 'out', text, opts.campaign, sid);
  return 'sent';
}

// ---- Admin auth: server-side only, never in the client bundle ----
function requireAdmin(req, res, next) {
  // Falls back to the old admin password until CRM_ADMIN_PASSWORD is set in Vercel.
  const expected = env('CRM_ADMIN_PASSWORD') || env('REACT_APP_ONBOARD_PW');
  const given = String(req.headers['x-admin-password'] || '');
  if (!expected || !given) return res.status(401).json({ ok: false, message: 'Unauthorized' });
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ ok: false, message: 'Unauthorized' });
  next();
}

// ---- Twilio webhook ----
router.post('/inbound', async (req, res) => {
  const c = cfg();
  if (!twilioSignatureOk(req, c)) return res.status(403).send('Forbidden');
  const phone = String(req.body.From || '');
  const body = String(req.body.Body || '').trim();
  const word = body.toUpperCase();
  let reply = null;
  try {
    await logMessage(phone, 'in', body);
    const contact = await SmsContact.findOne({ phone }).lean();
    if (STOP_WORDS.has(word) || STOP_PHRASES.test(body)) {
      await SmsContact.findOneAndUpdate(
        { phone },
        { $set: { status: 'opted_out', optedOutAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
        { upsert: true }
      );
      // Twilio's built-in opt-out handling replies to the standard keywords.
      if (!STOP_WORDS.has(word)) reply = c.stopMsg;
    } else if (HELP_WORDS.has(word)) {
      reply = c.helpMsg;
    } else if (word === c.keyword) {
      await activate(phone, 'keyword', c.keywordConsentText);
      reply = c.confirmMsg;
    } else if (YES_WORDS.has(word) && contact && ['pending', 'opted_out'].includes(contact.status)) {
      await activate(phone, contact.consentSource || 'keyword', contact.consentText || c.keywordConsentText);
      reply = c.confirmMsg;
    }
    // Anything else is logged for a personal reply from the admin inbox.
    if (reply) await logMessage(phone, 'out', reply, 'auto');
  } catch (error) {
    console.error('SMS inbound error', error);
  }
  res.type('application/xml').send(twiml(reply));
});

// ---- Admin ----
router.use('/admin', requireAdmin);

router.get('/admin/overview', async (req, res) => {
  const c = cfg();
  const [counts, contacts, inbox] = await Promise.all([
    SmsContact.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    SmsContact.find().sort({ createdAt: -1 }).limit(500).lean(),
    SmsMessage.find({ direction: 'in' }).sort({ createdAt: -1 }).limit(100).lean()
  ]);
  const stats = { active: 0, pending: 0, opted_out: 0 };
  counts.forEach((r) => (stats[r._id] = r.n));
  res.json({
    ok: true,
    stats,
    contacts,
    inbox,
    configured: Boolean(c.sid && c.token && c.from),
    inSendWindow: inSendWindow(),
    businessName: c.name,
    keyword: c.keyword,
    number: c.from
  });
});

// One row per phone number, newest activity first.
router.get('/admin/conversations', async (req, res) => {
  const rows = await SmsMessage.aggregate([
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: '$phone',
        lastBody: { $first: '$body' },
        lastDirection: { $first: '$direction' },
        lastAt: { $first: '$createdAt' },
        unread: { $sum: { $cond: [{ $and: [{ $eq: ['$direction', 'in'] }, { $ne: ['$handled', true] }] }, 1, 0] } },
        isLead: { $max: { $cond: [{ $in: ['$campaign', ['lead_cold', 'lead_followup']] }, 1, 0] } },
        lastInboundAt: { $max: { $cond: [{ $eq: ['$direction', 'in'] }, '$createdAt', null] } },
        hasThread: { $max: { $cond: [{ $or: [{ $eq: ['$direction', 'in'] }, { $in: ['$campaign', ['reply', 'lead_cold', 'lead_followup']] }] }, 1, 0] } }
      }
    },
    { $match: { hasThread: 1 } },
    { $sort: { lastAt: -1 } },
    { $limit: 300 },
    { $lookup: { from: 'sms_contacts', localField: '_id', foreignField: 'phone', as: 'contact' } }
  ]);
  // Match each number to its lead record(s) so the inbox can filter by the
  // same text status / other-contact options as the campaign leads table.
  const tenOf = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  const tens = [...new Set(rows.map((r) => tenOf(r._id)).filter((t) => t.length === 10))];
  const leadDocs = tens.length
    ? await LeadModel()
        .find({ phoneNormalized: { $in: [...tens, ...tens.map((t) => `1${t}`)] } })
        .select('phoneNormalized coldEmailSent coldEmailOpened coldEmailClicked dmSent called coldTextSentAt followUpTextSentAt closedWebDevClient convertedToClient')
        .lean()
    : [];
  const leadsByTen = new Map();
  leadDocs.forEach((l) => {
    const t = tenOf(l.phoneNormalized);
    if (!leadsByTen.has(t)) leadsByTen.set(t, []);
    leadsByTen.get(t).push(l);
  });
  const latest = (list, key) => list.reduce((max, l) => (l[key] && (!max || l[key] > max) ? l[key] : max), null);
  const followUpDue = Date.now() - FOLLOW_UP_AFTER_DAYS * 86400000;

  const c = cfg();
  res.json({
    ok: true,
    configured: Boolean(c.sid && c.token && c.from),
    conversations: rows.map((r) => {
      const status = r.contact[0] ? r.contact[0].status : null;
      const matched = leadsByTen.get(tenOf(r._id)) || [];
      let lead = null;
      if (matched.length) {
        lead = {
          status: leadTextStatus({
            optedOut: status === 'opted_out',
            repliedAt: r.lastInboundAt,
            coldTextSentAt: latest(matched, 'coldTextSentAt'),
            followUpTextSentAt: latest(matched, 'followUpTextSentAt')
          }, followUpDue),
          coldEmailSent: matched.some((l) => l.coldEmailSent),
          coldEmailOpened: matched.some((l) => l.coldEmailOpened),
          coldEmailClicked: matched.some((l) => l.coldEmailClicked),
          closed: matched.some((l) => l.closedWebDevClient || l.convertedToClient),
          dmSent: matched.some((l) => l.dmSent),
          called: matched.some((l) => l.called)
        };
      }
      return {
        phone: r._id,
        lastBody: r.lastBody,
        lastDirection: r.lastDirection,
        lastAt: r.lastAt,
        unread: r.unread,
        isLead: r.isLead === 1,
        status,
        lead
      };
    })
  });
});

router.get('/admin/thread/:phone', async (req, res) => {
  const phone = req.params.phone;
  const [messages, contact] = await Promise.all([
    SmsMessage.find({ phone }).sort({ createdAt: -1 }).limit(300).lean(),
    SmsContact.findOne({ phone }).lean()
  ]);
  if (req.query.markRead === '1') {
    await SmsMessage.updateMany({ phone, direction: 'in', handled: false }, { $set: { handled: true } });
  }
  // Which lead(s) this number belongs to, so unknown numbers can be identified.
  const ten = phone.replace(/\D/g, '').slice(-10);
  const leads = ten.length === 10
    ? await LeadModel().find({ phoneNormalized: { $in: [ten, `1${ten}`] } }).select('businessName contactName city').limit(5).lean()
    : [];
  res.json({ ok: true, messages: messages.reverse(), contact, leads });
});

// Permanently deletes every text and the SMS contact record for one number.
// An opt-out is kept (as a bare opted_out record) so the number can't be texted again by mistake.
router.delete('/admin/thread/:phone', async (req, res) => {
  const phone = req.params.phone;
  const contact = await SmsContact.findOne({ phone }).lean();
  const deleted = await SmsMessage.deleteMany({ phone });
  if (contact && contact.status === 'opted_out') {
    await SmsContact.replaceOne({ phone }, { phone, status: 'opted_out', optedOutAt: contact.optedOutAt || new Date(), createdAt: contact.createdAt });
  } else {
    await SmsContact.deleteOne({ phone });
  }
  res.json({ ok: true, deletedMessages: deleted.deletedCount });
});

router.post('/admin/preview', (req, res) => {
  res.json({ ok: true, preview: withFooter(req.body.body || '') });
});

router.post('/admin/campaign', async (req, res) => {
  const c = cfg();
  const campaign = String(req.body.campaign || '').trim();
  const body = String(req.body.body || '').trim();
  const dryRun = Boolean(req.body.dryRun);
  if (!campaign || !body) return res.status(400).json({ ok: false, message: 'Campaign name and message are required.' });
  if (['double_optin', 'auto', 'reply', 'lead_cold', 'lead_followup'].includes(campaign)) return res.status(400).json({ ok: false, message: 'That campaign name is reserved.' });
  if (!dryRun && !inSendWindow()) {
    return res.status(400).json({ ok: false, message: 'Outside the 6am-11pm ET send window. Try later.' });
  }
  const started = Date.now();
  const results = {};
  let remaining = 0;
  const active = await SmsContact.find({ status: 'active' }).select('phone').lean();
  for (const { phone } of active) {
    if (!dryRun && Date.now() - started > CAMPAIGN_TIME_BUDGET_MS) {
      remaining += 1;
      continue;
    }
    let r;
    try {
      r = await sendOne(phone, body, { campaign, dryRun }, c);
    } catch (error) {
      r = `error: ${error.message}`;
    }
    results[r] = (results[r] || 0) + 1;
    if (r === 'sent') await new Promise((ok) => setTimeout(ok, SEND_DELAY_MS));
  }
  res.json({ ok: true, preview: withFooter(body, c), results, remaining });
});

// One-to-one message (a reply, or a new text to someone you know). Never to opted-out numbers.
router.post('/admin/reply', async (req, res) => {
  const c = cfg();
  const phone = normalizeUs(req.body.phone);
  const body = String(req.body.body || '').trim();
  if (!phone || !body) return res.status(400).json({ ok: false, message: 'Enter a valid US number and a message.' });
  const contact = await SmsContact.findOne({ phone }).lean();
  if (contact && contact.status === 'opted_out') return res.status(400).json({ ok: false, message: 'That number has opted out.' });
  try {
    const sid = await twilioSend(phone, body, c);
    await logMessage(phone, 'out', body, 'reply', sid);
    await SmsMessage.updateMany({ phone, direction: 'in', handled: false }, { $set: { handled: true } });
    res.json({ ok: true, phone });
  } catch (error) {
    res.status(502).json({ ok: false, message: error.message });
  }
});

router.patch('/admin/inbox/:id', async (req, res) => {
  await SmsMessage.updateOne({ _id: req.params.id, direction: 'in' }, { $set: { handled: Boolean(req.body.handled) } });
  res.json({ ok: true });
});

// ---- Web dev leads: one-at-a-time cold + follow-up texts ----
// Leads never opted in, so: one lead per click (no bulk), the cold text
// carries an opt-out line, STOP is honored forever, and each step sends once.
const FOLLOW_UP_AFTER_DAYS = 2;
const calendarLink = () => env('CALENDAR_LINK', 'https://calendly.com/enigmalabsmusic/chat');
const LeadModel = () => mongoose.model('Lead');

// Any active lead with a phone. Leads who turned down a website only get the
// content/ads pitch (they must already have a site to show up here at all).
const noSite = [{ website: '' }, { website: { $exists: false } }, { website: null }];
const leadQuery = {
  declined: { $ne: true },
  closedWebDevClient: { $ne: true },
  convertedToClient: { $ne: true },
  phone: { $nin: [null, ''] },
  $nor: [{ declinedWebsite: true, $or: noSite }]
};

// new | cold_sent | follow_up_due | followed_up | replied | opted_out
// Shared by the campaign leads table and the inbox filter so they always agree.
function leadTextStatus({ optedOut, repliedAt, coldTextSentAt, followUpTextSentAt }, followUpDue) {
  if (optedOut) return 'opted_out';
  if (repliedAt) return 'replied';
  if (followUpTextSentAt) return 'followed_up';
  if (coldTextSentAt) return new Date(coldTextSentAt).getTime() <= followUpDue ? 'follow_up_due' : 'cold_sent';
  return 'new';
}

// none | outdated | under_construction | has_site
function websiteStatus(lead) {
  if (!lead.website) return 'none';
  if (lead.underConstructionWebsite) return 'under_construction';
  if (lead.outdatedWebsite) return 'outdated';
  return 'has_site';
}

// name = null uses the lead's business name; pass '{business}' to get a reusable template.
function leadTextTemplate(lead, kind, lang, nameOverride) {
  const link = calendarLink();
  const site = websiteStatus(lead);
  const ads = site === 'has_site' || (lead.declinedWebsite && lead.website);
  const name = nameOverride != null ? nameOverride : lead.businessName || '';
  if (lang === 'es') {
    const where = lead.instagram ? 'tu Instagram' : name ? `${name} en línea` : 'tu negocio en línea';
    if (ads) {
      if (kind === 'followup') {
        return `Hola, soy Gen con Enigma Labs otra vez. Solo quería saber si pudiste ver las ideas de contenido y anuncios para ${name || 'tu negocio'}. Agenda una llamada aquí: ${link}`;
      }
      return `Hola, soy Gen con Enigma Labs. Vi ${lead.instagram ? 'tu Instagram' : 'tu página web'} y preparé algunas ideas de contenido y anuncios para ${name || 'tu negocio'} que podrían traerte más clientes. ¿Te interesa una llamada rápida? ${link}`;
    }
    if (kind === 'followup') {
      return `Hola, soy Gen con Enigma Labs otra vez. Solo quería darle seguimiento: tu nueva página web${name ? ` para ${name}` : ''} está lista cuando quieras verla. Agenda aquí: ${link}`;
    }
    const hook = site === 'none'
      ? 'y noté que todavía no tienes página web, así que te creé una desde cero.'
      : 'y noté que tu página web podría usar una actualización, así que te creé una nueva desde cero.';
    return `Hola, soy Gen con Enigma Labs. Vi ${where} ${hook} Me encantaría mostrártela, sin compromiso, solo toma 5-10 min. Agenda aquí: ${link}`;
  }
  const where = lead.instagram ? 'your Instagram' : name ? `${name} online` : 'your business online';
  if (ads) {
    if (kind === 'followup') {
      return `Hey, it's Gen with Enigma Labs again. Just following up on the content and ad ideas for ${name || 'your business'}. Happy to hop on a quick call: ${link}`;
    }
    return `Hi, this is Gen with Enigma Labs. I came across ${lead.instagram ? 'your Instagram' : 'your website'} and put together a few content and ad ideas for ${name || 'your business'} that could bring in more customers. Open to a quick call? ${link}`;
  }
  if (kind === 'followup') {
    return `Hey, it's Gen with Enigma Labs again. Just following up, your new website${name ? ` for ${name}` : ''} is ready whenever you want to see it. Grab a time here: ${link}`;
  }
  const hook = site === 'none'
    ? "and noticed you don't have a website yet, so I built you one from scratch."
    : 'and noticed your website could use a refresh, so I built you a new one from scratch.';
  return `Hi, this is Gen with Enigma Labs. I came across ${where} ${hook} Would love to show it to you, no obligation, takes 5-10 min. Grab a time here: ${link}`;
}

// Custom campaign text: {business} is replaced per lead.
const fillBusiness = (body, lead, lang) =>
  String(body).replace(/\{business\}/gi, lead.businessName || (lang === 'es' ? 'tu negocio' : 'your business'));

router.get('/admin/leads', async (req, res) => {
  const leads = await LeadModel()
    .find(leadQuery)
    .select('businessName contactName phone instagram city industry website outdatedWebsite underConstructionWebsite declinedWebsite source coldEmailSent coldEmailOpened coldEmailClicked coldEmailVariant coldEmailSubject dmSent called coldTextSentAt followUpTextSentAt textLang createdAt')
    .sort({ createdAt: -1 })
    .limit(2000)
    .lean();
  const withPhones = leads.map((l) => ({ ...l, e164: normalizeUs(l.phone) })).filter((l) => l.e164);
  const phones = withPhones.map((l) => l.e164);
  const [optedOut, inbound] = await Promise.all([
    SmsContact.find({ phone: { $in: phones }, status: 'opted_out' }).select('phone').lean(),
    SmsMessage.aggregate([
      { $match: { phone: { $in: phones }, direction: 'in' } },
      { $group: { _id: '$phone', lastAt: { $max: '$createdAt' } } }
    ])
  ]);
  const optedSet = new Set(optedOut.map((c) => c.phone));
  const repliedAt = new Map(inbound.map((r) => [r._id, r.lastAt]));
  const followUpDue = Date.now() - FOLLOW_UP_AFTER_DAYS * 86400000;
  res.json({
    ok: true,
    skippedNoValidPhone: leads.length - withPhones.length,
    followUpAfterDays: FOLLOW_UP_AFTER_DAYS,
    batchMax: BATCH_MAX,
    inSendWindow: inSendWindow(),
    leads: withPhones.map((l) => {
      const replied = repliedAt.get(l.e164) || null;
      const status = leadTextStatus({
        optedOut: optedSet.has(l.e164),
        repliedAt: replied,
        coldTextSentAt: l.coldTextSentAt,
        followUpTextSentAt: l.followUpTextSentAt
      }, followUpDue);
      return {
        _id: l._id,
        businessName: l.businessName,
        contactName: l.contactName,
        phone: l.e164,
        instagram: l.instagram,
        city: l.city,
        industry: l.industry,
        website: l.website,
        websiteStatus: websiteStatus(l),
        coldTextSentAt: l.coldTextSentAt,
        followUpTextSentAt: l.followUpTextSentAt,
        textLang: l.textLang,
        source: l.source || 'outbound',
        coldEmailSent: Boolean(l.coldEmailSent),
        coldEmailOpened: Boolean(l.coldEmailOpened),
        coldEmailClicked: Boolean(l.coldEmailClicked),
        dmSent: Boolean(l.dmSent),
        called: Boolean(l.called),
        createdAt: l.createdAt,
        repliedAt: replied,
        status
      };
    })
  });
});

router.get('/admin/leads/:id/template', async (req, res) => {
  const lead = await LeadModel().findById(req.params.id).lean();
  if (!lead) return res.status(404).json({ ok: false, message: 'Lead not found.' });
  const kind = req.query.kind === 'followup' ? 'followup' : 'cold';
  const lang = req.query.lang === 'es' ? 'es' : 'en';
  res.json({ ok: true, body: leadTextTemplate(lead, kind, lang, req.query.placeholder === '1' ? '{business}' : null) });
});

// For the "send from my phone" popup: picks the cold text, or a reminder
// (follow-up) if this number was already texted, plus what was sent before.
router.get('/admin/leads/:id/phone-text', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, message: 'Lead not found.' });
  const lead = await LeadModel().findById(req.params.id).lean();
  if (!lead) return res.status(404).json({ ok: false, message: 'Lead not found.' });
  const phone = normalizeUs(lead.phone);
  if (!phone) return res.status(400).json({ ok: false, message: "This lead's phone isn't a valid US number." });
  const lang = req.query.lang === 'es' || req.query.lang === 'en' ? req.query.lang : lead.textLang || 'en';
  const [contact, firstCold, lastFollowUp, followUps, lastReply] = await Promise.all([
    SmsContact.findOne({ phone }).lean(),
    SmsMessage.findOne({ phone, campaign: 'lead_cold' }).sort({ createdAt: 1 }).lean(),
    SmsMessage.findOne({ phone, campaign: 'lead_followup' }).sort({ createdAt: -1 }).lean(),
    SmsMessage.countDocuments({ phone, campaign: 'lead_followup' }),
    SmsMessage.findOne({ phone, direction: 'in' }).sort({ createdAt: -1 }).lean()
  ]);
  const coldTextSentAt = lead.coldTextSentAt || (firstCold && firstCold.createdAt) || null;
  const kind = coldTextSentAt ? 'followup' : 'cold';
  res.json({
    ok: true,
    kind,
    lang,
    phone,
    body: leadTextTemplate(lead, kind, lang),
    coldTextSentAt,
    lastFollowUpAt: (lastFollowUp && lastFollowUp.createdAt) || lead.followUpTextSentAt || null,
    followUps: followUps || (lead.followUpTextSentAt ? 1 : 0),
    repliedAt: (lastReply && lastReply.createdAt) || lead.repliedAt || null,
    optedOut: Boolean(contact && contact.status === 'opted_out')
  });
});

const BATCH_MAX = 25;

// Sends one cold or follow-up text to one lead. Returns { ok, message?, phone? }.
// With manual: true nothing goes through Twilio: Gen sends it from their own
// phone (sms: link), and this only records it so tracking stays right.
async function sendLeadText(lead, kind, lang, customBody, c = cfg(), { manual = false } = {}) {
  const phone = normalizeUs(lead.phone);
  if (!phone) return { ok: false, message: "Phone isn't a valid US number." };
  const contact = await SmsContact.findOne({ phone }).lean();
  if (contact && contact.status === 'opted_out') return { ok: false, message: 'Opted out.' };
  // A text sent from Gen's own phone can be a repeat reminder: only an
  // opt-out stops it, and a follow-up just needs the cold text to exist.
  const firstCold = kind === 'followup' && manual
    ? await SmsMessage.findOne({ phone, campaign: 'lead_cold' }).sort({ createdAt: 1 }).lean()
    : null;
  if (kind === 'cold' && lead.coldTextSentAt) return { ok: false, message: 'Cold text already sent.' };
  if (kind === 'followup' && manual) {
    if (!lead.coldTextSentAt && !firstCold) return { ok: false, message: 'Cold text not sent yet.' };
  } else if (kind === 'followup') {
    if (!lead.coldTextSentAt) return { ok: false, message: 'Cold text not sent yet.' };
    if (lead.followUpTextSentAt) return { ok: false, message: 'Follow-up already sent.' };
    if (await SmsMessage.exists({ phone, direction: 'in' })) return { ok: false, message: 'Already replied.' };
  }
  // Same number listed on two leads: only text it once per step.
  if (!(manual && kind === 'followup') && await SmsMessage.exists({ phone, campaign: kind === 'cold' ? 'lead_cold' : 'lead_followup' })) {
    return { ok: false, message: 'This number was already texted.' };
  }
  let body = customBody && String(customBody).trim() ? fillBusiness(String(customBody).trim(), lead, lang) : leadTextTemplate(lead, kind, lang);
  // Twilio cold texts carry an opt-out line (A2P 10DLC requires it in the
  // first business text). Texts Gen sends from their own phone don't.
  if (!manual && kind === 'cold' && !/\bSTOP\b/i.test(body)) {
    body += lang === 'es' ? '\nResponde STOP para no recibir más mensajes.' : '\nReply STOP to opt out.';
  }
  const sid = manual ? 'manual' : await twilioSend(phone, body, c);
  await logMessage(phone, 'out', body, kind === 'cold' ? 'lead_cold' : 'lead_followup', sid);
  const now = new Date();
  const set = kind === 'cold' ? { coldTextSentAt: now, textLang: lang } : { followUpTextSentAt: now, textLang: lang };
  // Cold text went out on another lead with the same number: copy its date.
  if (kind === 'followup' && !lead.coldTextSentAt && firstCold) set.coldTextSentAt = firstCold.createdAt;
  await LeadModel().updateOne({ _id: lead._id }, { $set: set });
  return { ok: true, phone, body };
}

const windowError = { ok: false, message: 'Texts to leads only go out 6am-11pm ET. Try later.' };

router.post('/admin/leads/:id/text', async (req, res) => {
  if (!inSendWindow()) return res.status(400).json(windowError);
  const kind = req.body.kind === 'followup' ? 'followup' : 'cold';
  const lang = req.body.lang === 'es' ? 'es' : 'en';
  const lead = await LeadModel().findOne({ _id: req.params.id, ...leadQuery }).lean();
  if (!lead) return res.status(404).json({ ok: false, message: 'Lead not found or no longer active.' });
  try {
    const r = await sendLeadText(lead, kind, lang, req.body.body);
    res.status(r.ok ? 200 : 400).json(r);
  } catch (error) {
    res.status(502).json({ ok: false, message: error.message });
  }
});

// Records a text Gen sent from their own phone's Messages app. No Twilio
// and no send-window check: it went out from their own number. Works for any
// lead with a phone (the leads table shows more than the campaign list).
router.post('/admin/leads/:id/manual', async (req, res) => {
  const kind = req.body.kind === 'followup' ? 'followup' : 'cold';
  const lang = req.body.lang === 'es' ? 'es' : 'en';
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ ok: false, message: 'Lead not found.' });
  const lead = await LeadModel().findById(req.params.id).lean();
  if (!lead) return res.status(404).json({ ok: false, message: 'Lead not found.' });
  try {
    const r = await sendLeadText(lead, kind, lang, req.body.body, cfg(), { manual: true });
    res.status(r.ok ? 200 : 400).json(r);
  } catch (error) {
    res.status(500).json({ ok: false, message: error.message });
  }
});

// Selected leads, each gets their own personalized template. Capped per request.
router.post('/admin/leads/text-batch', async (req, res) => {
  if (!inSendWindow()) return res.status(400).json(windowError);
  const kind = req.body.kind === 'followup' ? 'followup' : 'cold';
  const lang = req.body.lang === 'es' ? 'es' : 'en';
  const ids = Array.isArray(req.body.ids) ? req.body.ids.filter((id) => mongoose.isValidObjectId(id)) : [];
  if (!ids.length) return res.status(400).json({ ok: false, message: 'Select at least one lead.' });
  if (ids.length > BATCH_MAX) return res.status(400).json({ ok: false, message: `Select at most ${BATCH_MAX} leads at a time.` });
  const leads = await LeadModel().find({ _id: { $in: ids }, ...leadQuery }).lean();
  const c = cfg();
  const started = Date.now();
  const results = [];
  for (const lead of leads) {
    if (Date.now() - started > CAMPAIGN_TIME_BUDGET_MS) {
      results.push({ id: lead._id, ok: false, message: 'Not sent (time limit), send again.' });
      continue;
    }
    try {
      const r = await sendLeadText(lead, kind, lang, req.body.body || null, c);
      results.push({ id: lead._id, businessName: lead.businessName, ...r });
      if (r.ok) await new Promise((ok) => setTimeout(ok, SEND_DELAY_MS));
    } catch (error) {
      results.push({ id: lead._id, businessName: lead.businessName, ok: false, message: error.message });
      if (/not configured|authenticate|20003/i.test(error.message)) break;
    }
  }
  res.json({ ok: true, sent: results.filter((r) => r.ok).length, results });
});

module.exports = { router, requireAdmin };
