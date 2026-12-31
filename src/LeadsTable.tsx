import { forwardRef, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, Col, Form, Modal, Pagination, Row, Table } from 'react-bootstrap';
import axios from 'axios';
import { externalUrl } from './externalUrl';
import PhoneTextModal, { IMessageIcon, TextedNote, isPhoneDevice } from './PhoneTextModal';

// Opens Google Voice (web) with the number ready to dial. US numbers without
// a country code get +1. Returns null when there's no usable number.
const googleVoiceCallUrl = (phone?: string): string | null => {
  const raw = (phone || '').split(/[,;/]| or /i)[0].trim();
  let digits = raw.replace(/\D/g, '');
  if (digits.length < 7) return null;
  if (!raw.startsWith('+') && digits.length === 10) digits = `1${digits}`;
  return `https://voice.google.com/u/0/calls?a=nc,%2B${digits}`;
};
// On a phone, the call icon opens the phone app (tel:) instead of Google Voice.
const telUrl = (phone?: string): string | null => {
  const raw = (phone || '').split(/[,;/]| or /i)[0].trim();
  let digits = raw.replace(/\D/g, '');
  if (digits.length < 7) return null;
  if (!raw.startsWith('+') && digits.length === 10) digits = `1${digits}`;
  return `tel:+${digits}`;
};

// Short label for an "other" profile link: the platform name (Yelp,
// Facebook...) or, failing that, the bare domain.
const otherLinkLabel = (url: string): string => {
  const host = url.replace(/^https?:\/\//i, '').replace(/^(www\.|m\.)/i, '').split(/[/?#]/)[0].toLowerCase();
  const known: Record<string, string> = { 'yelp.com': 'Yelp', 'facebook.com': 'Facebook', 'fb.com': 'Facebook', 'fb.me': 'Facebook', 'tiktok.com': 'TikTok', 'x.com': 'X', 'twitter.com': 'X', 'linkedin.com': 'LinkedIn', 'nextdoor.com': 'Nextdoor', 'linktr.ee': 'Linktree', 'youtube.com': 'YouTube', 'tripadvisor.com': 'Tripadvisor', 'bbb.org': 'BBB', 'thumbtack.com': 'Thumbtack', 'angi.com': 'Angi' };
  return known[host] || host || 'Link';
};

const hasProfileLinks = (lead: Lead) => Boolean(lead.googleBusinessUrl || lead.otherLink);

const FacebookIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="12" fill="#1877F2" />
    <path fill="#fff" transform="translate(1.2 1.6) scale(0.9)" d="M15.12 5.32H17V2.14A26.11 26.11 0 0 0 14.26 2c-2.72 0-4.58 1.66-4.58 4.7v2.62H6.61v3.56h3.07V22h3.68v-9.12h3.06l.46-3.56h-3.52V7.05c0-1.03.28-1.73 1.76-1.73Z" />
  </svg>
);

const YelpIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#FF1A1A" d="M21.111 18.226c-.141.969-2.119 3.483-3.029 3.847-.311.124-.611.094-.85-.09-.154-.12-.314-.365-2.447-3.827l-.633-1.032c-.244-.37-.199-.857.104-1.229.297-.359.732-.484 1.111-.32.019.01 1.58.527 1.58.527 3.588 1.185 3.703 1.223 3.850 1.336.24.185.36.464.314.788zm-4.370-4.310c-.245-.36-.246-.83 0-1.213.024-.035 1.048-1.426 1.048-1.426 2.239-3.024 2.34-3.16 2.494-3.258.276-.18.6-.186.9-.018.853.474 2.596 3.058 2.709 4.054v.03c.024.336-.105.616-.355.778-.15.096-.28.134-3.903 1.004-.574.135-.891.217-1.073.278l.026-.012c-.36.104-.75-.036-.96-.355l.012.008zm-2.233-3.064c-.195.024-.398-.074-.553-.225-.157-.15-.285-.398-.285-.398L10.09 4.4c-.084-.153-.117-.304-.098-.453.02-.24.155-.461.367-.617.97-.701 4.46-1.66 5.461-1.41.42.104.71.388.78.798.046.315.015.93-.04 1.638l-.454 5.638c-.05.596-.188 1.02-.4 1.223-.14.134-.296.21-.476.231zm-3.110 2.330c.034.425-.188.794-.584.94l-1.106.36c-3.68 1.183-3.765 1.207-3.941 1.207-.299.006-.564-.153-.731-.435-.105-.179-.176-.475-.215-.782-.137-1.064.012-2.648.33-3.236.17-.303.433-.49.737-.484.188.003.338.06 4.037 1.586l1.072.44c.382.152.623.508.602.903zm1.022 2.093c.15.373.067.77-.215 1.02-.042.04-.044.04-2.854 3.072-.524.568-.86.94-1.008.985-.258.09-.534.063-.783-.082-.39-.231-1.656-1.884-2.083-2.79-.104-.249-.152-.45-.151-.627.014-.29.162-.533.408-.662.157-.083.247-.12 3.981-1.165.432-.122.76-.21.91-.226.37-.053.711.15.796.474z" />
  </svg>
);

// Google Business Profile's blue storefront.
const GoogleBusinessIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <rect width="24" height="24" rx="5" fill="#1A73E8" />
    <path fill="#fff" d="M5 8.2 6.3 5h11.4L19 8.2c0 1.2-.9 2.1-2 2.1s-2-.9-2-2.1c0 1.2-.9 2.1-2 2.1s-2-.9-2-2.1c0 1.2-.9 2.1-2 2.1s-2-.9-2-2.1c0 1.2-.9 2.1-2 2.1S5 9.4 5 8.2Zm1.3 3.2c.2 0 .5 0 .7-.1V19h10v-7.7c.2.1.5.1.7.1v8.6H6.3v-8.6Z" />
  </svg>
);

const API_BASE_URL = `${process.env.REACT_APP_API_BASE_URL || ''}/api`;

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

export type Lead = {
  _id: string;
  businessName?: string;
  contactName?: string;
  email?: string;
  emailNotFound?: boolean;
  emailNotFoundAt?: string;
  phone?: string;
  instagram?: string;
  instagramNotFound?: boolean;
  instagramNotFoundAt?: string;
  website?: string;
  outdatedWebsite?: boolean;
  underConstructionWebsite?: boolean;
  city?: string;
  industry?: string;
  notes?: string;
  googleBusinessUrl?: string;
  otherLink?: string;
  inbound: boolean;
  source?: 'outbound' | 'mockup_form' | 'newsletter' | 'free_audit_form';
  coldEmailSent?: boolean;
  coldEmailSentAt?: string;
  coldEmailHtml?: string;
  coldEmailSubject?: string;
  coldEmailVariant?: 'mockup' | 'marketing';
  coldEmailOpened?: boolean;
  coldEmailClicked?: boolean;
  coldEmailResentAt?: string;
  // Spanish website cold email — its own button and status, independent of
  // the English cold email.
  spanishSpeaker?: boolean;
  coldEmailEsSent?: boolean;
  coldEmailEsSentAt?: string;
  coldEmailEsCount?: number;
  coldEmailEsOpened?: boolean;
  coldEmailEsClicked?: boolean;
  reminderEmailSent?: boolean;
  reminderEmailSentAt?: string;
  outdatedMockupSent?: boolean;
  outdatedMockupSentAt?: string;
  outdatedMockupOpened?: boolean;
  outdatedMockupClicked?: boolean;
  closedWebDevClient?: boolean;
  closedWebDevClientAt?: string;
  onboardingSent?: boolean;
  onboardingSentAt?: string;
  onboardingOpened?: boolean;
  onboardingClicked?: boolean;
  onboardingReminderSent?: boolean;
  onboardingReminderSentAt?: string;
  onboardingReminderCount?: number;
  onboardingReminderHtml?: string;
  onboardingReminderOpened?: boolean;
  onboardingReminderClicked?: boolean;
  opened?: boolean;
  openedAt?: string;
  clicked?: boolean;
  clickedAt?: string;
  responded?: boolean;
  respondedAt?: string;
  noActionTaken?: boolean;
  noActionTakenAt?: string;
  dmSent?: boolean;
  dmSentAt?: string;
  called?: boolean;
  calledAt?: string;
  // Set when the lead was texted (Twilio or from Gen's phone).
  coldTextSentAt?: string;
  followUpTextSentAt?: string;
  // Step 1 of declining: turned down the website service only — marketing
  // emails stay available. `declined` (step 2) = fully inactive.
  declinedWebsite?: boolean;
  declined?: boolean;
  declinedAt?: string;
  convertedToClient?: boolean;
  convertedToClientAt?: string;
  createdAt: string;
};

// Lead Analytics date ranges (days); "All Time" is the 0 option.
const ANALYTICS_RANGES = [30, 60, 90, 120, 150, 180];

type EmailType = 'cold' | 'coldEs' | 'onboarding' | 'onboardingReminder' | 'outdatedMockup';

const EMAIL_TYPE_LABELS: Record<EmailType, string> = {
  cold: 'Cold Email',
  coldEs: 'Spanish Cold Email',
  onboarding: 'Onboarding Email',
  onboardingReminder: 'Onboarding Reminder',
  outdatedMockup: 'Outdated Website Cold Email'
};

