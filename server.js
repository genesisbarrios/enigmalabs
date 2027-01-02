const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const multer = require('multer');
const AdmZip = require('adm-zip');
const axios = require('axios');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
// mongodb-memory-server is intentionally NOT a dependency here (see the
// lazy require() in connectDatabase's local-only fallback below) — it
// bundles a real MongoDB binary that pushed the Vercel serverless function
// past the 250mb uncompressed limit when it was merely require()'d at the
// top of this file, even though the fallback path that uses it never runs
// in production (isServerless short-circuits before it). Run
// `npm install --no-save mongodb-memory-server` locally if you want that
// fallback for local dev without a real MongoDB running.
const { Resend } = require('resend');
const { buildAgreementPdf } = require('./agreementPdf');

dotenv.config();

const app = express();
const port = process.env.PORT || 5001;
let mongoServer = null;

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const AGREEMENT_FROM_EMAIL = process.env.AGREEMENT_FROM_EMAIL || 'agreements@enigma-labs.com';
// Lead emails (cold, reminder, outdated website, onboarding) come from Gen
// personally, and replies go to the shared inbox.
const LEAD_FROM_EMAIL = process.env.LEAD_FROM_EMAIL || 'Gen Barrios <gen@enigma-labs.com>';
const LEAD_REPLY_TO = process.env.LEAD_REPLY_TO || 'info@enigma-labs.com';
// Newsletter / campaign sender. A bare "agreements@" address with no display
// name reads as automated to inbox filters, so newsletters go out as
// "Enigma Labs <same address>" with replies routed to a real inbox.
const NEWSLETTER_FROM_EMAIL =
  process.env.NEWSLETTER_FROM_EMAIL || (AGREEMENT_FROM_EMAIL.includes('<') ? AGREEMENT_FROM_EMAIL : `Enigma Labs <${AGREEMENT_FROM_EMAIL}>`);

// ── Unsubscribe ──
// Every newsletter and lead email carries a signed unsubscribe link plus the
// List-Unsubscribe / List-Unsubscribe-Post headers Gmail and Yahoo require
// for one-click unsubscribe. kind: "s" = newsletter subscriber, "l" = lead.
const UNSUBSCRIBE_SECRET = (process.env.UNSUBSCRIBE_SECRET || process.env.CRM_ADMIN_PASSWORD || '').trim();
function unsubscribeToken(kind, id) {
  return require('crypto').createHmac('sha256', UNSUBSCRIBE_SECRET).update(`unsubscribe:${kind}:${id}`).digest('hex').slice(0, 32);
}
function unsubscribeUrl(kind, id) {
  if (!UNSUBSCRIBE_SECRET || !id) return '';
  // Straight to www: the bare domain 308-redirects, and one-click
  // unsubscribe POSTs from mail providers may not follow redirects.
  const base = SITE_URL.replace('://enigma-labs.com', '://www.enigma-labs.com');
  return `${base}/api/unsubscribe?k=${kind}&id=${id}&t=${unsubscribeToken(kind, id)}`;
}
function unsubscribeHeaders(url) {
  return url ? { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {};
}
function unsubscribeFooterHtml(url, lang = 'en') {
  if (!url) return '';
  const text = lang === 'es'
    ? `¿No quieres recibir estos correos? <a href="${url}" style="color: #888;">Cancelar suscripción</a>`
    : `Don't want these emails? <a href="${url}" style="color: #888;">Unsubscribe</a>`;
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; padding: 0 24px 24px; text-align: center; color: #888; font-size: 12px; line-height: 1.5;">
      ${text}
    </div>`;
}
const ADMIN_NOTIFICATION_EMAIL = 'info@enigma-labs.com';
const SITE_URL = process.env.SITE_URL || 'https://enigma-labs.com';
// Single booking link used across every outreach email (cold, marketing,
// mockup, onboarding, website/marketing pitches for both leads and clients).
const CALENDAR_LINK = process.env.CALENDAR_LINK || '';
if (!CALENDAR_LINK) {
  console.warn('CALENDAR_LINK not set — outreach emails will omit the booking link.');
}
// Newsletter-signup thank-you links.
const BEATSTARS_URL = 'https://www.beatstars.com/genwav';
const VOCAL_TEMPLATE_URL = 'https://8b7144f1.sibforms.com/serve/MUIFANfZ8T4NBdE4ABH_tfvhrlJdDDILTXLQF3UbMln3_35ejHMu2b8SfC-QikgMiWobS_QmBdPjevLZZfbT4TCpV9SgduygFDXKA2mILoXwHr8uXaUYz2F73fGwXmwV_ZhrRMzOz8GskfSI3BSvfvNlGTS-m30A4RZILrEUel1xsCwFPDWRa2WboMJ_7O1_RdzLPWQWzuOeUI39';
const GENWAV_INSTAGRAM_URL = 'https://instagram.com/gen.wav';
const ENIGMA_INSTAGRAM_URL = 'https://www.instagram.com/_enigmalabs/';

// Terms-of-usage PDFs attached to every beats/loops signup email — read once
// and cached in memory since these are static files bundled with the app.
// Duplicated from public/ into server-assets/ (not read from public/
// directly): the filename argument here is dynamic, so node-file-trace
// cannot tell which file is actually needed and defensively bundles the
// *entire* referenced directory into the Vercel serverless function.
// public/ also holds every full-resolution photo/gif for the site itself
// (a 40mb+ gif among them), which alone pushed the function past Vercel's
// 250mb uncompressed limit and failed every deploy — server-assets/ holds
// only these two ~100kb PDFs, so even the worst-case whole-directory
// include costs nothing.
const TERMS_PDF_CACHE = {};
function loadTermsAttachment(filename) {
  if (TERMS_PDF_CACHE[filename]) return TERMS_PDF_CACHE[filename];
  try {
    const buffer = fs.readFileSync(path.join(__dirname, 'server-assets', filename));
    const attachment = { filename, content: buffer.toString('base64') };
    TERMS_PDF_CACHE[filename] = attachment;
    return attachment;
  } catch (error) {
    console.error(`Could not load terms-of-usage attachment "${filename}"`, error);
    return null;
  }
}
const BEATS_TERMS_FILENAME = 'Beats by Enigma Terms of Usage.pdf';
const LOOPS_TERMS_FILENAME = 'Loops by enigma TERMS OF USAGE.pdf';

// 1x1 transparent PNG used for email open tracking.
const TRACKING_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

// Mail security scanners (Outlook/Defender, Proofpoint, Mimecast, Barracuda),
// Apple Mail Privacy Protection, and link-preview bots fetch every image in
// an email as soon as it's delivered — before (or without) a person ever
// opening it. Counting those made fresh sends show as "opened". Only record
// an open that looks like a person viewing the email: a real GET, not a
// known bot/proxy prefetch, and not within the first couple of minutes after
// sending, when that automated scanning happens.
const OPEN_TRACKING_GRACE_MS = 2 * 60 * 1000;
const AUTOMATED_FETCH_UA = /bot|crawl|spider|scan|preview|python|curl|wget|go-http|java\/|okhttp|axios|node-fetch|headless|barracuda|mimecast|proofpoint|symantec|forcepoint|slurp|facebookexternalhit/i;

function isLikelyHumanOpen(req, sentAt) {
  if (req.method !== 'GET') return false; // scanners often probe with HEAD
  const ua = String(req.get('user-agent') || '').trim();
  if (!ua || AUTOMATED_FETCH_UA.test(ua)) return false;
  // Apple Mail Privacy Protection preloads images with a bare "Mozilla/5.0".
  if (ua === 'Mozilla/5.0') return false;
  const sent = sentAt ? new Date(sentAt).getTime() : NaN;
  if (Number.isFinite(sent) && Date.now() - sent < OPEN_TRACKING_GRACE_MS) return false;
  return true;
}

function escapeRegex(value) {
  return (value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeForFilename(value) {
  return (value || '').replace(/[^a-zA-Z0-9]+/g, '');
}

function formatDateForFilename(date) {
  const d = new Date(date || Date.now());
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function buildAgreementFilename({ clientName, effectiveDate }) {
  const businessName = sanitizeForFilename(clientName) || 'Client';
  return `WebDevAgreement_EnigmaLabs_${businessName}_${formatDateForFilename(effectiveDate)}.pdf`;
}

// Stored websites are often missing a scheme ("mhslube.com"); make links
// absolute so they don't resolve relative to our own domain.
function externalUrl(value) {
  const url = String(value || '').trim();
  if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  return url.startsWith('//') ? `https:${url}` : `https://${url.replace(/^\/+/, '')}`;
}

function trackedUrl(leadId, url, type) {
  if (!url) return url;
  const typeParam = type ? `&type=${encodeURIComponent(type)}` : '';
  return `${SITE_URL}/api/crm/leads/${leadId}/track/click?u=${encodeURIComponent(url)}${typeParam}`;
}

// Admin previews of sent emails ("See Sent Email", newsletter send preview):
// strip the open-tracking pixel and unwrap every tracked link back to its
// real destination, so the admin viewing an email — or clicking a link in it —
// is never counted as the recipient opening or clicking. Only the preview
// response changes; the stored snapshot stays exactly what was sent.
function untrackedPreviewHtml(html) {
  return String(html || '')
    .replace(/<img[^>]*\/track\/open[^>]*>/gi, '')
    .replace(/href=(["'])([^"']*\/track\/click\?[^"']*)\1/gi, (match, quote, href) => {
      try {
        const destination = new URL(href.replace(/&amp;/g, '&')).searchParams.get('u');
        return destination && /^(https?:|mailto:|tel:)/i.test(destination)
          ? `href=${quote}${destination.replace(/"/g, '&quot;')}${quote}`
          : match;
      } catch {
        return match;
      }
    });
}

function trackingPixelTag(leadId, type) {
  if (!leadId) return '';
  const typeParam = type ? `?type=${encodeURIComponent(type)}` : '';
  return `<img src="${SITE_URL}/api/crm/leads/${leadId}/track/open${typeParam}" width="1" height="1" alt="" style="display:none;" />`;
}

// Shared HTML shell for lead/client outreach emails — keeps the Enigma Labs
// logo and layout consistent across cold outreach, mockup review, onboarding,
// and website review emails.
function renderBrandedEmail({ greetingName, paragraphs, ctaLabel, ctaUrl, signOff, leadId, type, afterCtaHtml = '', greeting = 'Hi' }) {
  const name = (greetingName || '').trim().split(' ')[0] || '';
  const paragraphsHtml = paragraphs.map((p) => `<p style="line-height: 1.6;">${p}</p>`).join('\n');
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">${greeting}${name ? ` ${name}` : ''},</h2>
      ${paragraphsHtml}
      ${ctaUrl ? `
      <p style="text-align: center; margin: 32px 0;">
        <a href="${ctaUrl}" style="background:#68FF00; color:#000000; text-decoration:none; font-weight:bold; font-size:18px; padding:15px 40px; border-radius:10px; display:inline-block;">
          ${ctaLabel || 'Learn more'}
        </a>
      </p>` : ''}
      ${afterCtaHtml}
      <p style="line-height: 1.6;">${signOff || `Talk soon,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a>`}</p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${trackingPixelTag(leadId, type)}
    </div>
  `;
}

// "Some of our work" strip for the website cold emails, under the Schedule
// call button: three past sites, each a tracked link (so a click counts as
// a click on that email). Images are small email-sized copies in
// public/email/ — the originals in public/work/ are too heavy for email.
const EMAIL_WORK_SAMPLES = [
  { name: 'Customized Stone', url: 'https://www.customizedstone.net', image: '/email/work-customizedstone.jpg' },
  { name: 'Cinemautographer', url: 'https://www.cinemautographer.com/', image: '/email/work-cinemautographer.jpg' },
  { name: 'Nuralume', url: 'https://nuralume.xyz', image: '/email/work-nuralume.jpg' }
];
function workSamplesHtml(leadId, type, heading = 'Some of our work') {
  const cells = EMAIL_WORK_SAMPLES.map((w) => {
    // No lead id (e.g. a Contact Us reply): plain links, nothing to track.
    const href = leadId ? trackedUrl(leadId, w.url, type) : w.url;
    return `
          <td width="33%" valign="top" style="padding: 0 8px 0 0; text-align: left;">
            <a href="${href}" style="text-decoration: none; color: #111;">
              <img src="${SITE_URL}${w.image}" alt="${w.name} website" width="180" style="display: block; width: 100%; max-width: 180px; height: auto; margin: 0; border-radius: 6px; border: 1px solid #ddd;" />
              <span style="display: block; font-size: 13px; margin-top: 6px;">${w.name}</span>
            </a>
          </td>`;
  }).join('');
  return `
      <p style="text-align: left; font-weight: bold; font-size: 18px; margin: 0 0 14px;">${heading}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 28px;">
        <tr>${cells}
        </tr>
      </table>`;
}

// Small, low-emphasis Instagram follow link appended to the bottom of
// subscriber-facing thank-you emails.
function instagramFollowCta(url, handleLabel) {
  return `
      <p style="text-align:center; margin-top:16px; font-size:12px;">
        <a href="${url}" style="color:#888; text-decoration:none;">📷 Follow ${handleLabel} on Instagram</a>
      </p>
  `;
}

function buildMockupThankYouHtml(subscriber) {
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';
  const businessPhrase = subscriber.businessName
    ? ` for <strong>${subscriber.businessName}</strong>`
    : '';

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">Thanks for signing up, ${firstName}!</h2>
      <p style="line-height: 1.6;">
        We received your request for a free website mockup${businessPhrase}. Feel free to reply to this
        email with any details and images you'd like us to use, and schedule our review call below —
        it'll be ready by then!
      </p>
      ${CALENDAR_LINK ? `
      <p style="text-align: center; margin: 32px 0;">
        <a href="${CALENDAR_LINK}" style="background:#68FF00; color:#111; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:6px; display:inline-block;">
          Book a time to review your mockup
        </a>
      </p>` : ''}
      <p style="line-height: 1.6;">Talk soon,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a></p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${instagramFollowCta(ENIGMA_INSTAGRAM_URL, '@_enigmalabs')}
    </div>
  `;
}

async function sendMockupThankYouEmail(subscriber) {
  if (!resend) {
    console.warn('RESEND_API_KEY not set — skipping mockup thank-you email.');
    return;
  }
  if (!subscriber.email) return;
  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: subscriber.email,
      subject: 'Thanks for signing up — let\'s review your free mockup!',
      html: buildMockupThankYouHtml(subscriber)
    });
    if (error) console.error('Could not send mockup thank-you email', error);
  } catch (error) {
    console.error('Could not send mockup thank-you email', error);
  }
}

// Generic fallback — used when more than one music-related interest is
// checked at once, so no single specific pitch applies.
function buildMusicInterestThankYouHtml(subscriber, sendId) {
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">Thanks for signing up, ${firstName}!</h2>
      <p style="line-height: 1.6;">
        We'll get back to you shortly — in the meantime, feel free to check out our work on
        <a href="${newsletterTrackedUrl(sendId, `${SITE_URL}/Music`)}" style="color:#111; font-weight:bold;">our website</a>.
      </p>
      <p style="line-height: 1.6;">Talk soon,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a></p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${instagramFollowCta(GENWAV_INSTAGRAM_URL, '@gen.wav')}
      ${newsletterTrackingPixelTag(sendId)}
    </div>
  `;
}

// Loops-only signup — thank-you gift: the Wav Pack Volume 1 sample pack.
// Links straight to the pack's BeatStars page, not the store home.
const WAV_PACK_V1_URL = 'https://www.beatstars.com/genwav/sound-kits/192047';
function buildLoopsGiftEmailHtml(subscriber, sendId, { heading, intro } = {}) {
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';
  const trackedUrl = newsletterTrackedUrl(sendId, WAV_PACK_V1_URL);

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">${heading || `Thanks for signing up, ${firstName}!`}</h2>
      <p style="line-height: 1.6;">
        ${intro || "We'll get back to you shortly — and as a thank-you, here's a free gift: the"}
        <strong>Wav Pack Volume 1</strong> sample pack, on us.
      </p>
      <p style="text-align:center; margin:24px 0;">
        <a href="${trackedUrl}">
          <img src="${SITE_URL}/wav-pack-vol1.jpg" alt="Wav Pack Volume 1" width="300" style="max-width:100%; border-radius:8px; display:inline-block;" />
        </a>
      </p>
      <p style="text-align: center; margin: 32px 0;">
        <a href="${trackedUrl}" style="background:#68FF00; color:#111; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:6px; display:inline-block;">
          Get Wav Pack Volume 1 Free
        </a>
      </p>
      <p style="line-height: 1.6;">Talk soon,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a></p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${instagramFollowCta(GENWAV_INSTAGRAM_URL, '@gen.wav')}
      ${newsletterTrackingPixelTag(sendId)}
    </div>
  `;
}

// Beats-only signup — a true player embed doesn't render in email clients
// (iframes/JS are stripped by Gmail, Outlook, Apple Mail, etc.), so this
// points to the BeatStars store instead via a clear button.
function buildBeatsEmailHtml(subscriber, sendId) {
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';
  const trackedUrl = newsletterTrackedUrl(sendId, BEATSTARS_URL);

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">Thanks for signing up, ${firstName}!</h2>
      <p style="line-height: 1.6;">
        We'll get back to you shortly — in the meantime, check out the latest beats on BeatStars.
      </p>
      <p style="text-align: center; margin: 32px 0;">
        <a href="${trackedUrl}" style="background:#68FF00; color:#111; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:6px; display:inline-block;">
          Listen on BeatStars
        </a>
      </p>
      <p style="line-height: 1.6;">Talk soon,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a></p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${instagramFollowCta(GENWAV_INSTAGRAM_URL, '@gen.wav')}
      ${newsletterTrackingPixelTag(sendId)}
    </div>
  `;
}

// Mixing-only signup — thank-you gift: the free R&B vocal template.
function buildMixingTemplateEmailHtml(subscriber, sendId) {
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';
  const trackedUrl = newsletterTrackedUrl(sendId, VOCAL_TEMPLATE_URL);

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">Thanks for signing up, ${firstName}!</h2>
      <p style="line-height: 1.6;">
        We'll get back to you shortly — and as a thank-you, here's a free gift: our
        <strong>R&amp;B Vocal Template</strong>, on us.
      </p>
      <p style="text-align:center; margin:24px 0;">
        <a href="${trackedUrl}">
          <img src="${SITE_URL}/rnb-vocal-template.jpg" alt="Free R&B Vocal Template" width="300" style="max-width:100%; border-radius:8px; display:inline-block;" />
        </a>
      </p>
      <p style="text-align: center; margin: 32px 0;">
        <a href="${trackedUrl}" style="background:#68FF00; color:#111; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:6px; display:inline-block;">
          Get the Free R&amp;B Vocal Template
        </a>
      </p>
      <p style="line-height: 1.6;">Talk soon,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a></p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${instagramFollowCta(GENWAV_INSTAGRAM_URL, '@gen.wav')}
      ${newsletterTrackingPixelTag(sendId)}
    </div>
  `;
}

// Plugin welcome emails — sent instead of the generic signup email when the
// signup came from a plugin's own site (the `interest` slug that site sends).
// Each one is dressed in that plugin's colors and links back to it.
const PLUGIN_EMAILS = {
  ohmwood: {
    subject: 'Welcome to Ohmwood 🎹',
    templateKey: 'ohmwood-welcome',
    url: 'https://ohmwood.enigma-labs.com',
    downloadUrl: 'https://ohmwood.enigma-labs.com/#download',
    imageUrl: 'https://ohmwood.enigma-labs.com/media/panel.jpg',
    colors: { bg: '#15181b', panel: '#23272c', text: '#efe6d6', dim: '#a49c8f', accent: '#68ff00', accentText: '#15181b', rule: '#3d434a' },
    eyebrow: 'OHMWOOD · FREE SYNTH',
    heading: 'Thanks for signing up',
    paragraphs: [
      'You\'re on the list. Ohmwood is our free polyphonic analog-style synth: three oscillators, a ladder filter, up to 16 voices, a tempo-synced LFO and built-in chorus, delay and reverb.',
      'It runs as VST3 and standalone on Mac and Windows, plus AU on Mac. If you haven\'t grabbed it yet, the download is waiting on the site.',
      'We\'ll email you when there are Ohmwood updates, new presets and the next free plugins from Enigma Labs.'
    ],
    ctaLabel: 'Download Ohmwood',
  },
  stemcell: {
    subject: 'Welcome to Stemcell 🧬',
    templateKey: 'stemcell-welcome',
    url: 'https://stemcell.enigma-labs.com',
    downloadUrl: 'https://stemcell.enigma-labs.com',
    imageUrl: 'https://stemcell.enigma-labs.com/stemcell-synth.png',
    logoUrl: 'https://stemcell.enigma-labs.com/logo/logo-horizontal_for-dark-bg_2x.png',
    colors: { bg: '#0b0b0a', panel: '#151513', text: '#f0ede3', dim: '#8a877f', accent: '#3fd8f0', accentText: '#0b0b0a', rule: '#2a2a27' },
    eyebrow: 'STEMCELL · GRANULAR SYNTH',
    heading: 'Thanks for signing up',
    paragraphs: [
      'You\'re on the list. Stemcell is our free granular synth that runs right in your browser: capture your voice or any sound, shred it into grains and play it like an instrument. No download, no account.',
      'Want it in your DAW? The Stemcell plugin for Mac and Windows is available on the site.',
      'We\'ll email you when there are Stemcell updates and new free plugins from Enigma Labs.'
    ],
    ctaLabel: 'Open Stemcell',
  },
};
// Signups that already got their own email from the plugin's site (Stemcell
// buyers receive the download email at checkout), so no welcome is sent.
const PLUGIN_EMAIL_SKIP = ['stemcell-plugin'];

function buildPluginWelcomeEmailHtml(subscriber, plugin, sendId) {
  const c = plugin.colors;
  const firstName = escapeEmailHtml((subscriber.name || '').trim().split(' ')[0]);
  const cta = newsletterTrackedUrl(sendId, plugin.downloadUrl);
  const home = newsletterTrackedUrl(sendId, plugin.url);
  const paragraphs = plugin.paragraphs
    .map((p) => `<p style="margin:0 0 16px; line-height:1.65; font-size:15px; color:${c.text};">${p}</p>`)
    .join('\n');
  return `
    <div style="background:${c.bg}; padding:32px 12px; font-family: Helvetica, Arial, sans-serif;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px; margin:0 auto; background:${c.panel}; border:1px solid ${c.rule}; border-radius:12px;">
        <tr><td style="padding:28px 28px 0;">
          ${plugin.logoUrl
            ? `<a href="${home}"><img src="${plugin.logoUrl}" alt="" height="28" style="display:block; height:28px; width:auto; border:0;" /></a>`
            : ''}
          <p style="margin:${plugin.logoUrl ? '18px' : '0'} 0 0; font-size:11px; letter-spacing:3px; color:${c.accent}; font-weight:bold;">${plugin.eyebrow}</p>
          <h1 style="margin:10px 0 20px; font-size:26px; line-height:1.25; color:${c.text}; font-weight:bold;">${plugin.heading}${firstName ? `, ${firstName}` : ''}!</h1>
        </td></tr>
        <tr><td style="padding:0 28px;">
          <a href="${home}"><img src="${plugin.imageUrl}" alt="" width="504" style="display:block; width:100%; max-width:504px; height:auto; border-radius:8px; border:1px solid ${c.rule};" /></a>
        </td></tr>
        <tr><td style="padding:24px 28px 8px;">
          ${paragraphs}
          <p style="margin:24px 0 28px;">
            <a href="${cta}" style="display:inline-block; background:${c.accent}; color:${c.accentText}; text-decoration:none; font-weight:bold; font-size:14px; letter-spacing:1px; padding:14px 26px; border-radius:8px;">${plugin.ctaLabel}</a>
          </p>
          <p style="margin:0 0 24px; line-height:1.6; font-size:14px; color:${c.dim};">Questions or ideas? Write to <a href="mailto:info@enigma-labs.com" style="color:${c.dim};">info@enigma-labs.com</a>.</p>
          <p style="margin:0 0 4px; line-height:1.6; font-size:14px; color:${c.text};">Gen Barrios<br/><a href="${SITE_URL}" style="color:${c.dim};">Enigma Labs</a></p>
        </td></tr>
        <tr><td style="padding:20px 28px 26px; border-top:1px solid ${c.rule}; text-align:center;">
          <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="120" style="display:inline-block; opacity:.85;" /></a>
          <p style="margin:12px 0 0; font-size:12px;"><a href="${GENWAV_INSTAGRAM_URL}" style="color:${c.dim}; text-decoration:none;">📷 Follow @gen.wav on Instagram</a></p>
        </td></tr>
      </table>
      ${newsletterTrackingPixelTag(sendId)}
    </div>
  `;
}

function escapeEmailHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

// Web/Ads signups — no specific gift requested, so this reuses the same
// "check out our work" pattern, linking to the Tech page (where web dev and
// ads services live) instead of the Music page.
function buildServiceInterestThankYouHtml(subscriber, sendId) {
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">Thanks for signing up, ${firstName}!</h2>
      <p style="line-height: 1.6;">
        We'll get back to you shortly — in the meantime, feel free to check out our work on
        <a href="${newsletterTrackedUrl(sendId, `${SITE_URL}/Tech`)}" style="color:#111; font-weight:bold;">our website</a>.
      </p>
      <p style="line-height: 1.6;">Talk soon,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a></p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${instagramFollowCta(ENIGMA_INSTAGRAM_URL, '@_enigmalabs')}
      ${newsletterTrackingPixelTag(sendId)}
    </div>
  `;
}

// Shared renderer for admin-composed newsletter emails — both one-off
// "Contact" sends and category-wide campaigns. `bodyText` is plain text
// (newlines become <br/>); "(name)" is mail-merged with the recipient's
// first name.
function renderNewsletterEmail({ subscriber, subject, bodyText, ctaLabel, ctaUrl, imageUrl, sendId, instagramUrl, instagramLabel }) {
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';
  // Lines after a "---" line go under the button (e.g. a BeatStars coupon
  // code, since the code can't be pre-applied through the link).
  const [mainText, ...afterParts] = (bodyText || '').replace(/\(name\)/gi, firstName).split(/^[ \t]*---[ \t]*$/m);
  const toParagraphs = (text, style) => text
    .split('\n')
    .map((line) => line.trim() ? `<p style="${style}">${line}</p>` : '')
    .join('\n');
  const mergedBody = toParagraphs(mainText, 'line-height: 1.6;');
  const afterCtaBody = afterParts.length
    ? toParagraphs(afterParts.join('\n'), 'line-height: 1.6; text-align: center; font-size: 16px; font-weight: bold; margin: -16px 0 24px;')
    : '';
  const trackedCta = ctaUrl ? newsletterTrackedUrl(sendId, ctaUrl) : null;

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">Hi ${firstName},</h2>
      ${mergedBody}
      ${imageUrl ? `
      <p style="text-align:center; margin:24px 0;">
        <img src="${imageUrl}" alt="" width="400" style="max-width:100%; border-radius:8px; display:inline-block;" />
      </p>` : ''}
      ${trackedCta ? `
      <p style="text-align: center; margin: 32px 0;">
        <a href="${trackedCta}" style="background:#68FF00; color:#111; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:6px; display:inline-block;">
          ${ctaLabel || 'Learn more'}
        </a>
      </p>` : ''}
      ${afterCtaBody}
      <p style="line-height: 1.6;">Best,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a></p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${instagramUrl ? instagramFollowCta(instagramUrl, instagramLabel) : ''}
      ${newsletterTrackingPixelTag(sendId)}
    </div>
  `;
}

// Plugins & Templates signups (any plugin, or the vocal template) also get
// the Wav Pack Volume 1 gift as its own email, after their normal welcome.
// Once per subscriber — skipped if they already got it (e.g. a Loops-only
// signup, whose thank-you already is the gift).
async function sendWavPackGiftEmail(subscriber) {
  const already = await NewsletterSend.exists({ subscriberId: subscriber._id, templateKey: { $in: ['loops-gift', 'wav-pack-gift'] } });
  if (already) return;
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';
  await sendAndLogNewsletterEmail({
    subscriber,
    category: 'pluginsTemplates',
    templateKey: 'wav-pack-gift',
    subject: 'A free gift for you: Wav Pack Volume 1 🎁',
    buildHtml: (sendId) => buildLoopsGiftEmailHtml(subscriber, sendId, {
      heading: `One more thing, ${firstName}!`,
      intro: "Thanks for grabbing our free plugins and templates. Here's a bonus gift: the"
    })
  });
}

async function sendMusicInterestThankYouEmail(subscriber, interest = '') {
  await sendMusicInterestWelcome(subscriber, interest);
  if (subscriber.pluginsTemplates && !PLUGIN_EMAIL_SKIP.includes(interest)) {
    await sendWavPackGiftEmail(subscriber).catch((error) => console.error('Could not send Wav Pack gift', error));
  }
}

