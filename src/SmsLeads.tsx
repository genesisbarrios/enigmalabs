import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Badge, Button, Form, Modal, Pagination, Table } from 'react-bootstrap';
import axios from 'axios';
import { QRCodeSVG } from 'qrcode.react';
import SubscriberCampaign from './SubscriberCampaign';

const API = `${process.env.REACT_APP_API_BASE_URL || ''}/api/sms/admin`;

type LeadStatus = 'new' | 'cold_sent' | 'follow_up_due' | 'followed_up' | 'replied' | 'opted_out';

type SmsLead = {
  _id: string;
  businessName?: string;
  contactName?: string;
  phone: string;
  instagram?: string;
  city?: string;
  industry?: string;
  website?: string;
  websiteStatus: 'none' | 'outdated' | 'under_construction' | 'has_site';
  source: string;
  coldEmailSent: boolean;
  coldEmailOpened: boolean;
  coldEmailClicked: boolean;
  dmSent: boolean;
  called: boolean;
  coldTextSentAt?: string;
  followUpTextSentAt?: string;
  textLang?: 'en' | 'es';
  repliedAt?: string;
  createdAt?: string;
  status: LeadStatus;
};

const STATUS: Record<LeadStatus, [string, string]> = {
  new: ['Not texted', 'dark'],
  cold_sent: ['Cold text sent', 'info'],
  follow_up_due: ['Follow-up due', 'warning'],
  followed_up: ['Followed up', 'primary'],
  replied: ['Replied', 'success'],
  opted_out: ['Opted out', 'secondary']
};

const input = { background: '#1b1b1b', color: 'white', border: '1px solid #333' };
const short = (d?: string) => (d ? new Date(d).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '');
const errMsg = (e: any) => e?.response?.data?.message || e?.message || 'Something went wrong.';
const formatPhone = (p: string) => {
  const m = p.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
};
// Opens the phone's Messages app with the number and text filled in. The
// "?&body=" form works on both iPhone and Android.
const smsLink = (phone: string, body: string) => `sms:${phone}?&body=${encodeURIComponent(body)}`;
const isPhoneDevice = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
// Mirrors the server: a cold text always ends with an opt-out line.
const withOptOut = (body: string, kind: 'cold' | 'followup', lang: 'en' | 'es') =>
  kind === 'cold' && !/\bSTOP\b/i.test(body)
    ? `${body.trim()}\n${lang === 'es' ? 'Responde STOP para no recibir más mensajes.' : 'Reply STOP to opt out.'}`
    : body.trim();
const canCold = (l: SmsLead) => l.status === 'new';
const canFollowUp = (l: SmsLead) => l.status === 'cold_sent' || l.status === 'follow_up_due';

