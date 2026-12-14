import { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Card, Col, Form, Row, Table } from 'react-bootstrap';
import axios from 'axios';
import SmsLeads from './SmsLeads';

const API = `${process.env.REACT_APP_API_BASE_URL || ''}/api/sms/admin`;

type Contact = {
  _id: string;
  phone: string;
  status: 'pending' | 'active' | 'opted_out';
  consentSource?: string;
  consentAt?: string;
  optedOutAt?: string;
  createdAt: string;
};

type Message = {
  _id: string;
  phone: string;
  direction: 'in' | 'out';
  body: string;
  campaign?: string;
  handled?: boolean;
  createdAt: string;
};

type Overview = {
  stats: { active: number; pending: number; opted_out: number };
  contacts: Contact[];
  inbox: Message[];
  configured: boolean;
  inSendWindow: boolean;
  businessName: string;
  keyword: string;
  number: string;
};

const card = { background: '#111', color: 'white', border: '1px solid #2b2b2b', marginBottom: '1rem' };
const input = { background: '#1b1b1b', color: 'white', border: '1px solid #333' };
const fmt = (d?: string) => (d ? new Date(d).toLocaleString() : '');
const STATUS_VARIANT: Record<string, string> = { active: 'success', pending: 'warning', opted_out: 'secondary' };
const errMsg = (e: any) => e?.response?.data?.message || e?.message || 'Something went wrong.';