async function sendMusicInterestWelcome(subscriber, interest = '') {
  // Signed up on a plugin's own site: send that plugin's welcome instead.
  if (PLUGIN_EMAIL_SKIP.includes(interest)) return;
  const plugin = PLUGIN_EMAILS[interest];
  if (plugin) {
    await sendAndLogNewsletterEmail({
      subscriber,
      category: 'pluginsTemplates',
      templateKey: plugin.templateKey,
      subject: plugin.subject,
      buildHtml: (sendId) => buildPluginWelcomeEmailHtml(subscriber, plugin, sendId)
    });
    return;
  }

  // Only pick a specific pitch when exactly one music interest is checked —
  // if more than one, fall back to the general "check out our work" email.
  const activeInterests = ['beats', 'loopsTemplates', 'pluginsTemplates', 'mixing'].filter((key) => subscriber[key]);
  const single = activeInterests.length === 1 ? activeInterests[0] : null;

  let subject = 'Thanks for signing up!';
  let buildHtml = (sendId) => buildMusicInterestThankYouHtml(subscriber, sendId);
  let templateKey = 'general-signup';
  if (single === 'loopsTemplates') {
    subject = 'Thanks for signing up — here\'s a free gift 🎁';
    buildHtml = (sendId) => buildLoopsGiftEmailHtml(subscriber, sendId);
    templateKey = 'loops-gift';
  } else if (single === 'beats') {
    buildHtml = (sendId) => buildBeatsEmailHtml(subscriber, sendId);
    templateKey = 'beats-intro';
  } else if (single === 'mixing') {
    subject = 'Thanks for signing up — here\'s a free gift 🎁';
    buildHtml = (sendId) => buildMixingTemplateEmailHtml(subscriber, sendId);
    templateKey = 'mixing-gift';
  }

  // Beats and loops-templates signups always get the matching
  // terms-of-usage PDF attached, regardless of which template is used.
  const attachments = [];
  if (subscriber.beats) {
    const attachment = loadTermsAttachment(BEATS_TERMS_FILENAME);
    if (attachment) attachments.push(attachment);
  }
  if (subscriber.loopsTemplates) {
    const attachment = loadTermsAttachment(LOOPS_TERMS_FILENAME);
    if (attachment) attachments.push(attachment);
  }

  await sendAndLogNewsletterEmail({
    subscriber,
    category: single || 'signup',
    templateKey,
    subject,
    buildHtml,
    attachments
  });
}

async function sendAdminNotification(subject, text) {
  if (!resend) {
    console.warn('RESEND_API_KEY not set — skipping notification email.');
    return;
  }
  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: ADMIN_NOTIFICATION_EMAIL,
      subject,
      text
    });
    if (error) console.error('Could not send notification email', error);
  } catch (error) {
    console.error('Could not send notification email', error);
  }
}

async function sendMockupSignupEmail(subscriber) {
  await sendAdminNotification(
    `New free mockup signup: ${subscriber.name || subscriber.email}`,
    `New free website mockup request:\n\nName: ${subscriber.name || '—'}\nEmail: ${subscriber.email}\nPhone: ${subscriber.phone || '—'}\nBusiness Name: ${subscriber.businessName || '—'}\nInstagram/Facebook: ${subscriber.socialUrl || '—'}\nGoogle Business: ${subscriber.googleBusinessUrl || '—'}`
  );
}

async function sendFreeAuditSignupEmail(subscriber) {
  await sendAdminNotification(
    `New free audit signup: ${subscriber.name || subscriber.email}`,
    `New free audit request:\n\nName: ${subscriber.name || '—'}\nEmail: ${subscriber.email}\nPhone: ${subscriber.phone || '—'}\nBusiness Name: ${subscriber.businessName || '—'}\nProject/Website URL: ${subscriber.projectUrl || '—'}\nInstagram/Facebook: ${subscriber.socialUrl || '—'}\nMessage: ${subscriber.message || '—'}`
  );
}

const CONTACT_INTEREST_LABELS = { beats: 'Music', visuals: 'Branding', web: 'Web Development', ads: 'Ads' };

async function sendContactFormEmail(payload) {
  const interests = Object.keys(CONTACT_INTEREST_LABELS)
    .filter((key) => payload[key])
    .map((key) => CONTACT_INTEREST_LABELS[key]);

  await sendAdminNotification(
    `New contact form submission: ${payload.name || payload.email}`,
    `New contact form submission (About page):\n\nName: ${payload.name || '—'}\nEmail: ${payload.email}\nPhone: ${payload.phone || '—'}\nInstagram/Social: ${payload.socialUrl || '—'}\nInterested in: ${interests.length ? interests.join(', ') : '—'}\nMessage: ${payload.message || '—'}`
  );
}

// Confirms the audit is already underway and points straight to the booking
// link — this is a warm inbound lead, not a cold pitch, so the copy skips
// any "here's why you should work with us" framing.
function buildFreeAuditThankYouHtml(subscriber, sendId) {
  const firstName = (subscriber.name || '').trim().split(' ')[0] || 'there';
  const trackedCalendar = CALENDAR_LINK ? newsletterTrackedUrl(sendId, CALENDAR_LINK) : null;

  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111;">
      <h2 style="margin: 0 0 16px;">Thanks for signing up, ${firstName}!</h2>
      <p style="line-height: 1.6;">
        I'm already putting together your free audit${subscriber.projectUrl ? ` for <strong>${subscriber.projectUrl}</strong>` : ''} — it'll be ready to walk through by the time we get on a call.
      </p>
      ${trackedCalendar ? `
      <p style="text-align: center; margin: 32px 0;">
        <a href="${trackedCalendar}" style="background:#68FF00; color:#111; text-decoration:none; font-weight:bold; padding:12px 24px; border-radius:6px; display:inline-block;">
          Schedule a call
        </a>
      </p>` : `
      <p style="line-height: 1.6;">Reply to this email with a good time for a quick call and we'll get it on the calendar.</p>`}
      <p style="line-height: 1.6;">Talk soon,<br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">Enigma Labs</a></p>
      <div style="text-align: center; margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee;">
        <a href="${SITE_URL}"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="150" style="display:inline-block;" /></a>
      </div>
      ${instagramFollowCta(ENIGMA_INSTAGRAM_URL, '@_enigmalabs')}
      ${newsletterTrackingPixelTag(sendId)}
    </div>
  `;
}

async function sendFreeAuditThankYouEmail(subscriber) {
  await sendAndLogNewsletterEmail({
    subscriber,
    category: 'web',
    templateKey: 'free-audit-thank-you',
    subject: "We're already working on your free audit 🔍",
    buildHtml: (sendId) => buildFreeAuditThankYouHtml(subscriber, sendId)
  });
}

// ── Automated online-presence audit ─────────────────────────────────────────
// Rule-based, not a real LLM call (no AI API key is configured for this
// project) — it fetches whatever links the lead gave us and runs the same
// checks a human would eyeball first, so there's a starting point on the
// call instead of a blank page. Safe to swap the summary-building step for
// a real model call later without touching the per-channel checks.
const AUDIT_USER_AGENT = 'Mozilla/5.0 (compatible; EnigmaLabsAuditBot/1.0; +https://enigma-labs.com)';
const AUDIT_TIMEOUT_MS = 8000;

function normalizeAuditUrl(value, host) {
  const trimmed = (value || '').trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  // A bare handle like "@studioname" or "studioname" — build a profile URL.
  if (host && !trimmed.includes('.')) return `https://${host}/${trimmed.replace(/^@/, '')}`;
  return `https://${trimmed.replace(/^@/, '')}`;
}

async function fetchAuditUrl(url) {
  const startedAt = Date.now();
  const response = await axios.get(url, {
    timeout: AUDIT_TIMEOUT_MS,
    maxRedirects: 5,
    validateStatus: () => true,
    headers: { 'User-Agent': AUDIT_USER_AGENT, Accept: 'text/html,*/*' },
    responseType: 'text'
  });
  return {
    status: response.status,
    finalUrl: response.request?.res?.responseUrl || url,
    responseTimeMs: Date.now() - startedAt,
    html: typeof response.data === 'string' ? response.data : ''
  };
}

async function auditWebsite(rawUrl) {
  const url = normalizeAuditUrl(rawUrl);
  if (!url) return null;

  const findings = [];
  try {
    const { status, finalUrl, responseTimeMs, html } = await fetchAuditUrl(url);

    if (status >= 400 || status === 0) {
      findings.push(`Website returned an error (status ${status || 'unreachable'}) — double check the link still works.`);
      return { url, reachable: false, status, findings };
    }

    const hasTitle = /<title[^>]*>\s*[^<\s][^<]*<\/title>/i.test(html);
    const hasMetaDescription = /<meta[^>]+name=["']description["'][^>]+content=["'][^"']+["']/i.test(html);
    const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
    const isHttps = /^https:/i.test(finalUrl);
    const pageSizeKb = Math.round(Buffer.byteLength(html || '', 'utf8') / 1024);

    if (!hasTitle) findings.push('Missing a page title — hurts how the site shows up in search and browser tabs.');
    if (!hasMetaDescription) findings.push('Missing a meta description — search engines will show a random snippet instead.');
    if (!hasViewport) findings.push('No mobile viewport tag found — the site may not be optimized for phones.');
    if (!isHttps) findings.push('Not served over HTTPS — browsers will flag it as "Not secure".');
    if (pageSizeKb > 3000) findings.push(`Heavy page (~${pageSizeKb}KB) — could be slowing down load times.`);
    if (responseTimeMs > 3000) findings.push(`Slow server response (${responseTimeMs}ms) — worth investigating hosting/performance.`);

    if (findings.length === 0) {
      findings.push('Website fundamentals look solid — title, meta description, mobile viewport, and HTTPS are all in place.');
    }

    return { url, reachable: true, status, responseTimeMs, pageSizeKb, isHttps, hasTitle, hasMetaDescription, hasViewport, findings };
  } catch (error) {
    findings.push('Could not reach the website — it may be down, or blocking automated checks.');
    return { url, reachable: false, error: error.message, findings };
  }
}

async function auditSocialProfile(label, rawValue, host) {
  const url = normalizeAuditUrl(rawValue, host);
  if (!url) return null;

  const findings = [];
  try {
    const { status } = await fetchAuditUrl(url);
    if (status === 404) {
      findings.push(`${label} link looks broken (404) — double check the handle/URL.`);
      return { url, reachable: false, status, findings };
    }
    if (status >= 400) {
      // 401/403/999 etc. are typical of platforms blocking bots, not proof the
      // profile is actually down — so this stays a note, not a hard failure.
      findings.push(`${label} blocks automated checks (status ${status}) — take a manual look at content and posting activity.`);
      return { url, reachable: true, status, blocked: true, findings };
    }
    findings.push(`${label} link is reachable — worth a manual look at bio, content quality, and posting consistency.`);
    return { url, reachable: true, status, findings };
  } catch (error) {
    findings.push(`Could not verify the ${label} link automatically — take a manual look.`);
    return { url, reachable: false, error: error.message, findings };
  }
}

function scoreFromChecks(checks) {
  const attempted = Object.values(checks).filter(Boolean);
  if (attempted.length === 0) return 'Needs Work';

  const website = checks.website;
  if (website && !website.reachable) return 'Poor';

  const issueCount = attempted.reduce((total, check) => {
    const realIssues = (check.findings || []).filter((finding) => !/looks solid|is reachable —/i.test(finding));
    return total + realIssues.length;
  }, 0);

  if (issueCount === 0) return 'Good';
  if (issueCount <= 2) return 'Needs Work';
  return 'Poor';
}

function buildAuditSummary(checks, score) {
  const lines = [];
  if (checks.website) lines.push(...checks.website.findings);
  if (checks.instagram) lines.push(...checks.instagram.findings);
  if (checks.facebook) lines.push(...checks.facebook.findings);
  if (checks.googleBusiness) lines.push(...checks.googleBusiness.findings);

  if (lines.length === 0) {
    return "No links were provided to check yet — everything here will need a manual review on the call.";
  }

  const intro = {
    Good: 'Overall online presence looks strong.',
    'Needs Work': 'Overall online presence is solid but has a few gaps worth fixing.',
    Poor: 'Overall online presence needs real attention before it starts converting well.'
  }[score] || 'Automated review complete.';

  return `${intro} ${lines.join(' ')}`;
}

// Runs every check the lead gave us a link for, then saves the result onto
// the subscriber document. Never throws — a failed audit just gets flagged
// so it can be manually retried from the admin panel instead of silently
// leaving the signup stuck on "pending" forever.
async function runOnlinePresenceAudit(subscriberId) {
  try {
    const subscriber = await NewsletterSubscriber.findById(subscriberId);
    if (!subscriber) return;

    const [website, instagram, facebook, googleBusiness] = await Promise.all([
      auditWebsite(subscriber.website || subscriber.projectUrl),
      auditSocialProfile('Instagram', subscriber.instagram, 'instagram.com'),
      auditSocialProfile('Facebook', subscriber.facebook, 'facebook.com'),
      auditSocialProfile('Google Business Profile', subscriber.googleBusinessUrl)
    ]);

    const checks = { website, instagram, facebook, googleBusiness };
    const score = scoreFromChecks(checks);
    const summary = buildAuditSummary(checks, score);
    const findings = [website, instagram, facebook, googleBusiness]
      .filter(Boolean)
      .flatMap((check) => check.findings);

    subscriber.auditStatus = 'complete';
    subscriber.auditScore = score;
    subscriber.auditSummary = summary;
    subscriber.auditFindings = findings;
    subscriber.auditChecks = checks;
    subscriber.auditCompletedAt = new Date();
    await subscriber.save();
  } catch (error) {
    console.error('Online presence audit failed', error);
    await NewsletterSubscriber.findByIdAndUpdate(subscriberId, {
      auditStatus: 'failed',
      auditSummary: 'The automated audit could not complete — try re-running it.',
      auditCompletedAt: new Date()
    }).catch(() => {});
  }
}

const SERVICE_INTEREST_LABELS = { web: 'Web Development', ads: 'Ads' };

async function sendServiceInterestEmails(subscriber, category) {
  const label = SERVICE_INTEREST_LABELS[category] || category;
  await sendAdminNotification(
    `New ${label} newsletter signup: ${subscriber.email}`,
    `A newsletter subscriber marked interest in ${label}:\n\nEmail: ${subscriber.email}${subscriber.name ? `\nName: ${subscriber.name}` : ''}${subscriber.phone ? `\nPhone: ${subscriber.phone}` : ''}`
  );
  await sendAndLogNewsletterEmail({
    subscriber,
    category,
    templateKey: 'signup-thank-you',
    subject: 'Thanks for signing up!',
    buildHtml: (sendId) => buildServiceInterestThankYouHtml(subscriber, sendId)
  });
}

// ── Lead outreach emails ──

// Which pitch a lead gets: marketing/ads for anyone who already has a
// website, for Closed Web Dev Clients (we're already building their site),
// and for leads who declined the website service. Everyone else gets the
// website pitch (we built them a new website from scratch).
const pitchesMarketing = (lead) => Boolean(lead.website || lead.closedWebDevClient || lead.declinedWebsite);

// Leads with a website already get pitched marketing/ads (content creation,
// social media management, and ads) instead of a website mockup — a
// different offer, not just different copy.
function buildMarketingAdsColdEmailHtml(lead) {
  const business = lead.businessName ? `<strong>${lead.businessName}</strong>'s` : 'your';
  // Inbound leads already signed up wanting this — skip the cold-outreach
  // framing and just confirm we're on it.
  const paragraphs = lead.declinedWebsite && !lead.closedWebDevClient
    ? [
        `Thanks again for considering us for ${business} website — totally understand it's not the right fit right now.`,
        `Something else we do: we create and manage short-form content and ads that keep your brand active online and turn social media attention into actual leads and customers. I'd love to put together a few content and ads ideas specifically for ${business}.`,
        `Want to hop on a quick call to go over them? Here's my calendar link:`
      ]
    : lead.closedWebDevClient
    ? [
        `Now that we're building ${business} new website, I wanted to share the next step: getting people to it.`,
        `We also create and manage short-form content and ads that keep your brand active online and turn social media attention into actual leads and customers. I'd love to put together a few content and ads ideas specifically for ${business} to launch alongside the new site.`,
        `Want to hop on a quick call to go over them? Here's my calendar link:`
      ]
    : lead.inbound
    ? [
        `Thanks for signing up! We're already putting together a few content and ads ideas specifically for ${business} to help turn more social media attention into actual leads and customers.`,
        `Feel free to schedule a quick call at your convenience so we can walk through what we have in mind:`
      ]
    : [
        `I came across ${business} website and really like what you've got going — nice work! I did notice your social media could use a bit more consistent content to match it, though.`,
        `I help businesses create and manage short-form content that keeps their brand active online while turning social media attention into actual leads and customers. I’d love to put together a few content ideas specifically for ${business} and show you what I have in mind.`,
        `Would you be available for a quick call sometime in the next day or two? Here's my calendar link for you to schedule it at your convenience:`
      ];
  return renderBrandedEmail({
    greetingName: lead.contactName,
    leadId: lead._id,
    type: 'cold',
    paragraphs,
    ctaLabel: 'Schedule call',
    ctaUrl: trackedUrl(lead._id, CALENDAR_LINK, 'cold'),
    signOff: `Looking forward to hearing from you,<br/><br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">enigma-labs.com</a>`
  });
}

function buildColdEmailHtml(lead) {
  if (pitchesMarketing(lead)) {
    return buildMarketingAdsColdEmailHtml(lead);
  }

  const business = lead.businessName ? `<strong>${lead.businessName}</strong>'s` : 'your';
  const businessFor = lead.businessName ? `<strong>${lead.businessName}</strong>` : 'your business';
  // The website pitch: we've built them a brand new website from scratch (not
  // a mockup). Inbound leads already signed up — skip the cold-outreach
  // framing and just confirm we're on it. Newsletter-sourced leads get a
  // different ask — reply with details so the site can actually get built.
  let paragraphs;
  if (lead.source === 'newsletter') {
    paragraphs = [
      `Hi, thanks for signing up to our newsletter! We'd love to build ${businessFor} a brand new website from scratch.`,
      `Just reply with your business name, bio, logo, services, and any relevant images and we'll have your new website ready by the time you schedule your call:`
    ];
  } else if (lead.inbound) {
    paragraphs = [
      `Thanks for signing up! We're already building a brand new website from scratch for ${businessFor} and will have it ready to show you soon.`,
      `Feel free to schedule a quick call at your convenience so we can walk through it together once it's ready:`
    ];
  } else {
    paragraphs = [
      `I came across ${business} business page and noticed you don't currently have a website to showcase your business and make it easier for customers to find you online.`,
      `To give you an idea of what's possible, I went ahead and built you a brand new website from scratch. I'd love to show it to you — there's no obligation, and it only takes about 5-10 minutes.`,
      `Would you be available for a quick call sometime in the next day or two? Here's my calendar link for you to schedule it at your convenience:`
    ];
  }

  return renderBrandedEmail({
    greetingName: lead.contactName,
    leadId: lead._id,
    type: 'cold',
    paragraphs,
    // Outbound says "I built you a website", so the button names it; the
    // newsletter/inbound versions say it isn't ready yet, so they keep Schedule call.
    ctaLabel: lead.source === 'newsletter' || lead.inbound ? 'Schedule call' : 'SEE YOUR WEBSITE',
    ctaUrl: trackedUrl(lead._id, CALENDAR_LINK, 'cold'),
    afterCtaHtml: workSamplesHtml(lead._id, 'cold'),
    signOff: `Looking forward to hearing from you,<br/><br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">enigma-labs.com</a>`
  });
}

// Spanish website cold email — sent only to leads marked "Spanish speaker",
// from its own button, tracked separately (type "coldEs" -> coldEmailEs*
// fields) so it never touches the English cold email's send/resend state.
// Same three versions as the English website pitch.
const leadGetsWebsitePitch = (lead) => !pitchesMarketing(lead);
function buildSpanishColdEmailHtml(lead) {
  const negocio = lead.businessName ? `<strong>${lead.businessName}</strong>` : 'tu negocio';
  let paragraphs;
  if (lead.source === 'newsletter') {
    paragraphs = [
      `¡Hola, gracias por suscribirte a nuestro boletín! Nos encantaría crear una página web nueva desde cero para ${negocio}.`,
      `Solo responde a este correo con el nombre de tu negocio, una breve descripción, tu logo, tus servicios y cualquier foto que quieras usar, y tendremos tu nueva página web lista para cuando agendes tu llamada:`
    ];
  } else if (lead.inbound) {
    paragraphs = [
      `¡Gracias por registrarte! Ya estamos creando una página web nueva desde cero para ${negocio} y pronto la tendremos lista para mostrártela.`,
      `Puedes agendar una llamada rápida cuando te quede mejor para verla juntos en cuanto esté lista:`
    ];
  } else {
    paragraphs = [
      `Encontré la página de ${negocio} y noté que todavía no tienen una página web para mostrar su negocio y facilitar que sus clientes los encuentren en línea.`,
      `Para darte una idea de lo que es posible, me adelanté y les creé una página web nueva desde cero. Me encantaría mostrártela, sin ningún compromiso, y solo toma unos 5 a 10 minutos.`,
      `¿Tienes tiempo para una llamada rápida en los próximos días? Aquí está mi calendario para que la agendes cuando mejor te convenga:`
    ];
  }
  return renderBrandedEmail({
    greeting: 'Hola',
    greetingName: lead.contactName,
    leadId: lead._id,
    type: 'coldEs',
    paragraphs,
    ctaLabel: lead.source === 'newsletter' || lead.inbound ? 'Agendar llamada' : 'VER TU PÁGINA WEB',
    ctaUrl: trackedUrl(lead._id, CALENDAR_LINK, 'coldEs'),
    afterCtaHtml: workSamplesHtml(lead._id, 'coldEs', 'Algunos de nuestros trabajos'),
    signOff: `Quedo atento a tu respuesta,<br/><br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">enigma-labs.com</a>`
  });
}

// Follow-up sent either to newsletter-source leads who replied but haven't
// clicked the calendar link yet, or to any lead manually marked
// noActionTaken (opened/clicked the cold email but never actually booked a
// call). Uses the "cold" tracking type so a click here satisfies the same
// coldEmailClicked check the original email's button does.
function buildReminderEmailHtml(lead) {
  const businessFor = lead.businessName ? `<strong>${lead.businessName}</strong>` : 'your business';
  let paragraphs;
  if (lead.closedWebDevClient || lead.declinedWebsite) {
    paragraphs = [
      `Hey, just wanted to follow up — did you get a chance to look at the content and ads ideas I put together for ${businessFor}? Happy to hop on a call whenever works for you:`
    ];
  } else if (lead.source === 'newsletter') {
    paragraphs = [
      `Just a quick update — we've finished building your new website! Whenever you're ready to see it, feel free to schedule a call at your convenience:`
    ];
  } else if (lead.website) {
    paragraphs = [
      `Hey, just wanted to follow up — did you get a chance to check out the content and ads ideas I put together for ${businessFor}? Happy to hop on a call whenever works for you:`
    ];
  } else if (lead.inbound) {
    paragraphs = [
      `Hey, just wanted to let you know we've finished building your new website! You can schedule a call whenever you're ready to take a look:`
    ];
  } else {
    paragraphs = [
      `Hey, just a quick reminder — we noticed ${businessFor} doesn't have a website, so we went ahead and built you one from scratch!`,
      `It only takes about 5 minutes to review it together on a call. Grab whatever time works best for you:`
    ];
  }

  // Website reminders (the site is built) match the website cold email:
  // SEE YOUR WEBSITE button plus the work samples. Marketing reminders keep
  // Schedule call.
  const websiteReminder = !(lead.closedWebDevClient || lead.declinedWebsite) && (lead.source === 'newsletter' || !lead.website);
  return renderBrandedEmail({
    greetingName: lead.contactName,
    leadId: lead._id,
    type: 'cold',
    paragraphs,
    ctaLabel: websiteReminder ? 'SEE YOUR WEBSITE' : 'Schedule call',
    ctaUrl: trackedUrl(lead._id, CALENDAR_LINK, 'cold'),
    afterCtaHtml: websiteReminder ? workSamplesHtml(lead._id, 'cold') : '',
    signOff: `Looking forward to hearing from you,<br/><br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">enigma-labs.com</a>`
  });
}

// Second cold-email option, only offered when outdatedWebsite is flagged —
// tells them we built a brand new website from scratch to replace their
// outdated one, rather than the marketing/ads services pitch
// (buildMarketingAdsColdEmailHtml), which stays available alongside this one.
// Also sent for underConstructionWebsite leads, with a different opening.
function buildOutdatedWebsiteMockupEmailHtml(lead) {
  const business = lead.businessName ? `<strong>${lead.businessName}</strong>'s` : 'your';
  const opening = lead.underConstructionWebsite
    ? [
        `I came across ${business} business page and noticed your website is still under construction, so I went ahead and built you a brand new website from scratch. I'd love to show it to you — there's no obligation, and it only takes about 5-10 minutes.`
      ]
    : [
        `I came across ${business} business page and noticed your website could benefit from a modern refresh. A more updated design can help build trust with new customers, improve your visibility online, and convert more visitors into appointments.`,
        `To show you what's possible, I went ahead and built you a brand new website from scratch. I'd love to show it to you — there's no obligation, and it only takes about 5-10 minutes.`
      ];
  return renderBrandedEmail({
    greetingName: lead.contactName,
    leadId: lead._id,
    type: 'outdatedMockup',
    paragraphs: [
      ...opening,
      `Would you be available for a quick call sometime in the next day or two? Here's my calendar link for you to schedule it at your convenience:`
    ],
    ctaLabel: 'SEE YOUR WEBSITE',
    ctaUrl: trackedUrl(lead._id, CALENDAR_LINK, 'outdatedMockup'),
    afterCtaHtml: workSamplesHtml(lead._id, 'outdatedMockup'),
    signOff: `Looking forward to hearing from you,<br/><br/>Gen Barrios<br/><a href="${SITE_URL}" style="color:#111;">enigma-labs.com</a>`
  });
}

// Shared by the lead onboarding email and the client-only send below.
// Same order as the /onboard page: payment, agreement, then the form.
const ONBOARDING_EMAIL_PARAGRAPHS = [
  `We're excited to get started on your new website! The next steps are all on our onboarding page:`,
  `<strong>1. Make your payment</strong><br/><strong>2. Sign the web development agreement</strong><br/><strong>3. Fill out our quick onboarding form</strong> so we have everything we need — your branding, business details, and preferences.`
];

function buildOnboardingEmailHtml(lead) {
  return renderBrandedEmail({
    greetingName: lead.contactName,
    leadId: lead._id,
    type: 'onboarding',
    paragraphs: ONBOARDING_EMAIL_PARAGRAPHS,
    ctaLabel: 'Start onboarding',
    ctaUrl: trackedUrl(lead._id, `${SITE_URL}/onboard`, 'onboarding')
  });
}

// Nudge for a closed client who was sent onboarding but hasn't paid or
// filled out their details yet.
function buildOnboardingReminderEmailHtml(lead) {
  return renderBrandedEmail({
    greetingName: lead.contactName,
    leadId: lead._id,
    type: 'onboardingReminder',
    paragraphs: [
      `Just a friendly reminder to complete your onboarding — we still need your payment, your signed web development agreement, and a few details from you (branding, business info, preferences) before we can get started on your new website.`
    ],
    ctaLabel: 'Complete onboarding',
    ctaUrl: trackedUrl(lead._id, `${SITE_URL}/onboard`, 'onboardingReminder')
  });
}

async function sendLeadEmail(lead, { subject, buildHtml, statusField, statusAtField, htmlField, subjectField, resendIdField, countField, lang }) {
  if (!resend) {
    return { ok: false, message: 'RESEND_API_KEY not set — email delivery is not configured.' };
  }
  if (!lead.email) {
    return { ok: false, message: 'This lead has no email address on file.' };
  }
  if (lead.declined) {
    return { ok: false, message: 'This lead has been declined and can no longer be contacted.' };
  }

  if (lead.unsubscribed) {
    return { ok: false, message: 'This lead unsubscribed and can no longer be emailed.' };
  }

  const unsubUrl = unsubscribeUrl('l', lead._id);
  const html = buildHtml(lead) + unsubscribeFooterHtml(unsubUrl, lang);
  let resendId;
  try {
    const { data, error } = await resend.emails.send({
      from: LEAD_FROM_EMAIL,
      replyTo: LEAD_REPLY_TO,
      to: splitEmails(lead.email),
      subject,
      html,
      headers: unsubscribeHeaders(unsubUrl)
    });
    if (error) {
      console.error('Could not send lead email', error);
      return { ok: false, message: 'Failed to send the email.' };
    }
    resendId = data?.id;
  } catch (error) {
    console.error('Could not send lead email', error);
    return { ok: false, message: 'Failed to send the email.' };
  }

  if (countField) {
    // A lead already marked sent but with no count yet had one send before.
    lead[countField] = (lead[countField] || (lead[statusField] ? 1 : 0)) + 1;
  }
  lead[statusField] = true;
  lead[statusAtField] = new Date();
  // Snapshot exactly what was sent so it can be reviewed later — the lead's
  // own info (business name, etc.) may change after the fact.
  lead[htmlField] = html;
  lead[subjectField] = subject;
  lead[resendIdField] = resendId;
  await lead.save();
  return { ok: true, lead };
}

// Automatically pitches a new inbound web/ads-interested newsletter signup
// with the same cold email a manually-added lead would get, and marks it
// sent — so it doesn't need to be sent by hand from the Leads table. Skips
// leads that already have it (e.g. resubmitting the newsletter form twice).
async function autoSendColdEmailToLead(lead) {
  if (!lead || lead.coldEmailSent || lead.declined || lead.convertedToClient) return;
  await sendLeadEmail(lead, {
    subject: pitchesMarketing(lead)
      ? `A few content ideas for ${lead.businessName || 'your business'} 💡`
      : `We built a new website for ${lead.businessName || 'your business'} 🖥️`,
    buildHtml: buildColdEmailHtml,
    statusField: 'coldEmailSent',
    statusAtField: 'coldEmailSentAt',
    htmlField: 'coldEmailHtml',
    subjectField: 'coldEmailSubject',
    resendIdField: 'coldEmailResendId'
  });
}

function buildWebsiteReviewEmailHtml(client) {
  const websiteLinkHtml = client.website
    ? ` You can check it out here: <a href="${externalUrl(client.website)}" style="color:#111; font-weight:bold;">${client.website.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')}</a>.`
    : '';

  return renderBrandedEmail({
    // Website clients only have a single `name` field, which is usually the
    // business name, not a person — don't guess a "first name" out of it.
    greetingName: undefined,
    paragraphs: [
      `Your new website${client.name ? ` for <strong>${client.name}</strong>` : ''} is complete! 🎉${websiteLinkHtml}`,
      `Feel free to explore it at your own pace — or if you'd like to walk through it together, schedule a quick review call below.`
    ],
    ctaLabel: 'Schedule a review call',
    ctaUrl: CALENDAR_LINK
  });
}

// Two variants sharing the same pitch — only the opening line differs. For
// clients with an existing website (we didn't build it), compliment the
// website itself. For clients whose website we built, complimenting "your
// website" would be odd (we made it) — compliment the business instead.
function buildClientMarketingPitchEmailHtml(client) {
  const business = client.name ? `<strong>${client.name}</strong>` : 'your business';

  const openingLine = `Hope things are going well over at ${business}! I was taking a look at your social media and noticed there’s an opportunity to make your content more consistent and engaging, while showcasing your business to more potential customers.`;

  return renderBrandedEmail({
    // Website clients only have a single `name` field, which is usually the
    // business name, not a person — don't guess a "first name" out of it.
    greetingName: undefined,
    paragraphs: [
      openingLine,
      `We also offer content creation (photography, videography &amp; graphic design), social media management, and ads — happy to put together a plan to help bring in more customers if you're interested.`,
      `Let's schedule a quick call to go over some ideas:`
    ],
    ctaLabel: 'Schedule a call',
    ctaUrl: CALENDAR_LINK
  });
}

async function sendWebsiteReviewEmail(client) {
  if (!resend) {
    return { ok: false, message: 'RESEND_API_KEY not set — email delivery is not configured.' };
  }
  if (!client.email) {
    return { ok: false, message: 'This client has no email address on file.' };
  }
  if (client.hasExistingWebsite) {
    return { ok: false, message: 'This client already had their website before we worked with them — the "new website is ready" email only applies to sites we built. Use Send Marketing Email instead.' };
  }

  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: client.email,
      subject: 'Your new website is ready! 🎉',
      html: buildWebsiteReviewEmailHtml(client)
    });
    if (error) {
      console.error('Could not send website review email', error);
      return { ok: false, message: 'Failed to send the email.' };
    }
  } catch (error) {
    console.error('Could not send website review email', error);
    return { ok: false, message: 'Failed to send the email.' };
  }

  client.websiteReviewSentAt = new Date();
  await client.save();
  return { ok: true, client };
}