// Outdated and under-construction sites both get the website cold email
// (send-outdated-mockup); the server picks the opening line.
const needsNewWebsite = (lead: Pick<Lead, 'outdatedWebsite' | 'underConstructionWebsite'>) =>
  Boolean(lead.outdatedWebsite || lead.underConstructionWebsite);
const websiteEmailLabel = (lead: Lead) =>
  lead.underConstructionWebsite ? 'Website Cold Email' : 'Outdated Website Cold Email';

// Which cold-email variant a lead was actually sent is a fact about the
// past — it should never be re-derived from the lead's CURRENT website
// field, which can (and does) change afterward, e.g. once a lead becomes a
// real client with a site on file. Doing that made "See Sent ..." buttons
// relabel old sends incorrectly once a lead's website status changed after
// the fact (confirmed on a lead who was marked coldEmailSent manually —
// contacted outside the email flow, so there was never a coldEmailHtml/
// Subject snapshot to fall back on either — see coldEmailVariant's schema
// comment in server.js).
// Which pitch the NEXT cold email will be — mirrors pitchesMarketing() in
// server.js: marketing for leads with a website, Closed Web Dev Clients, and
// leads who declined the website service; the website pitch otherwise.
const nextPitchIsMarketing = (lead: Lead) => Boolean(lead.website || lead.closedWebDevClient || lead.declinedWebsite);

// Label for the cold email send/resend buttons, naming the pitch that will
// actually go out. "Send" (not "Resend") when it's a different pitch than the
// one they already got.
const coldEmailButtonLabel = (lead: Lead) => {
  const next = nextPitchIsMarketing(lead) ? 'Marketing' : 'Website';
  if (!lead.coldEmailSent) return `Send ${next} Cold Email`;
  const last = coldEmailVariantLabel(lead).trim();
  const sameAsLast = last === '' || last.startsWith(next);
  return `${sameAsLast ? 'Resend' : 'Send'} ${next} Cold Email`;
};

function coldEmailVariantLabel(lead: Lead): string {
  if (lead.coldEmailVariant) {
    // 'mockup' is the stored value for the website pitch (it used to offer a
    // mockup; it now says we built them a new website from scratch).
    return lead.coldEmailVariant === 'mockup' ? 'Website ' : 'Marketing / Ads ';
  }
  if (lead.coldEmailSubject) {
    // Older website-pitch subjects say "mockup", newer ones "new website".
    const subject = lead.coldEmailSubject.toLowerCase();
    return subject.includes('mockup') || subject.includes('new website') ? 'Website ' : 'Marketing / Ads ';
  }
  // coldEmailSubject wasn't always stored (older leads predate that field),
  // but the full sent HTML (coldEmailHtml) has been around longer, so check
  // that next before giving up. The marketing/ads pitch is the only variant
  // that ever mentions "ads" (as in "content and ads ideas") across all of
  // its inbound/outbound/newsletter wordings — the mockup pitch never uses
  // that word in any of its wordings.
  if (lead.coldEmailHtml) {
    // Match the marketing pitch's actual wording ("content and ads ideas",
    // "content ideas") — a bare "ads" also matches the "/crm/leads/" in every
    // tracked link, which made every email read as marketing.
    return /content (and ads )?ideas/i.test(lead.coldEmailHtml) ? 'Marketing / Ads ' : 'Website ';
  }
  // No stored record at all of what was actually sent — most likely a
  // manual "contacted outside the email flow" override with no snapshot to
  // check (see above). Guessing from live website status is what caused
  // this whole bug, so this stays neutral instead: plain "Cold Email," no
  // adjective, until someone sets coldEmailVariant explicitly in the edit
  // modal.
  return '';
}

type SentEmailData = {
  subject: string;
  html: string;
  sentAt: string | null;
  opened: boolean;
  openedAt: string | null;
  clicked: boolean;
  clickedAt: string | null;
  resendStatus: any;
};

type EditForm = {
  businessName: string;
  contactName: string;
  phone: string;
  instagram: string;
  email: string;
  website: string;
  googleBusinessUrl: string;
  otherLink: string;
  outdatedWebsite: boolean;
  underConstructionWebsite: boolean;
  city: string;
  industry: string;
  notes: string;
  dmSent: boolean;
  closedWebDevClient: boolean;
  spanishSpeaker: boolean;
};

const emptyEditForm: EditForm = {
  businessName: '',
  contactName: '',
  phone: '',
  instagram: '',
  email: '',
  website: '',
  googleBusinessUrl: '',
  otherLink: '',
  outdatedWebsite: false,
  underConstructionWebsite: false,
  city: '',
  industry: '',
  notes: '',
  dmSent: false,
  closedWebDevClient: false,
  spanishSpeaker: false
};

const editFormFromLead = (lead: Lead): EditForm => ({
  businessName: lead.businessName || '',
  contactName: lead.contactName || '',
  phone: lead.phone || '',
  instagram: lead.instagram || '',
  email: lead.email || '',
  website: lead.website || '',
  googleBusinessUrl: lead.googleBusinessUrl || '',
  otherLink: lead.otherLink || '',
  outdatedWebsite: lead.outdatedWebsite || false,
  underConstructionWebsite: lead.underConstructionWebsite || false,
  city: lead.city || '',
  industry: lead.industry || '',
  notes: lead.notes || '',
  dmSent: lead.dmSent || false,
  closedWebDevClient: lead.closedWebDevClient || false,
  spanishSpeaker: lead.spanishSpeaker || false
});

// The Spanish email is the website pitch, so it's offered to the same leads
// the English website cold email goes to (server rule: pitchesMarketing).
const getsSpanishWebsitePitch = (lead: Lead) =>
  Boolean(lead.spanishSpeaker && !lead.website && !lead.closedWebDevClient && !lead.declinedWebsite);

type DirectionFilter = 'all' | 'inbound' | 'newsletter' | 'outbound';

// Existing leads created before "source" existed don't have it stored at
// all — fall back to the old inbound boolean so they still classify
// correctly instead of silently reading as "outbound".
// Inbound leads from before sources were recorded (2026-08-28) still carry
// the 'outbound' default — those were mockup requests (same rule as the
// server's ?source=mockup_form filter).
const leadSource = (lead: Lead): NonNullable<Lead['source']> =>
  lead.inbound && (!lead.source || lead.source === 'outbound') ? 'mockup_form' : lead.source || 'outbound';
type StatusFilter =
  | 'all'
  | 'not_contacted'
  | 'text_sent'
  | 'text_not_sent'
  | 'closed_client'
  | 'onboarding'
  | 'mockup_sent'
  | 'mockup_not_sent'
  | 'mockup_viewed'
  | 'mockup_clicked'
  | 'marketing_sent'
  | 'marketing_not_sent'
  | 'declined_website'
  | 'declined_inactive';

// Website pitch = a cold email that was the website variant, or the separate
// outdated-website email. Cold emails with no record of which pitch
// was sent (coldEmailVariantLabel returns '') match neither filter until
// their variant is set in Edit.
const sentMockupColdEmail = (lead: Lead) => lead.coldEmailSent && coldEmailVariantLabel(lead) === 'Website ';
const isMockupSent = (lead: Lead) => Boolean(sentMockupColdEmail(lead) || lead.outdatedMockupSent);
// Older leads recorded cold-email opens/clicks in the generic opened/clicked
// fields before coldEmailOpened/coldEmailClicked existed — count both.
const coldEmailOpened = (lead: Lead) => Boolean(lead.coldEmailOpened || lead.opened);
const coldEmailClicked = (lead: Lead) => Boolean(lead.coldEmailClicked || lead.clicked);
const isMockupViewed = (lead: Lead) =>
  Boolean((sentMockupColdEmail(lead) && coldEmailOpened(lead)) || lead.outdatedMockupOpened);
const isMockupClicked = (lead: Lead) =>
  Boolean((sentMockupColdEmail(lead) && coldEmailClicked(lead)) || lead.outdatedMockupClicked);
const isMarketingSent = (lead: Lead) => Boolean(lead.coldEmailSent && coldEmailVariantLabel(lead) === 'Marketing / Ads ');

// "Not Sent" filters only list leads you could actually send that email to
// right now: they have an address, aren't declined (fully), and aren't
// already a client / onboarding. Otherwise those filters were mostly leads
// with no email at all.
const canBeEmailed = (lead: Lead) =>
  Boolean(lead.email) && !lead.declined && !lead.convertedToClient && !lead.onboardingSent;
// Website pitch is possible when the next cold email would be the website
// pitch, or (for an outdated site) the outdated-website email.
const canGetWebsitePitch = (lead: Lead) =>
  !nextPitchIsMarketing(lead) ||
  Boolean(lead.website && needsNewWebsite(lead) && !lead.inbound && !lead.closedWebDevClient && !lead.declinedWebsite);
const websiteNotSent = (lead: Lead) => canBeEmailed(lead) && canGetWebsitePitch(lead) && !isMockupSent(lead);
const marketingNotSent = (lead: Lead) => canBeEmailed(lead) && nextPitchIsMarketing(lead) && !isMarketingSent(lead);
// no_email = not searched yet (no email, not marked Not Found);
// email_not_found = searched everywhere and marked Not Found, so skip it.
type EmailFilter = 'all' | 'has_email' | 'no_email' | 'email_not_found';
type SortOption = 'newest' | 'oldest' | 'name';