export default function SmsPanel() {
  const [data, setData] = useState<Overview | null>(null);
  const [loadError, setLoadError] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [thread, setThread] = useState<{ phone: string; messages: Message[] } | null>(null);
  const [reply, setReply] = useState('');
  const [replyError, setReplyError] = useState('');

  const load = async () => {
    try {
      const res = await axios.get(`${API}/overview`);
      setData(res.data);
      setLoadError('');
    } catch (e) {
      setLoadError(errMsg(e));
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openThread = async (phone: string) => {
    setReply('');
    setReplyError('');
    const res = await axios.get(`${API}/thread/${encodeURIComponent(phone)}`);
    setThread({ phone, messages: res.data.messages });
  };

  const sendReply = async () => {
    if (!thread) return;
    setReplyError('');
    try {
      await axios.post(`${API}/reply`, { phone: thread.phone, body: reply });
      setReply('');
      await openThread(thread.phone);
      load();
    } catch (e) {
      setReplyError(errMsg(e));
    }
  };

  const markHandled = async (m: Message) => {
    await axios.patch(`${API}/inbox/${m._id}`, { handled: !m.handled });
    load();
  };

  const contacts = useMemo(
    () => (data?.contacts || []).filter((c) => statusFilter === 'all' || c.status === statusFilter),
    [data, statusFilter]
  );
  const unhandled = (data?.inbox || []).filter((m) => !m.handled).length;

  return (
    <section style={{ marginBottom: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
        <h2 style={{ color: '#68FF00', margin: 0 }}>SMS (Twilio)</h2>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <a href="/admin/messages" style={{ color: '#68FF00', fontSize: '0.9rem' }}>Open messages →</a>
          <Button size="sm" variant="outline-success" onClick={load}>Refresh</Button>
        </div>
      </div>

      {loadError ? <Alert variant="danger">{loadError}</Alert> : null}
      {data && !data.configured ? (
        <Alert variant="warning">
          Twilio isn't connected. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM to the Vercel env, then set the
          number's incoming-message webhook to <code>https://www.enigma-labs.com/api/sms/inbound</code>.
        </Alert>
      ) : null}

      {data ? (
        <>
          <Row className="g-3" style={{ marginBottom: '1rem' }}>
            {[
              ['Active', data.stats.active],
              ['Pending (awaiting YES)', data.stats.pending],
              ['Opted out', data.stats.opted_out],
              ['Unread texts', unhandled]
            ].map(([label, n]) => (
              <Col key={label as string} xs={6} md={3}>
                <Card style={card}>
                  <Card.Body>
                    <div style={{ color: '#9a9a9a', fontSize: '0.85rem' }}>{label}</div>
                    <div style={{ fontSize: '1.8rem', fontWeight: 700 }}>{n}</div>
                  </Card.Body>
                </Card>
              </Col>
            ))}
          </Row>
          <p style={{ color: '#9a9a9a', fontSize: '0.85rem' }}>
            People join by texting <b>{data.keyword}</b> to {data.number || 'your Twilio number'} (they get a confirmation text right away). Only
            people who opted in can be texted; numbers are never imported from leads.
          </p>

          <Card style={{ ...card, overflow: 'hidden' }}>
            <div style={{ padding: '0.75rem 1rem 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h5 style={{ color: '#68FF00', margin: 0 }}>Send campaign</h5>
            </div>
            <div style={{ height: 640 }}>
              <SmsLeads configured={data.configured} onOpenThread={(phone) => { window.location.href = `/admin/messages?phone=${encodeURIComponent(phone)}`; }} />
            </div>
          </Card>
          <Row className="g-3">

            <Col lg={12}>
              <Card style={card}>
                <Card.Body>
                  <h5 style={{ color: '#68FF00' }}>Inbox</h5>
                  {thread ? (
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                        <b>{thread.phone}</b>
                        <Button size="sm" variant="outline-light" onClick={() => setThread(null)}>← Back</Button>
                      </div>
                      <div style={{ maxHeight: 300, overflowY: 'auto', marginBottom: '0.5rem' }}>
                        {thread.messages.map((m) => (
                          <div key={m._id} style={{ textAlign: m.direction === 'out' ? 'right' : 'left', margin: '0.35rem 0' }}>
                            <span style={{ display: 'inline-block', maxWidth: '80%', whiteSpace: 'pre-wrap', padding: '0.4rem 0.6rem', borderRadius: 10, background: m.direction === 'out' ? '#1f4d0a' : '#262626' }}>
                              {m.body}
                            </span>
                            <div style={{ color: '#777', fontSize: '0.7rem' }}>{fmt(m.createdAt)}{m.campaign ? ` · ${m.campaign}` : ''}</div>
                          </div>
                        ))}
                      </div>
                      {replyError ? <Alert variant="danger">{replyError}</Alert> : null}
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <Form.Control style={input} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply…" />
                        <Button variant="success" disabled={!reply.trim() || !data.configured} onClick={sendReply}>Send</Button>
                      </div>
                    </div>
                  ) : data.inbox.length === 0 ? (
                    <p style={{ color: '#9a9a9a', margin: 0 }}>No texts yet.</p>
                  ) : (
                    <div style={{ maxHeight: 380, overflowY: 'auto' }}>
                      <Table size="sm" variant="dark" hover>
                        <tbody>
                          {data.inbox.map((m) => (
                            <tr key={m._id} style={{ cursor: 'pointer', opacity: m.handled ? 0.55 : 1 }}>
                              <td onClick={() => openThread(m.phone)} style={{ whiteSpace: 'nowrap' }}>{m.phone}</td>
                              <td onClick={() => openThread(m.phone)}>{m.body}</td>
                              <td style={{ whiteSpace: 'nowrap', color: '#9a9a9a' }}>{fmt(m.createdAt)}</td>
                              <td>
                                <Button size="sm" variant="link" style={{ color: '#68FF00', padding: 0 }} onClick={() => markHandled(m)}>
                                  {m.handled ? 'Unread' : 'Done'}
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    </div>
                  )}
                </Card.Body>
              </Card>
            </Col>
          </Row>

          <Card style={card}>
            <Card.Body>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                <h5 style={{ color: '#68FF00', margin: 0 }}>Subscribers</h5>
                <Form.Select size="sm" style={{ ...input, width: 'auto' }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="all">All</option>
                  <option value="active">Active</option>
                  <option value="pending">Pending</option>
                  <option value="opted_out">Opted out</option>
                </Form.Select>
              </div>
              {contacts.length === 0 ? (
                <p style={{ color: '#9a9a9a', margin: 0 }}>No subscribers yet.</p>
              ) : (
                <div style={{ maxHeight: 360, overflowY: 'auto' }}>
                  <Table size="sm" variant="dark" hover>
                    <thead>
                      <tr><th>Phone</th><th>Status</th><th>Source</th><th>Opted in</th><th>Opted out</th><th>Added</th></tr>
                    </thead>
                    <tbody>
                      {contacts.map((c) => (
                        <tr key={c._id} style={{ cursor: 'pointer' }} onClick={() => openThread(c.phone)}>
                          <td>{c.phone}</td>
                          <td><Badge bg={STATUS_VARIANT[c.status]}>{c.status.replace('_', ' ')}</Badge></td>
                          <td>{c.consentSource === 'web_form' ? 'Web form' : c.consentSource === 'keyword' ? 'Keyword' : ''}</td>
                          <td>{fmt(c.consentAt)}</td>
                          <td>{fmt(c.optedOutAt)}</td>
                          <td>{fmt(c.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </div>
              )}
            </Card.Body>
          </Card>
        </>
      ) : null}
    </section>
  );
}