// Separate action from sendWebsiteReviewEmail on purpose — this pitches
// content/social/ads and only makes sense for a client whose website we
// didn't build ourselves (saying "I like your website" about a site we
// built for them would be a bit odd).
async function sendClientMarketingEmail(client) {
  if (!resend) {
    return { ok: false, message: 'RESEND_API_KEY not set — email delivery is not configured.' };
  }
  if (!client.email) {
    return { ok: false, message: 'This client has no email address on file.' };
  }

  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: client.email,
      subject: `A few content ideas for ${client.name || 'your business'} 💡`,
      html: buildClientMarketingPitchEmailHtml(client)
    });
    if (error) {
      console.error('Could not send client marketing email', error);
      return { ok: false, message: 'Failed to send the email.' };
    }
  } catch (error) {
    console.error('Could not send client marketing email', error);
    return { ok: false, message: 'Failed to send the email.' };
  }

  client.marketingEmailSentAt = new Date();
  await client.save();
  return { ok: true, client };
}

function buildPaymentReminderEmailHtml(client) {
  const business = client.name ? `<strong>${client.name}</strong>` : 'your account';

  return renderBrandedEmail({
    // Website clients only have a single `name` field, which is usually the
    // business name, not a person — don't guess a "first name" out of it.
    greetingName: undefined,
    paragraphs: [
      `Just a friendly reminder that payment is still outstanding for ${business}. Let us know if you have any questions, or reply to this email whenever you're ready to take care of it.`
    ]
  });
}

// Distinct from buildPaymentReminderEmailHtml on purpose — this is for the
// recurring $15/$40/mo hosting & support plan, not a one-off project
// payment, so the copy shouldn't imply something is overdue by default.
function buildSubscriptionReminderEmailHtml(client) {
  const business = client.name ? `<strong>${client.name}</strong>` : 'your account';

  return renderBrandedEmail({
    greetingName: undefined,
    paragraphs: [
      `This is a reminder that your monthly hosting & support subscription payment for ${business} is due. Reply to this email if you have any questions!`
    ]
  });
}

// Plain text typed by the admin, split into paragraphs the same way the
// prettykitty/enigmalabs newsletter composers do — one <p> per non-empty
// line.
function buildCustomClientEmailHtml(bodyText) {
  return renderBrandedEmail({
    greetingName: undefined,
    paragraphs: (bodyText || '')
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => line.trim())
  });
}

async function sendPaymentReminderEmail(client) {
  if (!resend) {
    return { ok: false, message: 'RESEND_API_KEY not set — email delivery is not configured.' };
  }
  if (!client.email) {
    return { ok: false, message: 'This client has no email address on file.' };
  }

  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: client.email,
      subject: `Payment reminder — ${client.name || 'your project'}`,
      html: buildPaymentReminderEmailHtml(client)
    });
    if (error) {
      console.error('Could not send payment reminder email', error);
      return { ok: false, message: 'Failed to send the email.' };
    }
  } catch (error) {
    console.error('Could not send payment reminder email', error);
    return { ok: false, message: 'Failed to send the email.' };
  }

  client.paymentReminderSentAt = new Date();
  await client.save();
  return { ok: true, client };
}

async function sendSubscriptionReminderEmail(client) {
  if (!resend) {
    return { ok: false, message: 'RESEND_API_KEY not set — email delivery is not configured.' };
  }
  if (!client.email) {
    return { ok: false, message: 'This client has no email address on file.' };
  }

  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: client.email,
      subject: `Monthly subscription payment reminder — ${client.name || 'your account'}`,
      html: buildSubscriptionReminderEmailHtml(client)
    });
    if (error) {
      console.error('Could not send subscription reminder email', error);
      return { ok: false, message: 'Failed to send the email.' };
    }
  } catch (error) {
    console.error('Could not send subscription reminder email', error);
    return { ok: false, message: 'Failed to send the email.' };
  }

  client.subscriptionReminderSentAt = new Date();
  await client.save();
  return { ok: true, client };
}

async function sendCustomClientEmail(client, { subject, bodyText }) {
  if (!resend) {
    return { ok: false, message: 'RESEND_API_KEY not set — email delivery is not configured.' };
  }
  if (!client.email) {
    return { ok: false, message: 'This client has no email address on file.' };
  }
  if (!subject || !bodyText) {
    return { ok: false, message: 'Subject and message body are required.' };
  }

  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: client.email,
      subject,
      html: buildCustomClientEmailHtml(bodyText)
    });
    if (error) {
      console.error('Could not send custom client email', error);
      return { ok: false, message: 'Failed to send the email.' };
    }
  } catch (error) {
    console.error('Could not send custom client email', error);
    return { ok: false, message: 'Failed to send the email.' };
  }

  client.lastCustomEmailSentAt = new Date();
  await client.save();
  return { ok: true, client };
}

async function sendAgreementEmails({ agreementId, clientName, clientEmail, effectiveDate, pdfBuffer }) {
  if (!resend) {
    console.warn('RESEND_API_KEY not set — skipping agreement email delivery.');
    return;
  }

  const attachments = [
    {
      filename: buildAgreementFilename({ clientName, effectiveDate }),
      content: pdfBuffer.toString('base64')
    }
  ];

  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: ADMIN_NOTIFICATION_EMAIL,
      subject: `New signed agreement: ${clientName}`,
      text: `${clientName} (${clientEmail}) just signed the web development agreement. The signed PDF is attached.`,
      attachments
    });
    if (error) console.error('Could not email agreement to admin', error);
  } catch (error) {
    console.error('Could not email agreement to admin', error);
  }

  try {
    const { error } = await resend.emails.send({
      from: AGREEMENT_FROM_EMAIL,
      to: clientEmail,
      subject: 'Your Web Development Agreement with Enigma Labs',
      text: `Hi ${clientName},\n\nThanks for signing the web development agreement. A copy is attached for your records.\n\n- Gen Barrios, Enigma Labs`,
      attachments
    });
    if (error) console.error('Could not email agreement to client', error);
  } catch (error) {
    console.error('Could not email agreement to client', error);
  }
}

app.use(cors());
// 15mb to comfortably fit a base64-encoded beat/loop preview file attached to
// a newsletter "Contact"/campaign send (see /api/newsletter/*).
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true }));

// On Vercel, api/index.js kicks off connectDatabase() at module load but
// doesn't wait for it — without this, requests that arrive before the
// connection settles just sit in Mongoose's operation buffer until its own
// timeout fires, which reads as a mysterious hang/FUNCTION_INVOCATION_TIMEOUT
// instead of a clear, fast error.
app.use((req, res, next) => {
  if (req.path.startsWith('/api/leads')) return next(); // scraper routes don't touch Mongo
  connectDatabase()
    .then(() => next())
    .catch((error) => {
      console.error('Request blocked — database unavailable', error.message);
      res.status(503).json({ ok: false, message: 'Database is unavailable right now. Please try again shortly.' });
    });
});

// Lead scraper (admin only). sms is defined below; this runs per request, after it's set.
app.use('/api/leads', (req, res, next) => sms.requireAdmin(req, res, next), require('./leads'));

// Admin login: compares against CRM_ADMIN_PASSWORD on the server so the
// password never ships in the client bundle.
const sms = require('./sms');
app.post('/api/admin/login', sms.requireAdmin, (req, res) => res.json({ ok: true }));
app.use('/api/sms', sms.router);

const upload = multer({ storage: multer.memoryStorage() });
const uploadOnboardingFiles = upload.fields([
  { name: 'files', maxCount: 10 },
  { name: 'logoFiles', maxCount: 5 }
]);

const toAttachments = (files) =>
  (files || []).map((file) => ({
    filename: `${Date.now()}-${file.originalname.replace(/\s+/g, '-')}`,
    originalName: file.originalname,
    mimeType: file.mimetype,
    size: file.size,
    data: file.buffer
  }));

const newsletterSubscriberSchema = new mongoose.Schema({
  email: String,
  // Set from the unsubscribe link; no newsletter email is sent to them after.
  unsubscribed: { type: Boolean, default: false },
  unsubscribedAt: Date,
  name: String,
  phone: String,
  businessName: String,
  socialUrl: String,
  googleBusinessUrl: String,
  city: String,
  beats: Boolean,
  mixing: Boolean,
  loopsTemplates: Boolean,
  // Plugin / template downloads and product waitlists (Ohmwood, etc.).
  pluginsTemplates: Boolean,
  // Which forms this person signed up through, e.g. 'ohmwood', 'stemcell',
  // 'vocal-sauce', 'texture-console' — one entry per form, never repeated.
  interests: { type: [String], default: undefined },
  visuals: Boolean,
  web: Boolean,
  ads: Boolean,
  freemockups: Boolean,
  // Free-audit signups ("I already have a site/vibe-coded project, review
  // it") — always categorized under web & ads (see the /api/newsletter/subscribe
  // handling), with projectUrl holding whatever link they want reviewed.
  freeaudit: Boolean,
  projectUrl: String,
  // Per-channel links collected on the /audit form — every field optional
  // since a lead may only have a website, only socials, or both. Feeds the
  // automated online-presence audit below.
  website: String,
  instagram: String,
  facebook: String,
  // Automated online-presence audit — runs in the background right after a
  // free-audit signup (see runOnlinePresenceAudit) so there's already
  // something to show on a call before any human review happens.
  auditStatus: { type: String, enum: ['pending', 'complete', 'failed'] },
  auditScore: { type: String, enum: ['Good', 'Needs Work', 'Poor'] },
  auditSummary: String,
  auditFindings: [String],
  auditChecks: mongoose.Schema.Types.Mixed,
  auditRequestedAt: Date,
  auditCompletedAt: Date,
  createdAt: { type: Date, default: Date.now }
});

const NewsletterSubscriber = mongoose.model('NewsletterSubscriber', newsletterSubscriberSchema, 'newsletter');

// Newsletter categories a subscriber/email can belong to. 'signup' is used
// for the automatic thank-you emails sent at sign-up time, not a real
// interest checkbox — it exists so those emails show up in analytics too.
const NEWSLETTER_CATEGORIES = ['beats', 'mixing', 'loopsTemplates', 'pluginsTemplates', 'web', 'ads'];

// A reusable "this exact email was sent to a whole segment" record, kept so
// it can be picked again later from the per-subscriber Contact panel
// ("resend a previous campaign") without retyping it.
const newsletterCampaignSchema = new mongoose.Schema({
  // "category" drives the template/presets and auto-attached terms PDF.
  // "recipientCategories" is who it actually goes to — usually just
  // [category], but can be broadened to send one message to subscribers
  // across several interests at once.
  category: { type: String, enum: NEWSLETTER_CATEGORIES, required: true },
  recipientCategories: { type: [{ type: String, enum: NEWSLETTER_CATEGORIES }], default: undefined },
  // Exact subscribers picked in the admin's recipient window. When set, this
  // (not recipientCategories) decides who the campaign goes to.
  recipientIds: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
  templateKey: String,
  subject: String,
  html: String,
  ctaLabel: String,
  ctaUrl: String,
  imageUrl: String,
  recipientCount: { type: Number, default: 0 },
  // When set, every recipient's send was handed to Resend with this as its
  // own scheduledAt — Resend holds and delivers each one at that time, so
  // "sent"/recipientCount above reflect successfully QUEUED, not delivered
  // (same as an immediate send only ever meaning "Resend accepted it").
  scheduledAt: Date,
  createdAt: { type: Date, default: Date.now }
});
const NewsletterCampaign = mongoose.model('NewsletterCampaign', newsletterCampaignSchema, 'newsletter_campaigns');

// One row per email actually sent to a subscriber — signup thank-yous,
// one-off "Contact" sends, and campaign blasts all land here so open/click
// analytics can be viewed per subscriber and aggregated per category.
const newsletterSendSchema = new mongoose.Schema({
  subscriberId: { type: mongoose.Schema.Types.ObjectId, ref: 'NewsletterSubscriber', required: true },
  campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'NewsletterCampaign' },
  category: { type: String, enum: [...NEWSLETTER_CATEGORIES, 'signup'], required: true },
  templateKey: String,
  subject: String,
  html: String,
  resendId: String,
  opened: { type: Boolean, default: false },
  openedAt: Date,
  clicked: { type: Boolean, default: false },
  clickedAt: Date,
  sentAt: { type: Date, default: Date.now }
});
const NewsletterSend = mongoose.model('NewsletterSend', newsletterSendSchema, 'newsletter_sends');

function newsletterTrackedUrl(sendId, url) {
  if (!url || !sendId) return url;
  return `${SITE_URL}/api/newsletter/sends/${sendId}/track/click?u=${encodeURIComponent(url)}`;
}

function newsletterTrackingPixelTag(sendId) {
  if (!sendId) return '';
  return `<img src="${SITE_URL}/api/newsletter/sends/${sendId}/track/open" width="1" height="1" alt="" style="display:none;" />`;
}

// Sends one already-built email to a subscriber and logs it as a
// NewsletterSend row — the single place every subscriber-facing send (signup
// thank-yous, one-off contacts, campaign blasts) goes through so analytics
// stay complete. The tracking pixel/link wrapping happens here: callers pass
// `html`/`ctaUrls` unwrapped and this stamps in the real send id afterward by
// re-rendering — simpler callers just embed `%%SEND_ID%%` placeholders,
// replaced once the row exists.
async function sendAndLogNewsletterEmail({ subscriber, campaignId, category, templateKey, subject, buildHtml, attachments, scheduledAt }) {
  if (!resend) {
    console.warn('RESEND_API_KEY not set — skipping newsletter send.');
    return { ok: false, message: 'Email delivery is not configured.' };
  }
  if (!subscriber || !subscriber.email) {
    return { ok: false, message: 'Subscriber has no email address.' };
  }
  if (subscriber.unsubscribed) {
    return { ok: false, message: 'This subscriber unsubscribed.' };
  }

  const send = await NewsletterSend.create({
    subscriberId: subscriber._id,
    campaignId: campaignId || undefined,
    category,
    templateKey,
    subject,
    html: ''
  });

  const unsubUrl = unsubscribeUrl('s', subscriber._id);
  const html = buildHtml(send._id.toString()) + unsubscribeFooterHtml(unsubUrl);

  try {
    const payload = {
      from: NEWSLETTER_FROM_EMAIL,
      replyTo: LEAD_REPLY_TO,
      to: subscriber.email,
      subject,
      html,
      headers: unsubscribeHeaders(unsubUrl),
      ...(attachments && attachments.length ? { attachments } : {}),
      // ISO string (or Resend's own natural-language format, e.g. "in 1
      // hour") — Resend holds the email and delivers it at this time
      // instead of immediately. Omitted entirely for a normal send-now.
      ...(scheduledAt ? { scheduledAt } : {})
    };
    let { data, error } = await resend.emails.send(payload);
    // Resend's per-second rate limit — wait a moment and retry once.
    if (error && (error.statusCode === 429 || error.name === 'rate_limit_exceeded')) {
      await new Promise((resolve) => setTimeout(resolve, 1100));
      ({ data, error } = await resend.emails.send(payload));
    }
    if (error) {
      console.error('Could not send newsletter email', error);
      await NewsletterSend.findByIdAndDelete(send._id);
      return { ok: false, message: 'Failed to send the email.' };
    }
    send.html = html;
    send.resendId = data?.id;
    await send.save();
    return { ok: true, send };
  } catch (error) {
    console.error('Could not send newsletter email', error);
    await NewsletterSend.findByIdAndDelete(send._id);
    return { ok: false, message: 'Failed to send the email.' };
  }
}

const onboardingClientSchema = new mongoose.Schema({
  clientName: String,
  businessName: String,
  email: String,
  phone: String,
  website: String,
  businessType: String,
  location: String,
  address: String,
  city: String,
  state: String,
  zipCode: String,
  country: String,
  businessHours: String,
  servicesArea: String,
  businessDescription: String,
  bio: String,
  servicesOffered: [String],
  audience: String,
  goals: String,
  offers: String,
  budget: String,
  timeline: String,
  colorScheme: String,
  domainName: String,
  domainStatus: String,
  domainDetails: String,
  pageNames: String,
  socialInstagram: String,
  socialTiktok: String,
  socialYoutube: String,
  socialFacebook: String,
  socialTwitter: String,
  socialOther: String,
  references: String,
  notes: String,
  googleBusinessCategory: String,
  googleBusinessKeywords: String,
  googleBusinessServices: String,
  googleBusinessPhotos: String,
  googleBusinessReviews: String,
  googleBusinessQuestions: String,
  googleBusinessVerification: String,
  createdAt: { type: Date, default: Date.now },
  attachments: [{
    filename: String,
    originalName: String,
    mimeType: String,
    size: Number,
    data: Buffer,
    uploadedAt: { type: Date, default: Date.now }
  }],
  logoAttachments: [{
    filename: String,
    originalName: String,
    mimeType: String,
    size: Number,
    data: Buffer,
    uploadedAt: { type: Date, default: Date.now }
  }]
});

const OnboardingClient = mongoose.model('OnboardingClient', onboardingClientSchema, 'onboard');

const webDevAgreementSchema = new mongoose.Schema({
  planType: { type: String, enum: ['one_time', 'monthly', 'custom'], required: true },
  amount: { type: Number, required: true },
  clientName: { type: String, required: true },
  clientAddress: { type: String, required: true },
  clientEmail: { type: String, required: true },
  clientPhone: { type: String, required: true },
  jurisdiction: { type: String, required: true },
  effectiveDate: { type: Date, default: Date.now },
  signature: Buffer,
  pdf: Buffer,
  createdAt: { type: Date, default: Date.now }
});

const WebDevAgreement = mongoose.model('WebDevAgreement', webDevAgreementSchema, 'webdev_agreements');

const websiteClientSchema = new mongoose.Schema({
  name: String,
  email: String,
  phone: String,
  address: String,
  socialMediaLinks: String,
  businessType: String,
  website: String,
  // Whether the client already had this website before we worked with them,
  // vs. a site we built for them ourselves. Defaults true (the conservative
  // assumption) so a client never gets a "congrats on your new site!" email
  // for a site we didn't actually build unless someone explicitly flips this
  // off. See scripts/mark-existing-websites.js for the one-time backfill of
  // records created before this field existed.
  hasExistingWebsite: { type: Boolean, default: true },
  logo: {
    data: Buffer,
    mimeType: String
  },
  websiteReviewSentAt: Date,
  marketingEmailSentAt: Date,
  paymentReminderSentAt: Date,
  subscriptionReminderSentAt: Date,
  lastCustomEmailSentAt: Date,
  // Ticked in the admin once the client has paid — hides "Send Onboarding
  // Email" for them.
  paid: { type: Boolean, default: false },
  paidAt: Date,
  onboardingEmailSentAt: Date,
  createdAt: { type: Date, default: Date.now }
});

const WebsiteClient = mongoose.model('WebsiteClient', websiteClientSchema, 'websiteClients');

// Admin-authored blog posts, merged client-side with the static posts in
// blogPosts.ts and the legacy Firestore "blogs" collection (see Blog.tsx /
// BlogEntry.tsx) — all three sources share the same capitalized field shape
// (Title/Author/Image/Body/datee/Category/Excerpt) so the frontend can
// concatenate them without a mapping step. No slug is stored; the frontend
// derives one from Title with slugify() the same way it already does for
// the other two sources.
const blogPostSchema = new mongoose.Schema({
  Title: { type: String, required: true },
  Author: { type: String, default: '_enigmalabs' },
  Category: String,
  Excerpt: String,
  Body: { type: String, required: true },
  datee: { type: String, required: true },
  coverImage: {
    data: Buffer,
    mimeType: String
  },
  createdAt: { type: Date, default: Date.now }
});

const BlogPost = mongoose.model('BlogPost', blogPostSchema, 'blogPosts');

const contactSubmissionSchema = new mongoose.Schema({
  name: String,
  email: { type: String, required: true },
  phone: String,
  socialUrl: String,
  message: String,
  beats: { type: Boolean, default: false },
  visuals: { type: Boolean, default: false },
  web: { type: Boolean, default: false },
  ads: { type: Boolean, default: false },
  repliedAt: Date,
  replySubject: String,
  createdAt: { type: Date, default: Date.now }
});

const ContactSubmission = mongoose.model('ContactSubmission', contactSubmissionSchema, 'contact_submissions');

// Product reviews from the plugin landing pages (Stemcell, Ohmwood). New
// reviews stay hidden until approved in the admin.
const REVIEW_PRODUCTS = ['stemcell', 'ohmwood'];
const reviewSchema = new mongoose.Schema({
  product: { type: String, required: true, index: true },
  name: { type: String, required: true },
  email: { type: String, required: true },
  rating: { type: Number, required: true, min: 1, max: 5 },
  text: { type: String, required: true },
  approved: { type: Boolean, default: false, index: true },
  submittedIp: String,
  createdAt: { type: Date, default: Date.now }
});
const Review = mongoose.model('Review', reviewSchema, 'reviews');

const leadSchema = new mongoose.Schema({
  // Set from the unsubscribe link (also marks the lead declined).
  unsubscribed: { type: Boolean, default: false },
  unsubscribedAt: Date,
  businessName: String,
  contactName: String,
  email: String,
  // Set when someone has already searched for this lead's email and
  // confirmed it doesn't exist — keeps the Find Email button from being
  // re-clicked for a search that was already done.
  emailNotFound: { type: Boolean, default: false },
  emailNotFoundAt: Date,
  phone: String,
  phoneNormalized: String,
  instagram: String,
  // Set when someone has already searched for this lead's Instagram and
  // confirmed it doesn't exist — keeps the Find IG button from being
  // re-clicked for a search that was already done.
  instagramNotFound: { type: Boolean, default: false },
  instagramNotFoundAt: Date,
  website: String,
  // When true (only meaningful if website is set), the lead's site needs a
  // refresh — unlocks a second cold-email option (the mockup-refresh pitch)
  // alongside the regular marketing/ads cold email.
  outdatedWebsite: { type: Boolean, default: false },
  // Site is just an "under construction" placeholder — gets the same website
  // cold email as outdatedWebsite (send-outdated-mockup), with an opening
  // line about the placeholder instead of "could use a refresh".
  underConstructionWebsite: { type: Boolean, default: false },
  city: String,
  industry: String,
  notes: String,
  googleBusinessUrl: String,
  // Any other profile link for the business (Yelp, Facebook, etc.).
  otherLink: String,
  // true when the lead came in through the public free-mockup signup form OR
  // the newsletter (web/ads interest); false for anything sourced from the
  // lead scraper or manual/file import. "source" is the more specific
  // breakdown, driving which direction filter and cold-email copy applies.
  inbound: { type: Boolean, default: false },
  // free_audit_form: the /audit page (see /api/newsletter/subscribe).
  source: { type: String, enum: ['outbound', 'mockup_form', 'newsletter', 'free_audit_form'], default: 'outbound' },
  coldEmailSent: { type: Boolean, default: false },
  coldEmailSentAt: Date,
  // Set the one time the cold email is resent — once present, resending is
  // blocked (both server-side here and by hiding the button client-side).
  coldEmailResentAt: Date,
  // Snapshot of exactly what was sent, plus per-email open/click tracking —
  // so "See Sent Email" can show the real thing later, not a re-render.
  coldEmailHtml: String,
  coldEmailSubject: String,
  // For coldEmailSent set via the manual override below (contacted outside
  // the email flow — text, in person, etc.) there's no coldEmailHtml/
  // Subject snapshot to infer the pitch type from, and guessing from the
  // lead's CURRENT website field breaks the moment they actually get a
  // site built (their own website flips from empty to set, silently
  // relabeling history). Lets the admin say directly which pitch applied.
  coldEmailVariant: { type: String, enum: ['mockup', 'marketing'] },
  coldEmailResendId: String,
  coldEmailOpened: { type: Boolean, default: false },
  coldEmailOpenedAt: Date,
  coldEmailClicked: { type: Boolean, default: false },
  coldEmailClickedAt: Date,
  // Spanish website cold email (independent of the English one above).
  spanishSpeaker: { type: Boolean, default: false },
  coldEmailEsSent: { type: Boolean, default: false },
  coldEmailEsSentAt: Date,
  coldEmailEsCount: Number,
  coldEmailEsHtml: String,
  coldEmailEsSubject: String,
  coldEmailEsResendId: String,
  coldEmailEsOpened: { type: Boolean, default: false },
  coldEmailEsOpenedAt: Date,
  coldEmailEsClicked: { type: Boolean, default: false },
  coldEmailEsClickedAt: Date,
  // Separate from coldEmail* — a lead with an outdated website can get both
  // the marketing/ads cold email (coldEmail* fields, unchanged) and this
  // mockup-refresh pitch, so each needs its own send-state.
  outdatedMockupSent: { type: Boolean, default: false },
  outdatedMockupSentAt: Date,
  outdatedMockupHtml: String,
  outdatedMockupSubject: String,
  outdatedMockupResendId: String,
  outdatedMockupOpened: { type: Boolean, default: false },
  outdatedMockupOpenedAt: Date,
  outdatedMockupClicked: { type: Boolean, default: false },
  outdatedMockupClickedAt: Date,
  // Newsletter-source leads only: sent once they've replied but haven't
  // clicked the calendar link yet — "the mockup's ready, schedule anytime."
  reminderEmailSent: { type: Boolean, default: false },
  reminderEmailSentAt: Date,
  reminderEmailHtml: String,
  reminderEmailSubject: String,
  reminderEmailResendId: String,
  // Manually marked once a web dev deal is actually closed (verbally, DM,
  // etc.) — the signal that it's time to click Send Onboarding, and what
  // gates that button from showing up before the deal is real.
  closedWebDevClient: { type: Boolean, default: false },
  closedWebDevClientAt: Date,
  onboardingSent: { type: Boolean, default: false },
  onboardingSentAt: Date,
  onboardingHtml: String,
  onboardingSubject: String,
  onboardingResendId: String,
  onboardingOpened: { type: Boolean, default: false },
  onboardingOpenedAt: Date,
  onboardingClicked: { type: Boolean, default: false },
  onboardingClickedAt: Date,
  // Nudges a closed client who was sent onboarding but hasn't paid/filled
  // out their details yet.
  onboardingReminderSent: { type: Boolean, default: false },
  onboardingReminderSentAt: Date,
  // How many reminders have gone out (shown on the admin's "See Sent
  // Reminder (N)" button). Leads reminded before this existed count as 1.
  onboardingReminderCount: { type: Number, default: 0 },
  onboardingReminderHtml: String,
  onboardingReminderSubject: String,
  onboardingReminderResendId: String,
  onboardingReminderOpened: { type: Boolean, default: false },
  onboardingReminderOpenedAt: Date,
  onboardingReminderClicked: { type: Boolean, default: false },
  onboardingReminderClickedAt: Date,
  // Overall "did they engage with any outreach email" flags, kept for the
  // leads table summary column.
  opened: { type: Boolean, default: false },
  openedAt: Date,
  clicked: { type: Boolean, default: false },
  clickedAt: Date,
  responded: { type: Boolean, default: false },
  respondedAt: Date,
  // Manually marked when the lead opened/clicked but never actually booked
  // a call — unlocks the "Send Reminder Email" follow-up in place of a
  // plain resend.
  noActionTaken: { type: Boolean, default: false },
  noActionTakenAt: Date,
  // Manual trackers — not sent via email, so there's nothing to automate;
  // the admin toggles these directly in the leads table.
  dmSent: { type: Boolean, default: false },
  dmSentAt: Date,
  // Web dev cold/follow-up texts sent from /admin/messages (see sms.js).
  coldTextSentAt: Date,
  followUpTextSentAt: Date,
  textLang: { type: String, enum: ['en', 'es'] },
  called: { type: Boolean, default: false },
  calledAt: Date,
  // Two-step decline: declinedWebsite = turned down the website service
  // (website pitches stop, marketing emails still allowed); declined =
  // turned down marketing too / fully inactive (nothing more is sent).
  declinedWebsite: { type: Boolean, default: false },
  declinedWebsiteAt: Date,
  declined: { type: Boolean, default: false },
  declinedAt: Date,
  // Set automatically when a matching onboarded/website client shows up
  // (same email or phone) — shown as "WEB CLIENT" in the leads table.
  // Stays fully active there (cold/marketing emails still send normally)
  // since it's also copied into the Website Clients table for ongoing
  // client-specific contact (payment reminders, etc), not a replacement.
  convertedToClient: { type: Boolean, default: false },
  convertedToClientAt: Date,
  // When this lead was first linked to a Website Client record (see
  // syncClientLeadsIntoWebsiteClients) — set once, so deleting that client
  // record doesn't make it reappear on the next sync.
  websiteClientSyncedAt: Date,
  // Only set for inbound (public form) leads — used to rate-limit spam floods
  // from the free-mockup form by source IP.
  submittedIp: String,
  createdAt: { type: Date, default: Date.now }
});