const PAGE_SIZE_OPTIONS = [5, 10, 25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 25;

const isTexted = (lead: Lead) => Boolean(lead.coldTextSentAt || lead.followUpTextSentAt);
const isNotContacted = (lead: Lead) =>
  !lead.declined && !lead.coldEmailSent && !lead.outdatedMockupSent && !lead.dmSent && !lead.called && !lead.onboardingSent && !isTexted(lead);
// "Text Not Sent" only lists leads you could text: a phone number, not
// declined, not already a client.
const textNotSent = (lead: Lead) =>
  Boolean(googleVoiceCallUrl(lead.phone)) && !isTexted(lead) && !lead.declined && !lead.convertedToClient;

const buildFindEmailUrl = (lead: Lead) => {
  const query = `${lead.businessName || ''} ${lead.city || ''} ("@gmail.com" OR "@outlook.com" OR "@hotmail.com" OR "@yahoo.com" OR "@icloud.com")`.trim();
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
};

const buildFindInstagramUrl = (lead: Lead) => {
  const query = `site:instagram.com ${lead.businessName || ''} ${lead.city || ''}`.trim();
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
};

// Instagram is stored as a bare handle (e.g. "joespizza" or "@joespizza"),
// not a full URL — build the profile link and a clean display label from it.
// Still handles old records that may have a full URL saved from before.
const instagramHandle = (value: string) => {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/\/$/, '');
  }
  return trimmed.replace(/^@/, '');
};

const buildInstagramProfileUrl = (value: string) => `https://instagram.com/${instagramHandle(value)}`;

const InstagramIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" stroke="#E1306C" strokeWidth="2" />
    <circle cx="12" cy="12" r="5" stroke="#E1306C" strokeWidth="2" />
    <circle cx="17.7" cy="6.3" r="1.3" fill="#E1306C" />
  </svg>
);

export type LeadsTableHandle = { reload: () => void };
type LeadsTableProps = { defaultPageSize?: number };

