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
// 11am-8pm ET = 8am-8pm in every continental US time zone.
const SEND_WINDOW_ET = [11, 20];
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
      campaign: { $nin: ['double_optin', 'reply', 'auto'] }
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

// ---- Public opt-in form ----
router.get('/optin-info', (req, res) => {
  const c = cfg();
  res.json({ businessName: c.name, consentText: c.consentText, keyword: c.keyword, number: c.from });
});

router.post('/optin', async (req, res) => {
  const c = cfg();
  const phone = normalizeUs(req.body.phone);
  if (!phone || req.body.consent !== true) {
    return res.status(400).json({ ok: false, message: 'Enter a valid US mobile number and check the box.' });
  }
  if (req.body.website) return res.json({ ok: true, message: 'Check your phone and reply YES to confirm.' }); // honeypot
  try {
    const existing = await SmsContact.findOne({ phone }).lean();
    if (existing && existing.status === 'active') return res.json({ ok: true, message: "You're already subscribed." });
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    await SmsContact.findOneAndUpdate(
      { phone },
      {
        $set: { status: 'pending', consentSource: 'web_form', consentText: c.consentText, consentIp: ip },
        $setOnInsert: { createdAt: new Date() }
      },
      { upsert: true }
    );
    // Limit confirmation texts to one per number per hour so the form can't be used to spam a phone.
    const recentConfirm = await SmsMessage.exists({
      phone,
      campaign: 'double_optin',
      createdAt: { $gte: new Date(Date.now() - 60 * 60 * 1000) }
    });
    if (!recentConfirm) await sendOne(phone, c.doubleOptinMsg, { campaign: 'double_optin', transactional: true }, c);
    res.json({ ok: true, message: 'Check your phone and reply YES to confirm.' });
  } catch (error) {
    console.error('SMS opt-in error', error);
    res.status(500).json({ ok: false, message: 'Could not sign you up right now. Please try again later.' });
  }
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
        hasInbound: { $max: { $cond: [{ $eq: ['$direction', 'in'] }, 1, 0] } }
      }
    },
    { $match: { hasInbound: 1 } },
    { $sort: { lastAt: -1 } },
    { $limit: 300 },
    { $lookup: { from: 'sms_contacts', localField: '_id', foreignField: 'phone', as: 'contact' } }
  ]);
  const c = cfg();
  res.json({
    ok: true,
    configured: Boolean(c.sid && c.token && c.from),
    conversations: rows.map((r) => ({
      phone: r._id,
      lastBody: r.lastBody,
      lastDirection: r.lastDirection,
      lastAt: r.lastAt,
      unread: r.unread,
      status: r.contact[0] ? r.contact[0].status : null
    }))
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
  res.json({ ok: true, messages: messages.reverse(), contact });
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
  if (['double_optin', 'auto', 'reply'].includes(campaign)) return res.status(400).json({ ok: false, message: 'That campaign name is reserved.' });
  if (!dryRun && !inSendWindow()) {
    return res.status(400).json({ ok: false, message: 'Outside the 11am-8pm ET send window (8am-8pm in every US time zone). Try later.' });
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

// Personal reply to someone who texted in. Not a campaign, but never to opted-out numbers.
router.post('/admin/reply', async (req, res) => {
  const c = cfg();
  const phone = String(req.body.phone || '');
  const body = String(req.body.body || '').trim();
  if (!phone || !body) return res.status(400).json({ ok: false, message: 'Phone and message are required.' });
  const contact = await SmsContact.findOne({ phone }).lean();
  if (contact && contact.status === 'opted_out') return res.status(400).json({ ok: false, message: 'That number has opted out.' });
  const texted = await SmsMessage.exists({ phone, direction: 'in' });
  if (!texted) return res.status(400).json({ ok: false, message: 'You can only reply to numbers that have texted you.' });
  try {
    const sid = await twilioSend(phone, body, c);
    await logMessage(phone, 'out', body, 'reply', sid);
    await SmsMessage.updateMany({ phone, direction: 'in', handled: false }, { $set: { handled: true } });
    res.json({ ok: true });
  } catch (error) {
    res.status(502).json({ ok: false, message: error.message });
  }
});

router.patch('/admin/inbox/:id', async (req, res) => {
  await SmsMessage.updateOne({ _id: req.params.id, direction: 'in' }, { $set: { handled: Boolean(req.body.handled) } });
  res.json({ ok: true });
});

module.exports = { router, requireAdmin };