leadSchema.pre('save', function normalizePhoneBeforeSave(next) {
  this.phoneNormalized = (this.phone || '').replace(/\D/g, '') || undefined;
  next();
});

const Lead = mongoose.model('Lead', leadSchema, 'leads');

// Web Development / Ads bulk sends from Create Campaign go to leads, not
// newsletter subscribers, so they're logged here (one LeadCampaign per bulk
// send, one LeadCampaignSend per lead) to show up in Outreach Analytics.
const leadCampaignSchema = new mongoose.Schema({
  category: { type: String, enum: ['web', 'ads'], required: true },
  openedFilter: String,
  clickedFilter: String,
  // Rebuilt from lead snapshots for sends made before logging existed.
  backfilled: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});
const LeadCampaign = mongoose.model('LeadCampaign', leadCampaignSchema, 'lead_campaigns');

const leadCampaignSendSchema = new mongoose.Schema({
  campaignId: { type: mongoose.Schema.Types.ObjectId, ref: 'LeadCampaign', required: true, index: true },
  leadId: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead', required: true, index: true },
  kind: { type: String, enum: ['cold', 'reminder'], required: true },
  subject: String,
  html: String,
  opened: { type: Boolean, default: false },
  openedAt: Date,
  clicked: { type: Boolean, default: false },
  clickedAt: Date,
  sentAt: { type: Date, default: Date.now }
});
const LeadCampaignSend = mongoose.model('LeadCampaignSend', leadCampaignSendSchema, 'lead_campaign_sends');

const LEAD_OPENED_FILTER_LABELS = { all: 'Any', not_contacted: 'Not contacted', not_opened: "Hasn't opened", opened: 'Has opened' };

// Analytics label for a lead campaign, from which emails it actually sent.
function leadCampaignSubject(campaign, kinds) {
  const email = kinds.has('cold') && kinds.has('reminder') ? 'Cold email + reminder' : kinds.has('reminder') ? 'Reminder' : 'Cold email';
  const audience = LEAD_OPENED_FILTER_LABELS[campaign.openedFilter];
  return audience ? `${email} — ${audience}` : email;
}

// Cold and reminder emails both track as type "cold" — credit an open/click
// to the latest campaign send that lead got.
async function creditLeadCampaignSend(leadId, field) {
  const now = new Date();
  await LeadCampaignSend.findOneAndUpdate(
    { leadId, sentAt: { $lte: now }, [field]: { $ne: true } },
    { [field]: true, [`${field}At`]: now },
    { sort: { sentAt: -1 } }
  );
}

// One-time rebuild of Web Development bulk sends made after the cold
// email / reminder split shipped but before sends were logged: leads emailed
// within a few minutes of each other form one campaign. Reminders went to
// "Has opened"; cold emails (this window) went to "Not contacted".
const LEAD_CAMPAIGN_BACKFILL_SINCE = new Date('2026-11-23T11:57:28Z');
const LEAD_CAMPAIGN_GAP_MS = 15 * 60 * 1000;
// Each pass runs once, claimed by a marker doc that's never listed. Pass 1
// needed 3+ leads per group, which dropped the small "Has opened" reminder
// send; pass 2 rebuilds reminder sends of any size.
const LEAD_CAMPAIGN_BACKFILL_PASSES = [
  { marker: '__marker__', kinds: ['cold', 'reminder'], minSize: 3 },
  { marker: '__marker_v2__', kinds: ['reminder'], minSize: 1 }
];
const LEAD_CAMPAIGN_MARKERS = LEAD_CAMPAIGN_BACKFILL_PASSES.map((pass) => pass.marker);
const leadCampaignBackfillDone = new Set();

async function backfillLeadCampaigns() {
  for (const pass of LEAD_CAMPAIGN_BACKFILL_PASSES) {
    await runLeadCampaignBackfill(pass);
  }
}

async function runLeadCampaignBackfill({ marker, kinds, minSize }) {
  if (leadCampaignBackfillDone.has(marker)) return;
  const prior = await LeadCampaign.findOneAndUpdate(
    { openedFilter: marker },
    { $setOnInsert: { category: 'web', backfilled: true, createdAt: LEAD_CAMPAIGN_BACKFILL_SINCE } },
    { upsert: true }
  );
  leadCampaignBackfillDone.add(marker);
  if (prior) return;
  const firstLogged = await LeadCampaign.findOne({ backfilled: { $ne: true } }).sort({ createdAt: 1 }).lean();
  const until = firstLogged ? firstLogged.createdAt : new Date();
  const noWebsite = { $or: [{ website: '' }, { website: { $exists: false } }] };
  const leads = await Lead.find({
    ...noWebsite,
    $and: [{ $or: [
      { coldEmailSentAt: { $gte: LEAD_CAMPAIGN_BACKFILL_SINCE, $lt: until } },
      { reminderEmailSentAt: { $gte: LEAD_CAMPAIGN_BACKFILL_SINCE, $lt: until } }
    ] }]
  }).lean();

  // Skip sends an earlier pass (or live logging) already recorded.
  const logged = await LeadCampaignSend.find({ leadId: { $in: leads.map((l) => l._id) } }).select('leadId kind sentAt').lean();
  const loggedKeys = new Set(logged.map((r) => `${r.leadId}:${r.kind}:${new Date(r.sentAt).getTime()}`));

  const groups = [];
  for (const kind of kinds) {
    const at = kind === 'cold' ? 'coldEmailSentAt' : 'reminderEmailSentAt';
    const rows = leads
      .filter((l) => l[at] && l[at] >= LEAD_CAMPAIGN_BACKFILL_SINCE && l[at] < until)
      .filter((l) => !loggedKeys.has(`${l._id}:${kind}:${new Date(l[at]).getTime()}`))
      .sort((a, b) => a[at] - b[at]);
    let current = null;
    for (const lead of rows) {
      if (!current || lead[at] - current.last > LEAD_CAMPAIGN_GAP_MS) {
        current = { kind, last: lead[at], leads: [] };
        groups.push(current);
      }
      current.leads.push(lead);
      current.last = lead[at];
    }
  }

  // A bulk send reaches several leads; one or two are one-off sends.
  for (const group of groups.filter((g) => g.leads.length >= minSize)) {
    const at = group.kind === 'cold' ? 'coldEmailSentAt' : 'reminderEmailSentAt';
    const campaign = await LeadCampaign.create({
      category: 'web',
      openedFilter: group.kind === 'reminder' ? 'opened' : 'not_contacted',
      backfilled: true,
      createdAt: group.leads[0][at]
    });
    await LeadCampaignSend.insertMany(group.leads.map((lead) => {
      const sentAt = lead[at];
      const openedAt = lead.coldEmailOpenedAt && lead.coldEmailOpenedAt >= sentAt ? lead.coldEmailOpenedAt : null;
      const clickedAt = lead.coldEmailClickedAt && lead.coldEmailClickedAt >= sentAt ? lead.coldEmailClickedAt : null;
      return {
        campaignId: campaign._id,
        leadId: lead._id,
        kind: group.kind,
        subject: group.kind === 'cold' ? lead.coldEmailSubject : lead.reminderEmailSubject,
        html: group.kind === 'cold' ? lead.coldEmailHtml : lead.reminderEmailHtml,
        opened: Boolean(openedAt),
        openedAt,
        clicked: Boolean(clickedAt),
        clickedAt,
        sentAt
      };
    }));
  }
}

// The email field may hold multiple comma-separated addresses — match if any
// individual address (on either side) overlaps, not just an exact full-field match.
function splitEmails(value) {
  return (value || '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

// ── Free-mockup form spam detection ─────────────────────────────────────────
// The public form has no login/CAPTCHA, so it gets flooded with bot
// submissions. These checks are layered (any one hit marks the submission as
// spam) and every layer responds as if the request succeeded, so scripted
// abuse gets no signal to adapt to.

function getRequestIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.socket?.remoteAddress || '';
}

function isUrlLike(value) {
  return /^https?:\/\//i.test(value) || /\.[a-z]{2,}(\/|$)/i.test(value);
}

const SOCIAL_HOST_RE = /instagram\.com|instagr\.am|facebook\.com|fb\.com|fb\.me/i;
const GOOGLE_HOST_RE = /google\.com|g\.page|goo\.gl/i;

async function isLikelySpamSubmission(payload, req) {
  // Honeypot: a hidden field real users never see or fill; bots that
  // auto-fill every input on the page populate it.
  if (payload.honeypot) return true;

  // Timing trap: the form reports how long it was open before submit — a
  // human takes at least a few seconds to fill six fields.
  const formLoadedAt = Number(payload.formLoadedAt) || 0;
  if (!formLoadedAt || Date.now() - formLoadedAt < 3000) return true;

  // Both optional link fields stuffed with URLs unrelated to their stated
  // purpose (a garbage domain instead of an actual Instagram/Facebook or
  // Google Business link) is the exact pattern seen in real spam floods.
  const social = payload.socialUrl || payload.instagram || payload.facebook || '';
  const google = payload.googleBusinessUrl || '';
  const socialLooksBogus = social && isUrlLike(social) && !SOCIAL_HOST_RE.test(social);
  const googleLooksBogus = google && isUrlLike(google) && !GOOGLE_HOST_RE.test(google);
  if (socialLooksBogus && googleLooksBogus) return true;

  // Per-IP flood limit — more than 5 inbound mockup requests from the same
  // IP in 15 minutes isn't a real prospect.
  const ip = getRequestIp(req);
  if (ip) {
    const fifteenMinAgo = new Date(Date.now() - 15 * 60 * 1000);
    const recentCount = await Lead.countDocuments({
      inbound: true,
      submittedIp: ip,
      createdAt: { $gte: fifteenMinAgo }
    });
    if (recentCount >= 5) return true;
  }

  return false;
}

async function findDuplicateLead({ email, phone }) {
  const conditions = [];
  splitEmails(email).forEach((address) => {
    conditions.push({ email: new RegExp(`(^|,\\s*)${escapeRegex(address)}(\\s*,|$)`, 'i') });
  });
  const normalizedPhone = (phone || '').replace(/\D/g, '');
  if (normalizedPhone) conditions.push({ phoneNormalized: normalizedPhone });
  if (!conditions.length) return null;
  return Lead.findOne({ $or: conditions });
}

// ── Import merge (duplicates) ──────────────────────────────────────────────
// When an import row matches an existing subscriber/lead, the existing record
// keeps everything it already has; the row only adds what's new: blank text
// fields get filled, off flags get turned on (with their timestamp), notes
// are appended, and extra email addresses are added to a lead's list. Nothing
// an admin already entered is ever overwritten or cleared by an import.
function fillBlankFields(doc, row, fields) {
  let changed = false;
  fields.forEach((field) => {
    const value = row[field] === undefined || row[field] === null ? '' : String(row[field]).trim();
    if (value && !String(doc[field] || '').trim()) {
      doc[field] = value;
      changed = true;
    }
  });
  return changed;
}

// flags: { flagField: 'timestampField' | null }
function turnOnFlags(doc, row, flags) {
  let changed = false;
  Object.entries(flags).forEach(([field, atField]) => {
    if (row[field] && !doc[field]) {
      doc[field] = true;
      if (atField && !doc[atField]) doc[atField] = new Date();
      changed = true;
    }
  });
  return changed;
}

function appendNotes(doc, notes) {
  const incoming = String(notes || '').trim();
  const current = String(doc.notes || '').trim();
  if (!incoming || current.toLowerCase().includes(incoming.toLowerCase())) return false;
  doc.notes = current ? `${current}\n${incoming}` : incoming;
  return true;
}

function addEmails(doc, email) {
  const current = splitEmails(doc.email);
  const known = new Set(current.map((address) => address.toLowerCase()));
  const added = splitEmails(email).filter((address) => !known.has(address.toLowerCase()));
  if (!added.length) return false;
  doc.email = [...current, ...added].join(', ');
  return true;
}

const SUBSCRIBER_IMPORT_FIELDS = ['name', 'phone', 'businessName', 'socialUrl', 'googleBusinessUrl', 'city'];
const SUBSCRIBER_IMPORT_FLAGS = { beats: null, mixing: null, loopsTemplates: null, pluginsTemplates: null, visuals: null, web: null, ads: null };

const findSubscriberByEmail = (email) =>
  NewsletterSubscriber.findOne({ email: new RegExp(`^\\s*${escapeRegex(email)}\\s*$`, 'i') });

// Creates the subscriber, or merges the row into an existing one with the
// same email. Returns 'created' | 'updated' | 'unchanged'.
async function importSubscriberRow(row) {
  const email = String(row.email || '').trim();
  const existing = await findSubscriberByEmail(email);
  if (existing) {
    const changed = [
      fillBlankFields(existing, row, SUBSCRIBER_IMPORT_FIELDS),
      turnOnFlags(existing, row, SUBSCRIBER_IMPORT_FLAGS),
    ].some(Boolean);
    if (!changed) return 'unchanged';
    await existing.save();
    return 'updated';
  }
  await NewsletterSubscriber.create({
    email,
    ...Object.fromEntries(SUBSCRIBER_IMPORT_FIELDS.map((field) => [field, String(row[field] || '').trim()])),
    ...Object.fromEntries(Object.keys(SUBSCRIBER_IMPORT_FLAGS).map((flag) => [flag, Boolean(row[flag])])),
  });
  return 'created';
}

const LEAD_IMPORT_FIELDS = ['businessName', 'contactName', 'phone', 'instagram', 'website', 'city', 'industry', 'googleBusinessUrl', 'otherLink'];
const LEAD_IMPORT_FLAGS = {
  outdatedWebsite: null,
  underConstructionWebsite: null,
  coldEmailSent: 'coldEmailSentAt',
  dmSent: 'dmSentAt',
  called: 'calledAt',
  declined: 'declinedAt',
};

// Merges an import row into an existing (duplicate) lead. Returns true if
// anything new was saved.
async function mergeLeadImportRow(lead, row) {
  const hadInstagram = Boolean(String(lead.instagram || '').trim());
  const hadEmail = Boolean(String(lead.email || '').trim());
  const changes = [
    fillBlankFields(lead, row, LEAD_IMPORT_FIELDS),
    addEmails(lead, row.email),
    turnOnFlags(lead, row, LEAD_IMPORT_FLAGS),
    appendNotes(lead, row.notes),
  ];
  // A newly found Instagram/email clears the matching "not found" flag; a
  // "not found" flag from the row only applies if there still isn't one.
  if (!hadInstagram && String(lead.instagram || '').trim() && lead.instagramNotFound) {
    lead.instagramNotFound = false;
    lead.instagramNotFoundAt = undefined;
  }
  if (!hadEmail && String(lead.email || '').trim() && lead.emailNotFound) {
    lead.emailNotFound = false;
    lead.emailNotFoundAt = undefined;
  }
  if (!String(lead.instagram || '').trim()) changes.push(turnOnFlags(lead, row, { instagramNotFound: 'instagramNotFoundAt' }));
  if (!String(lead.email || '').trim()) changes.push(turnOnFlags(lead, row, { emailNotFound: 'emailNotFoundAt' }));
  // Same rule as the decline route: fully declined implies website declined.
  if (lead.declined && !lead.declinedWebsite) {
    lead.declinedWebsite = true;
    lead.declinedWebsiteAt = lead.declinedAt || new Date();
  }
  if (!changes.some(Boolean)) return false;
  await lead.save();
  return true;
}

async function upsertInboundLead({ businessName, contactName, email, phone, instagram, googleBusinessUrl, city, submittedIp, source }) {
  try {
    const existing = await findDuplicateLead({ email, phone });
    if (existing) {
      existing.inbound = true;
      if (source) existing.source = source;
      existing.businessName = businessName || existing.businessName;
      existing.contactName = contactName || existing.contactName;
      existing.instagram = instagram || existing.instagram;
      existing.googleBusinessUrl = googleBusinessUrl || existing.googleBusinessUrl;
      existing.city = city || existing.city;
      existing.email = existing.email || email;
      existing.phone = existing.phone || phone;
      existing.submittedIp = submittedIp || existing.submittedIp;
      await existing.save();
      return existing;
    }
    return await Lead.create({
      businessName: businessName || '',
      contactName: contactName || '',
      email: email || '',
      phone: phone || '',
      instagram: instagram || '',
      googleBusinessUrl: googleBusinessUrl || '',
      city: city || '',
      submittedIp: submittedIp || '',
      inbound: true,
      source: source || 'mockup_form'
    });
  } catch (error) {
    console.error('Could not upsert inbound lead', error);
    return null;
  }
}

// Web/ads interest signups become an inbound lead and immediately get the
// same cold-email pitch a manually-added lead would get, marked sent
// automatically — no manual "Cold Email" click needed. Used for both public
// newsletter signups and the admin's manual "+ Add Subscriber" form.
async function pitchServiceInterest(doc, category, submittedIp) {
  await sendServiceInterestEmails(doc, category);
  const lead = await upsertInboundLead({
    businessName: doc.businessName,
    contactName: doc.name,
    email: doc.email,
    phone: doc.phone,
    instagram: doc.socialUrl,
    googleBusinessUrl: doc.googleBusinessUrl,
    city: doc.city,
    submittedIp,
    source: 'newsletter'
  });
  await autoSendColdEmailToLead(lead);
}

async function convertLeadIfMatches({ email, phone }) {
  if (!email && !phone) return;
  try {
    const lead = await findDuplicateLead({ email, phone });
    if (!lead || lead.convertedToClient) return;
    lead.convertedToClient = true;
    lead.convertedToClientAt = new Date();
    await lead.save();
  } catch (error) {
    console.error('Could not mark lead as converted to client', error);
  }
}

async function ensureNewsletterSubscriber(email) {
  if (!email) return;
  try {
    const existing = await NewsletterSubscriber.findOne({ email });
    if (!existing) {
      await NewsletterSubscriber.create({ email, beats: false, visuals: false, web: true });
    }
  } catch (error) {
    console.error('Could not add signer to newsletter list', error);
  }
}

function buildSocialMediaLinks(fields) {
  const pairs = [
    ['Instagram', fields.socialInstagram],
    ['TikTok', fields.socialTiktok],
    ['YouTube', fields.socialYoutube],
    ['Facebook', fields.socialFacebook],
    ['X/Twitter', fields.socialTwitter],
    ['Other', fields.socialOther]
  ];
  return pairs
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}: ${value}`)
    .join(' | ');
}

async function upsertWebsiteClient({ name, email, address, socialMediaLinks, businessType, website, logo, phone }) {
  if (!email) return;
  try {
    const existing = await WebsiteClient.findOne({ email });
    if (existing) {
      if (name) existing.name = name;
      if (phone) existing.phone = phone;
      if (address) existing.address = address;
      if (socialMediaLinks) existing.socialMediaLinks = socialMediaLinks;
      if (businessType) existing.businessType = businessType;
      if (website) existing.website = website;
      if (logo) existing.logo = logo;
      await existing.save();
    } else {
      await WebsiteClient.create({
        name: name || '',
        email,
        phone: phone || '',
        address: address || '',
        socialMediaLinks: socialMediaLinks || '',
        businessType: businessType || '',
        website: website || '',
        logo: logo || undefined
      });
    }
    // This person is now a client — if they were also sitting in the leads
    // table, mark it as a WEB CLIENT there too (see convertLeadIfMatches;
    // it stays fully contactable from the leads table, this just links it
    // to the copy here for ongoing client-specific contact).
    await convertLeadIfMatches({ email, phone });
  } catch (error) {
    console.error('Could not save website client record', error);
  }
}

async function syncWebsiteClientFromOnboarding(source) {
  const logoAttachment = (source.logoAttachments || [])[0];
  await upsertWebsiteClient({
    name: source.clientName,
    email: source.email,
    address: source.address,
    socialMediaLinks: buildSocialMediaLinks(source),
    businessType: source.businessType,
    website: source.website,
    phone: source.phone,
    logo: logoAttachment ? { data: logoAttachment.data, mimeType: logoAttachment.mimeType } : null
  });
}

app.get('/api/onboarding/health', (_req, res) => {
  res.json({ ok: true, message: 'Onboarding API is running.' });
});

// Signup form identifier ('ohmwood', 'vocal-sauce', ...): lowercase letters,
// digits and dashes only, at most 40 characters. Anything else is dropped.
function normalizeInterest(value) {
  const slug = String(value || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return slug || '';
}

app.post('/api/newsletter/subscribe', async (req, res) => {
  try {
    const payload = {
      email: req.body.email || '',
      name: req.body.name || '',
      phone: req.body.phone || '',
      businessName: req.body.businessName || '',
      socialUrl: req.body.socialUrl || '',
      googleBusinessUrl: req.body.googleBusinessUrl || '',
      city: req.body.city || '',
      beats: Boolean(req.body.beats),
      mixing: Boolean(req.body.mixing),
      loopsTemplates: Boolean(req.body.loopsTemplates),
      pluginsTemplates: Boolean(req.body.pluginsTemplates),
      visuals: Boolean(req.body.visuals),
      web: Boolean(req.body.web),
      ads: Boolean(req.body.ads),
      freemockups: Boolean(req.body.freemockups),
      freeaudit: Boolean(req.body.freeaudit),
      projectUrl: req.body.projectUrl || '',
      website: req.body.website || '',
      instagram: req.body.instagram || '',
      facebook: req.body.facebook || '',
      message: req.body.message || '',
      // Honeypot + timing trap, sent by every newsletter/mockup form on the
      // site (see isLikelySpamSubmission below) — carried through here so
      // the check below actually sees them instead of always reading
      // undefined. Most forms reuse "website" as the trap field name, but
      // /audit has a real website field now, so it sends the trap under its
      // own "honeypot" key instead — prefer that whenever it's explicitly
      // present so a real website URL never gets mistaken for a filled trap.
      honeypot: (req.body.honeypot !== undefined ? req.body.honeypot : req.body.website) || '',
      formLoadedAt: req.body.formLoadedAt
    };
    // Which form they came from ('ohmwood', 'stemcell', ...) — a short slug.
    const interest = normalizeInterest(req.body.interest);

    const hasNewsletterInterest = payload.beats || payload.mixing || payload.loopsTemplates || payload.pluginsTemplates || payload.visuals || payload.web || payload.ads;

    // Spam responds identically to a real success so scripted abuse gets no
    // feedback to adapt to — it just silently never becomes a subscriber or
    // a lead. Applies to every submission type (mockup request, music/web/ads
    // newsletter interest) since bots hit all of them.
    if (await isLikelySpamSubmission(payload, req)) {
      return res.status(201).json({ ok: true, message: 'Subscription received.' });
    }
    // Site Analytics: count the real (non-spam) submission by form.
    recordFormSubmit(
      payload.freeaudit ? 'audit' : payload.freemockups ? 'mockup' : ['plugin', 'template'].includes(req.body.formSource) ? req.body.formSource : 'newsletter',
      req
    );

    // The free-mockup form is a lead-gen flow, not a newsletter signup —
    // keep mockup-only submissions out of the newsletter table entirely and
    // route them straight into the leads CRM instead.
    if (payload.freemockups && !hasNewsletterInterest) {
      const existingLead = await findDuplicateLead({ email: payload.email, phone: payload.phone });
      const isNewMockupRequest = !existingLead || !existingLead.inbound;

      await upsertInboundLead({
        businessName: payload.businessName,
        contactName: payload.name,
        email: payload.email,
        phone: payload.phone,
        instagram: payload.socialUrl,
        googleBusinessUrl: payload.googleBusinessUrl,
        city: payload.city,
        submittedIp: getRequestIp(req),
        source: 'mockup_form'
      });

      if (isNewMockupRequest) {
        await sendMockupSignupEmail(payload);
        await sendMockupThankYouEmail(payload);
      }

      return res.status(201).json({ ok: true, message: 'Mockup request received.' });
    }

    // The free-audit form is a newsletter signup, unlike the mockup form —
    // it always lands in the newsletter table under web, branding (visuals)
    // & ads (so it's part of those campaign segments going forward), plus an
    // inbound lead so it shows up in the CRM ready for a follow-up call.
    if (payload.freeaudit) {
      const existingAuditSubscriber = await NewsletterSubscriber.findOne({ email: payload.email });
      const isNewAuditRequest = !existingAuditSubscriber || !existingAuditSubscriber.freeaudit;

      let auditSubscriber;
      if (existingAuditSubscriber) {
        existingAuditSubscriber.name = payload.name || existingAuditSubscriber.name;
        existingAuditSubscriber.phone = payload.phone || existingAuditSubscriber.phone;
        existingAuditSubscriber.businessName = payload.businessName || existingAuditSubscriber.businessName;
        existingAuditSubscriber.socialUrl = payload.socialUrl || existingAuditSubscriber.socialUrl;
        existingAuditSubscriber.projectUrl = payload.projectUrl || existingAuditSubscriber.projectUrl;
        existingAuditSubscriber.website = payload.website || existingAuditSubscriber.website;
        existingAuditSubscriber.instagram = payload.instagram || existingAuditSubscriber.instagram;
        existingAuditSubscriber.facebook = payload.facebook || existingAuditSubscriber.facebook;
        existingAuditSubscriber.googleBusinessUrl = payload.googleBusinessUrl || existingAuditSubscriber.googleBusinessUrl;
        existingAuditSubscriber.web = true;
        existingAuditSubscriber.visuals = true;
        existingAuditSubscriber.ads = true;
        existingAuditSubscriber.freeaudit = true;
        existingAuditSubscriber.auditStatus = 'pending';
        existingAuditSubscriber.auditRequestedAt = new Date();
        await existingAuditSubscriber.save();
        auditSubscriber = existingAuditSubscriber;
      } else {
        auditSubscriber = await NewsletterSubscriber.create({
          email: payload.email,
          name: payload.name,
          phone: payload.phone,
          businessName: payload.businessName,
          socialUrl: payload.socialUrl,
          projectUrl: payload.projectUrl,
          website: payload.website,
          instagram: payload.instagram,
          facebook: payload.facebook,
          googleBusinessUrl: payload.googleBusinessUrl,
          web: true,
          visuals: true,
          ads: true,
          freeaudit: true,
          auditStatus: 'pending',
          auditRequestedAt: new Date()
        });
      }

      // Fire-and-forget — the signup response shouldn't wait on fetching
      // three or four external sites. The admin panel polls/reloads to see
      // the result land as "complete" a few seconds later.
      runOnlinePresenceAudit(auditSubscriber._id).catch((error) => {
        console.error('Could not run online presence audit', error);
      });

      if (isNewAuditRequest) {
        await sendFreeAuditSignupEmail({ ...auditSubscriber.toObject(), message: payload.message });
        await sendFreeAuditThankYouEmail(auditSubscriber);
        await upsertInboundLead({
          businessName: auditSubscriber.businessName,
          contactName: auditSubscriber.name,
          email: auditSubscriber.email,
          phone: auditSubscriber.phone,
          instagram: auditSubscriber.instagram || auditSubscriber.socialUrl,
          googleBusinessUrl: auditSubscriber.googleBusinessUrl,
          submittedIp: getRequestIp(req),
          source: 'free_audit_form'
        });
      }

      return res.status(201).json({ ok: true, subscriber: auditSubscriber, message: 'Audit request received.' });
    }

    const existing = await NewsletterSubscriber.findOne({ email: payload.email });
    if (existing) {
      const isNewWebInterest = payload.web && !existing.web;
      const isNewAdsInterest = payload.ads && !existing.ads;
      const isNewMusicInterest =
        (payload.beats && !existing.beats) ||
        (payload.mixing && !existing.mixing) ||
        (payload.loopsTemplates && !existing.loopsTemplates) ||
        (payload.pluginsTemplates && !existing.pluginsTemplates);
      // A returning subscriber signing up on a plugin site they haven't used
      // before still gets that plugin's welcome.
      const isNewPluginInterest = Boolean(PLUGIN_EMAILS[interest]) && !(existing.interests || []).includes(interest);

      existing.name = payload.name || existing.name;
      existing.phone = payload.phone || existing.phone;
      existing.businessName = payload.businessName || existing.businessName;
      existing.socialUrl = payload.socialUrl || existing.socialUrl;
      existing.googleBusinessUrl = payload.googleBusinessUrl || existing.googleBusinessUrl;
      existing.city = payload.city || existing.city;
      existing.beats = existing.beats || payload.beats;
      existing.mixing = existing.mixing || payload.mixing;
      existing.loopsTemplates = existing.loopsTemplates || payload.loopsTemplates;
      existing.pluginsTemplates = existing.pluginsTemplates || payload.pluginsTemplates;
      if (interest && !(existing.interests || []).includes(interest)) {
        existing.interests = [...(existing.interests || []), interest];
      }
      existing.visuals = existing.visuals || payload.visuals;
      existing.web = existing.web || payload.web;
      existing.ads = existing.ads || payload.ads;
      await existing.save();

      if (isNewWebInterest) await pitchServiceInterest(existing, 'web', getRequestIp(req));
      if (isNewAdsInterest) await pitchServiceInterest(existing, 'ads', getRequestIp(req));
      if (isNewMusicInterest || isNewPluginInterest) await sendMusicInterestThankYouEmail(existing, interest);

      return res.status(200).json({ ok: true, subscriber: existing, message: 'Subscription updated.' });
    }

    const subscriber = await NewsletterSubscriber.create({ ...payload, interests: interest ? [interest] : undefined });
    if (subscriber.web) await pitchServiceInterest(subscriber, 'web', getRequestIp(req));
    if (subscriber.ads) await pitchServiceInterest(subscriber, 'ads', getRequestIp(req));
    if (subscriber.beats || subscriber.mixing || subscriber.loopsTemplates || subscriber.pluginsTemplates) await sendMusicInterestThankYouEmail(subscriber, interest);

    res.status(201).json({ ok: true, subscriber });
  } catch (error) {
    console.error('Newsletter subscription failed', error);
    res.status(500).json({ ok: false, message: 'Could not save newsletter subscription.' });
  }
});

// Public "Contact Us" form (About page) — emails the admin directly with the
// submitter's info and saves it so it shows up in the admin panel. Newsletter
// signup is handled separately by the frontend calling /api/newsletter/subscribe.
app.post('/api/contact/submit', async (req, res) => {
  try {
    const payload = {
      email: req.body.email || '',
      name: req.body.name || '',
      phone: req.body.phone || '',
      socialUrl: req.body.socialUrl || '',
      message: req.body.message || '',
      beats: Boolean(req.body.beats),
      visuals: Boolean(req.body.visuals),
      web: Boolean(req.body.web),
      ads: Boolean(req.body.ads),
      honeypot: (req.body.honeypot !== undefined ? req.body.honeypot : req.body.website) || '',
      formLoadedAt: req.body.formLoadedAt
    };

    if (!payload.email) {
      return res.status(400).json({ ok: false, message: 'Email is required.' });
    }

    if (await isLikelySpamSubmission(payload, req)) {
      return res.status(201).json({ ok: true, message: 'Message received.' });
    }
    recordFormSubmit('contact', req);

    const { honeypot, formLoadedAt, ...submissionFields } = payload;
    await ContactSubmission.create(submissionFields);
    await sendContactFormEmail(payload);

    res.status(201).json({ ok: true, message: 'Message received.' });
  } catch (error) {
    console.error('Contact form submission failed', error);
    res.status(500).json({ ok: false, message: 'Could not send your message.' });
  }
});

// ---- Product reviews ----
// Public: submit a review (held for approval) and list approved ones.
app.post('/api/reviews', async (req, res) => {
  try {
    const product = String(req.body.product || '').toLowerCase();
    const name = String(req.body.name || '').trim().slice(0, 80);
    const email = String(req.body.email || '').trim().slice(0, 200);
    const text = String(req.body.text || '').trim().slice(0, 2000);
    const rating = Math.round(Number(req.body.rating));
    if (!REVIEW_PRODUCTS.includes(product)) return res.status(400).json({ ok: false, message: 'Unknown product.' });
    if (!name || !text) return res.status(400).json({ ok: false, message: 'Please add your name and a review.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ ok: false, message: 'Please enter a valid email.' });
    if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ ok: false, message: 'Please pick a rating.' });

    const spamPayload = {
      honeypot: (req.body.honeypot !== undefined ? req.body.honeypot : req.body.website) || '',
      formLoadedAt: req.body.formLoadedAt
    };
    if (await isLikelySpamSubmission(spamPayload, req)) {
      return res.status(201).json({ ok: true });
    }
    const ip = getRequestIp(req);
    if (ip) {
      const recent = await Review.countDocuments({ submittedIp: ip, createdAt: { $gte: new Date(Date.now() - 15 * 60 * 1000) } });
      if (recent >= 3) return res.status(201).json({ ok: true });
    }

    await Review.create({ product, name, email, rating, text, submittedIp: ip || '' });
    recordFormSubmit(`review_${product}`, req);
    sendAdminNotification(
      `New ${product} review (${rating}/5) from ${name}`,
      `New ${product} review waiting for approval in the admin:\n\nName: ${name}\nEmail: ${email}\nRating: ${rating}/5\n\n${text}`
    ).catch((error) => console.error('Review notification failed', error));
    res.status(201).json({ ok: true });
  } catch (error) {
    console.error('Review submission failed', error);
    res.status(500).json({ ok: false, message: 'Could not send your review.' });
  }
});

app.get('/api/reviews', async (req, res) => {
  try {
    const product = String(req.query.product || '').toLowerCase();
    if (!REVIEW_PRODUCTS.includes(product)) return res.status(400).json({ ok: false, message: 'Unknown product.' });
    const reviews = await Review.find({ product, approved: true })
      .sort({ createdAt: -1 })
      .limit(100)
      .select('name rating text createdAt -_id')
      .lean();
    const average = reviews.length ? reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length : null;
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ ok: true, reviews, count: reviews.length, average });
  } catch (error) {
    console.error('Could not fetch reviews', error);
    res.status(500).json({ ok: false, message: 'Could not fetch reviews.' });
  }
});

// Admin: list every review, approve/hide, delete.
app.get('/api/admin/reviews', sms.requireAdmin, async (_req, res) => {
  try {
    const reviews = await Review.find().sort({ createdAt: -1 }).select('-submittedIp').lean();
    res.json({ ok: true, reviews });
  } catch (error) {
    console.error('Could not fetch reviews', error);
    res.status(500).json({ ok: false, message: 'Could not fetch reviews.' });
  }
});

app.patch('/api/admin/reviews/:id', sms.requireAdmin, async (req, res) => {
  try {
    const review = await Review.findByIdAndUpdate(req.params.id, { approved: Boolean(req.body.approved) }, { new: true }).select('-submittedIp');
    if (!review) return res.status(404).json({ ok: false, message: 'Review not found.' });
    res.json({ ok: true, review });
  } catch (error) {
    console.error('Could not update review', error);
    res.status(500).json({ ok: false, message: 'Could not update review.' });
  }
});

app.delete('/api/admin/reviews/:id', sms.requireAdmin, async (req, res) => {
  try {
    const result = await Review.findByIdAndDelete(req.params.id);
    if (!result) return res.status(404).json({ ok: false, message: 'Review not found.' });
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not delete review', error);
    res.status(500).json({ ok: false, message: 'Could not delete review.' });
  }
});

app.get('/api/contact/submissions', sms.requireAdmin, async (_req, res) => {
  try {
    const submissions = await ContactSubmission.find().sort({ createdAt: -1 });
    res.json({ ok: true, submissions });
  } catch (error) {
    console.error('Could not fetch contact submissions', error);
    res.status(500).json({ ok: false, message: 'Could not fetch contact submissions.' });
  }
});

// Unsubscribe link (GET shows a confirm button, so link scanners that
// prefetch URLs don't unsubscribe anyone) and RFC 8058 one-click POST from
// the mail client's own Unsubscribe button.
function unsubscribePage(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body style="font-family: Arial, Helvetica, sans-serif; background:#0b0b0b; color:#eee; display:flex; min-height:100vh; align-items:center; justify-content:center; margin:0;">
<div style="max-width:420px; padding:32px; text-align:center;"><img src="${SITE_URL}/logo.png" alt="Enigma Labs" width="140" style="margin-bottom:24px;" /><h1 style="font-size:22px; color:#68FF00;">${title}</h1>${body}</div></body></html>`;
}
function validUnsubscribe(query) {
  const kind = query.k === 'l' ? 'l' : query.k === 's' ? 's' : '';
  const id = String(query.id || '');
  const token = String(query.t || '');
  if (!kind || !UNSUBSCRIBE_SECRET || !/^[a-f0-9]{24}$/i.test(id) || token.length !== 32) return null;
  const expected = unsubscribeToken(kind, id);
  const ok = require('crypto').timingSafeEqual(Buffer.from(expected), Buffer.from(token.padEnd(32).slice(0, 32)));
  return ok ? { kind, id } : null;
}
app.get('/api/unsubscribe', (req, res) => {
  const target = validUnsubscribe(req.query);
  if (!target) return res.status(400).send(unsubscribePage('Link not valid', '<p>This unsubscribe link is broken or expired. Reply to any of our emails and we\'ll take you off the list.</p>'));
  const qs = `k=${target.kind}&id=${target.id}&t=${encodeURIComponent(req.query.t)}`;
  res.send(unsubscribePage('Unsubscribe?', `<p>You'll stop getting emails from Enigma Labs.</p>
<form method="POST" action="/api/unsubscribe?${qs}"><button type="submit" style="background:#68FF00; color:#000; border:0; border-radius:8px; padding:12px 28px; font-weight:bold; font-size:16px; cursor:pointer;">Unsubscribe</button></form>`));
});
app.post('/api/unsubscribe', async (req, res) => {
  const target = validUnsubscribe(req.query);
  if (!target) return res.status(400).send(unsubscribePage('Link not valid', '<p>This unsubscribe link is broken or expired.</p>'));
  try {
    const update = { unsubscribed: true, unsubscribedAt: new Date() };
    if (target.kind === 's') await NewsletterSubscriber.findByIdAndUpdate(target.id, update);
    else await Lead.findByIdAndUpdate(target.id, { ...update, declined: true });
    res.send(unsubscribePage("You're unsubscribed", "<p>You won't get any more emails from us.</p>"));
  } catch (error) {
    console.error('Could not unsubscribe', error);
    res.status(500).send(unsubscribePage('Something went wrong', '<p>Please try again in a minute.</p>'));
  }
});