const LeadsTable = forwardRef<LeadsTableHandle, LeadsTableProps>(({ defaultPageSize }, ref) => {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [phoneTextLead, setPhoneTextLead] = useState<Lead | null>(null);

  const [viewingEmail, setViewingEmail] = useState<{ lead: Lead; type: EmailType } | null>(null);
  const [sentEmailData, setSentEmailData] = useState<SentEmailData | null>(null);
  const [loadingSentEmail, setLoadingSentEmail] = useState(false);
  const [sentEmailError, setSentEmailError] = useState('');

  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [editForm, setEditForm] = useState<EditForm>(emptyEditForm);
  const [editSaving, setEditSaving] = useState(false);
  const [editDeleting, setEditDeleting] = useState(false);
  const [editError, setEditError] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  // Lead Analytics date range: 0 = all time, otherwise the last N days.
  const [analyticsDays, setAnalyticsDays] = useState<number>(0);
  const [emailFilter, setEmailFilter] = useState<EmailFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [sortOption, setSortOption] = useState<SortOption>('newest');
  const [pageSize, setPageSize] = useState(defaultPageSize ?? DEFAULT_PAGE_SIZE);
  const [currentPage, setCurrentPage] = useState(1);

  const [industryOptions, setIndustryOptions] = useState<string[]>(DEFAULT_INDUSTRY_OPTIONS);

  const fetchLeads = async () => {
    setLoading(true);
    try {
      const response = await axios.get(`${API_BASE_URL}/crm/leads`);
      if (response.data?.ok) {
        setLeads(response.data.leads || []);
      }
    } catch (fetchError) {
      console.error(fetchError);
      setError('Could not load leads.');
    } finally {
      setLoading(false);
    }
  };

  const fetchIndustryOptions = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/crm/leads/industries`);
      if (response.data?.ok) setIndustryOptions(response.data.industries || DEFAULT_INDUSTRY_OPTIONS);
    } catch (fetchError) {
      console.error(fetchError);
    }
  };

  useEffect(() => {
    fetchLeads();
    fetchIndustryOptions();
  }, []);

  useImperativeHandle(ref, () => ({ reload: fetchLeads }));

  const categoryOptions = useMemo(() => {
    const categories = new Set<string>();
    leads.forEach((lead) => {
      if (lead.industry) categories.add(lead.industry);
    });
    return Array.from(categories).sort((a, b) => a.localeCompare(b));
  }, [leads]);

  // Every rate below is computed against the leads that actually got that
  // email, not against every lead — "half of onboarding emails opened" only
  // makes sense relative to onboarding emails sent.
  const leadAnalytics = useMemo(() => {
    // Each number counts by the date its event happened: leads by when they
    // were added, emails by when they were sent, onboarded/declined/etc. by
    // when that was marked. Events with no recorded date only count in All Time.
    const since = analyticsDays ? Date.now() - analyticsDays * 24 * 60 * 60 * 1000 : 0;
    const inRange = (date?: string) => !since || (Boolean(date) && new Date(date as string).getTime() >= since);

    const rateRow = (label: string, sent: Lead[], openedField?: keyof Lead, clickedField?: keyof Lead) => {
      const opened = openedField ? sent.filter((l) => l[openedField]).length : null;
      const clicked = clickedField ? sent.filter((l) => l[clickedField]).length : null;
      return {
        label,
        sentCount: sent.length,
        openedCount: opened,
        openedRate: opened !== null && sent.length ? opened / sent.length : null,
        clickedCount: clicked,
        clickedRate: clicked !== null && sent.length ? clicked / sent.length : null
      };
    };

    const mockupCold = leads.filter((l) => l.coldEmailSent && coldEmailVariantLabel(l) === 'Website ' && inRange(l.coldEmailSentAt));
    const marketingCold = leads.filter((l) => l.coldEmailSent && coldEmailVariantLabel(l) === 'Marketing / Ads ' && inRange(l.coldEmailSentAt));
    const outdatedMockup = leads.filter((l) => l.outdatedMockupSent && inRange(l.outdatedMockupSentAt));
    const onboardingEmails = leads.filter((l) => l.onboardingSent && inRange(l.onboardingSentAt));
    const reminderEmails = leads.filter((l) => l.reminderEmailSent && inRange(l.reminderEmailSentAt));
    const newLeads = leads.filter((l) => inRange(l.createdAt));
    const respondedCount = leads.filter((l) => l.responded && inRange(l.respondedAt)).length;

    const rows = [
      rateRow('Website Cold Email', mockupCold, 'coldEmailOpened', 'coldEmailClicked'),
      rateRow('Marketing / Ads Cold Email', marketingCold, 'coldEmailOpened', 'coldEmailClicked'),
      rateRow('Outdated Website Cold Email', outdatedMockup, 'outdatedMockupOpened', 'outdatedMockupClicked'),
      rateRow('Onboarding Email', onboardingEmails, 'onboardingOpened', 'onboardingClicked'),
      // Reminder emails reuse the original cold email's own tracking fields
      // (same "cold" link type) rather than having their own, so there's no
      // separate open/click number to attribute specifically to the reminder.
      rateRow('Reminder Email', reminderEmails)
    ];

    const totalColdSent = mockupCold.length + marketingCold.length;
    const totalColdOpened = [...mockupCold, ...marketingCold].filter((l) => l.coldEmailOpened).length;
    const totalColdClicked = [...mockupCold, ...marketingCold].filter((l) => l.coldEmailClicked).length;

    return {
      rows,
      total: newLeads.length,
      onboardedCount: leads.filter((l) => l.convertedToClient && inRange(l.convertedToClientAt)).length,
      declinedCount: leads.filter((l) => l.declined && inRange(l.declinedAt)).length,
      noActionCount: leads.filter((l) => l.noActionTaken && inRange(l.noActionTakenAt)).length,
      respondedCount,
      respondedRate: totalColdSent ? respondedCount / totalColdSent : 0,
      overallOpenRate: totalColdSent ? totalColdOpened / totalColdSent : 0,
      overallClickRate: totalColdSent ? totalColdClicked / totalColdSent : 0,
      bySource: {
        outbound: newLeads.filter((l) => leadSource(l) === 'outbound').length,
        mockup_form: newLeads.filter((l) => leadSource(l) === 'mockup_form').length,
        newsletter: newLeads.filter((l) => leadSource(l) === 'newsletter').length
      }
    };
  }, [leads, analyticsDays]);

  const filteredLeads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let result = leads.filter((lead) => {
      const matchesQuery =
        !q ||
        (lead.businessName || '').toLowerCase().includes(q) ||
        (lead.contactName || '').toLowerCase().includes(q) ||
        (lead.email || '').toLowerCase().includes(q) ||
        (lead.phone || '').toLowerCase().includes(q) ||
        (lead.city || '').toLowerCase().includes(q);

      const matchesDirection =
        directionFilter === 'all' ||
        (directionFilter === 'inbound' && (leadSource(lead) === 'mockup_form' || leadSource(lead) === 'free_audit_form')) ||
        (directionFilter === 'newsletter' && leadSource(lead) === 'newsletter') ||
        (directionFilter === 'outbound' && leadSource(lead) === 'outbound');

      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'not_contacted' && isNotContacted(lead)) ||
        (statusFilter === 'text_sent' && isTexted(lead)) ||
        (statusFilter === 'text_not_sent' && textNotSent(lead)) ||
        (statusFilter === 'closed_client' && lead.closedWebDevClient) ||
        (statusFilter === 'onboarding' && lead.onboardingSent) ||
        (statusFilter === 'mockup_sent' && isMockupSent(lead)) ||
        (statusFilter === 'mockup_not_sent' && websiteNotSent(lead)) ||
        (statusFilter === 'mockup_viewed' && isMockupViewed(lead)) ||
        (statusFilter === 'mockup_clicked' && isMockupClicked(lead)) ||
        (statusFilter === 'marketing_sent' && isMarketingSent(lead)) ||
        (statusFilter === 'marketing_not_sent' && marketingNotSent(lead)) ||
        // same split as the row badges: declined website only vs fully declined
        (statusFilter === 'declined_website' && lead.declinedWebsite && !lead.declined) ||
        (statusFilter === 'declined_inactive' && lead.declined);

      const matchesEmail =
        emailFilter === 'all' ||
        (emailFilter === 'has_email' && Boolean(lead.email)) ||
        (emailFilter === 'no_email' && !lead.email && !lead.emailNotFound) ||
        (emailFilter === 'email_not_found' && !lead.email && Boolean(lead.emailNotFound));

      const matchesCategory = categoryFilter === 'all' || lead.industry === categoryFilter;

      return matchesQuery && matchesDirection && matchesStatus && matchesEmail && matchesCategory;
    });

    result = [...result].sort((a, b) => {
      if (sortOption === 'name') {
        return (a.businessName || '').localeCompare(b.businessName || '');
      }
      const aTime = new Date(a.createdAt).getTime();
      const bTime = new Date(b.createdAt).getTime();
      return sortOption === 'oldest' ? aTime - bTime : bTime - aTime;
    });

    return result;
  }, [leads, searchQuery, directionFilter, statusFilter, emailFilter, categoryFilter, sortOption]);

  const totalPages = Math.max(1, Math.ceil(filteredLeads.length / pageSize));

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, directionFilter, statusFilter, emailFilter, categoryFilter, sortOption, pageSize]);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  const paginatedLeads = useMemo(
    () => filteredLeads.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filteredLeads, currentPage, pageSize]
  );

  const runAction = async (lead: Lead, action: () => Promise<void>) => {
    setBusyId(lead._id);
    setMessage('');
    setError('');
    try {
      await action();
    } finally {
      setBusyId(null);
    }
  };

  const handleSendColdEmail = (lead: Lead) =>
    runAction(lead, async () => {
      try {
        const response = await axios.post(`${API_BASE_URL}/crm/leads/${lead._id}/send-cold-email`);
        if (response.data?.ok) {
          setMessage(`Cold email sent to ${lead.businessName || lead.email}.`);
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not send cold email.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not send cold email.');
      }
    });

  const handleSendSpanishColdEmail = (lead: Lead) => {
    const who = lead.businessName || lead.email || 'this lead';
    if (lead.coldEmailEsSent && !window.confirm(`Resend the Spanish cold email to ${who}? They already received it before.`)) return;
    runAction(lead, async () => {
      try {
        const response = await axios.post(`${API_BASE_URL}/crm/leads/${lead._id}/send-cold-email-es`);
        if (response.data?.ok) {
          setMessage(`Spanish cold email sent to ${who}.`);
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not send the Spanish cold email.');
        }
      } catch (actionError: any) {
        console.error(actionError);
        setError(actionError?.response?.data?.message || 'Could not send the Spanish cold email.');
      }
    });
  };

  const handleSendReminderEmail = (lead: Lead) => {
    const who = lead.businessName || lead.email || 'this lead';
    const confirmSend = window.confirm(
      lead.reminderEmailSent
        ? `Resend the reminder email to ${who}? They already received one before.`
        : `Send the reminder email to ${who}?`
    );
    if (!confirmSend) return;
    runAction(lead, async () => {
      try {
        const response = await axios.post(`${API_BASE_URL}/crm/leads/${lead._id}/send-reminder-email`);
        if (response.data?.ok) {
          setMessage(`Reminder email sent to ${lead.businessName || lead.email}.`);
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not send reminder email.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not send reminder email.');
      }
    });
  };

  const handleSendOutdatedMockup = (lead: Lead) => {
    if (!lead.website || !needsNewWebsite(lead)) {
      setError('This email only applies to leads with a website flagged as outdated or under construction.');
      return;
    }

    const confirmSend = window.confirm(
      `Send the ${websiteEmailLabel(lead).toLowerCase()} to ${lead.businessName || lead.email || 'this lead'}?`
    );
    if (!confirmSend) return;

    runAction(lead, async () => {
      try {
        const response = await axios.post(`${API_BASE_URL}/crm/leads/${lead._id}/send-outdated-mockup`);
        if (response.data?.ok) {
          setMessage(`${websiteEmailLabel(lead)} sent to ${lead.businessName || lead.email}.`);
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not send outdated website cold email.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not send outdated website cold email.');
      }
    });
  };

  const handleSendOnboarding = (lead: Lead) => {
    const confirmSend = window.confirm(
      `Send the onboarding email to ${lead.businessName || lead.email || 'this lead'}?`
    );
    if (!confirmSend) return;

    runAction(lead, async () => {
      try {
        const response = await axios.post(`${API_BASE_URL}/crm/leads/${lead._id}/send-onboarding`);
        if (response.data?.ok) {
          setMessage(`Onboarding email sent to ${lead.businessName || lead.email}.`);
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not send onboarding email.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not send onboarding email.');
      }
    });
  };

  const handleSendOnboardingReminder = (lead: Lead) => {
    const who = lead.businessName || lead.email || 'this lead';
    const confirmSend = window.confirm(
      lead.onboardingReminderSent
        ? `Resend the onboarding reminder to ${who}? They already received one before.`
        : `Send the onboarding reminder to ${who}?`
    );
    if (!confirmSend) return;
    runAction(lead, async () => {
      try {
        const response = await axios.post(`${API_BASE_URL}/crm/leads/${lead._id}/send-onboarding-reminder`);
        if (response.data?.ok) {
          setMessage(`Onboarding reminder sent to ${lead.businessName || lead.email}.`);
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not send onboarding reminder.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not send onboarding reminder.');
      }
    });
  };

  // Two-step decline: "Decline Website Service" (website pitches stop,
  // marketing still allowed) → "Decline Marketing Services" (fully
  // inactive). Each step can be undone on its own.
  const updateDecline = (lead: Lead, body: { declinedWebsite?: boolean; declined?: boolean }, success: string) =>
    runAction(lead, async () => {
      try {
        const response = await axios.patch(`${API_BASE_URL}/crm/leads/${lead._id}/decline`, body);
        if (response.data?.ok) {
          setMessage(success);
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not update decline status.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not update decline status.');
      }
    });

  const handleDeclineWebsite = (lead: Lead) => {
    const name = lead.businessName || lead.email || 'this lead';
    if (!window.confirm(`Mark ${name} as declined for website services? Website emails stop — marketing emails stay available.`)) return;
    updateDecline(lead, { declinedWebsite: true }, 'Marked as declined website service — marketing emails still available.');
  };

  const handleDeclineMarketing = (lead: Lead) => {
    const name = lead.businessName || lead.email || 'this lead';
    if (!window.confirm(`Mark ${name} as declined for marketing services too? They'll be inactive and you won't be able to email them.`)) return;
    updateDecline(lead, { declined: true }, 'Lead marked as declined / inactive.');
  };

  const handleToggleDm = (lead: Lead) =>
    runAction(lead, async () => {
      try {
        const response = await axios.patch(`${API_BASE_URL}/crm/leads/${lead._id}/dm-sent`, { dmSent: !lead.dmSent });
        if (response.data?.ok) {
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not update DM status.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not update DM status.');
      }
    });

  const handleToggleCalled = (lead: Lead) =>
    runAction(lead, async () => {
      try {
        const response = await axios.patch(`${API_BASE_URL}/crm/leads/${lead._id}/called`, { called: !lead.called });
        if (response.data?.ok) {
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not update called status.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not update called status.');
      }
    });

  const handleToggleNoAction = (lead: Lead) =>
    runAction(lead, async () => {
      try {
        const response = await axios.patch(`${API_BASE_URL}/crm/leads/${lead._id}/no-action`, { noActionTaken: !lead.noActionTaken });
        if (response.data?.ok) {
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not update no-action status.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not update no-action status.');
      }
    });

  const handleToggleInstagramNotFound = (lead: Lead) =>
    runAction(lead, async () => {
      try {
        const response = await axios.patch(`${API_BASE_URL}/crm/leads/${lead._id}/instagram-not-found`, {
          instagramNotFound: !lead.instagramNotFound
        });
        if (response.data?.ok) {
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not update Instagram search status.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not update Instagram search status.');
      }
    });

  const handleToggleEmailNotFound = (lead: Lead) =>
    runAction(lead, async () => {
      try {
        const response = await axios.patch(`${API_BASE_URL}/crm/leads/${lead._id}/email-not-found`, {
          emailNotFound: !lead.emailNotFound
        });
        if (response.data?.ok) {
          fetchLeads();
        } else {
          setError(response.data?.message || 'Could not update email search status.');
        }
      } catch (actionError) {
        console.error(actionError);
        setError('Could not update email search status.');
      }
    });

  const handleViewSentEmail = async (lead: Lead, type: EmailType) => {
    setViewingEmail({ lead, type });
    setSentEmailData(null);
    setSentEmailError('');
    setLoadingSentEmail(true);
    try {
      const response = await axios.get(`${API_BASE_URL}/crm/leads/${lead._id}/sent-email`, { params: { type } });
      if (response.data?.ok) {
        setSentEmailData(response.data);
      } else {
        setSentEmailError(response.data?.message || 'Could not load the sent email.');
      }
    } catch (fetchError) {
      console.error(fetchError);
      setSentEmailError('Could not load the sent email.');
    } finally {
      setLoadingSentEmail(false);
    }
  };

  const closeSentEmailModal = () => {
    setViewingEmail(null);
    setSentEmailData(null);
    setSentEmailError('');
  };

  const openEditModal = (lead: Lead) => {
    setEditingLead(lead);
    setEditForm(editFormFromLead(lead));
    setEditError('');
  };

  const closeEditModal = () => {
    setEditingLead(null);
    setEditForm(emptyEditForm);
    setEditError('');
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingLead) return;

    setEditSaving(true);
    setEditError('');
    try {
      const response = await axios.put(`${API_BASE_URL}/crm/leads/${editingLead._id}`, editForm);
      if (response.data?.ok) {
        setMessage('Lead updated.');
        closeEditModal();
        fetchLeads();
        fetchIndustryOptions();
      } else {
        setEditError(response.data?.message || 'Could not update lead.');
      }
    } catch (saveError) {
      console.error(saveError);
      setEditError('Could not update lead.');
    } finally {
      setEditSaving(false);
    }
  };

  const handleDeleteLead = async () => {
    if (!editingLead) return;

    const confirmDelete = window.confirm(
      `Delete ${editingLead.businessName || editingLead.email || 'this lead'}? This cannot be undone.`
    );
    if (!confirmDelete) return;

    setEditDeleting(true);
    setEditError('');
    try {
      const response = await axios.delete(`${API_BASE_URL}/crm/leads/${editingLead._id}`);
      if (response.data?.ok) {
        setMessage('Lead deleted.');
        closeEditModal();
        fetchLeads();
      } else {
        setEditError(response.data?.message || 'Could not delete lead.');
      }
    } catch (deleteError) {
      console.error(deleteError);
      setEditError('Could not delete lead.');
    } finally {
      setEditDeleting(false);
    }
  };

  return (
    <div>
      {message ? <Alert variant="success" onClose={() => setMessage('')} dismissible>{message}</Alert> : null}
      {error ? <Alert variant="danger" onClose={() => setError('')} dismissible>{error}</Alert> : null}

      {/* all filters on one row on desktop; they wrap on smaller screens */}
      <Row className="mb-1 leads-filters">
        <Col md={4} lg={3} className="mb-2">
          <Form.Control
            placeholder="Search by business, contact, email, phone..."
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </Col>
        <Col md={4} lg className="mb-2">
          <Form.Select value={directionFilter} onChange={(event) => setDirectionFilter(event.target.value as DirectionFilter)}>
            <option value="all">All Leads</option>
            <option value="inbound">Inbound</option>
            <option value="newsletter">Newsletter</option>
            <option value="outbound">Outbound</option>
          </Form.Select>
        </Col>
        <Col md={4} lg className="mb-2">
          <Form.Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}>
            <option value="all">Any Contact Status</option>
            <option value="not_contacted">Not Contacted</option>
            <option value="text_sent">Text Sent</option>
            <option value="text_not_sent">Text Not Sent</option>
            <option value="mockup_sent">Website Cold Email Sent</option>
            <option value="mockup_not_sent">Website Cold Email Not Sent</option>
            <option value="mockup_viewed">Viewed Website Cold Email</option>
            <option value="mockup_clicked">Clicked Website Cold Email</option>
            <option value="marketing_sent">Marketing Cold Email Sent</option>
            <option value="marketing_not_sent">Marketing Cold Email Not Sent</option>
            <option value="declined_website">Declined Website Service</option>
            <option value="declined_inactive">Declined / Inactive</option>
            <option value="closed_client">Closed Web Dev Client</option>
            <option value="onboarding">Onboarding Sent</option>
          </Form.Select>
        </Col>
        <Col md={4} lg className="mb-2">
          <Form.Select value={sortOption} onChange={(event) => setSortOption(event.target.value as SortOption)}>
            <option value="newest">Newest First</option>
            <option value="oldest">Oldest First</option>
            <option value="name">Business Name A–Z</option>
          </Form.Select>
        </Col>
        <Col md={4} lg className="mb-2">
          <Form.Select value={emailFilter} onChange={(event) => setEmailFilter(event.target.value as EmailFilter)}>
            <option value="all">Any Email Status</option>
            <option value="has_email">Has Email</option>
            <option value="no_email">No Email (not searched yet)</option>
            <option value="email_not_found">Email Not Found</option>
          </Form.Select>
        </Col>
        <Col md={4} lg className="mb-2">
          <Form.Select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
            <option value="all">All Categories</option>
            {categoryOptions.map((category) => (
              <option key={category} value={category}>{category}</option>
            ))}
          </Form.Select>
        </Col>
      </Row>

      {!loading && filteredLeads.length > 0 ? (
        <Row className="mb-2 align-items-center">
          <Col style={{ color: '#aaa', fontSize: '0.85rem' }}>
            Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredLeads.length)} of {filteredLeads.length}
          </Col>
          <Col xs="auto">
            <Form.Select
              size="sm"
              value={pageSize}
              onChange={(event) => setPageSize(Number(event.target.value))}
              style={{ width: 'auto' }}
            >
              {PAGE_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>{size} per page</option>
              ))}
            </Form.Select>
          </Col>
        </Row>
      ) : null}

      {loading ? <p style={{ color: '#d4d4d4' }}>Loading leads...</p> : null}
      {!loading && filteredLeads.length === 0 ? <Alert variant="secondary">No leads match.</Alert> : null}

      {!loading && filteredLeads.length > 0 ? (
        <Table striped bordered hover variant="dark" responsive>
          <thead>
            <tr>
              <th>Business</th>
              <th>Contact</th>
              <th>Phone</th>
              <th>Category</th>
              <th>Instagram</th>
              <th>Cold DM'd</th>
              <th>Called</th>
              <th>Direction</th>
              <th>Status</th>
              <th>Engagement</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {paginatedLeads.map((lead) => {
              const busy = busyId === lead._id;
              return (
                <tr key={lead._id} style={lead.declined ? { opacity: 0.5 } : undefined}>
                  <td>
                    {lead.businessName || '—'}
                    {/* Spanish website cold email lives here, not in Actions — its own
                        button and status, separate from the English cold email. */}
                    {lead.email && getsSpanishWebsitePitch(lead) ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '6px', alignItems: 'flex-start' }}>
                        <Button size="sm" variant="outline-info" disabled={busy || lead.declined} onClick={() => handleSendSpanishColdEmail(lead)}>
                          {lead.coldEmailEsSent ? 'Reenviar email (ES)' : 'Enviar email (ES)'}
                        </Button>
                        {lead.coldEmailEsSent ? (
                          <>
                            <small style={{ color: '#aaa' }}>
                              ES sent{lead.coldEmailEsCount && lead.coldEmailEsCount > 1 ? ` ×${lead.coldEmailEsCount}` : ''}
                              {lead.coldEmailEsSentAt ? ` ${new Date(lead.coldEmailEsSentAt).toLocaleDateString()}` : ''}
                              {lead.coldEmailEsClicked ? ' · clicked' : lead.coldEmailEsOpened ? ' · opened' : ''}
                            </small>
                            <Button size="sm" variant="link" className="p-0" style={{ fontSize: '0.75rem' }} onClick={() => handleViewSentEmail(lead, 'coldEs')}>
                              See sent ES email
                            </Button>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <div>{lead.contactName || '—'}</div>
                    {lead.email ? (
                      <small style={{ color: '#aaa' }}>{lead.email}</small>
                    ) : lead.emailNotFound ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <small style={{ color: '#666' }}>No email found</small>
                        <Button
                          size="sm"
                          variant="link"
                          className="p-0 text-start"
                          style={{ fontSize: '0.75rem' }}
                          disabled={busy}
                          onClick={() => handleToggleEmailNotFound(lead)}
                        >
                          Undo
                        </Button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <Button
                          size="sm"
                          variant="outline-info"
                          onClick={() => window.open(buildFindEmailUrl(lead), '_blank', 'noopener,noreferrer')}
                        >
                          Find Email
                        </Button>
                        <Button
                          size="sm"
                          variant="outline-secondary"
                          disabled={busy}
                          onClick={() => handleToggleEmailNotFound(lead)}
                        >
                          No Email Found
                        </Button>
                      </div>
                    )}
                  </td>
                  <td>{lead.phone || '—'}</td>
                  <td>{lead.industry || '—'}</td>
                  <td>
                    {lead.instagram ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'nowrap' }}>
                      <a
                        href={buildInstagramProfileUrl(lead.instagram)}
                        target="_blank"
                        rel="noreferrer"
                        title={`@${instagramHandle(lead.instagram)}`}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                        className="text-white"
                      >
                        <InstagramIcon />
                        <small style={{ color: '#aaa' }}>@{instagramHandle(lead.instagram)}</small>
                      </a>
                      {hasProfileLinks(lead) ? (
                      <span style={{ display: 'inline-flex', gap: '6px', alignItems: 'center', flexShrink: 0 }}>
                        {lead.googleBusinessUrl ? (
                          <a href={externalUrl(lead.googleBusinessUrl)} target="_blank" rel="noreferrer" title={`Google Business Profile: ${lead.googleBusinessUrl}`} aria-label="Google Business Profile" style={{ lineHeight: 0 }}>
                            <GoogleBusinessIcon />
                          </a>
                        ) : null}
                        {lead.otherLink ? (
                          <a href={externalUrl(lead.otherLink)} target="_blank" rel="noreferrer" title={lead.otherLink} aria-label={otherLinkLabel(lead.otherLink)} style={{ lineHeight: 0 }}>
                            {otherLinkLabel(lead.otherLink) === 'Facebook' ? (
                              <FacebookIcon />
                            ) : otherLinkLabel(lead.otherLink) === 'Yelp' ? (
                              <YelpIcon />
                            ) : (
                              <small style={{ color: '#aaa', lineHeight: 1.5 }}>{otherLinkLabel(lead.otherLink)}</small>
                            )}
                          </a>
                        ) : null}
                      </span>
                      ) : null}
                      </div>
                    ) : lead.instagramNotFound ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <small style={{ color: '#666' }}>No IG found</small>
                        <Button
                          size="sm"
                          variant="link"
                          className="p-0 text-start"
                          style={{ fontSize: '0.75rem' }}
                          disabled={busy}
                          onClick={() => handleToggleInstagramNotFound(lead)}
                        >
                          Undo
                        </Button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <Button
                          size="sm"
                          variant="outline-info"
                          onClick={() => window.open(buildFindInstagramUrl(lead), '_blank', 'noopener,noreferrer')}
                        >
                          Find IG
                        </Button>
                        <Button
                          size="sm"
                          variant="outline-secondary"
                          disabled={busy}
                          onClick={() => handleToggleInstagramNotFound(lead)}
                        >
                          No IG Found
                        </Button>
                      </div>
                    )}
                    {lead.website || (!lead.instagram && hasProfileLinks(lead)) ? (
                      <div style={{ marginTop: '4px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'nowrap' }}>
                        {lead.website ? (
                        <a href={externalUrl(lead.website)} target="_blank" rel="noreferrer" className="text-white">
                          <small style={{ color: '#aaa' }}>
                            {lead.website.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')}
                          </small>
                        </a>
                        ) : null}
                        {!lead.instagram && hasProfileLinks(lead) ? (
                      <span style={{ display: 'inline-flex', gap: '6px', alignItems: 'center', flexShrink: 0 }}>
                        {lead.googleBusinessUrl ? (
                          <a href={externalUrl(lead.googleBusinessUrl)} target="_blank" rel="noreferrer" title={`Google Business Profile: ${lead.googleBusinessUrl}`} aria-label="Google Business Profile" style={{ lineHeight: 0 }}>
                            <GoogleBusinessIcon />
                          </a>
                        ) : null}
                        {lead.otherLink ? (
                          <a href={externalUrl(lead.otherLink)} target="_blank" rel="noreferrer" title={lead.otherLink} aria-label={otherLinkLabel(lead.otherLink)} style={{ lineHeight: 0 }}>
                            {otherLinkLabel(lead.otherLink) === 'Facebook' ? (
                              <FacebookIcon />
                            ) : otherLinkLabel(lead.otherLink) === 'Yelp' ? (
                              <YelpIcon />
                            ) : (
                              <small style={{ color: '#aaa', lineHeight: 1.5 }}>{otherLinkLabel(lead.otherLink)}</small>
                            )}
                          </a>
                        ) : null}
                      </span>
                        ) : null}
                        </div>
                        {lead.outdatedWebsite ? (
                          <div><small style={{ color: '#888' }}>Outdated</small></div>
                        ) : null}
                        {lead.underConstructionWebsite ? (
                          <div><small style={{ color: '#888' }}>Under construction</small></div>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td>
                    {lead.instagram ? (
                      <Button
                        size="sm"
                        variant={lead.dmSent ? 'success' : 'outline-secondary'}
                        disabled={busy}
                        onClick={() => handleToggleDm(lead)}
                      >
                        {lead.dmSent ? 'DM Sent' : 'Not DM\'d'}
                      </Button>
                    ) : (
                      <small style={{ color: '#666' }}>No IG</small>
                    )}
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                      <Button
                        size="sm"
                        variant={lead.called ? 'success' : 'warning'}
                        disabled={busy}
                        onClick={() => handleToggleCalled(lead)}
                      >
                        {lead.called ? 'Called' : 'Not Called'}
                      </Button>
                      {googleVoiceCallUrl(lead.phone) && (
                        <a
                          {...(isPhoneDevice()
                            ? { href: telUrl(lead.phone)!, title: `Call ${lead.phone}`, 'aria-label': `Call ${lead.phone}` }
                            : {
                                href: googleVoiceCallUrl(lead.phone)!,
                                target: 'googlevoice',
                                rel: 'noopener noreferrer',
                                title: `Call ${lead.phone} with Google Voice`,
                                'aria-label': `Call ${lead.phone} with Google Voice`
                              })}
                          style={{ display: 'inline-flex', padding: '4px', lineHeight: 0 }}
                        >
                          <svg width="20" height="20" viewBox="0 0 24 24" fill="#39FF14" aria-hidden="true" style={{ transform: 'scaleX(-1)' }}>
                            <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z" />
                          </svg>
                        </a>
                      )}
                      {googleVoiceCallUrl(lead.phone) && (
                        <button
                          type="button"
                          onClick={() => setPhoneTextLead(lead)}
                          title={isTexted(lead) ? `Already texted — send ${lead.phone} a reminder` : `Text ${lead.phone} from your phone's Messages app`}
                          aria-label={isTexted(lead) ? `Already texted ${lead.phone}; send a reminder` : `Text ${lead.phone} from your phone's Messages app`}
                          style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', padding: '4px', lineHeight: 0, background: 'none', border: 0, cursor: 'pointer' }}
                        >
                          <IMessageIcon texted={isTexted(lead)} />
                          {isTexted(lead) ? <TextedNote /> : null}
                        </button>
                      )}
                    </div>
                  </td>
                  <td>
                    <Badge bg={lead.inbound ? 'info' : 'secondary'}>{lead.inbound ? 'Inbound' : 'Outbound'}</Badge>
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      {lead.convertedToClient ? <Badge bg="success">WEB CLIENT</Badge> : null}
                      {lead.closedWebDevClient ? <Badge bg="primary">Closed Web Dev Client</Badge> : null}
                      {lead.declined ? (
                        <Badge bg="danger">Declined / Inactive</Badge>
                      ) : lead.declinedWebsite ? (
                        <Badge bg="warning" text="dark">Declined Website</Badge>
                      ) : null}
                      {isNotContacted(lead) && !lead.declined && !lead.convertedToClient ? <Badge bg="secondary">Not Contacted</Badge> : null}
                      {/* Reached by text: contacted, and whether a call is still to do. */}
                      {isTexted(lead) && !lead.declined && !lead.convertedToClient ? (
                        <>
                          <Badge bg="success">Contacted</Badge>
                          {!lead.called ? <small style={{ color: '#888', fontSize: '0.72rem' }}>Not called</small> : null}
                        </>
                      ) : null}
                      {lead.coldEmailSent ? <Badge bg="success">Cold Email Sent</Badge> : null}
                      {lead.onboardingSent ? <Badge bg="success">Onboarding Sent</Badge> : null}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '0.8rem' }}>
                      <span style={{ color: lead.opened ? '#68FF00' : '#666' }}>{lead.opened ? '✓ Opened' : 'Not opened'}</span>
                      <span style={{ color: lead.clicked ? '#68FF00' : '#666' }}>{lead.clicked ? '✓ Clicked' : 'Not clicked'}</span>
                      <span style={{ color: lead.responded ? '#68FF00' : '#666' }}>{lead.responded ? '✓ Responded' : 'No response'}</span>
                      {lead.noActionTaken ? <span style={{ color: '#ff4d4d' }}>✗ No Action Taken</span> : null}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '150px' }}>
                      {lead.convertedToClient ? (
                        <small style={{ color: '#aaa' }}>Also a WEB CLIENT — manage subscription/payment contact in Website Clients below.</small>
                      ) : null}
                      {lead.email ? (
                          <>
                            {!lead.onboardingSent ? (
                              lead.coldEmailSent ? (
                                <>
                                  {lead.coldEmailHtml ? (
                                    <Button size="sm" variant="outline-light" onClick={() => handleViewSentEmail(lead, 'cold')}>
                                      See Sent {coldEmailVariantLabel(lead)}Cold Email
                                    </Button>
                                  ) : (
                                    // Marked sent manually (contacted outside the email flow) —
                                    // there's no snapshot to view, so don't offer a button that
                                    // can only ever 404.
                                    <small style={{ color: '#888' }}>
                                      {coldEmailVariantLabel(lead)}Cold Email marked sent — no copy on
                                      file (sent outside the email flow; use Edit to label which
                                      pitch it was)
                                    </small>
                                  )}
                                  {lead.noActionTaken || (leadSource(lead) === 'newsletter' && lead.responded && !lead.coldEmailClicked) ? (
                                    <Button
                                      size="sm"
                                      variant="outline-warning"
                                      disabled={busy || lead.declined}
                                      onClick={() => handleSendReminderEmail(lead)}
                                    >
                                      {lead.reminderEmailSent ? 'Resend Reminder Email' : 'Send Reminder Email'}
                                    </Button>
                                  ) : !lead.coldEmailClicked ? (
                                    <Button
                                      size="sm"
                                      variant="outline-warning"
                                      disabled={busy || lead.declined}
                                      onClick={() => {
                                        const confirmResend = window.confirm(
                                          `${coldEmailButtonLabel(lead)} to ${lead.businessName || lead.email || 'this lead'}? They already received a cold email before.`
                                        );
                                        if (confirmResend) handleSendColdEmail(lead);
                                      }}
                                    >
                                      {coldEmailButtonLabel(lead)}
                                    </Button>
                                  ) : (
                                    // Clicked but no booking yet — keep every follow-up available.
                                    <>
                                      <small style={{ color: '#aaa' }}>Clicked — hasn&apos;t booked yet</small>
                                      <Button
                                        size="sm"
                                        variant="outline-warning"
                                        disabled={busy || lead.declined}
                                        onClick={() => {
                                          const confirmResend = window.confirm(
                                            `${coldEmailButtonLabel(lead)} to ${lead.businessName || lead.email || 'this lead'}? They already clicked the last one but haven't booked.`
                                          );
                                          if (confirmResend) handleSendColdEmail(lead);
                                        }}
                                      >
                                        {coldEmailButtonLabel(lead)}
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline-warning"
                                        disabled={busy || lead.declined}
                                        onClick={() => handleSendReminderEmail(lead)}
                                      >
                                        {lead.reminderEmailSent ? 'Resend Reminder Email' : 'Send Reminder Email'}
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline-danger"
                                        disabled={busy || lead.declined}
                                        onClick={() => handleToggleNoAction(lead)}
                                      >
                                        No Action
                                      </Button>
                                    </>
                                  )}
                                </>
                              ) : (
                                <Button size="sm" variant="outline-warning" disabled={busy || lead.declined} onClick={() => handleSendColdEmail(lead)}>
                                  {coldEmailButtonLabel(lead)}
                                </Button>
                              )
                            ) : null}
                            {/* Outdated website pitch — never for a Closed Web Dev Client (their
                                site is already being built); they only get marketing emails. */}
                            {!lead.inbound && lead.website && needsNewWebsite(lead) && !lead.closedWebDevClient && !lead.declinedWebsite ? (
                              lead.outdatedMockupSent ? (
                                <>
                                  <Button size="sm" variant="outline-light" onClick={() => handleViewSentEmail(lead, 'outdatedMockup')}>
                                    See Sent {websiteEmailLabel(lead)}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline-warning"
                                    disabled={busy || lead.declined}
                                    onClick={() => {
                                      const confirmResend = window.confirm(
                                        `Resend the ${websiteEmailLabel(lead).toLowerCase()} to ${lead.businessName || lead.email || 'this lead'}? They already received one before.`
                                      );
                                      if (confirmResend) handleSendOutdatedMockup(lead);
                                    }}
                                  >
                                    Resend {websiteEmailLabel(lead)}
                                  </Button>
                                </>
                              ) : (
                                <Button size="sm" variant="outline-warning" disabled={busy || lead.declined} onClick={() => handleSendOutdatedMockup(lead)}>
                                  Send {websiteEmailLabel(lead)}
                                </Button>
                              )
                            ) : null}
                            {/* A Closed Web Dev Client always gets onboarding, even if
                                they already have a (non-outdated) site on file. */}
                            {lead.closedWebDevClient || !lead.website || needsNewWebsite(lead) ? (
                              lead.onboardingSent ? (
                                <>
                                  {/* Once a reminder's gone out, this shows the latest reminder
                                      and how many have been sent. */}
                                  {lead.onboardingReminderSent ? (
                                    <Button size="sm" variant="outline-light" onClick={() => handleViewSentEmail(lead, 'onboardingReminder')}>
                                      {(lead.onboardingReminderCount || 1) > 1
                                        ? `See Resent Reminder (${lead.onboardingReminderCount})`
                                        : 'See Sent Reminder'}
                                    </Button>
                                  ) : (
                                    <Button size="sm" variant="outline-light" onClick={() => handleViewSentEmail(lead, 'onboarding')}>
                                      See Sent Onboarding Email
                                    </Button>
                                  )}
                                  <Button size="sm" variant="outline-warning" disabled={busy || lead.declined} onClick={() => handleSendOnboardingReminder(lead)}>
                                    {lead.onboardingReminderSent ? 'Resend Reminder' : 'Send Reminder'}
                                  </Button>
                                </>
                              ) : lead.closedWebDevClient ? (
                                <Button size="sm" variant="outline-success" disabled={busy || lead.declined} onClick={() => handleSendOnboarding(lead)}>
                                  Send Onboarding
                                </Button>
                              ) : null
                            ) : null}
                          </>
                        ) : null}
                        <Button size="sm" variant="outline-light" onClick={() => openEditModal(lead)}>
                          Edit
                        </Button>
                        {lead.declined ? (
                          <Button
                            size="sm"
                            variant="outline-secondary"
                            disabled={busy}
                            onClick={() => updateDecline(lead, { declined: false }, 'Lead reactivated — marketing emails available again.')}
                          >
                            Undo Inactive
                          </Button>
                        ) : lead.declinedWebsite ? (
                          <>
                            <Button size="sm" variant="outline-danger" disabled={busy} onClick={() => handleDeclineMarketing(lead)}>
                              Decline Marketing Services
                            </Button>
                            <Button
                              size="sm"
                              variant="link"
                              className="p-0 text-start"
                              style={{ fontSize: '0.75rem', color: '#888' }}
                              disabled={busy}
                              onClick={() => updateDecline(lead, { declinedWebsite: false }, 'Website decline undone.')}
                            >
                              Undo website decline
                            </Button>
                          </>
                        ) : (
                          <Button size="sm" variant="outline-danger" disabled={busy} onClick={() => handleDeclineWebsite(lead)}>
                            Decline Website Service
                          </Button>
                        )}
                      </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      ) : null}

      {!loading && totalPages > 1 ? (
        <Pagination className="justify-content-center mt-3">
          <Pagination.First onClick={() => setCurrentPage(1)} disabled={currentPage === 1} />
          <Pagination.Prev onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} disabled={currentPage === 1} />
          {Array.from({ length: totalPages }, (_, index) => index + 1)
            .filter((page) => page === 1 || page === totalPages || Math.abs(page - currentPage) <= 2)
            .map((page, index, pages) => (
              <span key={page} style={{ display: 'contents' }}>
                {index > 0 && pages[index - 1] !== page - 1 ? <Pagination.Ellipsis disabled /> : null}
                <Pagination.Item active={page === currentPage} onClick={() => setCurrentPage(page)}>
                  {page}
                </Pagination.Item>
              </span>
            ))}
          <Pagination.Next onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))} disabled={currentPage === totalPages} />
          <Pagination.Last onClick={() => setCurrentPage(totalPages)} disabled={currentPage === totalPages} />
        </Pagination>
      ) : null}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', marginTop: '2.5rem', marginBottom: '1rem' }}>
        <h2 style={{ color: '#68FF00', margin: 0 }}>Lead Analytics</h2>
        <Form.Select
          value={analyticsDays}
          onChange={(event) => setAnalyticsDays(Number(event.target.value))}
          style={{ width: 'auto' }}
          aria-label="Lead analytics date range"
        >
          <option value={0}>All Time</option>
          {ANALYTICS_RANGES.map((days) => (
            <option key={days} value={days}>Last {days} Days</option>
          ))}
        </Form.Select>
      </div>
      <Card style={{ background: '#111', color: 'white', border: '1px solid #2b2b2b', marginBottom: '1.25rem' }}>
        <Card.Body>
          <div style={{ display: 'flex', gap: '2rem', flexWrap: 'wrap', marginBottom: '1.5rem' }}>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>{analyticsDays ? 'New Leads' : 'Total Leads'}</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>{leadAnalytics.total}</div>
            </div>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>Onboarded</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: '#68FF00' }}>{leadAnalytics.onboardedCount}</div>
            </div>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>Responded</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: '#38bdf8' }}>
                {leadAnalytics.respondedCount} <small style={{ fontSize: '0.9rem', color: '#aaa' }}>({(leadAnalytics.respondedRate * 100).toFixed(0)}% of cold emails sent)</small>
              </div>
            </div>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>No Action Taken</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: '#ff4d4d' }}>{leadAnalytics.noActionCount}</div>
            </div>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>Declined</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 'bold', color: '#666' }}>{leadAnalytics.declinedCount}</div>
            </div>
            <div>
              <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>Overall Open / Click Rate</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 'bold' }}>
                {(leadAnalytics.overallOpenRate * 100).toFixed(0)}% <small style={{ fontSize: '0.9rem', color: '#aaa' }}>/</small> {(leadAnalytics.overallClickRate * 100).toFixed(0)}%
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1.5rem' }}>
            <Badge bg="secondary">Outbound: {leadAnalytics.bySource.outbound}</Badge>
            <Badge bg="secondary">Inbound (Mockup Form): {leadAnalytics.bySource.mockup_form}</Badge>
            <Badge bg="secondary">Newsletter: {leadAnalytics.bySource.newsletter}</Badge>
          </div>

          <Table striped bordered hover variant="dark" responsive size="sm" style={{ marginBottom: 0 }}>
            <thead>
              <tr>
                <th>Email Type</th>
                <th>Sent</th>
                <th>Opened</th>
                <th>Clicked</th>
              </tr>
            </thead>
            <tbody>
              {leadAnalytics.rows.map((row) => (
                <tr key={row.label}>
                  <td>{row.label}</td>
                  <td>{row.sentCount}</td>
                  <td>
                    {row.openedCount === null ? (
                      <span style={{ color: '#666' }}>—</span>
                    ) : (
                      <span style={{ color: '#68FF00' }}>
                        {row.openedCount} <small style={{ color: '#aaa' }}>({((row.openedRate || 0) * 100).toFixed(0)}%)</small>
                      </span>
                    )}
                  </td>
                  <td>
                    {row.clickedCount === null ? (
                      <span style={{ color: '#666' }}>—</span>
                    ) : (
                      <span style={{ color: '#38bdf8' }}>
                        {row.clickedCount} <small style={{ color: '#aaa' }}>({((row.clickedRate || 0) * 100).toFixed(0)}%)</small>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card.Body>
      </Card>

      <Modal show={Boolean(viewingEmail)} onHide={closeSentEmailModal} size="lg" centered>
        <Modal.Header style={{ background: '#111', color: 'white', borderBottom: '1px solid #2b2b2b' }}>
          <Modal.Title>
            {viewingEmail ? `${EMAIL_TYPE_LABELS[viewingEmail.type]} — ${viewingEmail.lead.businessName || viewingEmail.lead.email}` : ''}
          </Modal.Title>
          <button type="button" className="btn-close btn-close-danger" aria-label="Close" onClick={closeSentEmailModal} />
        </Modal.Header>
        <Modal.Body style={{ background: '#111', color: 'white' }}>
          {loadingSentEmail ? <p style={{ color: '#d4d4d4' }}>Loading...</p> : null}
          {sentEmailError ? <Alert variant="danger">{sentEmailError}</Alert> : null}
          {sentEmailData ? (
            <>
              <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                <div>
                  <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>Sent</div>
                  <div style={{ color: '#ccc' }}>
                    {sentEmailData.sentAt ? new Date(sentEmailData.sentAt).toLocaleString() : 'Unknown'}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>Opened</div>
                  <div style={{ color: sentEmailData.opened ? '#68FF00' : '#ccc' }}>
                    {sentEmailData.opened ? `✓ Yes — ${sentEmailData.openedAt ? new Date(sentEmailData.openedAt).toLocaleString() : ''}` : 'Not opened'}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>Clicked</div>
                  <div style={{ color: sentEmailData.clicked ? '#68FF00' : '#ccc' }}>
                    {sentEmailData.clicked ? `✓ Yes — ${sentEmailData.clickedAt ? new Date(sentEmailData.clickedAt).toLocaleString() : ''}` : 'Not clicked'}
                  </div>
                </div>
                {sentEmailData.resendStatus ? (
                  <div>
                    <div style={{ fontSize: '0.75rem', color: '#888', textTransform: 'uppercase' }}>Resend Status</div>
                    <div style={{ color: '#ccc' }}>{sentEmailData.resendStatus.last_event || 'Unknown'}</div>
                  </div>
                ) : null}
              </div>
              <p style={{ color: '#d4d4d4', marginBottom: '0.5rem' }}><strong>Subject:</strong> {sentEmailData.subject}</p>
              <div style={{ border: '1px solid #2b2b2b', borderRadius: '8px', overflow: 'hidden', background: '#fff' }}>
                <iframe
                  title="Sent email preview"
                  srcDoc={sentEmailData.html}
                  style={{ width: '100%', height: '500px', border: 'none' }}
                  sandbox=""
                />
              </div>
            </>
          ) : null}
        </Modal.Body>
        <Modal.Footer style={{ background: '#111', borderTop: '1px solid #2b2b2b' }}>
          <Button variant="outline-light" size="sm" onClick={closeSentEmailModal}>Close</Button>
        </Modal.Footer>
      </Modal>

      <Modal show={Boolean(editingLead)} onHide={closeEditModal} centered>
        <Form onSubmit={handleSaveEdit}>
          <Modal.Header closeButton style={{ background: '#111', color: 'white', borderBottom: '1px solid #2b2b2b' }}>
            <Modal.Title>Edit Lead</Modal.Title>
          </Modal.Header>
          <Modal.Body style={{ background: '#111', color: 'white' }}>
            {editError ? <Alert variant="danger">{editError}</Alert> : null}
            <Row>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Business Name</Form.Label>
                  <Form.Control value={editForm.businessName} onChange={(e) => setEditForm({ ...editForm, businessName: e.target.value })} />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Contact / Owner Name</Form.Label>
                  <Form.Control value={editForm.contactName} onChange={(e) => setEditForm({ ...editForm, contactName: e.target.value })} />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Phone</Form.Label>
                  <Form.Control value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Email</Form.Label>
                  <Form.Control value={editForm.email} onChange={(e) => setEditForm({ ...editForm, email: e.target.value })} />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Instagram</Form.Label>
                  <Form.Control value={editForm.instagram} onChange={(e) => setEditForm({ ...editForm, instagram: e.target.value })} placeholder="handle or URL" />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Website</Form.Label>
                  <Form.Control value={editForm.website} onChange={(e) => setEditForm({ ...editForm, website: e.target.value })} placeholder="https://..." />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Google Business Profile</Form.Label>
                  <Form.Control value={editForm.googleBusinessUrl} onChange={(e) => setEditForm({ ...editForm, googleBusinessUrl: e.target.value })} placeholder="Google Maps / business link" />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Other Link</Form.Label>
                  <Form.Control value={editForm.otherLink} onChange={(e) => setEditForm({ ...editForm, otherLink: e.target.value })} placeholder="Yelp, Facebook..." />
                </Form.Group>
              </Col>
              <Col md={6} className="d-flex align-items-end">
                <Form.Group className="mb-2">
                  <Form.Check
                    type="checkbox"
                    label="Website is outdated"
                    checked={editForm.outdatedWebsite}
                    onChange={(e) => setEditForm({ ...editForm, outdatedWebsite: e.target.checked })}
                  />
                </Form.Group>
              </Col>
              <Col md={6} className="d-flex align-items-end">
                <Form.Group className="mb-2">
                  <Form.Check
                    type="checkbox"
                    label="Website is under construction"
                    checked={editForm.underConstructionWebsite}
                    onChange={(e) => setEditForm({ ...editForm, underConstructionWebsite: e.target.checked })}
                  />
                </Form.Group>
              </Col>
              <Col md={6} className="d-flex align-items-end">
                <Form.Group className="mb-2">
                  <Form.Check
                    type="checkbox"
                    label="DM sent"
                    checked={editForm.dmSent}
                    onChange={(e) => setEditForm({ ...editForm, dmSent: e.target.checked })}
                  />
                </Form.Group>
              </Col>
              <Col md={6} className="d-flex align-items-end">
                <Form.Group className="mb-2">
                  <Form.Check
                    type="checkbox"
                    label="Spanish speaker (unlocks the Spanish website cold email)"
                    checked={editForm.spanishSpeaker}
                    onChange={(e) => setEditForm({ ...editForm, spanishSpeaker: e.target.checked })}
                  />
                </Form.Group>
              </Col>
              <Col md={6} className="d-flex align-items-end">
                <Form.Group className="mb-2">
                  <Form.Check
                    type="checkbox"
                    label="Closed Web Dev Client (deal made — unlocks Send Onboarding)"
                    checked={editForm.closedWebDevClient}
                    onChange={(e) => setEditForm({ ...editForm, closedWebDevClient: e.target.checked })}
                  />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>City</Form.Label>
                  <Form.Control value={editForm.city} onChange={(e) => setEditForm({ ...editForm, city: e.target.value })} placeholder="e.g. Miami, FL" />
                </Form.Group>
              </Col>
              <Col md={6}>
                <Form.Group className="mb-2">
                  <Form.Label>Industry</Form.Label>
                  <Form.Control
                    value={editForm.industry}
                    onChange={(e) => setEditForm({ ...editForm, industry: e.target.value })}
                    placeholder="Select or type a new industry"
                    list="lead-industry-options"
                  />
                  <datalist id="lead-industry-options">
                    {industryOptions.map((option) => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                </Form.Group>
              </Col>
              <Col md={12}>
                <Form.Group className="mb-2">
                  <Form.Label>Comments</Form.Label>
                  <Form.Control
                    as="textarea"
                    rows={2}
                    value={editForm.notes}
                    onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                  />
                </Form.Group>
              </Col>
            </Row>
          </Modal.Body>
          <Modal.Footer style={{ background: '#111', borderTop: '1px solid #2b2b2b' }}>
            <Button
              variant="outline-danger"
              size="sm"
              className="me-auto"
              onClick={handleDeleteLead}
              disabled={editSaving || editDeleting}
            >
              {editDeleting ? 'Deleting...' : 'Delete Business'}
            </Button>
            <Button variant="outline-light" size="sm" onClick={closeEditModal} disabled={editSaving || editDeleting}>Cancel</Button>
            <Button variant="success" size="sm" type="submit" disabled={editSaving || editDeleting}>
              {editSaving ? 'Saving...' : 'Save Changes'}
            </Button>
          </Modal.Footer>
        </Form>
      </Modal>

      <PhoneTextModal lead={phoneTextLead} onClose={() => setPhoneTextLead(null)} onDone={(text) => setMessage(text)} />
    </div>
  );
});

export default LeadsTable;
