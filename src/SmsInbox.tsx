import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Badge, Button, Card, Container, Form } from 'react-bootstrap';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { adminLogin, restoreAdminSession } from './adminAuth';
import SmsLeads from './SmsLeads';

const API = `${process.env.REACT_APP_API_BASE_URL || ''}/api/sms/admin`;
const POLL_MS = 10000;

type Conversation = {
  phone: string;
  lastBody: string;
  lastDirection: 'in' | 'out';
  lastAt: string;
  unread: number;
  isLead?: boolean;
  status: 'pending' | 'active' | 'opted_out' | null;
  lead: {
    status: LeadTextStatus;
    coldEmailSent: boolean;
    coldEmailOpened: boolean;
    coldEmailClicked: boolean;
    closed: boolean;
    dmSent: boolean;
    called: boolean;
  } | null;
};

type LeadTextStatus = 'new' | 'cold_sent' | 'follow_up_due' | 'followed_up' | 'replied' | 'opted_out';

// Same options as the "Text status" / "Other contact" filters on the Campaigns leads table.
const LEAD_TEXT_STATUS: [LeadTextStatus, string][] = [
  ['new', 'Not texted'],
  ['cold_sent', 'Cold text sent'],
  ['follow_up_due', 'Follow-up due'],
  ['followed_up', 'Followed up'],
  ['replied', 'Replied'],
  ['opted_out', 'Opted out']
];

const matchesFilter = (c: Conversation, f: string) => {
  if (f === 'all') return true;
  if (f === 'unread') return c.unread > 0;
  if (f === 'leads') return Boolean(c.isLead);
  if (f === 'subscribers') return c.status === 'active';
  if (f === 'opted_out') return c.status === 'opted_out';
  if (f.startsWith('text:')) return c.lead?.status === f.slice(5);
  if (f === 'email_sent') return Boolean(c.lead?.coldEmailSent);
  if (f === 'email_not_sent') return Boolean(c.lead) && !c.lead!.coldEmailSent;
  // Opened/clicked but not a closed client = engaged but never booked a call.
  if (f === 'email_opened') return Boolean(c.lead?.coldEmailOpened) && !c.lead!.closed;
  if (f === 'email_clicked') return Boolean(c.lead?.coldEmailClicked) && !c.lead!.closed;
  if (f === 'dm_sent') return Boolean(c.lead?.dmSent);
  if (f === 'called') return Boolean(c.lead?.called);
  return true;
};

type Message = { _id: string; direction: 'in' | 'out'; body: string; campaign?: string; createdAt: string };

const STATUS_LABEL: Record<string, [string, string]> = {
  active: ['Subscribed', 'success'],
  pending: ['Pending', 'warning'],
  opted_out: ['Opted out', 'secondary']
};

const formatPhone = (p: string) => {
  const m = p.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
};