app.delete('/api/contact/submissions/:id', sms.requireAdmin, async (req, res) => {
  try {
    const result = await ContactSubmission.findByIdAndDelete(req.params.id);
    if (!result) return res.status(404).json({ ok: false, message: 'Submission not found.' });
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not delete contact submission', error);
    res.status(500).json({ ok: false, message: 'Could not delete submission.' });
  }
});

const escapeEmailText = (value) =>
  String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Reply to a Contact Us submission from the admin popup: a written message or
// one of the cold-email templates (filled in client-side, then editable).
// "Hi <first name>," and the Enigma Labs sign-off are added here.
// includeCalendar adds the Schedule call button; includeWorkSamples adds the
// "Some of our work" strip the website cold email has.
app.post('/api/contact/submissions/:id/reply', sms.requireAdmin, async (req, res) => {
  try {
    if (!resend) {
      return res.status(500).json({ ok: false, message: 'RESEND_API_KEY not set — email delivery is not configured.' });
    }
    const subject = String(req.body.subject || '').trim();
    const bodyText = String(req.body.bodyText || '').trim();
    if (!subject || !bodyText) {
      return res.status(400).json({ ok: false, message: 'Subject and message are required.' });
    }
    const submission = await ContactSubmission.findById(req.params.id);
    if (!submission) return res.status(404).json({ ok: false, message: 'Submission not found.' });
    if (!submission.email) return res.status(400).json({ ok: false, message: 'This submission has no email address.' });

    const withCalendar = Boolean(req.body.includeCalendar && CALENDAR_LINK);
    const html = renderBrandedEmail({
      greetingName: submission.name,
      paragraphs: bodyText.split('\n').map((line) => line.trim()).filter(Boolean).map(escapeEmailText),
      ctaLabel: withCalendar ? 'Schedule call' : undefined,
      ctaUrl: withCalendar ? CALENDAR_LINK : undefined,
      afterCtaHtml: req.body.includeWorkSamples ? workSamplesHtml(undefined) : ''
    });
    const { error } = await resend.emails.send({ from: AGREEMENT_FROM_EMAIL, to: submission.email, subject, html });
    if (error) {
      console.error('Could not send contact reply', error);
      return res.status(502).json({ ok: false, message: 'Failed to send the email.' });
    }
    submission.repliedAt = new Date();
    submission.replySubject = subject;
    await submission.save();
    res.json({ ok: true, submission });
  } catch (error) {
    console.error('Could not send contact reply', error);
    res.status(500).json({ ok: false, message: 'Could not send the reply.' });
  }
});

app.get('/api/newsletter/subscribers', sms.requireAdmin, async (_req, res) => {
  try {
    const subscribers = await NewsletterSubscriber.find().sort({ createdAt: -1 });
    res.json({ ok: true, subscribers });
  } catch (error) {
    console.error('Could not fetch newsletter subscribers', error);
    res.status(500).json({ ok: false, message: 'Could not fetch newsletter subscribers.' });
  }
});

// Admin-only manual management of the newsletter list — separate from
// /api/newsletter/subscribe (the public form), so it doesn't trigger any of
// that endpoint's mockup-lead or notification side effects.
app.post('/api/newsletter/subscribers', sms.requireAdmin, async (req, res) => {
  try {
    const email = (req.body.email || '').trim();
    if (!email) {
      return res.status(400).json({ ok: false, message: 'Email is required.' });
    }

    const existing = await NewsletterSubscriber.findOne({ email });
    if (existing) {
      return res.status(200).json({ ok: true, subscriber: existing, duplicate: true, message: 'A subscriber with this email already exists.' });
    }

    const subscriber = await NewsletterSubscriber.create({
      email,
      name: req.body.name || '',
      phone: req.body.phone || '',
      businessName: req.body.businessName || '',
      socialUrl: req.body.socialUrl || '',
      googleBusinessUrl: req.body.googleBusinessUrl || '',
      city: req.body.city || '',
      beats: Boolean(req.body.beats),
      mixing: Boolean(req.body.mixing),
      loopsTemplates: Boolean(req.body.loopsTemplates),
      pluginsTemplates: Boolean(req.body.pluginsTemplates),
      visuals: Boolean(req.body.visuals),
      web: Boolean(req.body.web),
      ads: Boolean(req.body.ads)
    });

    if (subscriber.web) await pitchServiceInterest(subscriber, 'web', getRequestIp(req));
    if (subscriber.ads) await pitchServiceInterest(subscriber, 'ads', getRequestIp(req));

    res.status(201).json({ ok: true, subscriber });
  } catch (error) {
    console.error('Could not add newsletter subscriber', error);
    res.status(500).json({ ok: false, message: 'Could not add newsletter subscriber.' });
  }
});

// Bulk import from the admin's CSV/XLSX upload — dedupes against existing
// subscribers by email, same as the single-add endpoint above.
app.post('/api/newsletter/subscribers/import', sms.requireAdmin, async (req, res) => {
  try {
    const rows = Array.isArray(req.body.subscribers) ? req.body.subscribers : [];
    if (rows.length === 0) {
      return res.status(400).json({ ok: false, message: 'A non-empty subscribers array is required.' });
    }

    // Sequential so a repeated email within the same file merges into the
    // row created a moment earlier instead of creating a second subscriber.
    const counts = { created: 0, updated: 0, unchanged: 0, missingEmail: 0 };
    for (const row of rows) {
      if (!String(row.email || '').trim()) {
        counts.missingEmail += 1;
        continue;
      }
      counts[await importSubscriberRow(row)] += 1;
    }

    res.status(201).json({
      ok: true,
      insertedCount: counts.created,
      updatedCount: counts.updated,
      skippedCount: counts.unchanged + counts.missingEmail,
    });
  } catch (error) {
    console.error('Newsletter subscriber import failed', error);
    res.status(500).json({ ok: false, message: 'Could not import newsletter subscribers.' });
  }
});

app.post('/api/newsletter/subscribers/import-bulk', sms.requireAdmin, async (req, res) => {
  try {
    const rows = Array.isArray(req.body.subscribers) ? req.body.subscribers : [];
    if (!rows.length) {
      return res.status(400).json({ ok: false, message: 'No subscribers to import.' });
    }

    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const row of rows) {
      if (!String(row.email || '').trim()) {
        skipped += 1;
        continue;
      }
      // Duplicates merge any new data into the existing subscriber.
      const result = await importSubscriberRow(row);
      if (result === 'created') created += 1;
      else if (result === 'updated') updated += 1;
      else skipped += 1;
    }

    res.status(201).json({ ok: true, created, updated, skipped });
  } catch (error) {
    console.error('Could not bulk import newsletter subscribers', error);
    res.status(500).json({ ok: false, message: 'Could not import subscribers.' });
  }
});

app.put('/api/newsletter/subscribers/:id', sms.requireAdmin, async (req, res) => {
  try {
    const subscriber = await NewsletterSubscriber.findById(req.params.id);
    if (!subscriber) {
      return res.status(404).json({ ok: false, message: 'Subscriber not found.' });
    }

    const fields = ['email', 'name', 'phone', 'businessName', 'socialUrl', 'googleBusinessUrl', 'city'];
    fields.forEach((field) => {
      if (req.body[field] !== undefined) subscriber[field] = req.body[field];
    });
    const boolFields = ['beats', 'mixing', 'loopsTemplates', 'pluginsTemplates', 'visuals', 'web', 'ads'];
    boolFields.forEach((field) => {
      if (req.body[field] !== undefined) subscriber[field] = Boolean(req.body[field]);
    });

    await subscriber.save();
    res.json({ ok: true, subscriber });
  } catch (error) {
    console.error('Could not update newsletter subscriber', error);
    res.status(500).json({ ok: false, message: 'Could not update newsletter subscriber.' });
  }
});

app.delete('/api/newsletter/subscribers/:id', sms.requireAdmin, async (req, res) => {
  try {
    const deleted = await NewsletterSubscriber.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, message: 'Subscriber not found.' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not delete newsletter subscriber', error);
    res.status(500).json({ ok: false, message: 'Could not delete newsletter subscriber.' });
  }
});

// Manual retry from the admin Audits table — for a signup whose audit
// failed (site was down, request timed out, etc.) or just to refresh it.
app.post('/api/newsletter/subscribers/:id/run-audit', sms.requireAdmin, async (req, res) => {
  try {
    const subscriber = await NewsletterSubscriber.findById(req.params.id);
    if (!subscriber) {
      return res.status(404).json({ ok: false, message: 'Subscriber not found.' });
    }
    subscriber.auditStatus = 'pending';
    subscriber.auditRequestedAt = new Date();
    await subscriber.save();

    await runOnlinePresenceAudit(subscriber._id);

    const updated = await NewsletterSubscriber.findById(req.params.id);
    res.json({ ok: true, subscriber: updated });
  } catch (error) {
    console.error('Could not run online presence audit', error);
    res.status(500).json({ ok: false, message: 'Could not run the audit.' });
  }
});

// ── Newsletter email tracking ──

app.get('/api/newsletter/sends/:id/track/open', async (req, res) => {
  try {
    const send = await NewsletterSend.findById(req.params.id).select('sentAt').lean();
    if (send && isLikelyHumanOpen(req, send.sentAt)) {
      await NewsletterSend.findByIdAndUpdate(req.params.id, { opened: true, openedAt: new Date() });
    }
  } catch (error) {
    console.error('Could not record newsletter email open', error);
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.send(TRACKING_PIXEL);
});

app.get('/api/newsletter/sends/:id/track/click', async (req, res) => {
  const target = typeof req.query.u === 'string' ? req.query.u : '';
  try {
    await NewsletterSend.findByIdAndUpdate(req.params.id, { clicked: true, clickedAt: new Date() });
  } catch (error) {
    console.error('Could not record newsletter link click', error);
  }
  res.redirect(302, target || SITE_URL);
});

// ── Newsletter analytics ──

// All emails ever sent to one subscriber (signup thank-yous, one-off
// contacts, campaign blasts) — powers the per-subscriber "Analytics" panel.
app.get('/api/newsletter/subscribers/:id/sends', sms.requireAdmin, async (req, res) => {
  try {
    const sends = await NewsletterSend.find({ subscriberId: req.params.id }).sort({ sentAt: -1 });
    res.json({ ok: true, sends });
  } catch (error) {
    console.error('Could not load subscriber send history', error);
    res.status(500).json({ ok: false, message: 'Could not load send history.' });
  }
});

// One stored send's full HTML (read-only preview) — tracking pixel stripped
// so viewing it here doesn't falsely mark it as opened, same as the leads
// "See Sent Email" preview.
app.get('/api/newsletter/sends/:id', sms.requireAdmin, async (req, res) => {
  try {
    const send = await NewsletterSend.findById(req.params.id);
    if (!send) return res.status(404).json({ ok: false, message: 'Send not found.' });
    const previewHtml = untrackedPreviewHtml(send.html);
    res.json({ ok: true, send: { ...send.toObject(), html: previewHtml } });
  } catch (error) {
    console.error('Could not load newsletter send', error);
    res.status(500).json({ ok: false, message: 'Could not load send.' });
  }
});

// Aggregate open/click stats + full send list for one newsletter category —
// powers the "analytics for a certain type of newsletter" view.
app.get('/api/newsletter/analytics', sms.requireAdmin, async (req, res) => {
  try {
    const category = req.query.category;
    const filter = category && category !== 'all' ? { category } : {};
    const sends = await NewsletterSend.find(filter).sort({ sentAt: -1 }).populate('subscriberId', 'email name');

    const totalSent = sends.length;
    const totalOpened = sends.filter((s) => s.opened).length;
    const totalClicked = sends.filter((s) => s.clicked).length;

    res.json({
      ok: true,
      stats: {
        totalSent,
        totalOpened,
        totalClicked,
        openRate: totalSent ? totalOpened / totalSent : 0,
        clickRate: totalSent ? totalClicked / totalSent : 0
      },
      sends
    });
  } catch (error) {
    console.error('Could not load newsletter analytics', error);
    res.status(500).json({ ok: false, message: 'Could not load analytics.' });
  }
});

// Outreach analytics for the admin screen — splits every logged send into
// "personal" (one-off Contact-panel sends and signup thank-yous, not part of
// a blast) vs "campaigns" (a NewsletterCampaign blast), plus a per-campaign
// breakdown, so the Newsletter Subscribers table has real send performance
// underneath it instead of just per-category totals.
function summarizeSends(sends) {
  const sent = sends.length;
  const opened = sends.filter((s) => s.opened).length;
  const clicked = sends.filter((s) => s.clicked).length;
  return { sent, opened, clicked, openRate: sent ? opened / sent : 0, clickRate: sent ? clicked / sent : 0 };
}

// Automatic signup emails. Most are logged under the subscriber's interest
// category (loopsTemplates, beats, pluginsTemplates, web...), not 'signup',
// so they're recognized by template; counting only category 'signup' left
// the Signup Thank-Yous card near 0 and inflated Personal.
const SIGNUP_TEMPLATE_KEYS = new Set([
  'general-signup', 'loops-gift', 'wav-pack-gift', 'beats-intro', 'mixing-gift', 'signup-thank-you', 'free-audit-thank-you',
  ...Object.values(PLUGIN_EMAILS).map((p) => p.templateKey)
]);
const isSignupSend = (send) => !send.campaignId && (send.category === 'signup' || SIGNUP_TEMPLATE_KEYS.has(send.templateKey));

app.get('/api/newsletter/outreach-analytics', sms.requireAdmin, async (_req, res) => {
  try {
    const sends = await NewsletterSend.find().sort({ sentAt: -1 });

    const signupSends = sends.filter(isSignupSend);
    const campaignSends = sends.filter((s) => s.campaignId);
    const personalSends = sends.filter((s) => !s.campaignId && !isSignupSend(s));

    const campaignIds = [...new Set(campaignSends.map((s) => String(s.campaignId)))];
    const campaignDocs = campaignIds.length
      ? await NewsletterCampaign.find({ _id: { $in: campaignIds } })
      : [];
    const campaignById = new Map(campaignDocs.map((c) => [String(c._id), c]));

    const sendsByCampaign = new Map();
    campaignSends.forEach((send) => {
      const key = String(send.campaignId);
      if (!sendsByCampaign.has(key)) sendsByCampaign.set(key, []);
      sendsByCampaign.get(key).push(send);
    });

    await backfillLeadCampaigns().catch((backfillError) => console.error('Could not backfill lead campaigns', backfillError));
    const [leadCampaignDocs, leadSends] = await Promise.all([
      LeadCampaign.find({ openedFilter: { $nin: LEAD_CAMPAIGN_MARKERS } }).lean(),
      LeadCampaignSend.find().select('campaignId kind opened clicked').lean()
    ]);
    const leadSendsByCampaign = new Map();
    leadSends.forEach((send) => {
      const key = String(send.campaignId);
      if (!leadSendsByCampaign.has(key)) leadSendsByCampaign.set(key, []);
      leadSendsByCampaign.get(key).push(send);
    });
    const leadCampaignRows = leadCampaignDocs
      .filter((c) => leadSendsByCampaign.has(String(c._id)))
      .map((c) => {
        const rows = leadSendsByCampaign.get(String(c._id));
        return {
          id: String(c._id),
          category: c.category,
          subject: leadCampaignSubject(c, new Set(rows.map((r) => r.kind))),
          sentAt: c.createdAt,
          recipientCount: 0,
          ...summarizeSends(rows)
        };
      });

    const campaigns = [...sendsByCampaign.entries()]
      .map(([id, campaignSendRows]) => {
        const campaign = campaignById.get(id);
        return {
          id,
          category: campaign?.category || campaignSendRows[0]?.category,
          subject: campaign?.subject || campaignSendRows[0]?.subject,
          sentAt: campaign?.createdAt || campaignSendRows[0]?.sentAt,
          // Subscribers it was meant to reach — more than `sent` means the
          // send stopped partway (the admin offers "Finish sending").
          recipientCount: campaign?.recipientCount || 0,
          ...summarizeSends(campaignSendRows)
        };
      })
      .concat(leadCampaignRows)
      .sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));

    res.json({
      ok: true,
      personal: summarizeSends(personalSends),
      signup: summarizeSends(signupSends),
      campaignsSummary: { totalCampaigns: campaigns.length, ...summarizeSends([...campaignSends, ...leadSends]) },
      campaigns
    });
  } catch (error) {
    console.error('Could not load outreach analytics', error);
    res.status(500).json({ ok: false, message: 'Could not load outreach analytics.' });
  }
});

// One page of Personal or Signup Thank-You sends (newest first) for the
// admin's Newsletters table when one of those cards is clicked. Same split
// as isSignupSend above, written as Mongo filters.
function outreachSendFilter(type) {
  const signupMatch = [{ category: 'signup' }, { templateKey: { $in: [...SIGNUP_TEMPLATE_KEYS] } }];
  if (type === 'signup') return { campaignId: null, $or: signupMatch };
  if (type === 'personal') return { campaignId: null, category: { $ne: 'signup' }, templateKey: { $nin: [...SIGNUP_TEMPLATE_KEYS] } };
  return null;
}

