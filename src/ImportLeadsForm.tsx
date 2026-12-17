import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Col, Dropdown, DropdownButton, Form, Row, Table } from 'react-bootstrap';
import axios from 'axios';
import * as XLSX from 'xlsx';

const API_BASE_URL = `${process.env.REACT_APP_API_BASE_URL || ''}/api`;

type ParsedLead = {
  businessName: string;
  contactName: string;
  phone: string;
  instagram: string;
  instagramNotFound: boolean;
  email: string;
  emailNotFound: boolean;
  website: string;
  googleBusinessUrl: string;
  otherLink: string;
  outdatedWebsite: boolean;
  city: string;
  industry: string;
  notes: string;
  coldEmailSent: boolean;
  dmSent: boolean;
  called: boolean;
  declined: boolean;
};

const emptyManualForm: ParsedLead = {
  businessName: '',
  contactName: '',
  phone: '',
  instagram: '',
  instagramNotFound: false,
  email: '',
  emailNotFound: false,
  website: '',
  googleBusinessUrl: '',
  otherLink: '',
  outdatedWebsite: false,
  city: '',
  industry: '',
  notes: '',
  coldEmailSent: false,
  dmSent: false,
  called: false,
  declined: false
};

// Shown until the real list loads from the database (which also includes
// every industry ever typed/pasted in, not just these defaults).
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

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const EMAIL_REGEX_GLOBAL = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

// A cell can hold more than one address (comma, semicolon, or "/" separated).
// Pull out every valid-looking email and rejoin them canonically.
const normalizeEmailList = (raw: string): string => {
  const matches = raw.match(EMAIL_REGEX_GLOBAL);
  return matches ? matches.join(', ') : '';
};
const URL_REGEX = /https?:\/\/[^\s,]+/i;
// A link written without http(s)://, e.g. "yelp.com/biz/joes-pizza" or
// "www.facebook.com/joespizza".
const BARE_LINK_REGEX = /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i;
// Google Business Profile / Google Maps links in all their shapes.
const GOOGLE_BUSINESS_REGEX = /(^|\/\/|\.)(maps\.app\.goo\.gl|goo\.gl\/maps|g\.page|business\.google\.com|share\.google|maps\.google\.[a-z.]+)|google\.[a-z.]+\/(maps|search)|[?&]cid=\d|g\.co\/kgs/i;
const INSTAGRAM_LINK_REGEX = /(^|\/\/|\.)(instagram\.com|instagr\.am)\//i;

// Pulls a link out of a cell: a full URL, or a bare one we give https:// to.
const extractLink = (raw: string): string => {
  const value = cleanValue(raw);
  if (!value) return '';
  // A whole cell is one link, so keep commas (Google Maps URLs have them).
  const urlMatch = value.match(/https?:\/\/\S+/i);
  if (urlMatch) return urlMatch[0];
  if (BARE_LINK_REGEX.test(value) && !value.includes('@')) return `https://${value.replace(/^\/+/, '')}`;
  return '';
};

// Listing/social platforms — a link to one of these is a profile, not the
// business's own website.
const OTHER_PLATFORM_REGEX = /(^|\/\/|\.)(yelp\.[a-z.]+|facebook\.com|fb\.com|fb\.me|m\.facebook\.com|tiktok\.com|x\.com|twitter\.com|linkedin\.com|nextdoor\.com|thumbtack\.com|angi\.com|homeadvisor\.com|bbb\.org|tripadvisor\.[a-z.]+|youtube\.com|linktr\.ee|threads\.net|pinterest\.com|houzz\.com|booksy\.com|vagaro\.com|styleseat\.com|opentable\.com|doordash\.com|ubereats\.com|grubhub\.com|squareup\.com|square\.site|wa\.me|whatsapp\.com)\b/i;

type LinkKind = 'googleBusinessUrl' | 'instagram' | 'otherLink';
const classifyProfileLink = (link: string): LinkKind => {
  if (GOOGLE_BUSINESS_REGEX.test(link)) return 'googleBusinessUrl';
  if (INSTAGRAM_LINK_REGEX.test(link)) return 'instagram';
  return 'otherLink';
};

// Puts a profile link (from a "Current link" / "Other link" style column)
// into the right field: Google Business/Maps -> Google Business, Instagram ->
// Instagram, anything else (Yelp, Facebook, TikTok...) -> Other Link. Never
// overwrites a field that already has a value.
const assignProfileLink = (lead: ParsedLead, raw: string) => {
  const link = extractLink(raw);
  if (!link) return;
  const kind = classifyProfileLink(link);
  if (kind === 'instagram') {
    if (!lead.instagram) {
      lead.instagram = link;
      lead.instagramNotFound = false;
    }
    return;
  }
  if (!lead[kind]) lead[kind] = link;
};
const IG_REGEX = /(instagram\.com\/[A-Za-z0-9_.]+|@[A-Za-z0-9_.]{2,30})/i;
// A cell that is only a phone number (optionally "tel:" / an extension).
// PHONE_REGEX alone matches a number anywhere inside a longer cell, which is
// how a whole unsplit line ("Joe's Plumbing  Joe  (305) 555-1234") used to
// land in Phone.
const PHONE_ONLY_REGEX = /^(tel:)?\s*\+?[\d\s().-]{7,}(\s*(x|ext\.?)\s*\d+)?$/i;
const isPhoneToken = (token: string) => PHONE_ONLY_REGEX.test(token) && token.replace(/\D/g, '').length >= 7;
// Things that can sit inside a longer chunk of text and be pulled out of it:
// emails, links, and 10/11-digit US-style phone numbers.
const EMBEDDED_VALUE_REGEX = new RegExp(
  [
    '[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}',
    'https?:\\/\\/\\S+',
    '(?:\\+?1[\\s.-]?)?\\(?\\d{3}\\)?[\\s.-]?\\d{3}[\\s.-]?\\d{4}'
  ].join('|'),
  'g'
);
// Column breaks inside an unsplit line: 2+ spaces, or " | ", " • ", " - ".
const SOFT_SEPARATOR_REGEX = /\s{2,}|\s*[|•·]\s*|\s+[-–—]\s+/;
// Checkbox-style tracker values (DM / Called / Declined...) — without a header
// there's no telling which tracker they belong to, so they're ignored.
const BOOLEAN_TOKEN_REGEX = /^(true|false|yes|no)$/i;
// "Joe Smith", "María José", "Eric" — what a contact/owner name looks like.
const PERSON_NAME_REGEX = /^[A-Za-zÀ-ÿ'.-]+(\s+[A-Za-zÀ-ÿ'.-]+){0,3}$/;
const STATE_CODE_REGEX = /^[A-Z]{2}$/;

