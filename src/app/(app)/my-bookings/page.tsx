'use client';

import { useEffect, useState, useCallback } from 'react';

interface Booking {
  id: string;
  seats: number;
  status: string;
  createdAt: string;
  idempotencyKey: string;
  event: { id: string; name: string; venue: string; eventDate: string };
}

interface Hold {
  id: string;
  seats: number;
  status: string;
  expiresAt: string;
  event: { id: string; name: string; venue: string };
  booking?: { id: string } | null;
}

export default function MyBookingsPage() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [holds, setHolds] = useState<Hold[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const authHeader = () => ({
    Authorization: `Bearer ${localStorage.getItem('token')}`,
    'Content-Type': 'application/json',
  });

  const fetchData = useCallback(async () => {
    const res = await fetch('/api/me', { headers: authHeader() });
    if (!res.ok) return;
    const data = await res.json();
    setBookings(data.data.bookings);
    setHolds(data.data.holds);
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchData();
    const t = setInterval(fetchData, 10000);
    return () => clearInterval(t);
  }, [fetchData]);

  const cancelBooking = async (id: string) => {
    const res = await fetch(`/api/bookings/${id}`, {
      method: 'DELETE',
      headers: authHeader(),
    });
    const data = await res.json();
    if (res.ok) {
      setMessage({ type: 'success', text: 'Booking cancelled. Seats returned to inventory.' });
      fetchData();
    } else {
      setMessage({ type: 'error', text: data.error });
    }
  };

  const cancelHold = async (id: string) => {
    const res = await fetch(`/api/holds/${id}`, {
      method: 'DELETE',
      headers: authHeader(),
    });
    const data = await res.json();
    if (res.ok) {
      setMessage({ type: 'success', text: 'Hold cancelled.' });
      fetchData();
    } else {
      setMessage({ type: 'error', text: data.error });
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="animate-spin w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full" />
    </div>
  );

  const activeHolds = holds.filter((h) => h.status === 'ACTIVE' && !h.booking);

  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="text-2xl font-bold text-gray-900 mb-6">My Bookings</h1>

      {message && (
        <div className={`p-3 rounded-lg text-sm mb-4 ${
          message.type === 'success'
            ? 'bg-green-50 text-green-700 border border-green-200'
            : 'bg-red-50 text-red-700 border border-red-200'
        }`}>
          {message.text}
          <button onClick={() => setMessage(null)} className="ml-2 opacity-60 hover:opacity-100">✕</button>
        </div>
      )}

      {/* Active Holds */}
      {activeHolds.length > 0 && (
        <section className="mb-8">
          <h2 className="text-lg font-semibold text-gray-700 mb-3 flex items-center gap-2">
            ⏳ Active Holds
            <span className="badge-yellow">{activeHolds.length}</span>
          </h2>
          <div className="space-y-3">
            {activeHolds.map((h) => {
              const expired = new Date(h.expiresAt) < new Date();
              const secs = Math.max(0, Math.floor((new Date(h.expiresAt).getTime() - Date.now()) / 1000));
              return (
                <div key={h.id} className="card border-yellow-200 bg-yellow-50">
                  <div className="flex items-start justify-between">
                    <div>
                      <p className="font-medium text-gray-900">{h.event.name}</p>
                      <p className="text-sm text-gray-500">{h.seats} seat{h.seats > 1 ? 's' : ''}</p>
                      {h.event.venue && <p className="text-xs text-gray-400">📍 {h.event.venue}</p>}
                    </div>
                    <div className="text-right">
                      {expired ? (
                        <span className="badge-red">Expired</span>
                      ) : (
                        <span className="text-sm font-mono font-bold text-orange-600">
                          {Math.floor(secs / 60)}:{(secs % 60).toString().padStart(2, '0')} left
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex gap-2">
                    <a href={`/events/${h.event.id}`} className="btn-primary text-sm py-1.5">
                      Confirm Now
                    </a>
                    <button
                      onClick={() => cancelHold(h.id)}
                      className="btn-secondary text-sm py-1.5 text-red-600 border-red-200 hover:bg-red-50"
                    >
                      Cancel Hold
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Confirmed Bookings */}
      <section>
        <h2 className="text-lg font-semibold text-gray-700 mb-3 flex items-center gap-2">
          ✅ Confirmed Bookings
          <span className="badge-green">{bookings.filter(b => b.status === 'CONFIRMED').length}</span>
        </h2>

        {bookings.length === 0 ? (
          <div className="text-center py-12 text-gray-400">
            <p className="text-3xl mb-2">🎟️</p>
            <p>No bookings yet. <a href="/events" className="text-indigo-600 hover:underline">Browse events</a></p>
          </div>
        ) : (
          <div className="space-y-3">
            {bookings.map((b) => (
              <div key={b.id} className="card">
                <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-gray-900 truncate">{b.event.name}</p>
                    <p className="text-sm text-gray-500">
                      {b.seats} seat{b.seats > 1 ? 's' : ''} ·{' '}
                      {new Date(b.createdAt).toLocaleDateString('en-IN')}
                    </p>
                    {b.event.venue && <p className="text-xs text-gray-400">📍 {b.event.venue}</p>}
                    {b.event.eventDate && (
                      <p className="text-xs text-gray-400">
                        📅 {new Date(b.event.eventDate).toLocaleDateString('en-IN', {
                          weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
                        })}
                      </p>
                    )}
                    <p className="text-xs text-gray-300 mt-1 font-mono">
                      Booking #{b.id.slice(-8)}
                    </p>
                  </div>
                  <div className="ml-4 flex flex-col items-end gap-2">
                    {b.status === 'CONFIRMED' ? (
                      <span className="badge-green">Confirmed</span>
                    ) : (
                      <span className="badge-gray">Cancelled</span>
                    )}
                    {b.status === 'CONFIRMED' && (
                      <button
                        onClick={() => cancelBooking(b.id)}
                        className="text-xs text-red-500 hover:text-red-700"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