app.get('/api/newsletter/outreach-sends', sms.requireAdmin, async (req, res) => {
  try {
    const filter = outreachSendFilter(req.query.type);
    if (!filter) return res.status(400).json({ ok: false, message: 'type must be personal or signup.' });
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const [total, sends] = await Promise.all([
      NewsletterSend.countDocuments(filter),
      NewsletterSend.find(filter)
        .sort({ sentAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .select('-html')
        .populate('subscriberId', 'email name')
        .lean()
    ]);
    res.json({ ok: true, total, page, limit, sends });
  } catch (error) {
    console.error('Could not load outreach sends', error);
    res.status(500).json({ ok: false, message: 'Could not load emails.' });
  }
});

// ── Newsletter campaigns ──

app.get('/api/newsletter/campaigns', sms.requireAdmin, async (req, res) => {
  try {
    const category = req.query.category;
    const filter = category && category !== 'all' ? { category } : {};
    const campaigns = await NewsletterCampaign.find(filter).sort({ createdAt: -1 });
    res.json({ ok: true, campaigns });
  } catch (error) {
    console.error('Could not load newsletter campaigns', error);
    res.status(500).json({ ok: false, message: 'Could not load campaigns.' });
  }
});

// Beats and loops campaigns/contacts always get the matching terms-of-usage
// PDF attached, same rule as the automatic signup emails.
function autoAttachmentsForCategory(category) {
  const attachments = [];
  if (category === 'beats') {
    const attachment = loadTermsAttachment(BEATS_TERMS_FILENAME);
    if (attachment) attachments.push(attachment);
  }
  if (category === 'loopsTemplates') {
    const attachment = loadTermsAttachment(LOOPS_TERMS_FILENAME);
    if (attachment) attachments.push(attachment);
  }
  return attachments;
}

// Campaigns send in time-boxed batches: each request sends to as many
// remaining recipients as fit in CAMPAIGN_BATCH_MS (comfortably inside the
// serverless function's time limit), and the admin keeps calling
// /campaigns/:id/continue until `remaining` is 0. Recipients who already have
// a send logged for this campaign are skipped, so a batch that gets cut off —
// or a campaign that failed partway — resumes without double-sending.
const CAMPAIGN_BATCH_MS = 7000;

function campaignRecipients(campaign) {
  if (campaign.recipientIds && campaign.recipientIds.length) {
    return NewsletterSubscriber.find({ _id: { $in: campaign.recipientIds }, email: { $ne: '' }, unsubscribed: { $ne: true } });
  }
  const categories = campaign.recipientCategories && campaign.recipientCategories.length ? campaign.recipientCategories : [campaign.category];
  return NewsletterSubscriber.find({ $or: categories.map((c) => ({ [c]: true })), email: { $ne: '' }, unsubscribed: { $ne: true } });
}

async function sendCampaignBatch(campaign, uploadedAttachments) {
  const deadline = Date.now() + CAMPAIGN_BATCH_MS;
  const { category, subject, ctaLabel, ctaUrl, imageUrl } = campaign;
  const bodyText = campaign.html; // the reusable plain-text body (see NewsletterCampaign.html)
  const scheduledAt = campaign.scheduledAt && new Date(campaign.scheduledAt) > new Date() ? new Date(campaign.scheduledAt).toISOString() : undefined;

  const [recipients, alreadySentIds] = await Promise.all([
    campaignRecipients(campaign),
    NewsletterSend.distinct('subscriberId', { campaignId: campaign._id })
  ]);
  const done = new Set(alreadySentIds.map(String));
  const pending = recipients.filter((r) => !done.has(String(r._id)));

  const instagramUrl = category === 'web' || category === 'ads' ? ENIGMA_INSTAGRAM_URL : GENWAV_INSTAGRAM_URL;
  const instagramLabel = category === 'web' || category === 'ads' ? '@_enigmalabs' : '@gen.wav';
  const attachments = [...autoAttachmentsForCategory(category), ...(Array.isArray(uploadedAttachments) ? uploadedAttachments : [])];

  let sent = 0;
  let failed = 0;
  let attempted = 0;
  for (const subscriber of pending) {
    if (Date.now() >= deadline) break;
    attempted += 1;
    const result = await sendAndLogNewsletterEmail({
      subscriber,
      campaignId: campaign._id,
      category,
      templateKey: campaign.templateKey,
      subject,
      buildHtml: (sendId) => renderNewsletterEmail({ subscriber, subject, bodyText, ctaLabel, ctaUrl, imageUrl, sendId, instagramUrl, instagramLabel }),
      attachments,
      scheduledAt
    });
    if (result.ok) sent += 1;
    else failed += 1;
  }

  const total = recipients.length;
  const sentSoFar = done.size + sent;
  if (campaign.recipientCount !== total) {
    campaign.recipientCount = total;
    await campaign.save();
  }
  return { sent, failed, sentSoFar, total, remaining: pending.length - attempted };
}

// Same shape as a newsletter campaign's details. Each lead's email is
// personalized, so the preview shows one real sent copy per email kind.
async function leadCampaignDetails(campaign) {
  const sends = await LeadCampaignSend.find({ campaignId: campaign._id }).lean();
  const leads = await Lead.find({ _id: { $in: sends.map((s) => s.leadId) } }).select('email contactName businessName').lean();
  const byId = new Map(leads.map((l) => [String(l._id), l]));
  const kinds = new Set(sends.map((s) => s.kind));
  const previews = ['cold', 'reminder']
    .map((kind) => sends.find((s) => s.kind === kind && s.html))
    .filter(Boolean)
    .map((s) => {
      const lead = byId.get(String(s.leadId));
      const label = `${s.kind === 'cold' ? 'Cold email' : 'Reminder'}: "${s.subject || ''}" — example sent to ${lead?.businessName || lead?.email || 'a lead'}`;
      return { label, html: untrackedPreviewHtml(s.html) };
    });
  return {
    ok: true,
    campaign: { id: campaign._id, subject: leadCampaignSubject(campaign, kinds), category: campaign.category, createdAt: campaign.createdAt, previews },
    sent: sends
      .map((s) => {
        const lead = byId.get(String(s.leadId)) || {};
        return {
          subscriberId: s._id,
          email: lead.email || '(deleted lead)',
          name: lead.contactName || '',
          businessName: lead.businessName || '',
          kind: s.kind,
          sentAt: s.sentAt,
          opened: Boolean(s.opened),
          openedAt: s.openedAt || null,
          clicked: Boolean(s.clicked),
          clickedAt: s.clickedAt || null
        };
      })
      .sort((a, b) => Number(b.clicked) - Number(a.clicked) || Number(b.opened) - Number(a.opened) || String(a.email).localeCompare(String(b.email))),
    notSent: []
  };
}

// Per-recipient detail for Outreach Analytics: who it was sent to, who
// opened and clicked (and when), and anyone it hasn't reached yet.
app.get('/api/newsletter/campaigns/:id/recipients', sms.requireAdmin, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ ok: false, message: 'Campaign not found.' });
    const campaign = await NewsletterCampaign.findById(req.params.id);
    if (!campaign) {
      const leadCampaign = await LeadCampaign.findById(req.params.id).lean();
      if (!leadCampaign) return res.status(404).json({ ok: false, message: 'Campaign not found.' });
      return res.json(await leadCampaignDetails(leadCampaign));
    }
    const [sends, recipients] = await Promise.all([
      NewsletterSend.find({ campaignId: campaign._id }).select('subscriberId sentAt opened openedAt clicked clickedAt').lean(),
      campaignRecipients(campaign).select('email name businessName').lean()
    ]);
    const sentIds = sends.map((s) => s.subscriberId);
    const people = await NewsletterSubscriber.find({ _id: { $in: sentIds } }).select('email name businessName').lean();
    const byId = new Map(people.map((p) => [String(p._id), p]));
    const sentSet = new Set(sentIds.map(String));
    // The email as recipients got it, rendered with the same template but no
    // sendId (so no open pixel or click tracking) and "(name)" left as the
    // per-recipient placeholder.
    const isEnigma = campaign.category === 'web' || campaign.category === 'ads';
    const previewHtml = renderNewsletterEmail({
      subscriber: { name: '(name)' },
      subject: campaign.subject,
      bodyText: campaign.html,
      ctaLabel: campaign.ctaLabel,
      ctaUrl: campaign.ctaUrl,
      imageUrl: campaign.imageUrl,
      sendId: null,
      instagramUrl: isEnigma ? ENIGMA_INSTAGRAM_URL : GENWAV_INSTAGRAM_URL,
      instagramLabel: isEnigma ? '@_enigmalabs' : '@gen.wav'
    });
    res.json({
      ok: true,
      campaign: { id: campaign._id, subject: campaign.subject, category: campaign.category, createdAt: campaign.createdAt, scheduledAt: campaign.scheduledAt,
        previews: [{ label: 'Email — "(name)" becomes each recipient\'s first name', html: previewHtml }],
        // Auto-attached PDFs only — one-off uploads aren't stored on the campaign.
        attachmentNames: autoAttachmentsForCategory(campaign.category).map((a) => a.filename) },
      sent: sends
        .map((s) => {
          const p = byId.get(String(s.subscriberId)) || {};
          return {
            subscriberId: s.subscriberId,
            email: p.email || '(deleted subscriber)',
            name: p.name || '',
            businessName: p.businessName || '',
            sentAt: s.sentAt,
            opened: Boolean(s.opened),
            openedAt: s.openedAt || null,
            clicked: Boolean(s.clicked),
            clickedAt: s.clickedAt || null
          };
        })
        .sort((a, b) => Number(b.clicked) - Number(a.clicked) || Number(b.opened) - Number(a.opened) || String(a.email).localeCompare(String(b.email))),
      notSent: recipients
        .filter((r) => !sentSet.has(String(r._id)))
        .map((r) => ({ subscriberId: r._id, email: r.email, name: r.name || '', businessName: r.businessName || '' }))
    });
  } catch (error) {
    console.error('Could not load campaign recipients', error);
    res.status(500).json({ ok: false, message: 'Could not load campaign details.' });
  }
});

// Sends the next batch of an existing campaign. Uploaded attachments aren't
// stored on the campaign, so the admin sends them again with each call.
app.post('/api/newsletter/campaigns/:id/continue', sms.requireAdmin, async (req, res) => {
  try {
    const campaign = await NewsletterCampaign.findById(req.params.id);
    if (!campaign) return res.status(404).json({ ok: false, message: 'Campaign not found.' });
    const batch = await sendCampaignBatch(campaign, req.body.attachments);
    res.json({ ok: true, campaign, ...batch });
  } catch (error) {
    console.error('Could not continue newsletter campaign', error);
    res.status(500).json({ ok: false, message: 'Could not continue sending the campaign.' });
  }
});

// Sends a template (or a previously-sent campaign, verbatim) to every
// subscriber currently marked interested in `category`, and logs the whole
// blast as a reusable NewsletterCampaign so it can be resent later.
app.post('/api/newsletter/campaigns', sms.requireAdmin, async (req, res) => {
  try {
    const { category, templateKey, subject, bodyText, ctaLabel, ctaUrl, imageUrl, attachments: uploadedAttachments } = req.body;
    if (!NEWSLETTER_CATEGORIES.includes(category)) {
      return res.status(400).json({ ok: false, message: 'Unknown newsletter category.' });
    }
    if (!subject || !bodyText) {
      return res.status(400).json({ ok: false, message: 'Subject and message body are required.' });
    }

    // Optional — an ISO datetime string from the admin's schedule picker.
    // Resend holds each recipient's email and delivers it at this time
    // instead of right away. Left out (or blank) sends immediately, same
    // as before.
    let scheduledAt;
    if (req.body.scheduledAt) {
      const parsed = new Date(req.body.scheduledAt);
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ ok: false, message: 'Invalid scheduled time.' });
      }
      if (parsed.getTime() <= Date.now()) {
        return res.status(400).json({ ok: false, message: 'Scheduled time must be in the future.' });
      }
      scheduledAt = parsed.toISOString();
    }

    const recipientCategories = Array.isArray(req.body.recipientCategories) && req.body.recipientCategories.length
      ? req.body.recipientCategories
      : [category];
    if (recipientCategories.some((c) => !NEWSLETTER_CATEGORIES.includes(c))) {
      return res.status(400).json({ ok: false, message: 'Unknown recipient interest.' });
    }

    // Exact picks from the admin's recipient window, when provided.
    const recipientIds = Array.isArray(req.body.recipientIds)
      ? [...new Set(req.body.recipientIds.map(String))].filter((id) => mongoose.Types.ObjectId.isValid(id))
      : null;
    const recipients = await (recipientIds
      ? NewsletterSubscriber.find({ _id: { $in: recipientIds }, email: { $ne: '' }, unsubscribed: { $ne: true } })
      : NewsletterSubscriber.find({ $or: recipientCategories.map((c) => ({ [c]: true })), email: { $ne: '' }, unsubscribed: { $ne: true } }));
    if (!recipients.length) {
      return res.status(400).json({
        ok: false,
        message: recipientIds
          ? 'None of the selected subscribers have an email address.'
          : `No subscribers are currently interested in ${recipientCategories.join(', ')}.`
      });
    }

    const campaign = await NewsletterCampaign.create({
      category,
      recipientCategories,
      templateKey: templateKey || 'custom-message',
      subject,
      html: bodyText, // stores the reusable plain-text body, not final rendered HTML — each send re-renders with its own tracking
      ctaLabel: ctaLabel || '',
      ctaUrl: ctaUrl || '',
      imageUrl: imageUrl || '',
      recipientCount: recipients.length,
      ...(recipientIds ? { recipientIds: recipients.map((r) => r._id) } : {}),
      scheduledAt
    });

    const batch = await sendCampaignBatch(campaign, uploadedAttachments);
    res.status(201).json({ ok: true, campaign, ...batch });
  } catch (error) {
    console.error('Could not send newsletter campaign', error);
    res.status(500).json({ ok: false, message: 'Could not send campaign.' });
  }
});

// One-off send to a single subscriber from the "Contact" panel — either a
// fresh template or an exact resend of a previous campaign's content.
app.post('/api/newsletter/subscribers/:id/send', sms.requireAdmin, async (req, res) => {
  try {
    const subscriber = await NewsletterSubscriber.findById(req.params.id);
    if (!subscriber) {
      return res.status(404).json({ ok: false, message: 'Subscriber not found.' });
    }
    if (!subscriber.email) {
      return res.status(400).json({ ok: false, message: 'This subscriber has no email address.' });
    }

    let { category, templateKey, subject, bodyText, ctaLabel, ctaUrl, imageUrl, attachments: uploadedAttachments } = req.body;
    let campaignId;

    if (req.body.resendCampaignId) {
      const campaign = await NewsletterCampaign.findById(req.body.resendCampaignId);
      if (!campaign) return res.status(404).json({ ok: false, message: 'Campaign not found.' });
      category = campaign.category;
      templateKey = campaign.templateKey;
      subject = campaign.subject;
      bodyText = campaign.html;
      ctaLabel = campaign.ctaLabel;
      ctaUrl = campaign.ctaUrl;
      imageUrl = campaign.imageUrl;
      campaignId = campaign._id;
    }

    if (!NEWSLETTER_CATEGORIES.includes(category)) {
      return res.status(400).json({ ok: false, message: 'Unknown newsletter category.' });
    }
    if (!subject || !bodyText) {
      return res.status(400).json({ ok: false, message: 'Subject and message body are required.' });
    }

    const instagramUrl = category === 'web' || category === 'ads' ? ENIGMA_INSTAGRAM_URL : GENWAV_INSTAGRAM_URL;
    const instagramLabel = category === 'web' || category === 'ads' ? '@_enigmalabs' : '@gen.wav';
    const attachments = [...autoAttachmentsForCategory(category), ...(Array.isArray(uploadedAttachments) ? uploadedAttachments : [])];

    const result = await sendAndLogNewsletterEmail({
      subscriber,
      campaignId,
      category,
      templateKey: templateKey || 'custom-message',
      subject,
      buildHtml: (sendId) => renderNewsletterEmail({ subscriber, subject, bodyText, ctaLabel, ctaUrl, imageUrl, sendId, instagramUrl, instagramLabel }),
      attachments
    });

    if (!result.ok) return res.status(400).json(result);
    res.status(201).json({ ok: true, send: result.send });
  } catch (error) {
    console.error('Could not send newsletter contact email', error);
    res.status(500).json({ ok: false, message: 'Could not send email.' });
  }
});

app.post('/api/agreements/submit', async (req, res) => {
  try {
    const { planType, amount, clientName, clientAddress, clientEmail, clientPhone, jurisdiction, signatureDataUrl } = req.body;

    if (!['one_time', 'monthly', 'custom'].includes(planType)) {
      return res.status(400).json({ ok: false, message: 'Invalid plan type.' });
    }
    const numericAmount = Number(amount);
    if (!numericAmount || numericAmount <= 0) {
      return res.status(400).json({ ok: false, message: 'A valid amount is required.' });
    }
    if (!clientName || !clientAddress || !clientEmail || !clientPhone || !jurisdiction) {
      return res.status(400).json({ ok: false, message: 'All fields are required.' });
    }
    if (!signatureDataUrl || !signatureDataUrl.startsWith('data:image/png;base64,')) {
      return res.status(400).json({ ok: false, message: 'A signature is required.' });
    }

    const signatureBuffer = Buffer.from(signatureDataUrl.split(',')[1], 'base64');
    const effectiveDate = new Date();

    const pdfBuffer = await buildAgreementPdf({
      planType,
      amount: numericAmount,
      clientName,
      clientAddress,
      jurisdiction,
      effectiveDate,
      signaturePngBuffer: signatureBuffer
    });

    const agreement = await WebDevAgreement.create({
      planType,
      amount: numericAmount,
      clientName,
      clientAddress,
      clientEmail,
      clientPhone,
      jurisdiction,
      effectiveDate,
      signature: signatureBuffer,
      pdf: pdfBuffer
    });

    await sendAgreementEmails({
      agreementId: agreement._id,
      clientName,
      clientEmail,
      effectiveDate,
      pdfBuffer
    });

    await ensureNewsletterSubscriber(clientEmail);
    await upsertWebsiteClient({ name: clientName, email: clientEmail, address: clientAddress, phone: clientPhone });

    res.status(201).json({ ok: true, agreementId: agreement._id });
  } catch (error) {
    console.error('Agreement submission failed', error);
    res.status(500).json({ ok: false, message: 'Could not save the agreement.' });
  }
});

app.get('/api/agreements', sms.requireAdmin, async (_req, res) => {
  try {
    const agreements = await WebDevAgreement.find()
      .select('-pdf -signature')
      .sort({ effectiveDate: -1 });
    res.json({ ok: true, agreements });
  } catch (error) {
    console.error('Could not fetch agreements', error);
    res.status(500).json({ ok: false, message: 'Could not fetch agreements.' });
  }
});

app.delete('/api/agreements/:id', sms.requireAdmin, async (req, res) => {
  try {
    const deleted = await WebDevAgreement.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, message: 'Agreement not found.' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not delete agreement', error);
    res.status(500).json({ ok: false, message: 'Could not delete agreement.' });
  }
});

app.get('/api/agreements/:id/download', async (req, res) => {
  try {
    const agreement = await WebDevAgreement.findById(req.params.id);
    if (!agreement) {
      return res.status(404).json({ ok: false, message: 'Agreement not found.' });
    }
    const filename = buildAgreementFilename({ clientName: agreement.clientName, effectiveDate: agreement.effectiveDate || agreement.createdAt });
    // ?inline=1 renders the PDF in the browser (used to embed it in the
    // signed-agreement screen) instead of forcing a download — browsers
    // won't render a PDF inside an <iframe>/<embed> when the response is
    // sent as an attachment, so the two need different dispositions.
    const disposition = req.query.inline ? 'inline' : 'attachment';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"`);
    res.send(agreement.pdf);
  } catch (error) {
    console.error('Could not download agreement', error);
    res.status(500).json({ ok: false, message: 'Could not download agreement.' });
  }
});

// Leads that count as website clients: marked Closed Web Dev Client, sent the
// onboarding email, or already converted (onboarding form submitted).
const CLIENT_LEAD_QUERY = { $or: [{ closedWebDevClient: true }, { onboardingSent: true }, { convertedToClient: true }] };

const leadClientStatus = (lead) =>
  lead.convertedToClient ? 'onboarded' : lead.onboardingSent ? 'onboarding_sent' : 'closed';

// Makes sure every closed/onboarded lead has a Website Client record, so the
// Website Clients list shows them. Only creates missing records (matched by
// email, case-insensitive) — never overwrites an existing client's details —
// and only once per lead (websiteClientSyncedAt), so a client record you
// delete stays deleted. Leads without an email are skipped until they have
// one (a client record needs an email).
async function syncClientLeadsIntoWebsiteClients() {
  const [leads, clients] = await Promise.all([
    Lead.find(CLIENT_LEAD_QUERY).select('businessName contactName email phone website instagram city industry websiteClientSyncedAt'),
    WebsiteClient.find().select('email'),
  ]);
  const known = new Set(clients.map((c) => String(c.email || '').trim().toLowerCase()).filter(Boolean));
  for (const lead of leads) {
    if (lead.websiteClientSyncedAt) continue;
    const emails = splitEmails(lead.email);
    if (!emails.length) continue;
    if (emails.some((e) => known.has(e.toLowerCase()))) {
      await Lead.updateOne({ _id: lead._id }, { websiteClientSyncedAt: new Date() });
      continue;
    }
    await WebsiteClient.create({
      name: lead.businessName || lead.contactName || emails[0],
      email: emails[0],
      phone: lead.phone || '',
      address: lead.city || '',
      socialMediaLinks: lead.instagram || '',
      businessType: lead.industry || '',
      website: lead.website || '',
    });
    await Lead.updateOne({ _id: lead._id }, { websiteClientSyncedAt: new Date() });
    known.add(emails[0].toLowerCase());
  }
  return leads;
}

app.get('/api/website-clients', sms.requireAdmin, async (_req, res) => {
  try {
    let clientLeads = [];
    try {
      clientLeads = await syncClientLeadsIntoWebsiteClients();
    } catch (syncError) {
      // Non-fatal — still return the existing client list.
      console.error('Could not sync closed/onboarded leads into website clients', syncError);
    }
    const statusByEmail = new Map();
    clientLeads.forEach((lead) => {
      splitEmails(lead.email).forEach((e) => statusByEmail.set(e.toLowerCase(), leadClientStatus(lead)));
    });
    const clients = (await WebsiteClient.find().select('-logo.data').sort({ createdAt: -1 }).lean()).map((client) => ({
      ...client,
      leadStatus: statusByEmail.get(String(client.email || '').trim().toLowerCase()) || null,
    }));
    res.json({ ok: true, clients });
  } catch (error) {
    console.error('Could not fetch website clients', error);
    res.status(500).json({ ok: false, message: 'Could not fetch website clients.' });
  }
});

app.get('/api/website-clients/:id/logo', async (req, res) => {
  try {
    const client = await WebsiteClient.findById(req.params.id);
    if (!client || !client.logo || !client.logo.data) {
      return res.status(404).json({ ok: false, message: 'No logo found.' });
    }
    res.setHeader('Content-Type', client.logo.mimeType || 'image/png');
    res.send(Buffer.from(client.logo.data));
  } catch (error) {
    console.error('Could not fetch website client logo', error);
    res.status(500).json({ ok: false, message: 'Could not fetch logo.' });
  }
});

app.post('/api/website-clients', sms.requireAdmin, async (req, res) => {
  try {
    const { name, email, phone, address, socialMediaLinks, businessType, website, hasExistingWebsite } = req.body;
    if (!name || !email) {
      return res.status(400).json({ ok: false, message: 'Name and email are required.' });
    }
    const client = await WebsiteClient.create({
      name,
      email,
      phone: phone || '',
      address: address || '',
      socialMediaLinks: socialMediaLinks || '',
      businessType: businessType || '',
      website: website || '',
      hasExistingWebsite: hasExistingWebsite === undefined ? true : Boolean(hasExistingWebsite)
    });
    await convertLeadIfMatches({ email, phone });
    res.status(201).json({ ok: true, client });
  } catch (error) {
    console.error('Could not create website client', error);
    res.status(500).json({ ok: false, message: 'Could not create website client.' });
  }
});

app.put('/api/website-clients/:id', sms.requireAdmin, async (req, res) => {
  try {
    const client = await WebsiteClient.findById(req.params.id);
    if (!client) {
      return res.status(404).json({ ok: false, message: 'Website client not found.' });
    }

    const fields = ['name', 'email', 'phone', 'address', 'socialMediaLinks', 'businessType', 'website'];
    fields.forEach((field) => {
      if (req.body[field] !== undefined) {
        client[field] = req.body[field];
      }
    });
    if (req.body.hasExistingWebsite !== undefined) {
      client.hasExistingWebsite = Boolean(req.body.hasExistingWebsite);
    }
    if (req.body.paid !== undefined) {
      const paid = Boolean(req.body.paid);
      if (paid && !client.paid) client.paidAt = new Date();
      if (!paid) client.paidAt = undefined;
      client.paid = paid;
    }

    await client.save();
    res.json({ ok: true, client });
  } catch (error) {
    console.error('Could not update website client', error);
    res.status(500).json({ ok: false, message: 'Could not update website client.' });
  }
});

app.delete('/api/website-clients/:id', sms.requireAdmin, async (req, res) => {
  try {
    const deleted = await WebsiteClient.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, message: 'Website client not found.' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not delete website client', error);
    res.status(500).json({ ok: false, message: 'Could not delete website client.' });
  }
});

// ── Blog posts (admin-authored) ─────────────────────────────────────────────
// Returns a fully-qualified Image URL (rather than a bare id/path) so the
// public Blog.tsx/BlogEntry.tsx components can use post.Image exactly like
// they already do for the static and Firestore-backed posts, with no
// source-specific branching.
function blogPostToJson(req, post) {
  return {
    _id: post._id,
    Title: post.Title,
    Author: post.Author,
    Category: post.Category || '',
    Excerpt: post.Excerpt || '',
    Body: post.Body,
    datee: post.datee,
    Image: post.coverImage && post.coverImage.mimeType ? `${req.protocol}://${req.get('host')}/api/blog/${post._id}/cover` : ''
  };
}

app.get('/api/blog', async (req, res) => {
  try {
    const posts = await BlogPost.find().select('-coverImage.data').sort({ createdAt: -1 });
    res.json({ ok: true, posts: posts.map((post) => blogPostToJson(req, post)) });
  } catch (error) {
    console.error('Could not fetch blog posts', error);
    res.status(500).json({ ok: false, message: 'Could not fetch blog posts.' });
  }
});

app.get('/api/blog/:id/cover', async (req, res) => {
  try {
    const post = await BlogPost.findById(req.params.id);
    if (!post || !post.coverImage || !post.coverImage.data) {
      return res.status(404).json({ ok: false, message: 'No cover image found.' });
    }
    res.setHeader('Content-Type', post.coverImage.mimeType || 'image/png');
    res.send(Buffer.from(post.coverImage.data));
  } catch (error) {
    console.error('Could not fetch blog cover image', error);
    res.status(500).json({ ok: false, message: 'Could not fetch cover image.' });
  }
});

app.post('/api/blog', sms.requireAdmin, upload.single('coverImage'), async (req, res) => {
  try {
    const { Title, Author, Category, Excerpt, Body, datee } = req.body;
    if (!Title || !Body) {
      return res.status(400).json({ ok: false, message: 'Title and body are required.' });
    }
    const post = await BlogPost.create({
      Title,
      Author: Author || '_enigmalabs',
      Category: Category || '',
      Excerpt: Excerpt || '',
      Body,
      datee: datee || new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }),
      coverImage: req.file ? { data: req.file.buffer, mimeType: req.file.mimetype } : undefined
    });
    res.status(201).json({ ok: true, post: blogPostToJson(req, post) });
  } catch (error) {
    console.error('Could not create blog post', error);
    res.status(500).json({ ok: false, message: 'Could not create blog post.' });
  }
});

app.put('/api/blog/:id', sms.requireAdmin, upload.single('coverImage'), async (req, res) => {
  try {
    const post = await BlogPost.findById(req.params.id);
    if (!post) {
      return res.status(404).json({ ok: false, message: 'Blog post not found.' });
    }

    const fields = ['Title', 'Author', 'Category', 'Excerpt', 'Body', 'datee'];
    fields.forEach((field) => {
      if (req.body[field] !== undefined) post[field] = req.body[field];
    });
    if (req.file) {
      post.coverImage = { data: req.file.buffer, mimeType: req.file.mimetype };
    }

    await post.save();
    res.json({ ok: true, post: blogPostToJson(req, post) });
  } catch (error) {
    console.error('Could not update blog post', error);
    res.status(500).json({ ok: false, message: 'Could not update blog post.' });
  }
});

app.delete('/api/blog/:id', sms.requireAdmin, async (req, res) => {
  try {
    const deleted = await BlogPost.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, message: 'Blog post not found.' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not delete blog post', error);
    res.status(500).json({ ok: false, message: 'Could not delete blog post.' });
  }
});