// Splits one pasted cell into separate values: embedded emails, links and
// phone numbers come out on their own, and the text around them is split on
// soft column breaks. "Joe's Plumbing - Joe - (305) 555-1234" becomes
// ["Joe's Plumbing", "Joe", "(305) 555-1234"].
const explodeToken = (raw: string): string[] => {
  const token = String(raw ?? '').trim();
  if (!token) return [];
  const pieces: string[] = [];
  const pushText = (text: string) =>
    text
      .split(SOFT_SEPARATOR_REGEX)
      .map((part) => part.replace(/^[\s,;:|•·-]+|[\s,;:|•·-]+$/g, '').trim())
      .filter(Boolean)
      .forEach((part) => pieces.push(part));
  let last = 0;
  const finder = new RegExp(EMBEDDED_VALUE_REGEX.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = finder.exec(token)) !== null) {
    pushText(token.slice(last, match.index));
    pieces.push(match[0].replace(/[),.;]+$/, ''));
    last = match.index + match[0].length;
  }
  pushText(token.slice(last));
  return pieces;
};
// Matches a "City, ST" style token, e.g. "Miami, FL" or "New York, NY".
const CITY_STATE_REGEX = /^[A-Za-z\s.'-]+,\s*[A-Za-z]{2}$/;
// A bare domain with no http(s):// prefix, e.g. "hgrgroup.us" — common in
// scraped lead sheets that dropped the protocol. Deliberately excludes
// anything with an @ (already claimed by the email check by this point) or
// spaces (so it never eats a multi-word business/industry name).
const BARE_DOMAIN_REGEX = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i;
// A bare Instagram handle with no "@" or "instagram.com/" — the other common
// scraped shape (e.g. "hgrgroup_gc"). Restricted to all-lowercase so it
// doesn't swallow a Title-Case business/industry value sitting in the same
// unlabeled column.
const LOWERCASE_HANDLE_REGEX = /^[a-z][a-z0-9_.]{1,29}$/;
// Common "no value" placeholders used in spreadsheet exports.
const BLANK_PLACEHOLDER_REGEX = /^-+$|^n\/?a$/i;
// A bare dash specifically (not "n/a") — in the Instagram column this means
// "already searched, no account exists," not just "unknown."
const DASH_ONLY_REGEX = /^-+$/;

const cleanValue = (value: unknown): string => {
  const trimmed = String(value ?? '').trim();
  return BLANK_PLACEHOLDER_REGEX.test(trimmed) ? '' : trimmed;
};

// Explicit negatives — "No", "FALSE", "N", "0" — must not count as a mark in
// a checkbox-style column (Decline/DM/Called/email-tracker), even though the
// cell isn't blank. Excel booleans also come through as real `false` values.
const FALSE_TOKEN_REGEX = /^(no|n|false|0|off)$/i;
// Tracker columns (Called, DM) only count as done for a clear yes — "Not called",
// "-", "No answer", "N/A" or free-text notes must not mark a lead as contacted.
const YES_TOKEN_REGEX = /^(yes|y|true|1|x|✓|✔|✅|☑|done|called|sent|dm'?d|dmed|contacted)$/i;
const isYes = (raw: unknown): boolean => {
  if (typeof raw === 'boolean') return raw;
  return YES_TOKEN_REGEX.test(cleanValue(raw));
};
const isMarked = (raw: unknown): boolean => {
  if (typeof raw === 'boolean') return raw;
  const value = cleanValue(raw);
  return value !== '' && !FALSE_TOKEN_REGEX.test(value);
};

// Best-effort classification of a row of unlabeled tokens (pasted text, or a
// spreadsheet row whose headers we didn't recognize) into lead fields.
// knownIndustries is the same list the Industry field's datalist offers
// (defaults + every value ever saved) — without it, a bare token like
// "Construction" is indistinguishable from a business/contact name and used
// to just fall into the leftover bucket below, which is exactly how an
// industry value was ending up saved in Comments instead of Industry.
function detectLeadFromTokens(tokens: string[], knownIndustries: string[] = []): ParsedLead {
  const result: ParsedLead = { ...emptyManualForm };
  // Leftover text with its position, so the token right after the business
  // name can be read as the contact name (the Add Lead form's order:
  // Business Name, Contact, Phone, ...).
  const leftover: { token: string; pos: number }[] = [];
  const industryLookup = new Set(knownIndustries.map((industry) => industry.trim().toLowerCase()));

  // Blank cells keep their slot ("" placeholders) so positions stay true to
  // the pasted columns.
  const expanded: string[] = [];
  for (const raw of tokens) {
    const value = cleanValue(raw);
    if (!value) {
      expanded.push('');
      continue;
    }
    expanded.push(...explodeToken(value));
  }
  // A comma-split "Miami" + "FL" goes back together as the city.
  for (let i = 0; i < expanded.length - 1; i++) {
    if (STATE_CODE_REGEX.test(expanded[i + 1]) && /^[A-Za-z][A-Za-z\s.'-]*$/.test(expanded[i]) && !industryLookup.has(expanded[i].toLowerCase())) {
      expanded.splice(i, 2, `${expanded[i]}, ${expanded[i + 1]}`);
    }
  }

  for (let pos = 0; pos < expanded.length; pos++) {
    const token = cleanValue(expanded[pos]);
    if (!token) continue;
    if (BOOLEAN_TOKEN_REGEX.test(token)) continue;

    const emailMatch = token.match(EMAIL_REGEX);
    if (!result.email && emailMatch) {
      result.email = emailMatch[0];
      continue;
    }

    if (!result.instagram && IG_REGEX.test(token)) {
      result.instagram = token.replace(/^@+/, '');
      continue;
    }

    // Google Business/Maps and social/listing links (Yelp, Facebook...)
    // aren't the business's own website.
    const tokenLink = extractLink(token);
    if (tokenLink && (GOOGLE_BUSINESS_REGEX.test(tokenLink) || OTHER_PLATFORM_REGEX.test(tokenLink))) {
      const kind = classifyProfileLink(tokenLink);
      if (kind !== 'instagram' && !result[kind]) {
        result[kind] = tokenLink;
        continue;
      }
    }

    const urlMatch = token.match(URL_REGEX);
    if (!result.website && urlMatch && !/instagram\.com/i.test(token)) {
      result.website = urlMatch[0];
      continue;
    }

    if (!result.website && BARE_DOMAIN_REGEX.test(token)) {
      result.website = token;
      continue;
    }

    if (!result.city && CITY_STATE_REGEX.test(token)) {
      result.city = token;
      continue;
    }

    if (!result.phone && isPhoneToken(token)) {
      result.phone = token;
      continue;
    }

    if (!result.instagram && LOWERCASE_HANDLE_REGEX.test(token)) {
      result.instagram = token;
      continue;
    }

    if (!result.industry && industryLookup.has(token.toLowerCase())) {
      result.industry = token;
      continue;
    }

    leftover.push({ token, pos });
  }

  // Without a header row there's no reliable way to tell a business name
  // apart from an industry or contact name sitting in the same column
  // position. Previously every leftover token was joined into one string —
  // "HGR Group Construction Helena Nefiodow Febres" — silently merging
  // unrelated fields into Business Name. Safer default: only the first
  // leftover token becomes the business name; anything else lands in
  // Comments, where it's visible and easy to move to the right column in
  // the preview table instead of corrupting Business Name.
  // The value directly after the business name is the contact, when it
  // looks like a person's name (form order: Business Name, Contact, Phone).
  if (!result.businessName && leftover.length) {
    const [business, next, ...others] = leftover;
    result.businessName = business.token;
    const rest = others;
    if (next) {
      if (next.pos === business.pos + 1 && PERSON_NAME_REGEX.test(next.token)) result.contactName = next.token;
      else rest.unshift(next);
    }
    if (rest.length) {
      result.notes = [result.notes, rest.map((item) => item.token).join(' / ')].filter(Boolean).join(' / ');
    }
  }

  return result;
}

// Shared by file import and header-aware paste import. Spreadsheet exports
// from a manual outreach tracker often have header quirks a name-keyed
// object can't represent — most notably a separate "Cold Email" tracker
// column alongside the real "Email" address column (or, on older sheets,
// two columns both bare-named "Email"). Working from a raw grid (array of
// row arrays) keeps every column by index so duplicate/similar headers
// don't silently collide with each other.
function extractLeadsFromGrid(grid: any[][]): ParsedLead[] {
  if (!grid.length) return [];

  const headers = grid[0].map((header) => String(header ?? '').trim());
  const dataRows = grid.slice(1);

  const findIndices = (patterns: RegExp[]) =>
    headers.reduce<number[]>((acc, header, index) => {
      if (patterns.some((pattern) => pattern.test(header))) acc.push(index);
      return acc;
    }, []);

  // "Google Business", "GBP", "Google Maps"... — checked before Business so
  // a "Google Business Profile" column isn't read as the business name.
  const googleBusinessIdxs = findIndices([/google/i, /\bgbp\b/i, /\bgmb\b/i, /maps?\s*(link|url)?$/i]);
  const businessIdxs = findIndices([/business/i, /^name$/i, /company/i, /^(store|shop|brand|lead)(\s*name)?$/i]).filter((idx) => !googleBusinessIdxs.includes(idx));
  // Any other profile link: "Current Link", "Other Link", "Yelp", "Facebook",
  // "Social", "Profile", "Link"/"Links", "Source URL"...
  const otherLinkIdxs = findIndices([/link/i, /yelp/i, /facebook/i, /^fb$/i, /social/i, /profile/i, /listing/i, /source/i]).filter(
    (idx) => !googleBusinessIdxs.includes(idx)
  );
  const contactIdxs = findIndices([/owner/i, /contact/i]);
  const phoneIdxs = findIndices([/phone/i, /^tel/i, /mobile/i, /^cell/i, /number/i]);
  const igIdxs = findIndices([/instagram/i, /^ig$/i]).filter((idx) => !otherLinkIdxs.includes(idx));
  const emailIdxs = findIndices([/e-?mail/i]);
  // "Cold Email" is a dedicated tracker column, not a real address — pull it
  // out of the generic email match so it never gets mistaken for the actual
  // Email column (or vice versa) when both are present.
  const coldEmailIdxs = findIndices([/cold\s*email/i]);
  const realEmailIdxs = emailIdxs.filter((idx) => !coldEmailIdxs.includes(idx));
  const websiteIdxs = findIndices([/website/i, /^url$/i, /^site$/i, /^web$/i, /domain/i]).filter(
    (idx) => !otherLinkIdxs.includes(idx) && !googleBusinessIdxs.includes(idx)
  );
  const cityIdxs = findIndices([/city/i, /location/i, /town/i, /^area$/i, /neighborhood/i]);
  const industryIdxs = findIndices([/industry/i, /category/i, /^type$/i, /niche/i, /business\s*type/i, /vertical/i]);
  // "Business Type"/"Business Category" are the industry, not the name.
  for (let i = businessIdxs.length - 1; i >= 0; i--) if (industryIdxs.includes(businessIdxs[i])) businessIdxs.splice(i, 1);
  const notesIdxs = findIndices([/comment/i, /note/i]);
  const dmIdxs = findIndices([/^dms?(\s*sent)?\??$/i, /^direct messages?(\s*sent)?\??$/i]);
  // Only a column that is the Called tracker itself — not "Call Notes", "Callback", etc.
  const calledIdxs = findIndices([/^(called|call(ed)?\s*(status|\?)|phoned|already called)\??$/i]);
  const outdatedWebsiteIdxs = findIndices([/outdated/i]);

  const firstNonEmpty = (row: any[], idxs: number[]) => {
    for (const idx of idxs) {
      const value = cleanValue(row[idx]);
      if (value) return value;
    }
    return '';
  };

  return dataRows
    .map((row) => {
      // Among any columns named "Email" (excluding "Cold Email"), the real
      // address is whichever one actually contains an "@" for this row — if
      // there's no dedicated "Cold Email" column, any other "Email"-ish
      // column is treated as a legacy "did we email them" tracker instead.
      const emailIdx = realEmailIdxs.find((idx) => cleanValue(row[idx]).includes('@'));
      // A single cell may hold multiple addresses (e.g. "a@x.com, b@y.com") —
      // pull out every one rather than just the whole raw cell text.
      const email = emailIdx !== undefined ? normalizeEmailList(cleanValue(row[emailIdx])) : '';
      // A bare "-" in an Email column (when no real address was found) means
      // it was already searched and confirmed to not exist.
      const emailNotFound = !email && realEmailIdxs.some((idx) => DASH_ONLY_REGEX.test(String(row[idx] ?? '').trim()));
      const dmSent = dmIdxs.some((idx) => isYes(row[idx]));
      const called = calledIdxs.some((idx) => isYes(row[idx]));
      const outdatedWebsite = outdatedWebsiteIdxs.some((idx) => isMarked(row[idx]));

      // A bare "-" in the Instagram column means it was already searched and
      // confirmed to not exist — distinct from just being left blank.
      const igRaw = igIdxs.map((idx) => String(row[idx] ?? '').trim()).find((value) => value !== '') || '';
      const instagramNotFound = DASH_ONLY_REGEX.test(igRaw);
      const instagram = instagramNotFound ? '' : cleanValue(igRaw).replace(/^@+/, '');

      const lead: ParsedLead = {
        businessName: firstNonEmpty(row, businessIdxs),
        contactName: firstNonEmpty(row, contactIdxs),
        phone: firstNonEmpty(row, phoneIdxs),
        instagram,
        instagramNotFound,
        email,
        emailNotFound,
        website: firstNonEmpty(row, websiteIdxs),
        googleBusinessUrl: '',
        otherLink: '',
        outdatedWebsite,
        city: firstNonEmpty(row, cityIdxs),
        industry: firstNonEmpty(row, industryIdxs),
        notes: firstNonEmpty(row, notesIdxs),
        // Cold-email and declined status are tracked in the CRM itself, never
        // taken from a pasted sheet — pasted leads always start as not
        // emailed and not declined.
        coldEmailSent: false,
        dmSent,
        called,
        declined: false
      };
      // Google Business column: keep the link as-is (whatever shape it is).
      googleBusinessIdxs.forEach((idx) => {
        const link = extractLink(String(row[idx] ?? ''));
        if (link && !lead.googleBusinessUrl) lead.googleBusinessUrl = link;
      });
      // "Current link" style columns hold a different platform per row —
      // sort each link into Google Business / Instagram / Other Link.
      otherLinkIdxs.forEach((idx) => assignProfileLink(lead, String(row[idx] ?? '')));
      return lead;
    })
    .filter((lead) => lead.businessName || lead.email || lead.phone);
}

const HEADER_HINT_REGEX = /business|^name$|company|owner|contact|phone|^tel|mobile|instagram|^ig$|e-?mail|website|^url$|^site$|city|location|town|industry|category|niche|comment|note|decline|^dm$|call|outdated|link|google|yelp|facebook|social|profile/i;

// The header row isn't always the first row — generated sheets often start
// with a title ("500 Miami Leads") or a blank line. Use the first of the top
// 10 rows that has at least two recognizable column names.
const findHeaderRowIndex = (rows: string[][]): number => {
  const limit = Math.min(rows.length, 10);
  for (let i = 0; i < limit; i++) {
    const cells = rows[i].map((cell) => String(cell ?? '').trim());
    // A row holding an email, phone number or link is data, not headers —
    // e.g. "contact@joesbusiness.com" would otherwise hit "contact" and "business".
    if (cells.some((cell) => EMAIL_REGEX.test(cell) || /https?:\/\//i.test(cell) || isPhoneToken(cell))) continue;
    const hits = cells.filter((cell) => HEADER_HINT_REGEX.test(cell)).length;
    if (hits >= 2) return i;
  }
  return -1;
};

// Paste rows are just tab/comma-separated text with no guaranteed headers.
// If the first line looks like a header row (matches known column names),
// treat it as one and reuse the same index-based extraction as file import
// — this is the only way to reliably capture columns like Industry or
// Comments, which can't be guessed from position alone. Otherwise fall back
// to best-effort per-line token detection.
// A plain line.split(',') breaks the moment any field's own value contains a
// comma — most commonly "City, State" (e.g. "Miami, FL"), which silently
// shifts every column after it by one, so Industry ends up holding whatever
// the next real column was. This respects double-quoted fields ("Miami,
// FL") the way a real CSV would, so a comma inside a quoted value doesn't
// split it. Unquoted commas inside a value are still ambiguous — quote
// values that contain a comma if pasting comma-separated text.
function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      fields.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

// Comma-separated paste text breaks the moment a value itself contains an
// unquoted comma — almost always "City, ST" in the Location column, the one
// place this shows up constantly in these lead sheets (see CITY_STATE_REGEX
// above). Left alone, that single comma shifts every column after it by
// one — Industry receives half the city, Instagram receives the real
// industry, Email receives the real Instagram handle, and so on. When a row
// has more fields than the header row, assume that's what happened: merge
// the overflow back into the City/Location column first (a mid-row comma is
// almost always there), then collapse any leftover overflow into the last
// column (a trailing comma, e.g. inside Comments, doesn't shift anything
// after it, so it's always safe to merge there last).
function reconcileRowOverflow(row: string[], headerCount: number, cityIdx: number): string[] {
  let result = row;

  if (result.length > headerCount && cityIdx >= 0 && cityIdx < result.length - 1) {
    const overflow = result.length - headerCount;
    if (cityIdx + overflow < result.length) {
      result = [
        ...result.slice(0, cityIdx),
        result.slice(cityIdx, cityIdx + overflow + 1).join(', ').trim(),
        ...result.slice(cityIdx + overflow + 1)
      ];
    }
  }

  if (result.length > headerCount) {
    const tailStart = headerCount - 1;
    result = [...result.slice(0, tailStart), result.slice(tailStart).join(', ').trim()];
  }

  return result;
}

function parsePastedLeads(text: string, knownIndustries: string[] = []): ParsedLead[] {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return [];

  // Tab-separated (pasted from Excel/Sheets), or comma-separated text.
  // Rows separated with " | " are split on the pipes.
  const usesTabs = lines.some((line) => line.includes('\t'));
  const usesPipes = !usesTabs && lines.filter((line) => line.includes('|')).length >= Math.ceil(lines.length / 2);
  const splitLine = (line: string) => (usesTabs ? line.split('\t') : usesPipes ? line.split('|') : splitCsvLine(line));
  const headerIdx = findHeaderRowIndex(lines.slice(0, 10).map((line) => splitLine(line).map((token) => token.trim())));

  if (headerIdx >= 0) {
    const headers = splitLine(lines[headerIdx]).map((token) => token.trim());
    const cityIdx = headers.findIndex((header) => /city|location|town/i.test(header));
    const grid = [
      headers,
      ...lines.slice(headerIdx + 1).map((line) => reconcileRowOverflow(splitLine(line), headers.length, cityIdx))
    ];
    return extractLeadsFromGrid(grid);
  }

  return lines
    .map((line) => detectLeadFromTokens(splitLine(line), knownIndustries))
    .filter((lead) => lead.businessName || lead.email || lead.phone);
}

// Reads the sheet cell by cell so hyperlinked cells give their real URL —
// a "Current link" cell often shows "Yelp" or "View" while the link itself
// is only in the hyperlink. Fully blank rows are dropped.
function sheetToGrid(sheet: XLSX.WorkSheet): any[][] {
  if (!sheet || !sheet['!ref']) return [];
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const grid: any[][] = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row: any[] = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (!cell) {
        row.push('');
        continue;
      }
      const target = cell.l?.Target ? String(cell.l.Target) : '';
      const value = cell.v ?? '';
      row.push(/^https?:\/\//i.test(target) && !/^https?:\/\//i.test(String(value)) ? target : value);
    }
    if (row.some((value) => String(value ?? '').trim() !== '')) grid.push(row);
  }
  return grid;
}

async function parseFileLeads(file: File, knownIndustries: string[] = []): Promise<ParsedLead[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const grid = sheetToGrid(sheet);

  if (!grid.length) return [];

  const headerIdx = findHeaderRowIndex(grid.map((row) => row.map((cell) => String(cell ?? ''))));
  if (headerIdx > 0) grid.splice(0, headerIdx);
  const hasRecognizedHeader = headerIdx >= 0 || grid[0].some((header) => HEADER_HINT_REGEX.test(String(header ?? '').trim()));

  if (!hasRecognizedHeader) {
    return grid
      .map((row) => detectLeadFromTokens(row.map((value) => String(value ?? '')), knownIndustries))
      .filter((lead) => lead.businessName || lead.email || lead.phone);
  }

  return extractLeadsFromGrid(grid);
}

const EXPORT_COLUMNS: { key: string; label: string }[] = [
  { key: 'businessName', label: 'Business Name' },
  { key: 'contactName', label: 'Contact Name' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'instagram', label: 'Instagram' },
  { key: 'website', label: 'Website' },
  { key: 'googleBusinessUrl', label: 'Google Business' },
  { key: 'otherLink', label: 'Other Link' },
  { key: 'outdatedWebsite', label: 'Outdated Website' },
  { key: 'city', label: 'City' },
  { key: 'industry', label: 'Category' },
  { key: 'notes', label: 'Comments' },
  { key: 'coldEmailSent', label: 'Cold Email Sent' },
  { key: 'dmSent', label: 'DM Sent' },
  { key: 'called', label: 'Called' },
  { key: 'declined', label: 'Declined' }
];

const exportRowValue = (lead: any, key: string): string => {
  const value = lead[key];
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return value ?? '';
};

const ImportLeadsForm = ({ onImported }: { onImported: () => void }) => {
  const [showAddForm, setShowAddForm] = useState(false);
  const [showPasteForm, setShowPasteForm] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [manualForm, setManualForm] = useState<ParsedLead>(emptyManualForm);
  const [pasteText, setPasteText] = useState('');
  const [previewLeads, setPreviewLeads] = useState<ParsedLead[]>([]);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [industryOptions, setIndustryOptions] = useState<string[]>(DEFAULT_INDUSTRY_OPTIONS);

  const fetchIndustryOptions = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/crm/leads/industries`);
      if (response.data?.ok) setIndustryOptions(response.data.industries || DEFAULT_INDUSTRY_OPTIONS);
    } catch (fetchError) {
      console.error(fetchError);
    }
  };

  useEffect(() => {
    fetchIndustryOptions();
  }, []);

  const handleAddSingle = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!manualForm.businessName && !manualForm.email && !manualForm.phone) {
      setError('At least a business name, email, or phone is required.');
      return;
    }

    setSaving(true);
    setMessage('');
    setError('');
    try {
      const response = await axios.post(`${API_BASE_URL}/crm/leads`, manualForm);
      if (response.data?.ok) {
        setMessage(response.data.duplicate ? 'That lead already exists — skipped.' : 'Lead added.');
        setManualForm(emptyManualForm);
        onImported();
        fetchIndustryOptions();
      } else {
        setError(response.data?.message || 'Could not add lead.');
      }
    } catch (addError) {
      console.error(addError);
      setError('Could not add lead.');
    } finally {
      setSaving(false);
    }
  };

  const updatePreviewLead = (index: number, updates: Partial<ParsedLead>) => {
    setPreviewLeads((prev) => prev.map((lead, i) => (i === index ? { ...lead, ...updates } : lead)));
  };

  const handleParsePaste = () => {
    setError('');
    // Pasted contacts are ones we've already DM'd, so DM Sent starts checked
    // for every row (still editable per row in the preview).
    const parsed = parsePastedLeads(pasteText, industryOptions).map((lead) => ({ ...lead, dmSent: true }));
    if (!parsed.length) {
      setError('Could not detect any leads in the pasted text.');
      return;
    }
    setPreviewLeads(parsed);
    setMessage(`Detected ${parsed.length} lead${parsed.length === 1 ? '' : 's'} — review and edit below, then save.`);
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setError('');
    try {
      const parsed = await parseFileLeads(file, industryOptions);
      if (!parsed.length) {
        setError('Could not detect any leads in that file.');
        return;
      }
      setPreviewLeads(parsed);
      setMessage(`Detected ${parsed.length} lead${parsed.length === 1 ? '' : 's'} from the file — review and edit below, then save.`);
    } catch (fileError) {
      console.error(fileError);
      setError('Could not read that file. Try a CSV or XLSX export.');
    }
  };

  const handleSavePreview = async () => {
    if (!previewLeads.length) return;
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const response = await axios.post(`${API_BASE_URL}/crm/leads/import-bulk`, { leads: previewLeads });
      if (response.data?.ok) {
        const { created = 0, updated = 0, skipped = 0 } = response.data;
        setMessage(
          `Saved ${created} new lead${created === 1 ? '' : 's'}` +
            (updated ? `, added new info to ${updated} existing lead${updated === 1 ? '' : 's'}` : '') +
            ` (${skipped} duplicate${skipped === 1 ? '' : 's'} with nothing new skipped).`
        );
        setPreviewLeads([]);
        setPasteText('');
        onImported();
        fetchIndustryOptions();
      } else {
        setError(response.data?.message || 'Could not import leads.');
      }
    } catch (importError) {
      console.error(importError);
      setError('Could not import leads.');
    } finally {
      setSaving(false);
    }
  };

  const fetchAllLeadsForExport = async (): Promise<any[]> => {
    const response = await axios.get(`${API_BASE_URL}/crm/leads`);
    if (!response.data?.ok) throw new Error('Could not load contacts.');
    return response.data.leads || [];
  };

  const downloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  };

  const runExport = async (action: (leads: any[]) => void | Promise<void>) => {
    setExporting(true);
    setMessage('');
    setError('');
    try {
      const leads = await fetchAllLeadsForExport();
      if (!leads.length) {
        setError('There are no contacts to export.');
        return;
      }
      await action(leads);
    } catch (exportError) {
      console.error(exportError);
      setError('Could not export contacts.');
    } finally {
      setExporting(false);
    }
  };

  const handleExportXlsx = () =>
    runExport((leads) => {
      const rows = leads.map((lead) => {
        const row: Record<string, string> = {};
        EXPORT_COLUMNS.forEach(({ key, label }) => {
          row[label] = exportRowValue(lead, key);
        });
        return row;
      });
      const worksheet = XLSX.utils.json_to_sheet(rows);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Contacts');
      XLSX.writeFile(workbook, 'leads-contacts.xlsx');
      setMessage(`Exported ${leads.length} contact${leads.length === 1 ? '' : 's'} to XLSX.`);
    });

  const handleExportCsv = () =>
    runExport((leads) => {
      const header = EXPORT_COLUMNS.map((column) => column.label);
      const rows = leads.map((lead) => EXPORT_COLUMNS.map((column) => exportRowValue(lead, column.key)));
      const csv = [header, ...rows]
        .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
        .join('\n');
      downloadBlob(new Blob([csv], { type: 'text/csv' }), 'leads-contacts.csv');
      setMessage(`Exported ${leads.length} contact${leads.length === 1 ? '' : 's'} to CSV.`);
    });

  const handleCopyContacts = () =>
    runExport(async (leads) => {
      const header = EXPORT_COLUMNS.map((column) => column.label).join('\t');
      const rows = leads.map((lead) => EXPORT_COLUMNS.map((column) => exportRowValue(lead, column.key)).join('\t'));
      const text = [header, ...rows].join('\n');
      try {
        await navigator.clipboard.writeText(text);
        setMessage(`Copied ${leads.length} contact${leads.length === 1 ? '' : 's'} to clipboard.`);
      } catch (copyError) {
        console.error(copyError);
        setError('Could not copy to clipboard.');
      }
    });

  return (
    <>
    <Card style={{ background: '#111', color: 'white', border: '1px solid #2b2b2b', marginBottom: '1.5rem' }}>
      <Card.Body>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <h4 style={{ margin: 0 }}>Import Contacts</h4>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Button size="sm" variant={showAddForm ? 'outline-light' : 'success'} onClick={() => setShowAddForm((prev) => !prev)}>
              {showAddForm ? 'Cancel' : '+ Add Contacts'}
            </Button>
            <Button size="sm" variant={showPasteForm ? 'outline-light' : 'success'} onClick={() => setShowPasteForm((prev) => !prev)}>
              {showPasteForm ? 'Cancel' : '+ Paste Contacts'}
            </Button>
            <Button size="sm" variant="success" onClick={() => fileInputRef.current?.click()}>
              + Import File
            </Button>
            <Form.Control
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={handleFileChange}
              className="d-none"
            />
          </div>
        </div>
        <p style={{ color: '#888', fontSize: '0.8rem', margin: '0.5rem 0 0' }}>
          "+ Import File" accepts CSV or XLSX. Recognized columns: Name/Business, Name(Owner)/Contact, Phone,
          Instagram/IG, Email, Cold Email, Website/URL, Google Business/Maps, Other/Current Link (Yelp, Facebook...),
          Outdated Website, City/Location, Industry/Category, Comment/Notes, DM, Called, and Decline. Links in a
          "Current Link"-style column are sorted automatically: Google Business/Maps links go to Google Business,
          everything else to Other Link. "-" and blank cells are treated as empty; any mark in a Cold
          Email/Outdated Website/DM/Called/Decline column is read as "yes" (an explicit "No"/"FALSE"/"0" is read as
          "no"). A bare "-" in the Instagram column means "already searched, not found." If your file has a "Cold
          Email" column, any mark in it means a cold email was already sent; if it instead has two bare "Email"
          columns, the one containing an actual address is used
          as the email and the other is read the same way.
        </p>

        {message ? <Alert variant="success" onClose={() => setMessage('')} dismissible className="mt-3">{message}</Alert> : null}
        {error ? <Alert variant="danger" onClose={() => setError('')} dismissible className="mt-3">{error}</Alert> : null}

        {showAddForm ? (
          <Form onSubmit={handleAddSingle} className="mt-3 mb-4">
            <Row>
              <Col md={6} lg={4}>
                <Form.Group className="mb-2">
                  <Form.Label>Business Name</Form.Label>
                  <Form.Control value={manualForm.businessName} onChange={(e) => setManualForm({ ...manualForm, businessName: e.target.value })} />
                </Form.Group>
              </Col>
              <Col md={6} lg={3}>
                <Form.Group className="mb-2">
                  <Form.Label>Contact / Owner Name</Form.Label>
                  <Form.Control value={manualForm.contactName} onChange={(e) => setManualForm({ ...manualForm, contactName: e.target.value })} />
                </Form.Group>
              </Col>
              <Col md={6} lg={2}>
                <Form.Group className="mb-2">
                  <Form.Label>Phone</Form.Label>
                  <Form.Control value={manualForm.phone} onChange={(e) => setManualForm({ ...manualForm, phone: e.target.value })} />
                </Form.Group>
              </Col>
              <Col md={6} lg={3}>
                <Form.Group className="mb-2">
                  <Form.Label>Instagram</Form.Label>
                  <Form.Control
                    value={manualForm.instagram}
                    onChange={(e) => setManualForm({ ...manualForm, instagram: e.target.value, instagramNotFound: false })}
                    placeholder="@handle or URL"
                    disabled={manualForm.instagramNotFound}
                  />
                </Form.Group>
              </Col>
              <Col md={6} lg={3}>
                <Form.Group className="mb-2">
                  <Form.Label>Email</Form.Label>
                  <Form.Control
                    type="email"
                    multiple
                    value={manualForm.email}
                    onChange={(e) => setManualForm({ ...manualForm, email: e.target.value, emailNotFound: false })}
                    placeholder="email1@x.com, email2@x.com"
                    disabled={manualForm.emailNotFound}
                  />
                </Form.Group>
              </Col>
              <Col md={6} lg={4}>
                <Form.Group className="mb-2">
                  <Form.Label>Website URL</Form.Label>
                  <Form.Control value={manualForm.website} onChange={(e) => setManualForm({ ...manualForm, website: e.target.value })} placeholder="https://..." />
                </Form.Group>
              </Col>
              <Col md={6} lg={4}>
                <Form.Group className="mb-2">
                  <Form.Label>Google Business Profile</Form.Label>
                  <Form.Control value={manualForm.googleBusinessUrl} onChange={(e) => setManualForm({ ...manualForm, googleBusinessUrl: e.target.value })} placeholder="Google Maps / business link" />
                </Form.Group>
              </Col>
              <Col md={6} lg={4}>
                <Form.Group className="mb-2">
                  <Form.Label>Other Link</Form.Label>
                  <Form.Control value={manualForm.otherLink} onChange={(e) => setManualForm({ ...manualForm, otherLink: e.target.value })} placeholder="Yelp, Facebook..." />
                </Form.Group>
              </Col>
              <Col md={6} lg={3}>
                <Form.Group className="mb-2">
                  <Form.Label>City</Form.Label>
                  <Form.Control value={manualForm.city} onChange={(e) => setManualForm({ ...manualForm, city: e.target.value })} placeholder="e.g. Miami, FL" />
                </Form.Group>
              </Col>
              <Col md={6} lg={3}>
                <Form.Group className="mb-2">
                  <Form.Label>Industry</Form.Label>
                  <Form.Control
                    value={manualForm.industry}
                    onChange={(e) => setManualForm({ ...manualForm, industry: e.target.value })}
                    placeholder="Select or type a new industry"
                    list="industry-options"
                  />
                  <datalist id="industry-options">
                    {industryOptions.map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                </Form.Group>
              </Col>
              <Col md={12} lg={5}>
                <Form.Group className="mb-2">
                  <Form.Label>Comments</Form.Label>
                  <Form.Control value={manualForm.notes} onChange={(e) => setManualForm({ ...manualForm, notes: e.target.value })} placeholder="e.g. left voicemail, call back Friday" />
                </Form.Group>
              </Col>
            </Row>
            <Row>
              <Col xs={12} sm={6} lg={3}>
                <Form.Check
                  type="checkbox"
                  label="Cold DM already sent"
                  checked={manualForm.dmSent}
                  onChange={(e) => setManualForm({ ...manualForm, dmSent: e.target.checked })}
                  className="mb-2"
                  style={{ whiteSpace: 'nowrap' }}
                />
              </Col>
              <Col xs={12} sm={6} lg={3}>
                <Form.Check
                  type="checkbox"
                  label="Cold email already sent"
                  checked={manualForm.coldEmailSent}
                  onChange={(e) => setManualForm({ ...manualForm, coldEmailSent: e.target.checked })}
                  className="mb-2"
                  style={{ whiteSpace: 'nowrap' }}
                />
              </Col>
              <Col xs={12} sm={6} lg={3}>
                <Form.Check
                  type="checkbox"
                  label="Already called"
                  checked={manualForm.called}
                  onChange={(e) => setManualForm({ ...manualForm, called: e.target.checked })}
                  className="mb-2"
                  style={{ whiteSpace: 'nowrap' }}
                />
              </Col>
              <Col xs={12} sm={6} lg={3}>
                <Form.Check
                  type="checkbox"
                  label="Website is outdated"
                  checked={manualForm.outdatedWebsite}
                  onChange={(e) => setManualForm({ ...manualForm, outdatedWebsite: e.target.checked })}
                  className="mb-2"
                  style={{ whiteSpace: 'nowrap' }}
                />
              </Col>
              {/* <Col xs={12} sm={6} lg={3}>
                <Form.Check
                  type="checkbox"
                  label="No Instagram found"
                  checked={manualForm.instagramNotFound}
                  onChange={(e) => setManualForm({ ...manualForm, instagramNotFound: e.target.checked, instagram: e.target.checked ? '' : manualForm.instagram })}
                  className="mb-2"
                  style={{ whiteSpace: 'nowrap' }}
                />
              </Col>
              <Col xs={12} sm={6} lg={3}>
                <Form.Check
                  type="checkbox"
                  label="No email found"
                  checked={manualForm.emailNotFound}
                  onChange={(e) => setManualForm({ ...manualForm, emailNotFound: e.target.checked, email: e.target.checked ? '' : manualForm.email })}
                  className="mb-2"
                  style={{ whiteSpace: 'nowrap' }}
                />
              </Col> */}
            </Row>
            <Button type="submit" variant="success" size="sm" disabled={saving}>
              + Add Lead
            </Button>
          </Form>
        ) : null}

        {showPasteForm ? (
          <div className="mt-3 mb-4">
            <p style={{ color: '#d4d4d4' }}>
              Paste rows with a header row — one contact per line, tab or comma separated. If pasting comma-separated and a
              value itself contains a comma (e.g. a "Miami, FL" city), wrap that value in double quotes so it isn't split into
              two columns. Recognized columns: Name/Business, Name(Owner)/Contact, Phone, Instagram/IG, Email, Cold Email,
              Website/URL, Google Business/Maps, Other/Current Link (Google Business/Maps links are sorted into Google Business,
              everything else into Other Link), Outdated Website, City/Location, Industry/Category, Comment/Notes, DM, Called,
              and Decline. "-" and
              blank cells are treated as empty; any mark in a Cold Email/Outdated Website/DM/Called/Decline column is read as
              "yes" (an explicit "No"/"FALSE"/"0" is read as "no"). A bare "-" in the Instagram column means "already searched,
              not found." Pasting without a header row falls back to best-effort detection: Industry is only recognized if
              it exactly matches an existing industry already in the system (see the Industry dropdown), and anything else
              unrecognized lands in Comments instead of being guessed.
            </p>
            <Form.Control
              as="textarea"
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={'Name, Phone Number, Location, Industry, Email, Instagram, Comment\nJoe\'s Pizza, (555) 123-4567, "Miami, FL", Food, joe@example.com, @joespizza, left voicemail'}
            />
            <Button size="sm" variant="outline-light" className="mt-2" onClick={handleParsePaste} disabled={!pasteText.trim()}>
              Detect Leads From Pasted Text
            </Button>
          </div>
        ) : null}

        {previewLeads.length > 0 ? (
          <div style={{ marginTop: '1.25rem' }}>
            <Table striped bordered hover variant="dark" responsive size="sm">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Contact</th>
                  <th>Phone</th>
                  <th>Instagram</th>
                  <th>Email</th>
                  <th>Website</th>
                  <th>Google Business</th>
                  <th>Other Link</th>
                  <th>Outdated Website</th>
                  <th>City</th>
                  <th>Industry</th>
                  <th>Comments</th>
                  <th>DM Sent</th>
                  <th>Called</th>
                </tr>
              </thead>
              <tbody>
                {previewLeads.map((lead, index) => (
                  <tr key={index}>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '120px' }}
                        value={lead.businessName}
                        onChange={(e) => updatePreviewLead(index, { businessName: e.target.value })}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '110px' }}
                        value={lead.contactName}
                        onChange={(e) => updatePreviewLead(index, { contactName: e.target.value })}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '110px' }}
                        value={lead.phone}
                        onChange={(e) => updatePreviewLead(index, { phone: e.target.value })}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '110px', marginBottom: '2px' }}
                        value={lead.instagram}
                        placeholder={lead.instagramNotFound ? 'Searched, not found' : undefined}
                        disabled={lead.instagramNotFound}
                        onChange={(e) => updatePreviewLead(index, { instagram: e.target.value })}
                      />
                      <Form.Check
                        type="checkbox"
                        label="Not found"
                        checked={lead.instagramNotFound}
                        onChange={(e) => updatePreviewLead(index, { instagramNotFound: e.target.checked, instagram: e.target.checked ? '' : lead.instagram })}
                        style={{ fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '150px', marginBottom: '2px' }}
                        value={lead.email}
                        placeholder={lead.emailNotFound ? 'Searched, not found' : undefined}
                        disabled={lead.emailNotFound}
                        onChange={(e) => updatePreviewLead(index, { email: e.target.value })}
                      />
                      <Form.Check
                        type="checkbox"
                        label="Not found"
                        checked={lead.emailNotFound}
                        onChange={(e) => updatePreviewLead(index, { emailNotFound: e.target.checked, email: e.target.checked ? '' : lead.email })}
                        style={{ fontSize: '0.75rem', whiteSpace: 'nowrap' }}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '140px' }}
                        value={lead.website}
                        onChange={(e) => updatePreviewLead(index, { website: e.target.value })}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '140px' }}
                        value={lead.googleBusinessUrl}
                        onChange={(e) => updatePreviewLead(index, { googleBusinessUrl: e.target.value })}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '140px' }}
                        value={lead.otherLink}
                        onChange={(e) => updatePreviewLead(index, { otherLink: e.target.value })}
                      />
                    </td>
                    <td className="text-center">
                      <Form.Check
                        type="checkbox"
                        checked={lead.outdatedWebsite}
                        onChange={(e) => updatePreviewLead(index, { outdatedWebsite: e.target.checked })}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '110px' }}
                        value={lead.city}
                        onChange={(e) => updatePreviewLead(index, { city: e.target.value })}
                      />
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '150px' }}
                        value={lead.industry}
                        list="preview-industry-options"
                        onChange={(e) => updatePreviewLead(index, { industry: e.target.value })}
                      />
                      <datalist id="preview-industry-options">
                        {industryOptions.map((option) => (
                          <option key={option} value={option} />
                        ))}
                      </datalist>
                    </td>
                    <td>
                      <Form.Control
                        size="sm"
                        style={{ minWidth: '150px' }}
                        value={lead.notes}
                        onChange={(e) => updatePreviewLead(index, { notes: e.target.value })}
                      />
                    </td>
                    <td className="text-center">
                      <Form.Check
                        type="checkbox"
                        checked={lead.dmSent}
                        onChange={(e) => updatePreviewLead(index, { dmSent: e.target.checked })}
                      />
                    </td>
                    <td className="text-center">
                      <Form.Check
                        type="checkbox"
                        checked={lead.called}
                        onChange={(e) => updatePreviewLead(index, { called: e.target.checked })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <Button size="sm" variant="success" disabled={saving} onClick={handleSavePreview}>
                {saving ? 'Saving...' : `Save ${previewLeads.length} Lead${previewLeads.length === 1 ? '' : 's'}`}
              </Button>
              <Button size="sm" variant="outline-light" onClick={() => setPreviewLeads([])}>
                Discard
              </Button>
            </div>
          </div>
        ) : null}
      </Card.Body>
    </Card>

    <Card style={{ background: '#111', color: 'white', border: '1px solid #2b2b2b', marginBottom: '1.5rem' }}>
      <Card.Body>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <h4 style={{ margin: 0 }}>Export Contacts</h4>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <DropdownButton
              size="sm"
              variant="outline-success"
              title="Export"
              disabled={exporting}
            >
              <Dropdown.Item onClick={handleExportXlsx}>Export as XLSX</Dropdown.Item>
              <Dropdown.Item onClick={handleExportCsv}>Export as CSV</Dropdown.Item>
            </DropdownButton>
            <Button size="sm" variant="outline-light" disabled={exporting} onClick={handleCopyContacts}>
              Copy to Clipboard
            </Button>
          </div>
        </div>
      </Card.Body>
    </Card>
    </>
  );
};

export default ImportLeadsForm;
