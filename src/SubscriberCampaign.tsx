import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Form } from 'react-bootstrap';
import axios from 'axios';

const API = `${process.env.REACT_APP_API_BASE_URL || ''}/api/sms/admin`;
const input = { background: '#1b1b1b', color: 'white', border: '1px solid #333' };
const errMsg = (e: any) => e?.response?.data?.message || e?.message || 'Something went wrong.';

// Campaign to everyone who opted in (texted JOIN). Footer + business name are added server-side.
export default function SubscriberCampaign({ configured, onSent }: { configured: boolean; onSent?: () => void }) {
  const [info, setInfo] = useState<{ active: number; inSendWindow: boolean } | null>(null);
  const [campaign, setCampaign] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ variant: string; text: string } | null>(null);

  const loadInfo = () =>
    axios
      .get(`${API}/overview`)
      .then((r) => setInfo({ active: r.data.stats.active, inSendWindow: r.data.inSendWindow }))
      .catch(() => {});

  useEffect(() => {
    loadInfo();
  }, []);

  useEffect(() => {
    if (!body.trim()) return setPreview('');
    const t = setTimeout(() => {
      axios.post(`${API}/preview`, { body }).then((r) => setPreview(r.data.preview)).catch(() => {});
    }, 300);
    return () => clearTimeout(t);
  }, [body]);

  const run = async (dryRun: boolean) => {
    if (!dryRun && !window.confirm(`Send "${campaign}" to ${info?.active || 0} subscribers?`)) return;
    setSending(true);
    setResult(null);
    try {
      const res = await axios.post(`${API}/campaign`, { campaign, body, dryRun });
      const parts = Object.entries(res.data.results as Record<string, number>).map(([k, v]) => `${k}: ${v}`);
      if (res.data.remaining) parts.push(`not sent yet (time limit): ${res.data.remaining}, send again to finish`);
      setResult({ variant: dryRun ? 'info' : 'success', text: `${dryRun ? 'Dry run' : 'Sent'} — ${parts.join(' · ') || 'no subscribers yet'}` });
      if (!dryRun) {
        loadInfo();
        onSent?.();
      }
    } catch (e) {
      setResult({ variant: 'danger', text: errMsg(e) });
    } finally {
      setSending(false);
    }
  };

  const ready = campaign.trim() && body.trim();
  return (
    <div style={{ padding: '1rem', color: 'white', maxWidth: 640 }}>
      <p style={{ color: '#aaa', fontSize: '0.85rem' }}>
        Goes to everyone who texted JOIN ({info ? info.active : '…'} active). Max 1 per person per day, 6am–11pm ET.{' '}
        {info ? (info.inSendWindow ? <Badge bg="success">In send window</Badge> : <Badge bg="secondary">Outside send window</Badge>) : null}
      </p>
      <Form.Group className="mb-2">
        <Form.Label>Campaign name (unique, prevents double-sending)</Form.Label>
        <Form.Control style={input} value={campaign} onChange={(e) => setCampaign(e.target.value)} placeholder="dec-promo" />
      </Form.Group>
      <Form.Group className="mb-2">
        <Form.Label>Message</Form.Label>
        <Form.Control as="textarea" rows={4} style={input} value={body} onChange={(e) => setBody(e.target.value)} />
      </Form.Group>
      {preview ? (
        <div style={{ whiteSpace: 'pre-wrap', background: '#1b1b1b', border: '1px solid #333', borderRadius: 6, padding: '0.6rem', fontSize: '0.9rem', marginBottom: '0.5rem' }}>
          {preview}
          <div style={{ color: '#9a9a9a', fontSize: '0.75rem', marginTop: 4 }}>{preview.length} characters</div>
        </div>
      ) : null}
      <div style={{ display: 'flex', gap: '0.5rem' }}>
        <Button variant="outline-light" size="sm" disabled={sending || !ready} onClick={() => run(true)}>Dry run</Button>
        <Button variant="success" size="sm" disabled={sending || !ready || !configured || !info?.inSendWindow} onClick={() => run(false)}>
          {sending ? 'Sending…' : 'Send'}
        </Button>
      </div>
      {result ? <Alert variant={result.variant} style={{ marginTop: '0.75rem', marginBottom: 0 }}>{result.text}</Alert> : null}
    </div>
  );
}