// Onboarding email from Website Clients — the same email as the Leads table's
// "Send Onboarding". When the client matches a lead, it goes through that
// lead (so the lead shows Onboarding Sent, with open/click tracking);
// otherwise it's sent straight to the client's email.
app.post('/api/website-clients/:id/send-onboarding', sms.requireAdmin, async (req, res) => {
  try {
    const client = await WebsiteClient.findById(req.params.id);
    if (!client) {
      return res.status(404).json({ ok: false, message: 'Website client not found.' });
    }
    if (client.paid) {
      return res.status(400).json({ ok: false, message: 'This client is marked as paid — no onboarding email needed.' });
    }
    if (!client.email) {
      return res.status(400).json({ ok: false, message: 'This client has no email address on file.' });
    }
    if (!resend) {
      return res.status(400).json({ ok: false, message: 'RESEND_API_KEY not set — email delivery is not configured.' });
    }

    const subject = `Let's get started on your new website`;
    const lead = await findDuplicateLead({ email: client.email, phone: client.phone });
    if (lead && !lead.declined && splitEmails(lead.email).some((e) => e.toLowerCase() === client.email.trim().toLowerCase())) {
      const result = await sendLeadEmail(lead, {
        subject,
        buildHtml: buildOnboardingEmailHtml,
        statusField: 'onboardingSent',
        statusAtField: 'onboardingSentAt',
        htmlField: 'onboardingHtml',
        subjectField: 'onboardingSubject',
        resendIdField: 'onboardingResendId'
      });
      if (!result.ok) return res.status(400).json(result);
    } else {
      const html = renderBrandedEmail({
        // Client "name" is usually the business name — use the generic greeting.
        greetingName: '',
        type: 'onboarding',
        paragraphs: ONBOARDING_EMAIL_PARAGRAPHS,
        ctaLabel: 'Start onboarding',
        ctaUrl: `${SITE_URL}/onboard`
      });
      const { error } = await resend.emails.send({ from: AGREEMENT_FROM_EMAIL, to: client.email, subject, html });
      if (error) {
        console.error('Could not send client onboarding email', error);
        return res.status(400).json({ ok: false, message: 'Failed to send the email.' });
      }
    }

    client.onboardingEmailSentAt = new Date();
    await client.save();
    res.json({ ok: true, client });
  } catch (error) {
    console.error('Could not send client onboarding email', error);
    res.status(500).json({ ok: false, message: 'Could not send onboarding email.' });
  }
});

app.post('/api/website-clients/send-review', sms.requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) {
      return res.status(400).json({ ok: false, message: 'At least one client id is required.' });
    }

    const clients = await WebsiteClient.find({ _id: { $in: ids } });
    const results = [];
    for (const client of clients) {
      const result = await sendWebsiteReviewEmail(client);
      results.push({ id: client._id, ok: result.ok, message: result.message });
    }

    const sentCount = results.filter((r) => r.ok).length;
    res.json({ ok: true, sentCount, results });
  } catch (error) {
    console.error('Could not send website review emails', error);
    res.status(500).json({ ok: false, message: 'Could not send website review emails.' });
  }
});

app.post('/api/website-clients/send-marketing-email', sms.requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) {
      return res.status(400).json({ ok: false, message: 'At least one client id is required.' });
    }

    const clients = await WebsiteClient.find({ _id: { $in: ids } });
    const results = [];
    for (const client of clients) {
      const result = await sendClientMarketingEmail(client);
      results.push({ id: client._id, ok: result.ok, message: result.message });
    }

    const sentCount = results.filter((r) => r.ok).length;
    res.json({ ok: true, sentCount, results });
  } catch (error) {
    console.error('Could not send marketing emails', error);
    res.status(500).json({ ok: false, message: 'Could not send marketing emails.' });
  }
});

app.post('/api/website-clients/send-payment-reminder', sms.requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) {
      return res.status(400).json({ ok: false, message: 'At least one client id is required.' });
    }

    const clients = await WebsiteClient.find({ _id: { $in: ids } });
    const results = [];
    for (const client of clients) {
      const result = await sendPaymentReminderEmail(client);
      results.push({ id: client._id, ok: result.ok, message: result.message });
    }

    const sentCount = results.filter((r) => r.ok).length;
    res.json({ ok: true, sentCount, results });
  } catch (error) {
    console.error('Could not send payment reminder emails', error);
    res.status(500).json({ ok: false, message: 'Could not send payment reminder emails.' });
  }
});

app.post('/api/website-clients/send-subscription-reminder', sms.requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    if (!ids.length) {
      return res.status(400).json({ ok: false, message: 'At least one client id is required.' });
    }

    const clients = await WebsiteClient.find({ _id: { $in: ids } });
    const results = [];
    for (const client of clients) {
      const result = await sendSubscriptionReminderEmail(client);
      results.push({ id: client._id, ok: result.ok, message: result.message });
    }

    const sentCount = results.filter((r) => r.ok).length;
    res.json({ ok: true, sentCount, results });
  } catch (error) {
    console.error('Could not send subscription reminder emails', error);
    res.status(500).json({ ok: false, message: 'Could not send subscription reminder emails.' });
  }
});

app.post('/api/website-clients/send-custom-email', sms.requireAdmin, async (req, res) => {
  try {
    const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
    const subject = (req.body.subject || '').trim();
    const bodyText = (req.body.bodyText || '').trim();
    if (!ids.length) {
      return res.status(400).json({ ok: false, message: 'At least one client id is required.' });
    }
    if (!subject || !bodyText) {
      return res.status(400).json({ ok: false, message: 'Subject and message body are required.' });
    }

    const clients = await WebsiteClient.find({ _id: { $in: ids } });
    const results = [];
    for (const client of clients) {
      const result = await sendCustomClientEmail(client, { subject, bodyText });
      results.push({ id: client._id, ok: result.ok, message: result.message });
    }

    const sentCount = results.filter((r) => r.ok).length;
    res.json({ ok: true, sentCount, results });
  } catch (error) {
    console.error('Could not send custom client emails', error);
    res.status(500).json({ ok: false, message: 'Could not send custom client emails.' });
  }
});

// ── CRM Leads ──

app.get('/api/crm/leads', sms.requireAdmin, async (req, res) => {
  try {
    const filter = {};
    if (req.query.inbound !== undefined) filter.inbound = req.query.inbound === 'true';
    if (req.query.source === 'mockup_form') {
      // Mockup requests from before lead sources were recorded (2026-08-28)
      // are inbound but still carry the schema's 'outbound' default — every
      // inbound path since then sets its own source, so inbound+outbound
      // can only be one of those legacy mockup requests.
      filter.$or = [{ source: 'mockup_form' }, { inbound: true, source: { $in: ['outbound', null] } }];
    } else if (req.query.source) {
      filter.source = req.query.source;
    }
    const leads = await Lead.find(filter).sort({ createdAt: -1 });
    res.json({ ok: true, leads });
  } catch (error) {
    console.error('Could not fetch leads', error);
    res.status(500).json({ ok: false, message: 'Could not fetch leads.' });
  }
});

// A few curated defaults so the dropdown isn't empty for a brand-new
// database, merged with every industry value that's actually been used —
// so anything typed/pasted in during import or manual entry shows up here
// automatically, with no separate "save this as a type" step needed.
const DEFAULT_INDUSTRY_OPTIONS = [
  'Restaurant / Food / Bar',
  'Hospitality',
  'Entertainment',
  'Tech',
  'Finance',
  'Plumbing / Electricity / HVAC',
  'Marketing',
  'Cars',
  'Real Estate',
  'Property Maintenance',
  'Wholesale',
  'Beauty / Hair',
  'Healthcare',
  'Construction'
];

app.get('/api/crm/leads/industries', sms.requireAdmin, async (_req, res) => {
  try {
    const used = await Lead.distinct('industry');
    // Trim first — the same industry has ended up saved with inconsistent
    // surrounding whitespace over time (" Cars", "Cars ", "Cars"), which
    // would otherwise show as separate duplicate dropdown options.
    const trimmedUsed = used.map((value) => (value || '').trim()).filter(Boolean);
    const industries = Array.from(new Set([...DEFAULT_INDUSTRY_OPTIONS, ...trimmedUsed])).sort((a, b) =>
      a.localeCompare(b)
    );
    res.json({ ok: true, industries });
  } catch (error) {
    console.error('Could not load industries', error);
    res.status(500).json({ ok: false, message: 'Could not load industries.' });
  }
});

app.put('/api/crm/leads/:id', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }

    const fields = ['businessName', 'contactName', 'phone', 'instagram', 'email', 'website', 'googleBusinessUrl', 'otherLink', 'city', 'industry', 'notes'];
    fields.forEach((field) => {
      if (req.body[field] !== undefined) lead[field] = req.body[field];
    });
    if (req.body.outdatedWebsite !== undefined) {
      lead.outdatedWebsite = Boolean(req.body.outdatedWebsite);
    }
    if (req.body.underConstructionWebsite !== undefined) {
      lead.underConstructionWebsite = Boolean(req.body.underConstructionWebsite);
    }
    if (req.body.spanishSpeaker !== undefined) {
      lead.spanishSpeaker = Boolean(req.body.spanishSpeaker);
    }
    // Manual override for leads contacted outside the email flow (e.g. text,
    // in person) — doesn't touch coldEmailHtml/Subject/ResendId, since there
    // was no actual email sent through the system to snapshot.
    if (req.body.coldEmailSent !== undefined) {
      const coldEmailSent = Boolean(req.body.coldEmailSent);
      lead.coldEmailSent = coldEmailSent;
      if (coldEmailSent && !lead.coldEmailSentAt) {
        lead.coldEmailSentAt = new Date();
      } else if (!coldEmailSent) {
        lead.coldEmailSentAt = undefined;
      }
    }
    // Which pitch a manually-marked contact actually got — see the schema
    // comment on coldEmailVariant.
    if (req.body.coldEmailVariant !== undefined) {
      lead.coldEmailVariant = req.body.coldEmailVariant || undefined;
    }
    if (req.body.dmSent !== undefined) {
      lead.dmSent = Boolean(req.body.dmSent);
      if (lead.dmSent && !lead.dmSentAt) lead.dmSentAt = new Date();
      else if (!lead.dmSent) lead.dmSentAt = undefined;
    }
    if (req.body.closedWebDevClient !== undefined) {
      const closedWebDevClient = Boolean(req.body.closedWebDevClient);
      lead.closedWebDevClient = closedWebDevClient;
      if (closedWebDevClient && !lead.closedWebDevClientAt) {
        lead.closedWebDevClientAt = new Date();
      } else if (!closedWebDevClient) {
        lead.closedWebDevClientAt = undefined;
      }
    }

    await lead.save();
    res.json({ ok: true, lead });
  } catch (error) {
    console.error('Could not update lead', error);
    res.status(500).json({ ok: false, message: 'Could not update lead.' });
  }
});

app.post('/api/crm/leads', sms.requireAdmin, async (req, res) => {
  try {
    const { businessName, contactName, phone, instagram, email, website, googleBusinessUrl, otherLink, city, industry, notes, coldEmailSent, dmSent, called, instagramNotFound, emailNotFound, outdatedWebsite, underConstructionWebsite } = req.body;
    if (!businessName && !email && !phone) {
      return res.status(400).json({ ok: false, message: 'At least a business name, email, or phone is required.' });
    }

    const duplicate = await findDuplicateLead({ email, phone });
    if (duplicate) {
      return res.status(200).json({ ok: true, lead: duplicate, duplicate: true, message: 'A lead with this email or phone already exists — skipped.' });
    }

    const lead = await Lead.create({
      businessName: businessName || '',
      contactName: contactName || '',
      phone: phone || '',
      instagram: instagram || '',
      instagramNotFound: Boolean(instagramNotFound),
      instagramNotFoundAt: instagramNotFound ? new Date() : undefined,
      email: email || '',
      emailNotFound: Boolean(emailNotFound),
      emailNotFoundAt: emailNotFound ? new Date() : undefined,
      website: website || '',
      googleBusinessUrl: googleBusinessUrl || '',
      otherLink: otherLink || '',
      outdatedWebsite: Boolean(outdatedWebsite),
      underConstructionWebsite: Boolean(underConstructionWebsite),
      city: city || '',
      industry: industry || '',
      notes: notes || '',
      inbound: false,
      coldEmailSent: Boolean(coldEmailSent),
      coldEmailSentAt: coldEmailSent ? new Date() : undefined,
      dmSent: Boolean(dmSent),
      dmSentAt: dmSent ? new Date() : undefined,
      called: Boolean(called),
      calledAt: called ? new Date() : undefined
    });

    res.status(201).json({ ok: true, lead });
  } catch (error) {
    console.error('Could not create lead', error);
    res.status(500).json({ ok: false, message: 'Could not create lead.' });
  }
});

app.post('/api/crm/leads/import-bulk', sms.requireAdmin, async (req, res) => {
  try {
    const rows = Array.isArray(req.body.leads) ? req.body.leads : [];
    if (!rows.length) {
      return res.status(400).json({ ok: false, message: 'No leads to import.' });
    }

    let created = 0;
    let updated = 0;
    let skipped = 0;
    const createdLeads = [];
    const updatedLeads = [];

    for (const row of rows) {
      const businessName = row.businessName || '';
      const email = row.email || '';
      const phone = row.phone || '';
      if (!businessName && !email && !phone) {
        skipped += 1;
        continue;
      }

      // Duplicate (same email or phone): save whatever's new on this row
      // into the existing lead instead of dropping it.
      const duplicate = await findDuplicateLead({ email, phone });
      if (duplicate) {
        if (await mergeLeadImportRow(duplicate, row)) {
          updated += 1;
          updatedLeads.push(duplicate);
        } else {
          skipped += 1;
        }
        continue;
      }

      const lead = await Lead.create({
        businessName,
        contactName: row.contactName || '',
        phone,
        instagram: row.instagram || '',
        instagramNotFound: Boolean(row.instagramNotFound),
        instagramNotFoundAt: row.instagramNotFound ? new Date() : undefined,
        email,
        emailNotFound: Boolean(row.emailNotFound),
        emailNotFoundAt: row.emailNotFound ? new Date() : undefined,
        website: row.website || '',
        googleBusinessUrl: row.googleBusinessUrl || '',
        otherLink: row.otherLink || '',
        outdatedWebsite: Boolean(row.outdatedWebsite),
        underConstructionWebsite: Boolean(row.underConstructionWebsite),
        city: row.city || '',
        industry: row.industry || '',
        notes: row.notes || '',
        inbound: false,
        coldEmailSent: Boolean(row.coldEmailSent),
        coldEmailSentAt: row.coldEmailSent ? new Date() : undefined,
        dmSent: Boolean(row.dmSent),
        dmSentAt: row.dmSent ? new Date() : undefined,
        called: Boolean(row.called),
        calledAt: row.called ? new Date() : undefined,
        declined: Boolean(row.declined),
        declinedAt: row.declined ? new Date() : undefined
      });
      createdLeads.push(lead);
      created += 1;
    }

    res.status(201).json({ ok: true, created, updated, skipped, leads: createdLeads, updatedLeads });
  } catch (error) {
    console.error('Could not bulk import leads', error);
    res.status(500).json({ ok: false, message: 'Could not import leads.' });
  }
});

app.post('/api/crm/leads/save-from-scraper', sms.requireAdmin, async (req, res) => {
  try {
    const rows = Array.isArray(req.body.leads) ? req.body.leads : [];
    if (!rows.length) {
      return res.status(400).json({ ok: false, message: 'No leads to save.' });
    }

    let created = 0;
    let skipped = 0;
    const createdLeads = [];

    for (const row of rows) {
      const businessName = row.name || row.businessName || '';
      const email = row.email || '';
      const phone = row.phone || '';
      if (!businessName && !email && !phone) {
        skipped += 1;
        continue;
      }

      const duplicate = await findDuplicateLead({ email, phone });
      if (duplicate) {
        skipped += 1;
        continue;
      }

      const lead = await Lead.create({
        businessName,
        phone,
        email,
        website: row.website || '',
        city: row.city || '',
        industry: row.industry || '',
        inbound: false
      });
      createdLeads.push(lead);
      created += 1;
    }

    res.status(201).json({ ok: true, created, skipped, leads: createdLeads });
  } catch (error) {
    console.error('Could not save scraped leads', error);
    res.status(500).json({ ok: false, message: 'Could not save leads from the scraper.' });
  }
});

app.patch('/api/crm/leads/:id/decline', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    // Two-step decline. Body { declinedWebsite } toggles step 1 (website
    // service only); { declined } toggles step 2 (marketing too — fully
    // inactive). An empty body keeps the old behavior: fully decline.
    if (req.body.declinedWebsite !== undefined) {
      lead.declinedWebsite = Boolean(req.body.declinedWebsite);
      lead.declinedWebsiteAt = lead.declinedWebsite ? new Date() : null;
    }
    if (req.body.declined !== undefined || req.body.declinedWebsite === undefined) {
      lead.declined = req.body.declined === undefined ? true : Boolean(req.body.declined);
      lead.declinedAt = lead.declined ? new Date() : null;
      // Fully declining implies the website was declined too.
      if (lead.declined && !lead.declinedWebsite) {
        lead.declinedWebsite = true;
        lead.declinedWebsiteAt = new Date();
      }
    }
    await lead.save();
    res.json({ ok: true, lead });
  } catch (error) {
    console.error('Could not decline lead', error);
    res.status(500).json({ ok: false, message: 'Could not decline lead.' });
  }
});

app.patch('/api/crm/leads/:id/respond', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    lead.responded = Boolean(req.body.responded);
    lead.respondedAt = lead.responded ? new Date() : null;
    await lead.save();
    res.json({ ok: true, lead });
  } catch (error) {
    console.error('Could not update lead response status', error);
    res.status(500).json({ ok: false, message: 'Could not update lead.' });
  }
});

app.patch('/api/crm/leads/:id/no-action', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    lead.noActionTaken = Boolean(req.body.noActionTaken);
    lead.noActionTakenAt = lead.noActionTaken ? new Date() : null;
    await lead.save();
    res.json({ ok: true, lead });
  } catch (error) {
    console.error('Could not update lead no-action status', error);
    res.status(500).json({ ok: false, message: 'Could not update lead.' });
  }
});

app.patch('/api/crm/leads/:id/dm-sent', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    lead.dmSent = Boolean(req.body.dmSent);
    lead.dmSentAt = lead.dmSent ? new Date() : null;
    await lead.save();
    res.json({ ok: true, lead });
  } catch (error) {
    console.error('Could not update lead DM status', error);
    res.status(500).json({ ok: false, message: 'Could not update lead.' });
  }
});

app.patch('/api/crm/leads/:id/called', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    lead.called = Boolean(req.body.called);
    lead.calledAt = lead.called ? new Date() : null;
    await lead.save();
    res.json({ ok: true, lead });
  } catch (error) {
    console.error('Could not update lead called status', error);
    res.status(500).json({ ok: false, message: 'Could not update lead.' });
  }
});

app.patch('/api/crm/leads/:id/instagram-not-found', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    lead.instagramNotFound = Boolean(req.body.instagramNotFound);
    lead.instagramNotFoundAt = lead.instagramNotFound ? new Date() : null;
    await lead.save();
    res.json({ ok: true, lead });
  } catch (error) {
    console.error('Could not update lead Instagram search status', error);
    res.status(500).json({ ok: false, message: 'Could not update lead.' });
  }
});

app.patch('/api/crm/leads/:id/email-not-found', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    lead.emailNotFound = Boolean(req.body.emailNotFound);
    lead.emailNotFoundAt = lead.emailNotFound ? new Date() : null;
    await lead.save();
    res.json({ ok: true, lead });
  } catch (error) {
    console.error('Could not update lead email search status', error);
    res.status(500).json({ ok: false, message: 'Could not update lead.' });
  }
});

app.delete('/api/crm/leads/:id', sms.requireAdmin, async (req, res) => {
  try {
    const deleted = await Lead.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not delete lead', error);
    res.status(500).json({ ok: false, message: 'Could not delete lead.' });
  }
});

app.post('/api/crm/leads/:id/send-cold-email', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    // Resends are always allowed — including after a click, since plenty of
    // leads click the calendar link and still never book.
    if (lead.coldEmailSent) {
      lead.coldEmailResentAt = new Date();
    }
    const result = await sendLeadEmail(lead, coldEmailOptions(lead));
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('Could not send cold email', error);
    res.status(500).json({ ok: false, message: 'Could not send cold email.' });
  }
});

app.post('/api/crm/leads/:id/send-cold-email-es', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ ok: false, message: 'Lead not found.' });
    if (!lead.spanishSpeaker) {
      return res.status(400).json({ ok: false, message: 'Mark this lead as a Spanish speaker (Edit) to send the Spanish email.' });
    }
    if (!leadGetsWebsitePitch(lead)) {
      return res.status(400).json({ ok: false, message: 'The Spanish email is the website pitch; this lead gets the content & ads pitch.' });
    }
    const negocio = lead.businessName || 'tu negocio';
    const result = await sendLeadEmail(lead, {
      subject: lead.source === 'newsletter' || lead.inbound ? `Tu nueva página web para ${negocio} 🖥️` : `Creamos una nueva página web para ${negocio} 🖥️`,
      buildHtml: buildSpanishColdEmailHtml,
      statusField: 'coldEmailEsSent',
      statusAtField: 'coldEmailEsSentAt',
      htmlField: 'coldEmailEsHtml',
      subjectField: 'coldEmailEsSubject',
      resendIdField: 'coldEmailEsResendId',
      countField: 'coldEmailEsCount',
      lang: 'es'
    });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('Could not send Spanish cold email', error);
    res.status(500).json({ ok: false, message: 'Could not send the Spanish cold email.' });
  }
});

app.post('/api/crm/leads/:id/send-reminder-email', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    // No open/click block: leads who opened or clicked but never booked are
    // exactly who reminders are for.
    const result = await sendLeadEmail(lead, reminderEmailOptions(lead));
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('Could not send reminder email', error);
    res.status(500).json({ ok: false, message: 'Could not send reminder email.' });
  }
});

function reminderEmailOptions(lead) {
  return {
    subject: !lead.closedWebDevClient && !lead.declinedWebsite && (lead.source === 'newsletter' || !lead.website)
      ? 'Your new website is ready! 🎉'
      : 'Following up on your content & ads ideas',
    buildHtml: buildReminderEmailHtml,
    statusField: 'reminderEmailSent',
    statusAtField: 'reminderEmailSentAt',
    htmlField: 'reminderEmailHtml',
    subjectField: 'reminderEmailSubject',
    resendIdField: 'reminderEmailResendId'
  };
}

function coldEmailOptions(lead) {
  return {
    subject: pitchesMarketing(lead)
      ? `A few content ideas for ${lead.businessName || 'your business'} 💡`
      : `We built a new website for ${lead.businessName || 'your business'} 🖥️`,
    buildHtml: buildColdEmailHtml,
    statusField: 'coldEmailSent',
    statusAtField: 'coldEmailSentAt',
    htmlField: 'coldEmailHtml',
    subjectField: 'coldEmailSubject',
    resendIdField: 'coldEmailResendId'
  };
}

// Web/ads "campaigns" don't use the newsletter-interest checkbox system —
// they always target leads (not newsletter subscribers), split by whether
// the lead already has a website: no website -> the web-dev mockup pitch,
// has a website -> the ads/marketing pitch. Excludes anyone already
// onboarded (they've moved to the Website Clients table) or declined.
function buildLeadAudienceQuery({ category, openedFilter, clickedFilter }) {
  const query = {
    email: { $ne: '' },
    convertedToClient: { $ne: true },
    declined: { $ne: true },
    unsubscribed: { $ne: true },
    ...(category === 'ads' ? { website: { $ne: '' } } : { $or: [{ website: '' }, { website: { $exists: false } }] })
  };
  // not_contacted: never emailed (no cold email or outdated-site mockup).
  // not_opened: emailed, but hasn't opened the cold email yet.
  if (openedFilter === 'not_contacted') {
    query.coldEmailSent = { $ne: true };
    query.outdatedMockupSent = { $ne: true };
  }
  if (openedFilter === 'not_opened') {
    query.coldEmailSent = true;
    query.coldEmailOpened = { $ne: true };
  }
  if (openedFilter === 'opened') query.coldEmailOpened = true;
  if (clickedFilter === 'clicked') query.coldEmailClicked = true;
  if (clickedFilter === 'not_clicked') query.coldEmailClicked = { $ne: true };
  return query;
}

app.get('/api/crm/leads/audience-count', sms.requireAdmin, async (req, res) => {
  try {
    const { category, openedFilter, clickedFilter } = req.query;
    if (category !== 'web' && category !== 'ads') {
      return res.status(400).json({ ok: false, message: 'category must be "web" or "ads".' });
    }
    const count = await Lead.countDocuments(buildLeadAudienceQuery({ category, openedFilter, clickedFilter }));
    res.json({ ok: true, count });
  } catch (error) {
    console.error('Could not count lead audience', error);
    res.status(500).json({ ok: false, message: 'Could not count matching leads.' });
  }
});

app.post('/api/crm/leads/bulk-send-cold-email', sms.requireAdmin, async (req, res) => {
  try {
    const { category, openedFilter, clickedFilter } = req.body;
    if (category !== 'web' && category !== 'ads') {
      return res.status(400).json({ ok: false, message: 'category must be "web" or "ads".' });
    }
    // Time-boxed batches, same as newsletter campaigns: leads are walked in
    // _id order and each request sends until CAMPAIGN_BATCH_MS, returning
    // `nextAfterId` for the admin to pass back on the next call.
    const audience = buildLeadAudienceQuery({ category, openedFilter, clickedFilter });
    const afterId = req.body.afterId && mongoose.Types.ObjectId.isValid(req.body.afterId) ? req.body.afterId : null;
    const leads = await Lead.find(afterId ? { $and: [audience, { _id: { $gt: afterId } }] } : audience).sort({ _id: 1 });
    if (!leads.length && !afterId) {
      return res.status(400).json({ ok: false, message: 'No leads match those filters.' });
    }

    // First batch creates the campaign log; later batches pass its id back.
    let leadCampaign = req.body.campaignId && mongoose.Types.ObjectId.isValid(req.body.campaignId)
      ? await LeadCampaign.findById(req.body.campaignId)
      : null;
    if (!leadCampaign && leads.length) {
      leadCampaign = await LeadCampaign.create({ category, openedFilter: openedFilter || 'all', clickedFilter: clickedFilter || 'all' });
    }

    const deadline = Date.now() + CAMPAIGN_BATCH_MS;
    let sent = 0;
    let reminders = 0;
    let failed = 0;
    let processed = 0;
    let nextAfterId = afterId;
    for (const lead of leads) {
      if (Date.now() >= deadline) break;
      processed += 1;
      nextAfterId = String(lead._id);
      // Web Development: leads who already opened the cold email get the
      // "we built your website, 5 minutes on a call" reminder instead of the
      // same cold email again. Everyone else gets the cold email.
      const sendReminder = category === 'web' && lead.coldEmailOpened;
      const result = await sendLeadEmail(lead, sendReminder ? reminderEmailOptions(lead) : coldEmailOptions(lead));
      if (result.ok) {
        sent += 1;
        if (sendReminder) reminders += 1;
        if (leadCampaign) {
          const kind = sendReminder ? 'reminder' : 'cold';
          await LeadCampaignSend.create({
            campaignId: leadCampaign._id,
            leadId: lead._id,
            kind,
            subject: kind === 'cold' ? lead.coldEmailSubject : lead.reminderEmailSubject,
            html: kind === 'cold' ? lead.coldEmailHtml : lead.reminderEmailHtml
          }).catch((logError) => console.error('Could not log lead campaign send', logError));
        }
      } else failed += 1;
    }

    res.status(201).json({ ok: true, campaignId: leadCampaign ? String(leadCampaign._id) : null, sent, reminders, failed, processed, remaining: leads.length - processed, nextAfterId, total: leads.length });
  } catch (error) {
    console.error('Could not bulk-send cold email', error);
    res.status(500).json({ ok: false, message: 'Could not send to leads.' });
  }
});

app.post('/api/crm/leads/:id/send-outdated-mockup', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    if (lead.inbound) {
      return res.status(400).json({ ok: false, message: 'Cold email is only for outbound leads.' });
    }
    if (!lead.website || !(lead.outdatedWebsite || lead.underConstructionWebsite)) {
      return res.status(400).json({ ok: false, message: 'This email only applies to leads with a website flagged as outdated or under construction.' });
    }
    if (lead.closedWebDevClient) {
      return res.status(400).json({ ok: false, message: 'This lead is already a Closed Web Dev Client — send a marketing email instead of a website pitch.' });
    }
    if (lead.declinedWebsite) {
      return res.status(400).json({ ok: false, message: 'This lead declined the website service — send a marketing email instead.' });
    }
    const result = await sendLeadEmail(lead, {
      subject: `We built a new website for ${lead.businessName || 'your business'} 🖥️`,
      buildHtml: buildOutdatedWebsiteMockupEmailHtml,
      statusField: 'outdatedMockupSent',
      statusAtField: 'outdatedMockupSentAt',
      htmlField: 'outdatedMockupHtml',
      subjectField: 'outdatedMockupSubject',
      resendIdField: 'outdatedMockupResendId'
    });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('Could not send outdated-website mockup email', error);
    res.status(500).json({ ok: false, message: 'Could not send outdated-website mockup email.' });
  }
});

