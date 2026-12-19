import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Table } from 'react-bootstrap';
import axios from 'axios';

const API_BASE_URL = `${process.env.REACT_APP_API_BASE_URL || ''}/api`;

type Review = {
  _id: string;
  product: string;
  name: string;
  email: string;
  rating: number;
  text: string;
  approved: boolean;
  createdAt: string;
};

// Reviews from the Stemcell and Ohmwood landing pages. Only approved ones show
// on the sites.
export default function AdminReviews() {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const response = await axios.get(`${API_BASE_URL}/admin/reviews`);
      if (response.data?.ok) setReviews(response.data.reviews || []);
    } catch {
      setError('Could not load reviews.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const setApproved = async (id: string, approved: boolean) => {
    try {
      const response = await axios.patch(`${API_BASE_URL}/admin/reviews/${id}`, { approved });
      if (response.data?.ok) setReviews((list) => list.map((r) => (r._id === id ? { ...r, approved } : r)));
    } catch {
      setError('Could not update that review.');
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm('Delete this review?')) return;
    try {
      const response = await axios.delete(`${API_BASE_URL}/admin/reviews/${id}`);
      if (response.data?.ok) setReviews((list) => list.filter((r) => r._id !== id));
    } catch {
      setError('Could not delete that review.');
    }
  };

  const pending = reviews.filter((r) => !r.approved).length;

  return (
    <>
      <div style={{ marginTop: '2.5rem', marginBottom: '1rem' }}>
        <h2 style={{ color: '#68FF00', margin: 0 }}>Plugin Reviews {pending > 0 ? <Badge bg="warning" text="dark">{pending} pending</Badge> : null}</h2>
        <p style={{ color: '#d4d4d4', marginTop: '0.4rem', marginBottom: 0 }}>
          Reviews from the Stemcell and Ohmwood landing pages. They only show on the sites once approved.
        </p>
      </div>

      {error ? <Alert variant="danger" onClose={() => setError('')} dismissible>{error}</Alert> : null}
      {!loading && reviews.length === 0 ? <Alert variant="secondary">No reviews yet.</Alert> : null}

      {reviews.length > 0 ? (
        <Table striped bordered hover variant="dark" responsive>
          <thead>
            <tr>
              <th>Product</th>
              <th>Rating</th>
              <th>Name</th>
              <th>Review</th>
              <th>Submitted</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {reviews.map((review) => (
              <tr key={review._id}>
                <td style={{ textTransform: 'capitalize' }}>{review.product}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{'★'.repeat(review.rating)}{'☆'.repeat(5 - review.rating)}</td>
                <td>
                  <div>{review.name}</div>
                  <small style={{ color: '#aaa' }}>{review.email}</small>
                </td>
                <td style={{ maxWidth: '360px' }}><small>{review.text}</small></td>
                <td><small>{new Date(review.createdAt).toLocaleString()}</small></td>
                <td>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    {review.approved ? (
                      <Button size="sm" variant="outline-warning" onClick={() => setApproved(review._id, false)}>Hide</Button>
                    ) : (
                      <Button size="sm" variant="success" onClick={() => setApproved(review._id, true)}>Approve</Button>
                    )}
                    <Button size="sm" variant="outline-danger" onClick={() => remove(review._id)}>Delete</Button>
                  </div>
                  <small style={{ color: review.approved ? '#68FF00' : '#aaa' }}>{review.approved ? 'Live' : 'Pending'}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
    </>
  );
}