const when = (d: string) => {
  const date = new Date(d);
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

const errMsg = (e: any) => e?.response?.data?.message || e?.message || 'Something went wrong.';

export default function SmsInbox() {
  const navigate = useNavigate();
  const [authed, setAuthed] = useState(false);
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [configured, setConfigured] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [status, setStatus] = useState<Conversation['status']>(null);
  const [threadLeads, setThreadLeads] = useState<{ _id: string; businessName?: string; contactName?: string; city?: string }[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [composing, setComposing] = useState(false);
  const [tab, setTab] = useState<'conversations' | 'leads'>('conversations');
  const [convFilter, setConvFilter] = useState('all');
  const [newPhone, setNewPhone] = useState('');
  const [newBody, setNewBody] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = 'Enigma Labs | Messages';
    const linked = new URLSearchParams(window.location.search).get('phone');
    if (linked) setSelected(linked);
    restoreAdminSession().then((ok) => ok && setAuthed(true));
  }, []);

  const loadConversations = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/conversations`);
      setConversations(res.data.conversations);
      setConfigured(res.data.configured);
      setLoadError('');
    } catch (e: any) {
      if (e?.response?.status === 401) setAuthed(false);
      else setLoadError(errMsg(e));
    }
  }, []);

  const loadThread = useCallback(async (phone: string) => {
    const res = await axios.get(`${API}/thread/${encodeURIComponent(phone)}?markRead=1`);
    setMessages(res.data.messages);
    setStatus(res.data.contact?.status || null);
    setThreadLeads(res.data.leads || []);
  }, []);

  // Poll the list, and the open thread, while the page is visible.
  useEffect(() => {
    if (!authed) return;
    loadConversations();
    const t = setInterval(() => {
      if (document.hidden) return;
      loadConversations();
      if (selected) loadThread(selected).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(t);
  }, [authed, selected, loadConversations, loadThread]);

  useEffect(() => {
    if (!selected) return;
    setSendError('');
    setDraft('');
    loadThread(selected).then(loadConversations).catch((e) => setSendError(errMsg(e)));
  }, [selected, loadThread, loadConversations]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected || !draft.trim()) return;
    setSending(true);
    setSendError('');
    try {
      await axios.post(`${API}/reply`, { phone: selected, body: draft.trim() });
      setDraft('');
      await loadThread(selected);
      loadConversations();
    } catch (e) {
      setSendError(errMsg(e));
    } finally {
      setSending(false);
    }
  };

  const sendNew = async (event: React.FormEvent) => {
    event.preventDefault();
    setSending(true);
    setSendError('');
    try {
      const res = await axios.post(`${API}/reply`, { phone: newPhone, body: newBody.trim() });
      setNewPhone('');
      setNewBody('');
      setComposing(false);
      await loadConversations();
      setSelected(res.data.phone);
    } catch (e) {
      setSendError(errMsg(e));
    } finally {
      setSending(false);
    }
  };

  const deleteThread = async () => {
    if (!selected) return;
    if (!window.confirm(`Permanently delete every text with ${formatPhone(selected)}? This can't be undone.`)) return;
    try {
      await axios.delete(`${API}/thread/${encodeURIComponent(selected)}`);
      setSelected(null);
      setMessages([]);
      loadConversations();
    } catch (e) {
      setSendError(errMsg(e));
    }
  };

  const login = async (event: React.FormEvent) => {
    event.preventDefault();
    if (await adminLogin(password)) {
      setAuthed(true);
      setLoginError('');
    } else {
      setLoginError('Incorrect password.');
      setPassword('');
    }
  };

  if (!authed) {
    return (
      <Container style={{ paddingTop: '6rem', maxWidth: 500 }}>
        <Card style={{ background: '#111', color: 'white', border: '1px solid #2b2b2b' }}>
          <Card.Body>
            <h1 style={{ color: '#68FF00' }}>Messages</h1>
            {loginError ? <Alert variant="danger">{loginError}</Alert> : null}
            <Form onSubmit={login}>
              <Form.Control type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Admin password" className="mb-3" />
              <Button type="submit" variant="success">Unlock</Button>
            </Form>
          </Card.Body>
        </Card>
      </Container>
    );
  }

  const q = search.replace(/\D/g, '') || search.toLowerCase();
  const filtered = conversations.filter(
    (c) =>
      (!search.trim() || c.phone.includes(q) || (c.lastBody || '').toLowerCase().includes(search.toLowerCase())) &&
      matchesFilter(c, convFilter)
  );
  const totalUnread = conversations.reduce((n, c) => n + c.unread, 0);
  const canReply = configured && status !== 'opted_out';

  return (
    <Container fluid style={{ paddingTop: '5.5rem', paddingBottom: '1rem', maxWidth: 1400 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
        <h1 style={{ color: '#68FF00', margin: 0, fontSize: '1.8rem' }}>
          Messages {totalUnread ? <Badge bg="success" pill style={{ fontSize: '0.9rem', verticalAlign: 'middle' }}>{totalUnread}</Badge> : null}
        </h1>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <Button size="sm" variant={tab === 'conversations' ? 'success' : 'outline-success'} onClick={() => setTab('conversations')}>Conversations</Button>
          <Button size="sm" variant={tab === 'leads' ? 'success' : 'outline-success'} onClick={() => setTab('leads')}>Campaigns</Button>
          <Button variant="outline-light" size="sm" onClick={() => navigate('/admin')}>← Admin</Button>
        </div>
      </div>

      {!configured ? <Alert variant="warning">Twilio isn't connected yet, so replies can't be sent. Add the TWILIO_* env vars in Vercel.</Alert> : null}
      {loadError ? <Alert variant="danger">{loadError}</Alert> : null}

      {tab === 'leads' ? (
        <div style={{ minHeight: 'calc(100vh - 11rem)', border: '1px solid #2b2b2b', borderRadius: 12, overflow: 'hidden', background: '#0d0d0d' }}>
          <SmsLeads configured={configured} onOpenThread={(phone) => { setComposing(false); setSelected(phone); setTab('conversations'); }} />
        </div>
      ) : (
      <div className="sms-inbox" style={{ display: 'flex', height: 'calc(100vh - 11rem)', minHeight: 420, border: '1px solid #2b2b2b', borderRadius: 12, overflow: 'hidden', background: '#0d0d0d', color: 'white' }}>
        {/* Conversation list */}
        <div className={`sms-list${selected || composing ? ' has-selection' : ''}`} style={{ width: 340, borderRight: '1px solid #2b2b2b', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '0.6rem', display: 'flex', gap: '0.4rem' }}>
            <Button size="sm" variant="success" style={{ whiteSpace: 'nowrap' }} onClick={() => { setSelected(null); setSendError(''); setComposing(true); }}>+ Text</Button>
            <Button size="sm" variant="outline-success" style={{ whiteSpace: 'nowrap' }} onClick={() => setTab('leads')}>+ Campaign</Button>
            <Form.Control size="sm" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search number or text" style={{ background: '#1b1b1b', color: 'white', border: '1px solid #333' }} />
          </div>
          <div style={{ padding: '0 0.6rem 0.6rem' }}>
            <Form.Select size="sm" value={convFilter} onChange={(e) => setConvFilter(e.target.value)} style={{ background: '#1b1b1b', color: 'white', border: '1px solid #333' }}>
              <option value="all">All conversations</option>
              <option value="unread">Unread</option>
              <option value="leads">Leads (cold texted)</option>
              <option value="subscribers">Subscribers</option>
              <option value="opted_out">Opted out</option>
              <optgroup label="Lead text status">
                {LEAD_TEXT_STATUS.map(([k, label]) => (
                  <option key={k} value={`text:${k}`}>{label}</option>
                ))}
              </optgroup>
              <optgroup label="Lead other contact">
                <option value="email_sent">Cold email sent</option>
                <option value="email_not_sent">Cold email not sent</option>
                <option value="email_opened">Cold email seen (not closed)</option>
                <option value="email_clicked">Cold email clicked (not closed)</option>
                <option value="dm_sent">DM sent</option>
                <option value="called">Called</option>
              </optgroup>
            </Form.Select>
          </div>
          <div style={{ overflowY: 'auto', flex: 1 }}>
            {filtered.length === 0 ? (
              <p style={{ color: '#888', padding: '1rem', margin: 0 }}>No conversations yet. Texts sent to your Twilio number show up here.</p>
            ) : (
              filtered.map((c) => (
                <div
                  key={c.phone}
                  onClick={() => { setComposing(false); setSelected(c.phone); }}
                  style={{ padding: '0.7rem 0.9rem', cursor: 'pointer', borderBottom: '1px solid #1c1c1c', background: selected === c.phone ? '#1a2b10' : 'transparent' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                    <span style={{ fontWeight: c.unread ? 700 : 500 }}>{formatPhone(c.phone)}</span>
                    <span style={{ color: '#888', fontSize: '0.75rem', whiteSpace: 'nowrap' }}>{when(c.lastAt)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', alignItems: 'center' }}>
                    <span style={{ color: c.unread ? '#ddd' : '#888', fontSize: '0.85rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {c.lastDirection === 'out' ? 'You: ' : ''}{c.lastBody}
                    </span>
                    {c.unread ? <Badge bg="success" pill>{c.unread}</Badge> : null}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Thread */}
        <div className={`sms-thread${selected || composing ? ' has-selection' : ''}`} style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          {composing ? (
            <Form onSubmit={sendNew} style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <Button className="sms-back" size="sm" variant="outline-light" onClick={() => setComposing(false)}>←</Button>
                <b>New message</b>
              </div>
              <Form.Control type="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="Phone number, e.g. (305) 555-1234" style={{ background: '#1b1b1b', color: 'white', border: '1px solid #333' }} />
              <Form.Control as="textarea" rows={4} value={newBody} onChange={(e) => setNewBody(e.target.value)} placeholder="Message" style={{ background: '#1b1b1b', color: 'white', border: '1px solid #333' }} />
              {sendError ? <Alert variant="danger" style={{ margin: 0 }}>{sendError}</Alert> : null}
              <div style={{ color: '#888', fontSize: '0.8rem' }}>Only text people who've said it's OK. Numbers that replied STOP are blocked automatically.</div>
              <div><Button type="submit" variant="success" disabled={!configured || sending || !newPhone.trim() || !newBody.trim()}>{sending ? 'Sending…' : 'Send'}</Button></div>
            </Form>
          ) : !selected ? (
            <div style={{ margin: 'auto', color: '#777' }}>Select a conversation or start a new one</div>
          ) : (
            <>
              <div style={{ padding: '0.7rem 1rem', borderBottom: '1px solid #2b2b2b', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <Button className="sms-back" size="sm" variant="outline-light" onClick={() => setSelected(null)}>←</Button>
                <b>{formatPhone(selected)}</b>
                {status ? <Badge bg={STATUS_LABEL[status][1]}>{STATUS_LABEL[status][0]}</Badge> : <Badge bg="dark">Not subscribed</Badge>}
                <span style={{ color: '#aaa', fontSize: '0.85rem' }}>
                  {threadLeads.length
                    ? `Lead: ${threadLeads.map((l) => [l.businessName, l.contactName, l.city].filter(Boolean).join(' · ')).join(', ')}`
                    : 'Not in your leads'}
                </span>
                <Button size="sm" variant="outline-danger" style={{ marginLeft: 'auto' }} onClick={deleteThread}>Delete permanently</Button>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', padding: '1rem' }}>
                {messages.map((m) => (
                  <div key={m._id} style={{ display: 'flex', flexDirection: 'column', alignItems: m.direction === 'out' ? 'flex-end' : 'flex-start', margin: '0.4rem 0' }}>
                    <div style={{ maxWidth: '75%', whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: '0.5rem 0.8rem', borderRadius: 16, background: m.direction === 'out' ? '#2d6b12' : '#262626' }}>
                      {m.body}
                    </div>
                    <div style={{ color: '#777', fontSize: '0.7rem', marginTop: 2 }}>
                      {new Date(m.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                      {m.campaign && m.campaign !== 'reply' ? ` · ${m.campaign === 'auto' ? 'auto-reply' : m.campaign === 'double_optin' ? 'opt-in confirmation' : `campaign: ${m.campaign}`}` : ''}
                    </div>
                  </div>
                ))}
                <div ref={bottomRef} />
              </div>
              {sendError ? <Alert variant="danger" style={{ margin: '0 1rem 0.5rem' }}>{sendError}</Alert> : null}
              {status === 'opted_out' ? (
                <div style={{ padding: '0.8rem 1rem', color: '#999', borderTop: '1px solid #2b2b2b' }}>This number opted out. They need to text JOIN before you can message them.</div>
              ) : (
                <Form onSubmit={send} style={{ display: 'flex', gap: '0.5rem', padding: '0.7rem', borderTop: '1px solid #2b2b2b' }}>
                  <Form.Control
                    as="textarea"
                    rows={1}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        (e.currentTarget.form as HTMLFormElement)?.requestSubmit();
                      }
                    }}
                    placeholder={canReply ? 'Type a reply… (Enter to send)' : 'Twilio not connected'}
                    disabled={!canReply}
                    style={{ background: '#1b1b1b', color: 'white', border: '1px solid #333', resize: 'none' }}
                  />
                  <Button type="submit" variant="success" disabled={!canReply || sending || !draft.trim()}>
                    {sending ? '…' : 'Send'}
                  </Button>
                </Form>
              )}
            </>
          )}
        </div>
      </div>
      )}
      <style>{`
        .sms-back { display: none; }
        @media (max-width: 768px) {
          .sms-list { width: 100% !important; border-right: 0 !important; }
          .sms-list.has-selection { display: none !important; }
          .sms-thread:not(.has-selection) { display: none !important; }
          .sms-back { display: inline-block; }
        }
      `}</style>
    </Container>
  );
}
