import { useEffect, useState } from 'react';
import { Alert, Container } from 'react-bootstrap';
import axios from 'axios';

const API_BASE_URL = `${process.env.REACT_APP_API_BASE_URL || ''}/api`;

type Info = { businessName: string; consentText: string; keyword: string; number: string };

const TextOptIn = () => {
  const [info, setInfo] = useState<Info | null>(null);
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [honeypot, setHoneypot] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = 'Enigma Labs | Get Texts';
    axios.get(`${API_BASE_URL}/sms/optin-info`).then((r) => setInfo(r.data)).catch(() => setError('Text signups are unavailable right now.'));
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await axios.post(`${API_BASE_URL}/sms/optin`, { phone, consent, website: honeypot });
      setDone(res.data.message);
    } catch (e: any) {
      setError(e?.response?.data?.message || 'Could not sign you up right now. Please try again later.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Container style={{ paddingTop: '7rem', paddingBottom: '3rem', maxWidth: 480 }}>
      <div style={{ background: '#111', border: '1px solid #68FF00', borderRadius: 20, padding: '2.25rem 1.75rem', color: 'white' }}>
        <h1 style={{ color: '#68FF00', fontSize: '1.8rem' }}>Get texts from {info?.businessName || 'Enigma Labs'}</h1>
        {done ? (
          <Alert variant="success" style={{ marginTop: '1rem' }}>{done}</Alert>
        ) : (
          <form onSubmit={submit}>
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Mobile number"
              autoComplete="tel"
              style={{ width: '100%', padding: '0.7rem', fontSize: 16, borderRadius: 8, border: '1px solid #333', background: '#1b1b1b', color: 'white', marginTop: '1rem' }}
            />
            <input type="text" name="website" value={honeypot} onChange={(e) => setHoneypot(e.target.value)} tabIndex={-1} autoComplete="off" style={{ position: 'absolute', left: '-9999px' }} aria-hidden="true" />
            <label style={{ display: 'flex', gap: '0.6rem', marginTop: '1rem', fontSize: '0.85rem', color: '#d4d4d4', alignItems: 'flex-start' }}>
              <input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 4 }} />
              <span>{info?.consentText}</span>
            </label>
            {error ? <Alert variant="danger" style={{ marginTop: '1rem' }}>{error}</Alert> : null}
            <button
              type="submit"
              disabled={submitting || !info}
              style={{ marginTop: '1rem', background: '#68FF00', color: '#000', border: 0, borderRadius: 8, padding: '0.7rem 1.4rem', fontWeight: 700 }}
            >
              {submitting ? 'Signing up…' : 'Sign up'}
            </button>
          </form>
        )}
        {info?.number ? (
          <p style={{ fontSize: '0.8rem', color: '#9a9a9a', marginTop: '1rem', marginBottom: 0 }}>
            Or text <b>{info.keyword}</b> to {info.number}. See our <a href="/PrivacyPolicy" style={{ color: '#68FF00' }}>Privacy Policy</a> and{' '}
            <a href="/TermsOfService" style={{ color: '#68FF00' }}>Terms</a>.
          </p>
        ) : null}
      </div>
    </Container>
  );
};

export default TextOptIn;
