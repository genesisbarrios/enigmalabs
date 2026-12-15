import { useEffect, useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import axios from 'axios';
import { QRCodeSVG } from 'qrcode.react';

const API = `${process.env.REACT_APP_API_BASE_URL || ''}/api/sms/admin`;

type Lang = 'en' | 'es';
type PhoneText = {
  kind: 'cold' | 'followup';
  lang: Lang;
  phone: string;
  body: string;
  coldTextSentAt: string | null;
  lastFollowUpAt: string | null;
  followUps: number;
  repliedAt: string | null;
  optedOut: boolean;
};

const input = { background: '#1b1b1b', color: 'white', border: '1px solid #333' };
const errMsg = (e: any) => e?.response?.data?.message || e?.message || 'Something went wrong.';
const day = (d: string) => new Date(d).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
export const formatPhone = (p: string) => {
  const m = p.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : p;
};
// Opens the phone's Messages app with the number and text filled in. The
// "?&body=" form works on both iPhone and Android.
const smsLink = (phone: string, body: string) => `sms:${phone}?&body=${encodeURIComponent(body)}`;
// iPads report a Mac user agent, so a touch-screen "Mac" counts as one too.
export const isPhoneDevice = () =>
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
// Green = not texted yet; yellow once the lead has been texted.
export const TEXTED_YELLOW = '#FFD60A';
export const IMessageIcon = ({ size = 20, texted = false }: { size?: number; texted?: boolean }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <rect width="24" height="24" rx="6" fill={texted ? TEXTED_YELLOW : '#34C759'} />
    <path
      fill="#fff"
      d="M12 5.5c-4.14 0-7.5 2.6-7.5 5.8 0 1.86 1.13 3.5 2.88 4.57-.1.9-.5 1.8-1.18 2.5 1.43-.05 2.7-.6 3.6-1.43.7.16 1.43.24 2.2.24 4.14 0 7.5-2.6 7.5-5.88S16.14 5.5 12 5.5Z"
    />
  </svg>
);

// Very small, thin "Texted" under a text button that was already used.
export const TextedNote = () => (
  <span style={{ display: 'block', fontSize: '0.6rem', fontWeight: 300, lineHeight: 1, color: TEXTED_YELLOW, letterSpacing: '0.03em', textAlign: 'center', marginTop: 2 }}>
    texted
  </span>
);

// Popup for texting a lead from Gen's own phone. Picks the cold text, or a
// reminder if they were already texted, and records it on "Mark as texted".
export default function PhoneTextModal({
  lead,
  onClose,
  onDone
}: {
  lead: { _id: string; businessName?: string; phone?: string } | null;
  onClose: () => void;
  onDone?: (message: string) => void;
}) {
  const [data, setData] = useState<PhoneText | null>(null);
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = async (id: string, lang?: Lang) => {
    setLoading(true);
    setError('');
    try {
      const res = await axios.get(`${API}/leads/${id}/phone-text`, { params: lang ? { lang } : {} });
      setData(res.data);
      setBody(res.data.body);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setData(null);
    setBody('');
    setError('');
    if (lead) load(lead._id);
  }, [lead]);

  const markTexted = async () => {
    if (!lead || !data) return;
    setSaving(true);
    setError('');
    try {
      await axios.post(`${API}/leads/${lead._id}/manual`, { kind: data.kind, lang: data.lang, body });
      onDone?.(`Marked ${lead.businessName || formatPhone(data.phone)} as texted${data.kind === 'followup' ? ' (reminder)' : ''}.`);
      onClose();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  const link = data && body.trim() && !data.optedOut ? smsLink(data.phone, body.trim()) : '';
  const name = lead?.businessName || (data ? formatPhone(data.phone) : lead?.phone || '');

  return (
    <Modal show={Boolean(lead)} onHide={() => !saving && onClose()} centered>
      <Modal.Header closeButton style={{ background: '#111', color: 'white', borderColor: '#2b2b2b' }}>
        <Modal.Title>{data?.kind === 'followup' ? 'Reminder text' : 'Text'} · {name}</Modal.Title>
      </Modal.Header>
      <Modal.Body style={{ background: '#111', color: 'white' }}>
        {data?.optedOut ? (
          <Alert variant="danger">This number replied STOP. Don't text them again.</Alert>
        ) : data?.coldTextSentAt ? (
          <Alert variant="warning" style={{ fontSize: '0.85rem' }}>
            Already texted on {day(data.coldTextSentAt)}
            {data.followUps ? `, plus ${data.followUps} reminder${data.followUps > 1 ? 's' : ''} (last ${day(data.lastFollowUpAt || data.coldTextSentAt)})` : ''}.
            {data.repliedAt ? ` They replied on ${day(data.repliedAt)}, so check the thread first.` : ''} Here's a reminder text instead.
          </Alert>
        ) : null}
        {data && !data.optedOut ? (
          <>
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
              {(['en', 'es'] as const).map((l) => (
                <Button key={l} size="sm" disabled={loading} variant={data.lang === l ? 'success' : 'outline-light'} onClick={() => lead && load(lead._id, l)}>
                  {l === 'en' ? 'English' : 'Español'}
                </Button>
              ))}
            </div>
            <Form.Control as="textarea" rows={6} style={input} value={body} onChange={(e) => setBody(e.target.value)} />
            <div style={{ color: '#888', fontSize: '0.75rem', marginTop: 4 }}>
              {body.length} characters
            </div>
            {link ? (
              isPhoneDevice() ? (
                <div style={{ color: '#aaa', fontSize: '0.8rem', marginTop: '0.75rem' }}>
                  Tap <b>Open in Messages</b>, press Send, then come back and tap <b>Mark as texted</b>.
                </div>
              ) : (
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', marginTop: '0.75rem' }}>
                  <div style={{ background: 'white', padding: 8, borderRadius: 8, lineHeight: 0 }}>
                    <QRCodeSVG value={link} size={168} />
                  </div>
                  <div style={{ color: '#aaa', fontSize: '0.8rem' }}>
                    Scan with your phone's camera: Messages opens with {formatPhone(data.phone)} and this text filled in. Press Send there, then click <b>Mark as texted</b>.
                  </div>
                </div>
              )
            ) : null}
          </>
        ) : loading ? (
          <div style={{ color: '#aaa' }}>Loading…</div>
        ) : null}
        {error ? <Alert variant="danger" style={{ marginTop: '0.5rem', marginBottom: 0 }}>{error}</Alert> : null}
      </Modal.Body>
      <Modal.Footer style={{ background: '#111', borderColor: '#2b2b2b' }}>
        <Button variant="outline-light" disabled={saving} onClick={onClose}>Cancel</Button>
        {link && isPhoneDevice() ? (
          <Button as="a" variant="info" href={link}>Open in Messages</Button>
        ) : null}
        {data && !data.optedOut ? (
          <Button variant="success" disabled={saving || loading || !body.trim()} onClick={markTexted}>{saving ? 'Saving…' : 'Mark as texted'}</Button>
        ) : null}
      </Modal.Footer>
    </Modal>
  );
}