app.post('/api/crm/leads/:id/send-onboarding', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    const result = await sendLeadEmail(lead, {
      subject: `Let's get started on your new website`,
      buildHtml: buildOnboardingEmailHtml,
      statusField: 'onboardingSent',
      statusAtField: 'onboardingSentAt',
      htmlField: 'onboardingHtml',
      subjectField: 'onboardingSubject',
      resendIdField: 'onboardingResendId'
    });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('Could not send onboarding email', error);
    res.status(500).json({ ok: false, message: 'Could not send onboarding email.' });
  }
});

app.post('/api/crm/leads/:id/send-onboarding-reminder', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }
    const result = await sendLeadEmail(lead, {
      subject: `Reminder — let's finish getting your website started`,
      buildHtml: buildOnboardingReminderEmailHtml,
      statusField: 'onboardingReminderSent',
      statusAtField: 'onboardingReminderSentAt',
      htmlField: 'onboardingReminderHtml',
      subjectField: 'onboardingReminderSubject',
      resendIdField: 'onboardingReminderResendId',
      countField: 'onboardingReminderCount'
    });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (error) {
    console.error('Could not send onboarding reminder email', error);
    res.status(500).json({ ok: false, message: 'Could not send onboarding reminder email.' });
  }
});

const EMAIL_TYPE_FIELD_PREFIX = {
  cold: 'coldEmail',
  coldEs: 'coldEmailEs',
  onboarding: 'onboarding',
  onboardingReminder: 'onboardingReminder',
  outdatedMockup: 'outdatedMockup'
};

app.get('/api/crm/leads/:id/track/open', async (req, res) => {
  try {
    const prefix = EMAIL_TYPE_FIELD_PREFIX[req.query.type];
    const lead = await Lead.findById(req.params.id).select(
      'coldEmailSentAt coldEmailResentAt coldEmailEsSentAt outdatedMockupSentAt reminderEmailSentAt onboardingSentAt onboardingReminderSentAt'
    ).lean();
    // Most recent send of this email type (a cold email can be resent); for
    // old pixels with no type, the most recent send of anything.
    const sentTimes = (prefix
      ? [lead?.[`${prefix}SentAt`], prefix === 'coldEmail' ? lead?.coldEmailResentAt : null]
      : [lead?.coldEmailSentAt, lead?.coldEmailResentAt, lead?.outdatedMockupSentAt, lead?.reminderEmailSentAt, lead?.onboardingSentAt, lead?.onboardingReminderSentAt]
    ).filter(Boolean).map((d) => new Date(d).getTime());
    const sentAt = sentTimes.length ? Math.max(...sentTimes) : null;
    if (lead && isLikelyHumanOpen(req, sentAt)) {
      const update = { opened: true, openedAt: new Date() };
      if (prefix) {
        update[`${prefix}Opened`] = true;
        update[`${prefix}OpenedAt`] = new Date();
      }
      await Lead.findByIdAndUpdate(req.params.id, update);
      if (!req.query.type || req.query.type === 'cold') await creditLeadCampaignSend(req.params.id, 'opened');
    }
  } catch (error) {
    console.error('Could not record email open', error);
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.send(TRACKING_PIXEL);
});

app.get('/api/crm/leads/:id/track/click', async (req, res) => {
  const target = typeof req.query.u === 'string' ? req.query.u : '';
  try {
    const update = { clicked: true, clickedAt: new Date() };
    const prefix = EMAIL_TYPE_FIELD_PREFIX[req.query.type];
    if (prefix) {
      update[`${prefix}Clicked`] = true;
      update[`${prefix}ClickedAt`] = new Date();
    }
    await Lead.findByIdAndUpdate(req.params.id, update);
    if (!req.query.type || req.query.type === 'cold') await creditLeadCampaignSend(req.params.id, 'clicked');
  } catch (error) {
    console.error('Could not record link click', error);
  }
  if (!target) {
    return res.redirect(302, SITE_URL);
  }
  res.redirect(302, target);
});

app.get('/api/crm/leads/:id/sent-email', sms.requireAdmin, async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) {
      return res.status(404).json({ ok: false, message: 'Lead not found.' });
    }

    const prefix = EMAIL_TYPE_FIELD_PREFIX[req.query.type];
    if (!prefix) {
      return res.status(400).json({ ok: false, message: 'Unknown email type.' });
    }

    const html = lead[`${prefix}Html`];
    if (!html) {
      return res.status(404).json({ ok: false, message: 'No sent email on file for this lead yet.' });
    }

    // The stored HTML is the exact snapshot that was emailed, tracking
    // included — see untrackedPreviewHtml for why the preview strips it.
    const previewHtml = untrackedPreviewHtml(html);

    const result = {
      subject: lead[`${prefix}Subject`] || '',
      html: previewHtml,
      sentAt: lead[`${prefix}SentAt`] || null,
      opened: Boolean(lead[`${prefix}Opened`]),
      openedAt: lead[`${prefix}OpenedAt`] || null,
      clicked: Boolean(lead[`${prefix}Clicked`]),
      clickedAt: lead[`${prefix}ClickedAt`] || null,
      resendStatus: null
    };

    // Best-effort — pull live delivery status from Resend if we have an id
    // for this send. Opens/clicks above are our own tracking and are the
    // reliable numbers; this is supplementary (e.g. delivered/bounced).
    const resendId = lead[`${prefix}ResendId`];
    if (resend && resendId) {
      try {
        const remote = await resend.emails.get(resendId);
        result.resendStatus = remote?.data || remote || null;
      } catch (resendError) {
        console.error('Could not fetch Resend email status', resendError);
      }
    }

    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('Could not fetch sent email', error);
    res.status(500).json({ ok: false, message: 'Could not fetch sent email.' });
  }
});

app.post('/api/onboarding/submit', uploadOnboardingFiles, async (req, res) => {
  try {
    const payload = {
      clientName: req.body.clientName || '',
      businessName: req.body.businessName || '',
      email: req.body.email || '',
      phone: req.body.phone || '',
      website: req.body.website || '',
      businessType: req.body.businessType || '',
      location: req.body.location || '',
      address: req.body.address || '',
      city: req.body.city || '',
      state: req.body.state || '',
      zipCode: req.body.zipCode || '',
      country: req.body.country || '',
      businessHours: req.body.businessHours || '',
      servicesArea: req.body.servicesArea || '',
      businessDescription: req.body.businessDescription || '',
      bio: req.body.bio || '',
      servicesOffered: (req.body.servicesOffered || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
      audience: req.body.audience || '',
      goals: req.body.goals || '',
      offers: req.body.offers || '',
      budget: req.body.budget || '',
      timeline: req.body.timeline || '',
      colorScheme: req.body.colorScheme || '',
      domainName: req.body.domainName || '',
      domainStatus: req.body.domainStatus || '',
      domainDetails: req.body.domainDetails || '',
      pageNames: req.body.pageNames || '',
      socialInstagram: req.body.socialInstagram || '',
      socialTiktok: req.body.socialTiktok || '',
      socialYoutube: req.body.socialYoutube || '',
      socialFacebook: req.body.socialFacebook || '',
      socialTwitter: req.body.socialTwitter || '',
      socialOther: req.body.socialOther || '',
      references: req.body.references || '',
      notes: req.body.notes || '',
      googleBusinessCategory: req.body.googleBusinessCategory || '',
      googleBusinessKeywords: req.body.googleBusinessKeywords || '',
      googleBusinessServices: req.body.googleBusinessServices || '',
      googleBusinessPhotos: req.body.googleBusinessPhotos || '',
      googleBusinessReviews: req.body.googleBusinessReviews || '',
      googleBusinessQuestions: req.body.googleBusinessQuestions || '',
      googleBusinessVerification: req.body.googleBusinessVerification || '',
      attachments: toAttachments(req.files?.files),
      logoAttachments: toAttachments(req.files?.logoFiles)
    };

    const client = await OnboardingClient.create(payload);
    await syncWebsiteClientFromOnboarding(payload);
    res.status(201).json({ ok: true, client });
  } catch (error) {
    console.error('Onboarding submission failed', error);
    res.status(500).json({ ok: false, message: 'Could not save onboarding request.' });
  }
});

app.get('/api/onboarding/clients', sms.requireAdmin, async (_req, res) => {
  try {
    const clients = await OnboardingClient.find().sort({ createdAt: -1 });
    res.json({ ok: true, clients });
  } catch (error) {
    console.error('Could not fetch clients', error);
    res.status(500).json({ ok: false, message: 'Could not fetch onboarding clients.' });
  }
});

app.get('/api/onboarding/clients/lookup', async (req, res) => {
  try {
    const email = (req.query.email || '').toString().trim();
    if (!email) {
      return res.status(400).json({ ok: false, message: 'Email is required.' });
    }
    const escapedEmail = email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const client = await OnboardingClient.findOne({ email: new RegExp(`^${escapedEmail}$`, 'i') }).sort({ createdAt: -1 });
    if (!client) {
      return res.status(404).json({ ok: false, message: 'No submission found for that email.' });
    }
    res.json({ ok: true, client });
  } catch (error) {
    console.error('Could not look up client', error);
    res.status(500).json({ ok: false, message: 'Could not look up onboarding submission.' });
  }
});

app.get('/api/onboarding/clients/:id', async (req, res) => {
  try {
    const client = await OnboardingClient.findById(req.params.id);
    if (!client) {
      return res.status(404).json({ ok: false, message: 'Client not found.' });
    }
    res.json({ ok: true, client });
  } catch (error) {
    console.error('Could not fetch client', error);
    res.status(500).json({ ok: false, message: 'Could not fetch client details.' });
  }
});

app.put('/api/onboarding/clients/:id', uploadOnboardingFiles, async (req, res) => {
  try {
    const client = await OnboardingClient.findById(req.params.id);
    if (!client) {
      return res.status(404).json({ ok: false, message: 'Client not found.' });
    }

    const fields = [
      'clientName', 'businessName', 'email', 'phone', 'website', 'businessType',
      'location', 'address', 'city', 'state', 'zipCode', 'country', 'businessHours',
      'servicesArea', 'businessDescription', 'bio', 'audience', 'goals', 'offers',
      'budget', 'timeline', 'colorScheme', 'domainName', 'domainStatus', 'domainDetails',
      'pageNames', 'socialInstagram', 'socialTiktok', 'socialYoutube', 'socialFacebook',
      'socialTwitter', 'socialOther', 'references', 'notes', 'googleBusinessCategory',
      'googleBusinessKeywords', 'googleBusinessServices', 'googleBusinessPhotos',
      'googleBusinessReviews', 'googleBusinessQuestions', 'googleBusinessVerification'
    ];
    fields.forEach((field) => {
      if (req.body[field] !== undefined) {
        client[field] = req.body[field];
      }
    });

    if (req.body.servicesOffered !== undefined) {
      client.servicesOffered = req.body.servicesOffered
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    }

    client.attachments.push(...toAttachments(req.files?.files));
    client.logoAttachments.push(...toAttachments(req.files?.logoFiles));

    await client.save();
    await syncWebsiteClientFromOnboarding(client);
    res.json({ ok: true, client });
  } catch (error) {
    console.error('Could not update client', error);
    res.status(500).json({ ok: false, message: 'Could not update onboarding submission.' });
  }
});

app.get('/api/onboarding/clients/:id/download-all', sms.requireAdmin, async (req, res) => {
  try {
    const client = await OnboardingClient.findById(req.params.id);
    if (!client) {
      return res.status(404).json({ ok: false, message: 'Client not found.' });
    }

    const zip = new AdmZip();
    client.attachments.forEach((attachment) => {
      zip.addFile(attachment.originalName || attachment.filename, Buffer.from(attachment.data));
    });
    client.logoAttachments.forEach((attachment) => {
      zip.addFile(`logo-${attachment.originalName || attachment.filename}`, Buffer.from(attachment.data));
    });

    const zipBuffer = zip.toBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${client.businessName || client.clientName || 'client'}-files.zip"`);
    res.send(zipBuffer);
  } catch (error) {
    console.error('Could not zip attachments', error);
    res.status(500).json({ ok: false, message: 'Could not download attachments.' });
  }
});

app.get('/api/onboarding/clients/:clientId/files/:attachmentId', async (req, res) => {
  try {
    const client = await OnboardingClient.findById(req.params.clientId);
    if (!client) {
      return res.status(404).json({ ok: false, message: 'Client not found.' });
    }

    const attachment = client.attachments.id(req.params.attachmentId) || client.logoAttachments.id(req.params.attachmentId);
    if (!attachment) {
      return res.status(404).json({ ok: false, message: 'Attachment not found.' });
    }

    res.setHeader('Content-Type', attachment.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${attachment.originalName || attachment.filename}"`);
    res.send(Buffer.from(attachment.data));
  } catch (error) {
    console.error('Could not download attachment', error);
    res.status(500).json({ ok: false, message: 'Could not download attachment.' });
  }
});

app.delete('/api/onboarding/clients/:clientId/files/:attachmentId', async (req, res) => {
  try {
    const client = await OnboardingClient.findById(req.params.clientId);
    if (!client) {
      return res.status(404).json({ ok: false, message: 'Client not found.' });
    }

    client.attachments = client.attachments.filter((attachment) => attachment._id.toString() !== req.params.attachmentId);
    client.logoAttachments = client.logoAttachments.filter((attachment) => attachment._id.toString() !== req.params.attachmentId);
    await client.save();
    res.json({ ok: true, client });
  } catch (error) {
    console.error('Could not delete attachment', error);
    res.status(500).json({ ok: false, message: 'Could not delete attachment.' });
  }
});

app.delete('/api/onboarding/clients/:id', sms.requireAdmin, async (req, res) => {
  try {
    const deleted = await OnboardingClient.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return res.status(404).json({ ok: false, message: 'Client not found.' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('Could not delete client', error);
    res.status(500).json({ ok: false, message: 'Could not delete client.' });
  }
});

// ── Site analytics (first-party) ───────────────────────────────────────────
// Same idea as the client sites' "Site Activity": enigma-labs.com records its
// own page views and link clicks here (src/analytics.ts), and form
// submissions are recorded server-side by the form handlers themselves, so
// the admin can see traffic without depending on GA/Meta.
const SITE_EVENT_TYPES = ['page_view', 'phone_click', 'email_click', 'social_click', 'form_view', 'form_submit'];
const siteEventSchema = new mongoose.Schema({
  type: { type: String, enum: SITE_EVENT_TYPES, required: true },
  // e.g. social platform, or form name (mockup / audit / newsletter / contact)
  label: String,
  path: String,
  // Anonymous random ID kept in the visitor's localStorage — only used to
  // count unique visitors, never tied to a person.
  visitorId: String,
  // Referring site's hostname (page views from another site only).
  referrer: String,
  device: { type: String, enum: ['mobile', 'tablet', 'desktop'] },
  createdAt: { type: Date, default: Date.now, index: true }
});
siteEventSchema.index({ type: 1, createdAt: -1 });
const SiteEvent = mongoose.model('SiteEvent', siteEventSchema, 'site_events');

const BOT_UA = /bot|crawl|spider|slurp|facebookexternalhit|headless|lighthouse|preview|monitor|curl|wget|python|axios/i;
const ANALYTICS_TZ = 'America/New_York';

const clip = (value, max) => String(value || '').slice(0, max);

// Form submissions, recorded from the form handlers after spam checks pass.
async function recordFormSubmit(label, req) {
  try {
    let path = '';
    try {
      path = new URL(req.get('referer') || '').pathname;
    } catch (_) {
      path = '';
    }
    await SiteEvent.create({ type: 'form_submit', label, path: clip(path, 200) });
  } catch (error) {
    console.error('Could not record form submission event', error);
  }
}

app.post('/api/site-events', async (req, res) => {
  try {
    if (BOT_UA.test(req.get('user-agent') || '')) return res.status(204).end();
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const type = String(body.type || '');
    // form_submit is server-recorded only, so the public endpoint can't fake it.
    if (!SITE_EVENT_TYPES.includes(type) || type === 'form_submit') {
      return res.status(400).json({ ok: false, message: 'Invalid event.' });
    }
    const path = clip(body.path, 200);
    if (!path.startsWith('/') || path.toLowerCase().startsWith('/admin')) return res.status(204).end();
    const visitorId = String(body.visitorId || '');
    const referrer = String(body.referrer || '').toLowerCase().replace(/^www\./, '');
    await SiteEvent.create({
      type,
      label: clip(body.label, 60),
      path,
      ...(/^[a-z0-9-]{8,40}$/i.test(visitorId) ? { visitorId } : {}),
      ...(/^[a-z0-9.-]{3,100}$/.test(referrer) && !referrer.endsWith('enigma-labs.com') ? { referrer } : {}),
      ...(['mobile', 'tablet', 'desktop'].includes(body.device) ? { device: body.device } : {})
    });
    res.status(201).json({ ok: true });
  } catch (error) {
    console.error('Could not record site event', error);
    res.status(500).json({ ok: false, message: 'Could not record event.' });
  }
});

// ?days=N (0 = all time, default 30) and optional ?path=/tech to scope
// everything to one page.
app.get('/api/site-analytics', sms.requireAdmin, async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 0, 0), 3650);
    const pathFilter = clip(req.query.path, 200);
    const match = {
      ...(days ? { createdAt: { $gte: new Date(Date.now() - days * 86400000) } } : {}),
      ...(pathFilter ? { path: pathFilter } : {})
    };
    const views = { ...match, type: 'page_view' };
    const countBy = (filter, field, limit = 10) =>
      SiteEvent.aggregate([
        { $match: filter },
        { $group: { _id: `$${field}`, n: { $sum: 1 }, visitors: { $addToSet: '$visitorId' } } },
        { $sort: { n: -1 } },
        { $limit: limit },
        { $project: { _id: 0, label: { $ifNull: ['$_id', ''] }, count: '$n', visitors: { $size: '$visitors' } } }
      ]);

    const [typeGroups, visitorGroups, daily, pages, referrers, devices, social, forms, allPages] = await Promise.all([
      SiteEvent.aggregate([{ $match: match }, { $group: { _id: '$type', n: { $sum: 1 } } }]),
      SiteEvent.aggregate([{ $match: { ...views, visitorId: { $exists: true } } }, { $group: { _id: '$visitorId' } }, { $count: 'n' }]),
      SiteEvent.aggregate([
        { $match: views },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: ANALYTICS_TZ } },
            pageViews: { $sum: 1 },
            visitors: { $addToSet: '$visitorId' }
          }
        },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, date: '$_id', pageViews: 1, visitors: { $size: '$visitors' } } }
      ]),
      countBy(views, 'path', 12),
      countBy({ ...views, referrer: { $exists: true } }, 'referrer', 10),
      countBy({ ...views, device: { $exists: true } }, 'device', 3),
      countBy({ ...match, type: 'social_click' }, 'label', 10),
      SiteEvent.aggregate([
        { $match: { ...match, type: { $in: ['form_view', 'form_submit'] } } },
        { $group: { _id: { label: '$label', type: '$type' }, n: { $sum: 1 } } }
      ]),
      // Page list for the filter dropdown — always the full range, unfiltered.
      SiteEvent.distinct('path', { type: 'page_view' })
    ]);

    const byType = Object.fromEntries(typeGroups.map((g) => [g._id, g.n]));
    const formMap = {};
    forms.forEach((g) => {
      const label = g._id.label || 'other';
      formMap[label] = formMap[label] || { label, views: 0, submits: 0 };
      formMap[label][g._id.type === 'form_view' ? 'views' : 'submits'] = g.n;
    });

    res.json({
      ok: true,
      days,
      path: pathFilter,
      totals: {
        visitors: visitorGroups[0]?.n || 0,
        pageViews: byType.page_view || 0,
        formSubmits: byType.form_submit || 0,
        phoneClicks: byType.phone_click || 0,
        emailClicks: byType.email_click || 0,
        socialClicks: byType.social_click || 0
      },
      daily,
      pages,
      referrers,
      devices,
      social,
      forms: Object.values(formMap).sort((a, b) => b.submits - a.submits || b.views - a.views),
      allPages: allPages.filter(Boolean).sort()
    });
  } catch (error) {
    console.error('Could not load site analytics', error);
    res.status(500).json({ ok: false, message: 'Could not load site analytics.' });
  }
});

// ── Google Analytics 4 + Meta Pixel reports ──────────────────────────────
// Pulled live from each platform's reporting API. Needs, in this project's
// Vercel env:
//   GA4:  GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_SERVICE_ACCOUNT_KEY, GA4_PROPERTY_ID
//         (and that service account added as a Viewer on the GA4 property)
//   Meta: META_ACCESS_TOKEN (a system-user token with ads_read), optional
//         META_PIXEL_ID (defaults to the site's pixel)
// Each source reports independently so one misconfigured account doesn't
// hide the other.
const META_PIXEL_ID = process.env.META_PIXEL_ID || '2094726328099929';

let googleTokenCache = { token: '', expiresAt: 0 };
async function getGoogleAccessToken() {
  if (googleTokenCache.token && googleTokenCache.expiresAt > Date.now() + 60000) return googleTokenCache.token;
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = (process.env.GOOGLE_SERVICE_ACCOUNT_KEY || '').replace(/\\n/g, '\n');
  if (!email || !key) return '';
  const now = Math.floor(Date.now() / 1000);
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: email,
    scope: 'https://www.googleapis.com/auth/analytics.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  })}`;
  const signature = require('crypto').createSign('RSA-SHA256').update(unsigned).sign(key).toString('base64url');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` })
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error(`Google sign-in failed: ${data.error_description || data.error || response.status}`);
  googleTokenCache = { token: data.access_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000 };
  return data.access_token;
}

async function runGaReport(token, body) {
  const response = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${process.env.GA4_PROPERTY_ID}:runReport`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `GA report failed (${response.status})`);
  return (data.rows || []).map((row) => ({
    dims: (row.dimensionValues || []).map((d) => d.value),
    metrics: (row.metricValues || []).map((m) => Number(m.value))
  }));
}

async function getGaReport(days) {
  const token = await getGoogleAccessToken();
  const dateRanges = [{ startDate: `${days}daysAgo`, endDate: 'today' }];
  const top = async (dimension, metric, limit) =>
    (await runGaReport(token, {
      dateRanges,
      dimensions: [{ name: dimension }],
      metrics: [{ name: metric }],
      orderBys: [{ metric: { metricName: metric }, desc: true }],
      limit
    }))
      .map((r) => ({ label: r.dims[0], count: r.metrics[0] }))
      .filter((r) => r.label && r.label !== '(not set)');

  const [totals, daily, pages, channels, sources, countries, cities, devices, events] = await Promise.all([
    runGaReport(token, {
      dateRanges,
      metrics: [{ name: 'activeUsers' }, { name: 'newUsers' }, { name: 'sessions' }, { name: 'screenPageViews' }, { name: 'engagementRate' }, { name: 'keyEvents' }]
    }),
    runGaReport(token, {
      dateRanges,
      dimensions: [{ name: 'date' }],
      metrics: [{ name: 'activeUsers' }, { name: 'sessions' }],
      orderBys: [{ dimension: { dimensionName: 'date' } }]
    }),
    top('pagePath', 'screenPageViews', 12),
    top('sessionDefaultChannelGroup', 'sessions', 8),
    top('sessionSource', 'sessions', 10),
    top('country', 'activeUsers', 8),
    top('city', 'activeUsers', 8),
    top('deviceCategory', 'activeUsers', 3),
    top('eventName', 'eventCount', 15)
  ]);
  const t = totals[0]?.metrics || [0, 0, 0, 0, 0, 0];
  return {
    totals: { users: t[0], newUsers: t[1], sessions: t[2], pageViews: t[3], engagementRate: t[4], keyEvents: t[5] },
    daily: daily.map((r) => ({
      date: `${r.dims[0].slice(0, 4)}-${r.dims[0].slice(4, 6)}-${r.dims[0].slice(6, 8)}`,
      users: r.metrics[0],
      sessions: r.metrics[1]
    })),
    pages,
    channels,
    sources,
    countries,
    cities,
    devices,
    events
  };
}

async function getMetaPixelReport(days) {
  const end = Math.floor(Date.now() / 1000);
  const start = end - days * 86400;
  const stats = async (aggregation) => {
    const url = new URL(`https://graph.facebook.com/v21.0/${META_PIXEL_ID}/stats`);
    url.search = new URLSearchParams({
      aggregation,
      start_time: String(start),
      end_time: String(end),
      access_token: process.env.META_ACCESS_TOKEN
    }).toString();
    const response = await fetch(url);
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error?.message || `Meta request failed (${response.status})`);
    return data.data || [];
  };

  const [byEvent, byUrl, byDevice] = await Promise.all([
    stats('event'),
    stats('url').catch(() => []),
    stats('device_type').catch(() => [])
  ]);

  // Buckets come back hourly; roll them up into totals and per-day counts.
  const dayKey = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: ANALYTICS_TZ });
  const totals = {};
  const dailyMap = {};
  byEvent.forEach((bucket) => {
    const day = dayKey(bucket.start_time);
    (bucket.data || []).forEach(({ value, count }) => {
      totals[value] = (totals[value] || 0) + Number(count || 0);
      dailyMap[day] = dailyMap[day] || {};
      dailyMap[day][value] = (dailyMap[day][value] || 0) + Number(count || 0);
    });
  });
  const rollUp = (buckets, clean = (v) => v) => {
    const out = {};
    buckets.forEach((bucket) =>
      (bucket.data || []).forEach(({ value, count }) => {
        const key = clean(value);
        if (key) out[key] = (out[key] || 0) + Number(count || 0);
      })
    );
    return Object.entries(out)
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count);
  };
  const urlPath = (value) => {
    try {
      return new URL(value).pathname;
    } catch (_) {
      return value;
    }
  };

  return {
    pixelId: META_PIXEL_ID,
    events: Object.entries(totals)
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count),
    daily: Object.keys(dailyMap)
      .sort()
      .map((date) => ({ date, counts: dailyMap[date] })),
    urls: rollUp(byUrl, urlPath).slice(0, 12),
    devices: rollUp(byDevice).slice(0, 6)
  };
}

app.get('/api/marketing-analytics', sms.requireAdmin, async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 28, 1), 365);
  const section = async (configured, missing, load) => {
    if (!configured) return { connected: false, missing };
    try {
      return { connected: true, data: await load() };
    } catch (error) {
      return { connected: true, error: error.message };
    }
  };
  const gaMissing = ['GOOGLE_SERVICE_ACCOUNT_EMAIL', 'GOOGLE_SERVICE_ACCOUNT_KEY', 'GA4_PROPERTY_ID'].filter((k) => !process.env[k]);
  const metaMissing = ['META_ACCESS_TOKEN'].filter((k) => !process.env[k]);
  const [ga, meta] = await Promise.all([
    section(!gaMissing.length, gaMissing, () => getGaReport(days)),
    section(!metaMissing.length, metaMissing, () => getMetaPixelReport(days))
  ]);
  res.json({
    ok: true,
    days,
    serviceAccountEmail: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '',
    ga,
    meta
  });
});

let connectPromise = null;

function connectDatabase() {
  if (mongoose.connection.readyState === 1) {
    return Promise.resolve();
  }
  if (connectPromise) {
    return connectPromise;
  }

  const mongoUri = process.env.MONGO_URI || process.env.ENIGMA_MONGODB_URI || process.env.REACT_APP_MONGO_URI || 'mongodb://127.0.0.1:27017/enigma';
  // Running as a Vercel serverless function — function timeouts (10-60s) are
  // far shorter than Mongoose's 30s default server-selection timeout plus
  // the time it takes to boot an in-memory Mongo binary, so on Vercel we
  // fail fast and skip the (ephemeral, non-persistent, and slow) in-memory
  // fallback entirely rather than silently hanging until the request times out.
  const isServerless = Boolean(process.env.VERCEL);

  connectPromise = mongoose.connect(mongoUri, { dbName: 'enigma', serverSelectionTimeoutMS: 5000 })
    .then(() => {
      console.log('MongoDB connected to the enigma database.');
    })
    .catch(async (error) => {
      if (isServerless) {
        console.error('MongoDB connection failed on Vercel — check that ENIGMA_MONGODB_URI is correct and that the database allows connections from Vercel (e.g. Atlas Network Access set to allow all IPs).', error.message);
        connectPromise = null;
        throw error;
      }
      console.warn('Primary MongoDB connection failed. Trying in-memory fallback (local dev only).', error.message);
      let MongoMemoryServer;
      try {
        ({ MongoMemoryServer } = require('mongodb-memory-server'));
      } catch (requireError) {
        console.error('In-memory MongoDB fallback unavailable — run `npm install --no-save mongodb-memory-server` locally, or set MONGO_URI to a real database.', requireError.message);
        throw error;
      }
      mongoServer = await MongoMemoryServer.create();
      await mongoose.connect(mongoServer.getUri(), { dbName: 'enigma' });
      console.log('Connected to in-memory MongoDB fallback.');
    })
    .catch((fallbackError) => {
      console.error('MongoDB connection failed. Please set MONGO_URI.', fallbackError.message);
      connectPromise = null;
      throw fallbackError;
    });

  return connectPromise;
}

if (require.main === module) {
  connectDatabase().then(() => {
    app.listen(port, () => {
      console.log(`Onboarding server listening on port ${port}`);
    });
  });
}

module.exports = { app, connectDatabase };