export default function SmsLeads({ configured, onOpenThread }: { configured: boolean; onOpenThread?: (phone: string) => void }) {
  const [audience, setAudience] = useState<'leads' | 'subscribers'>('leads');
  const [websiteFilter, setWebsiteFilter] = useState('all');
  const [leads, setLeads] = useState<SmsLead[]>([]);
  const [meta, setMeta] = useState({ skippedNoValidPhone: 0, followUpAfterDays: 2, batchMax: 25, inSendWindow: true });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | LeadStatus>('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [emailFilter, setEmailFilter] = useState('all');
  const [industryFilter, setIndustryFilter] = useState('all');
  const [cityFilter, setCityFilter] = useState('all');
  const [sort, setSort] = useState('newest');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lang, setLang] = useState<'en' | 'es'>('en');
  const [batch, setBatch] = useState<{ kind: 'cold' | 'followup'; ids: string[]; preview: string; body: string; custom: boolean; mixed: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const stopRef = useRef(false);
  const [result, setResult] = useState<{ variant: string; text: string } | null>(null);

  const [single, setSingle] = useState<{ lead: SmsLead; kind: 'cold' | 'followup'; body: string; viaPhone?: boolean } | null>(null);
  const [singleError, setSingleError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/leads`);
      setLeads(res.data.leads);
      setMeta({
        skippedNoValidPhone: res.data.skippedNoValidPhone,
        followUpAfterDays: res.data.followUpAfterDays,
        batchMax: res.data.batchMax,
        inSendWindow: res.data.inSendWindow
      });
      setLoadError('');
    } catch (e) {
      setLoadError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const industries = useMemo(() => Array.from(new Set(leads.map((l) => l.industry).filter(Boolean) as string[])).sort(), [leads]);
  const cities = useMemo(() => Array.from(new Set(leads.map((l) => l.city).filter(Boolean) as string[])).sort(), [leads]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    const rows = leads.filter((l) => {
      if (q) {
        const hay = `${l.businessName || ''} ${l.contactName || ''} ${l.city || ''} ${l.industry || ''} ${l.instagram || ''}`.toLowerCase();
        if (!hay.includes(q) && !(digits.length >= 3 && l.phone.includes(digits))) return false;
      }
      if (statusFilter !== 'all' && l.status !== statusFilter) return false;
      if (sourceFilter === 'inbound' && !['mockup_form', 'free_audit_form'].includes(l.source)) return false;
      if (sourceFilter !== 'all' && sourceFilter !== 'inbound' && l.source !== sourceFilter) return false;
      if (emailFilter === 'email_sent' && !l.coldEmailSent) return false;
      if (emailFilter === 'email_not_sent' && l.coldEmailSent) return false;
      // This list already excludes closed/converted clients (see leadQuery in sms.js).
      if (emailFilter === 'email_opened' && !l.coldEmailOpened) return false;
      if (emailFilter === 'email_clicked' && !l.coldEmailClicked) return false;
      if (emailFilter === 'dm_sent' && !l.dmSent) return false;
      if (emailFilter === 'called' && !l.called) return false;
      if (industryFilter !== 'all' && l.industry !== industryFilter) return false;
      if (cityFilter !== 'all' && l.city !== cityFilter) return false;
      if (websiteFilter === 'no_site' && l.websiteStatus !== 'none') return false;
      if (websiteFilter === 'needs_new' && !['none', 'outdated', 'under_construction'].includes(l.websiteStatus)) return false;
      if (websiteFilter !== 'all' && !['no_site', 'needs_new'].includes(websiteFilter) && l.websiteStatus !== websiteFilter) return false;
      return true;
    });
    const time = (d?: string) => (d ? new Date(d).getTime() : 0);
    rows.sort((a, b) =>
      sort === 'name'
        ? (a.businessName || '').localeCompare(b.businessName || '')
        : sort === 'oldest'
          ? time(a.createdAt) - time(b.createdAt)
          : sort === 'last_texted'
            ? time(b.followUpTextSentAt || b.coldTextSentAt) - time(a.followUpTextSentAt || a.coldTextSentAt)
            : time(b.createdAt) - time(a.createdAt)
    );
    return rows;
  }, [leads, search, statusFilter, sourceFilter, emailFilter, industryFilter, cityFilter, websiteFilter, sort]);

  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [search, statusFilter, sourceFilter, emailFilter, industryFilter, cityFilter, websiteFilter, sort, pageSize]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const allPageSelected = pageRows.length > 0 && pageRows.every((l) => selected.has(l._id));

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const togglePage = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      pageRows.forEach((l) => (allPageSelected ? next.delete(l._id) : next.add(l._id)));
      return next;
    });

  const selectedLeads = leads.filter((l) => selected.has(l._id));
  const coldIds = selectedLeads.filter(canCold).map((l) => l._id);
  const followIds = selectedLeads.filter(canFollowUp).map((l) => l._id);

  const openBatch = async (kind: 'cold' | 'followup') => {
    const ids = kind === 'cold' ? coldIds : followIds;
    setResult(null);
    try {
      const picked = leads.filter((l) => ids.includes(l._id));
      const pitch = (l: SmsLead) => (l.websiteStatus === 'has_site' ? 'ads' : 'web');
      const mixed = new Set(picked.map(pitch)).size > 1;
      const [example, generic] = await Promise.all([
        axios.get(`${API}/leads/${ids[0]}/template`, { params: { kind, lang } }),
        axios.get(`${API}/leads/${ids[0]}/template`, { params: { kind, lang, placeholder: 1 } })
      ]);
      setBatch({ kind, ids, preview: example.data.body, body: generic.data.body, custom: false, mixed });
    } catch (e) {
      setResult({ variant: 'danger', text: errMsg(e) });
    }
  };

  const sendBatch = async () => {
    if (!batch) return;
    setSending(true);
    stopRef.current = false;
    let sent = 0;
    const skipped: string[] = [];
    let error = '';
    // Groups of batchMax per request (server limit), one after another.
    for (let i = 0; i < batch.ids.length; i += meta.batchMax) {
      if (stopRef.current) break;
      const chunk = batch.ids.slice(i, i + meta.batchMax);
      setProgress({ done: i, total: batch.ids.length });
      try {
        const res = await axios.post(`${API}/leads/text-batch`, { ids: chunk, kind: batch.kind, lang, body: batch.custom ? batch.body : undefined });
        sent += res.data.sent;
        (res.data.results as any[]).filter((r) => !r.ok).forEach((f) => skipped.push(`${f.businessName || 'lead'} (${f.message})`));
      } catch (e) {
        error = errMsg(e);
        break;
      }
    }
    const stopped = stopRef.current;
    setProgress(null);
    setResult({
      variant: error ? 'danger' : skipped.length || stopped ? 'warning' : 'success',
      text:
        `Sent ${sent} of ${batch.ids.length}.` +
        (stopped ? ' Stopped.' : '') +
        (error ? ` Stopped on error: ${error}` : '') +
        (skipped.length ? ` Skipped ${skipped.length}: ${skipped.slice(0, 15).join(', ')}${skipped.length > 15 ? '…' : ''}` : '')
    });
    setBatch(null);
    setSelected(new Set());
    setSending(false);
    load();
  };

  const openSingle = async (lead: SmsLead, kind: 'cold' | 'followup', l = lead.textLang || lang, viaPhone = false) => {
    setSingleError('');
    try {
      const res = await axios.get(`${API}/leads/${lead._id}/template`, { params: { kind, lang: l } });
      setSingle({ lead, kind, body: res.data.body, viaPhone });
    } catch (e) {
      setResult({ variant: 'danger', text: errMsg(e) });
    }
  };

  const sendSingle = async () => {
    if (!single) return;
    setSending(true);
    setSingleError('');
    try {
      await axios.post(`${API}/leads/${single.lead._id}/text`, { kind: single.kind, lang, body: single.body });
      setResult({ variant: 'success', text: `Texted ${single.lead.businessName || formatPhone(single.lead.phone)}.` });
      setSingle(null);
      load();
    } catch (e) {
      setSingleError(errMsg(e));
    } finally {
      setSending(false);
    }
  };

  // Sent from Gen's own phone: record it so the lead's status and thread update.
  const markSentFromPhone = async () => {
    if (!single) return;
    setSending(true);
    setSingleError('');
    try {
      await axios.post(`${API}/leads/${single.lead._id}/manual`, { kind: single.kind, lang, body: single.body });
      setResult({ variant: 'success', text: `Marked ${single.lead.businessName || formatPhone(single.lead.phone)} as texted from your phone.` });
      setSingle(null);
      load();
    } catch (e) {
      setSingleError(errMsg(e));
    } finally {
      setSending(false);
    }
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    leads.forEach((l) => (c[l.status] = (c[l.status] || 0) + 1));
    return c;
  }, [leads]);

  const sendBlocked = !configured || !meta.inSendWindow;

  const audienceToggle = (
    <div style={{ padding: '0.6rem 0.75rem', borderBottom: '1px solid #2b2b2b', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
      <span style={{ color: '#aaa', fontSize: '0.85rem' }}>Send to:</span>
      <Button size="sm" variant={audience === 'leads' ? 'success' : 'outline-success'} onClick={() => setAudience('leads')}>Leads</Button>
      <Button size="sm" variant={audience === 'subscribers' ? 'success' : 'outline-success'} onClick={() => setAudience('subscribers')}>Subscribers</Button>
    </div>
  );

  if (audience === 'subscribers') {
    return (
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', color: 'white', overflowY: 'auto' }}>
        {audienceToggle}
        <SubscriberCampaign configured={configured} />
      </div>
    );
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', color: 'white' }}>
      {audienceToggle}
      <div style={{ padding: '0.75rem', borderBottom: '1px solid #2b2b2b', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
        <Form.Control size="sm" style={{ ...input, maxWidth: 240 }} placeholder="Search business, city, phone…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as any)}>
          <option value="all">Any text status ({leads.length})</option>
          {(Object.keys(STATUS) as LeadStatus[]).map((k) => (
            <option key={k} value={k}>{STATUS[k][0]} ({counts[k] || 0})</option>
          ))}
        </Form.Select>
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={websiteFilter} onChange={(e) => setWebsiteFilter(e.target.value)}>
          <option value="all">Any website</option>
          <option value="no_site">No website</option>
          <option value="needs_new">Needs a new website (none, outdated, under construction)</option>
          <option value="outdated">Outdated website</option>
          <option value="under_construction">Under construction</option>
          <option value="has_site">Has a website (ads pitch)</option>
        </Form.Select>
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
          <option value="all">All leads</option>
          <option value="inbound">Inbound</option>
          <option value="newsletter">Newsletter</option>
          <option value="outbound">Outbound</option>
        </Form.Select>
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={emailFilter} onChange={(e) => setEmailFilter(e.target.value)}>
          <option value="all">Any other contact</option>
          <option value="email_sent">Cold email sent</option>
          <option value="email_not_sent">Cold email not sent</option>
          <option value="email_opened">Cold email seen (not closed)</option>
          <option value="email_clicked">Cold email clicked (not closed)</option>
          <option value="dm_sent">DM sent</option>
          <option value="called">Called</option>
        </Form.Select>
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={industryFilter} onChange={(e) => setIndustryFilter(e.target.value)}>
          <option value="all">All categories</option>
          {industries.map((i) => <option key={i} value={i}>{i}</option>)}
        </Form.Select>
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={cityFilter} onChange={(e) => setCityFilter(e.target.value)}>
          <option value="all">All cities</option>
          {cities.map((c) => <option key={c} value={c}>{c}</option>)}
        </Form.Select>
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="name">Business name A–Z</option>
          <option value="last_texted">Last texted</option>
        </Form.Select>
      </div>

      <div style={{ padding: '0.6rem 0.75rem', borderBottom: '1px solid #2b2b2b', display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
        <span style={{ color: '#aaa', fontSize: '0.85rem' }}>{selected.size} selected</span>
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={lang} onChange={(e) => setLang(e.target.value as 'en' | 'es')}>
          <option value="en">English</option>
          <option value="es">Español</option>
        </Form.Select>
        <Button size="sm" variant="success" disabled={sendBlocked || !coldIds.length} onClick={() => openBatch('cold')}>
          Send cold text ({coldIds.length})
        </Button>
        <Button size="sm" variant="outline-warning" disabled={sendBlocked || !followIds.length} onClick={() => openBatch('followup')}>
          Send follow-up ({followIds.length})
        </Button>
        <Button size="sm" variant="outline-light" disabled={!filtered.length} onClick={() => setSelected(new Set(filtered.map((l) => l._id)))}>
          Select all {filtered.length}
        </Button>
        {selected.size ? <Button size="sm" variant="link" style={{ color: '#aaa' }} onClick={() => setSelected(new Set())}>Clear</Button> : null}
        <span style={{ color: '#888', fontSize: '0.78rem', marginLeft: 'auto' }}>
          6am–11pm ET {meta.inSendWindow ? <Badge bg="success">open</Badge> : <Badge bg="secondary">closed now</Badge>} · follow-up due after {meta.followUpAfterDays} days
        </span>
      </div>

      {!configured ? <Alert variant="warning" style={{ margin: '0.5rem 0.75rem 0' }}>Twilio isn't connected yet.</Alert> : null}
      {result ? <Alert variant={result.variant} dismissible onClose={() => setResult(null)} style={{ margin: '0.5rem 0.75rem 0' }}>{result.text}</Alert> : null}
      {loadError ? <Alert variant="danger" style={{ margin: '0.5rem 0.75rem 0' }}>{loadError}</Alert> : null}

      <div style={{ flex: '1 1 auto', maxHeight: 'calc(100vh - 7rem)', overflow: 'auto' }}>
        {loading ? (
          <p style={{ color: '#888', padding: '1rem' }}>Loading leads…</p>
        ) : (
          <Table size="sm" variant="dark" hover style={{ marginBottom: 0 }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 1, background: '#212529' }}>
              <tr>
                <th><Form.Check checked={allPageSelected} onChange={togglePage} aria-label="Select page" /></th>
                <th>Business</th>
                <th>Phone</th>
                <th>City</th>
                <th>Website</th>
                <th>Category</th>
                <th>Text status</th>
                <th>Other</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {pageRows.map((l) => (
                <tr key={l._id}>
                  <td><Form.Check checked={selected.has(l._id)} onChange={() => toggle(l._id)} /></td>
                  <td>
                    {l.businessName || '—'}
                    {l.instagram ? <div style={{ color: '#888', fontSize: '0.75rem' }}>{l.instagram}</div> : null}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <Button variant="link" size="sm" style={{ color: '#68FF00', padding: 0 }} onClick={() => onOpenThread?.(l.phone)}>{formatPhone(l.phone)}</Button>
                  </td>
                  <td>{l.city}</td>
                  <td style={{ fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                    {l.websiteStatus === 'none' ? <span style={{ color: '#888' }}>None</span>
                      : l.websiteStatus === 'outdated' ? <Badge bg="warning" text="dark">Outdated</Badge>
                      : l.websiteStatus === 'under_construction' ? <Badge bg="warning" text="dark">Under construction</Badge>
                      : <Badge bg="secondary">Has site</Badge>}
                  </td>
                  <td>{l.industry}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <Badge bg={STATUS[l.status][1]}>{STATUS[l.status][0]}</Badge>
                    <div style={{ color: '#888', fontSize: '0.72rem' }}>
                      {l.coldTextSentAt ? `Cold ${short(l.coldTextSentAt)}` : ''}
                      {l.followUpTextSentAt ? ` · F/U ${short(l.followUpTextSentAt)}` : ''}
                      {l.repliedAt ? ` · Replied ${short(l.repliedAt)}` : ''}
                      {l.textLang === 'es' ? ' · ES' : ''}
                    </div>
                  </td>
                  <td style={{ fontSize: '0.75rem', color: '#aaa', whiteSpace: 'nowrap' }}>
                    {[l.coldEmailSent && 'Emailed', l.dmSent && 'DM', l.called && 'Called'].filter(Boolean).join(' · ')}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {canCold(l) ? (
                      <div style={{ display: 'flex', gap: '0.35rem' }}>
                        <Button size="sm" variant="outline-success" disabled={sendBlocked} onClick={() => openSingle(l, 'cold')}>Text</Button>
                        <Button size="sm" variant="outline-info" title="Send from your phone's Messages app" onClick={() => openSingle(l, 'cold', undefined, true)}>📱 iMessage</Button>
                      </div>
                    ) : canFollowUp(l) ? (
                      <div style={{ display: 'flex', gap: '0.35rem' }}>
                        <Button size="sm" variant="outline-warning" disabled={sendBlocked} onClick={() => openSingle(l, 'followup')}>Follow up</Button>
                        <Button size="sm" variant="outline-info" title="Send from your phone's Messages app" onClick={() => openSingle(l, 'followup', undefined, true)}>📱 iMessage</Button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
              {!pageRows.length ? (
                <tr><td colSpan={9} style={{ color: '#888', padding: '1rem' }}>No web dev leads with a phone number match these filters.</td></tr>
              ) : null}
            </tbody>
          </Table>
        )}
      </div>

      <div style={{ padding: '0.5rem 0.75rem', borderTop: '1px solid #2b2b2b', display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
        <span style={{ color: '#888', fontSize: '0.8rem' }}>
          {filtered.length} leads{meta.skippedNoValidPhone ? ` · ${meta.skippedNoValidPhone} hidden (no valid US phone)` : ''}
        </span>
        <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
          {[25, 50, 100].map((n) => <option key={n} value={n}>{n} / page</option>)}
        </Form.Select>
        <Pagination size="sm" style={{ margin: 0, marginLeft: 'auto' }}>
          <Pagination.Prev disabled={page <= 1} onClick={() => setPage(page - 1)} />
          <Pagination.Item active>{page} / {pageCount}</Pagination.Item>
          <Pagination.Next disabled={page >= pageCount} onClick={() => setPage(page + 1)} />
        </Pagination>
      </div>

      <Modal show={Boolean(batch)} onHide={() => !sending && setBatch(null)} centered>
        <Modal.Header closeButton style={{ background: '#111', color: 'white', borderColor: '#2b2b2b' }}>
          <Modal.Title>{batch?.kind === 'cold' ? 'Send cold text' : 'Send follow-up'} to {batch?.ids.length} leads</Modal.Title>
        </Modal.Header>
        <Modal.Body style={{ background: '#111', color: 'white' }}>
          <Form.Check
            type="switch"
            id="batch-custom"
            label="Write my own message"
            checked={Boolean(batch?.custom)}
            onChange={(e) => batch && setBatch({ ...batch, custom: e.target.checked })}
            className="mb-2"
          />
          {batch?.custom ? (
            <>
              <Form.Control as="textarea" rows={6} style={input} value={batch.body} onChange={(e) => setBatch({ ...batch, body: e.target.value })} />
              <div style={{ color: '#888', fontSize: '0.75rem', marginTop: 4 }}>
                {'{business}'} is replaced with each lead's business name · {batch.body.length} characters
                {batch.kind === 'cold' ? ' · an opt-out line is added if missing' : ''}
              </div>
              {batch.mixed ? (
                <Alert variant="warning" style={{ marginTop: '0.5rem', marginBottom: 0, fontSize: '0.85rem' }}>
                  Your selection mixes leads with and without a website. This one message goes to all of them.
                </Alert>
              ) : null}
            </>
          ) : (
            <>
              <p style={{ color: '#aaa', fontSize: '0.85rem' }}>
                Each lead gets the default message for their situation (no website, outdated site, or has a site) with their own business name. Example:
              </p>
              <div style={{ whiteSpace: 'pre-wrap', background: '#1b1b1b', border: '1px solid #333', borderRadius: 8, padding: '0.7rem' }}>{batch?.preview}</div>
            </>
          )}
          <p style={{ color: '#888', fontSize: '0.75rem', marginTop: '0.5rem', marginBottom: 0 }}>
            Sends about one per second, in groups of {meta.batchMax}{batch && batch.ids.length > meta.batchMax ? ` (about ${Math.ceil(batch.ids.length / 60)} min total, keep this page open)` : ''}. Numbers that opted out or were already texted are skipped.
          </p>
        </Modal.Body>
        <Modal.Footer style={{ background: '#111', borderColor: '#2b2b2b' }}>
          {sending ? (
            <>
              <span style={{ color: '#aaa', fontSize: '0.85rem', marginRight: 'auto' }}>
                {progress ? `Sending… ${progress.done} of ${progress.total} done` : 'Sending…'}
              </span>
              <Button variant="outline-danger" onClick={() => (stopRef.current = true)}>Stop</Button>
            </>
          ) : (
            <>
              <Button variant="outline-light" onClick={() => setBatch(null)}>Cancel</Button>
              <Button variant="success" disabled={Boolean(batch?.custom && !batch.body.trim())} onClick={sendBatch}>{`Send ${batch?.ids.length}`}</Button>
            </>
          )}
        </Modal.Footer>
      </Modal>

      <Modal show={Boolean(single)} onHide={() => !sending && setSingle(null)} centered>
        <Modal.Header closeButton style={{ background: '#111', color: 'white', borderColor: '#2b2b2b' }}>
          <Modal.Title>{single?.kind === 'cold' ? 'Cold text' : 'Follow-up'} · {single?.lead.businessName || (single && formatPhone(single.lead.phone))}</Modal.Title>
        </Modal.Header>
        <Modal.Body style={{ background: '#111', color: 'white' }}>
          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
            {(['en', 'es'] as const).map((l) => (
              <Button key={l} size="sm" variant={lang === l ? 'success' : 'outline-light'} onClick={() => { setLang(l); single && openSingle(single.lead, single.kind, l, single.viaPhone); }}>
                {l === 'en' ? 'English' : 'Español'}
              </Button>
            ))}
          </div>
          <Form.Control as="textarea" rows={6} style={input} value={single?.body || ''} onChange={(e) => single && setSingle({ ...single, body: e.target.value })} />
          <div style={{ color: '#888', fontSize: '0.75rem', marginTop: 4 }}>{single?.body.length || 0} characters{single?.kind === 'cold' ? ' · an opt-out line is added if you remove it' : ''}</div>
          {single?.viaPhone && single.body.trim() ? (
            isPhoneDevice() ? (
              <div style={{ color: '#aaa', fontSize: '0.8rem', marginTop: '0.75rem' }}>
                Tap <b>Open in Messages</b>, press Send, then come back and tap <b>Mark as texted</b>.
              </div>
            ) : (
              <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', marginTop: '0.75rem' }}>
                <div style={{ background: 'white', padding: 8, borderRadius: 8, lineHeight: 0 }}>
                  <QRCodeSVG value={smsLink(single.lead.phone, withOptOut(single.body, single.kind, lang))} size={168} />
                </div>
                <div style={{ color: '#aaa', fontSize: '0.8rem' }}>
                  Scan with your phone's camera: Messages opens with {formatPhone(single.lead.phone)} and this text filled in. Press Send there, then click <b>Mark as texted</b>.
                </div>
              </div>
            )
          ) : null}
          {singleError ? <Alert variant="danger" style={{ marginTop: '0.5rem', marginBottom: 0 }}>{singleError}</Alert> : null}
        </Modal.Body>
        <Modal.Footer style={{ background: '#111', borderColor: '#2b2b2b' }}>
          <Button variant="outline-light" disabled={sending} onClick={() => setSingle(null)}>Cancel</Button>
          {single?.viaPhone ? (
            <>
              {isPhoneDevice() ? (
                <Button as="a" variant="info" href={single.body.trim() ? smsLink(single.lead.phone, withOptOut(single.body, single.kind, lang)) : undefined}>
                  Open in Messages
                </Button>
              ) : null}
              <Button variant="success" disabled={sending || !single.body.trim()} onClick={markSentFromPhone}>{sending ? 'Saving…' : 'Mark as texted'}</Button>
            </>
          ) : (
            <Button variant="success" disabled={sending || !single?.body.trim()} onClick={sendSingle}>{sending ? 'Sending…' : 'Send'}</Button>
          )}
        </Modal.Footer>
      </Modal>
    </div>
  );
}
