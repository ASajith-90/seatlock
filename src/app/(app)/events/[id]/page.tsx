'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';

interface EventDetail {
  id: string;
  name: string;
  description: string;
  venue: string;
  eventDate: string;
  capacity: number;
  remaining: number;
  organiser: { id: string; name: string; email: string };
  stats: {
    activeHoldSeats: number;
    confirmedSeats: number;
    availableSeats: number;
  };
}

interface Hold {
  id: string;
  eventId: string;
  seats: number;
  status: string;
  expiresAt: string;
  booking?: { id: string } | null;
}

function CountdownTimer({ expiresAt }: { expiresAt: string }) {
  const [secs, setSecs] = useState(0);

  useEffect(() => {
    const update = () => {
      const diff = Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000));
      setSecs(diff);
    };
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [expiresAt]);

  if (secs === 0) return <span className="text-red-600 font-mono text-sm">Expired</span>;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  const color = secs < 30 ? 'text-red-600' : secs < 60 ? 'text-yellow-600' : 'text-green-600';
  return (
    <span className={`font-mono text-sm font-bold ${color}`}>
      {m}:{s.toString().padStart(2, '0')}
    </span>
  );
}

export default function EventDetailPage({ params }: { params: { id: string } }) {
  params = { id: decodeURIComponent(params.id) };
  const [event, setEvent] = useState<EventDetail | null>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const [seats, setSeats] = useState(1);
  const [loading, setLoading] = useState(true);
  const [holdLoading, setHoldLoading] = useState(false);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const router = useRouter();
  const idKeyRef = useRef(''); // idempotency key

  const authHeader = () => {
    const token = localStorage.getItem('token');
    return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  };

  const fetchEvent = useCallback(async () => {
    const res = await fetch(`/api/events/${params.id}`, { headers: authHeader() });
    if (!res.ok) { setLoading(false); return; }
    const data = await res.json();
    setEvent(data.data);
    setLoading(false);
  }, [params.id]);

  const fetchMyHolds = useCallback(async () => {
    const res = await fetch('/api/holds', { headers: authHeader() });
    if (!res.ok) return;
    const data = await res.json();
    const active = data.data.find(
      (h: Hold) => h.eventId === params.id && h.status === 'ACTIVE' && !h.booking
    );
    setHold(active || null);
  }, [params.id]);

  useEffect(() => {
    fetchEvent();
    fetchMyHolds();
    const t = setInterval(() => { fetchEvent(); fetchMyHolds(); }, 10000);
    return () => clearInterval(t);
  }, [fetchEvent, fetchMyHolds]);

  const placeHold = async () => {
    setHoldLoading(true);
    setMessage(null);
    const res = await fetch('/api/holds', {
      method: 'POST',
      headers: authHeader(),
      body: JSON.stringify({ eventId: params.id, seats }),
    });
    const data = await res.json();
    setHoldLoading(false);
    if (!res.ok) {
      setMessage({ type: 'error', text: data.error });
    } else {
      setHold(data.data.hold);
      setMessage({ type: 'success', text: data.data.message });
      fetchEvent();
    }
  };

  const cancelHold = async () => {
    if (!hold) return;
    const res = await fetch(`/api/holds/${hold.id}`, {
      method: 'DELETE',
      headers: authHeader(),
    });
    const data = await res.json();
    if (res.ok) {
      setHold(null);
      setMessage({ type: 'success', text: 'Hold cancelled.' });
      fetchEvent();
    } else {
      setMessage({ type: 'error', text: data.error });
    }
  };

  const confirmHold = async () => {
    if (!hold) return;
    setConfirmLoading(true);
    setMessage(null);

    // Generate idempotency key once per hold and persist across refreshes
    const storageKey = `seatlock:confirm:${hold.id}`;
    let key = idKeyRef.current || sessionStorage.getItem(storageKey) || '';
    if (!key) {
      key =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? `${hold.id}-${crypto.randomUUID()}`
          : `${hold.id}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    idKeyRef.current = key;
    sessionStorage.setItem(storageKey, key);

    const res = await fetch('/api/bookings', {
      method: 'POST',
      headers: authHeader(),
      body: JSON.stringify({ holdId: hold.id, idempotencyKey: key }),
    });
    const data = await res.json();
    setConfirmLoading(false);

    if (!res.ok) {
      setMessage({ type: 'error', text: data.error });
    } else {
      sessionStorage.removeItem(storageKey);
      idKeyRef.current = '';
      setHold(null);
      setMessage({ type: 'success', text: 'Booking confirmed! 🎉' });
      await fetchEvent();
      setTimeout(() => router.push('/my-bookings'), 1200);
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="animate-spin w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full" />
    </div>
  );

  if (!event) return <div className="text-center py-16 text-gray-400">Event not found.</div>;

  const { stats } = event;

  return (
    <div className="max-w-2xl mx-auto">
      <button
        onClick={() => router.push('/events')}
        className="text-sm text-gray-500 hover:text-gray-700 mb-6 flex items-center gap-1"
      >
        ← Back to events
      </button>

      {/* Event Card */}
      <div className="card mb-6">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">{event.name}</h1>
        {event.description && <p className="text-gray-600 mb-4">{event.description}</p>}

        <div className="grid grid-cols-2 gap-3 text-sm mb-4">
          {event.venue && (
            <div className="flex items-center gap-2 text-gray-500">
              <span>📍</span> {event.venue}
            </div>
          )}
          {event.eventDate && (
            <div className="flex items-center gap-2 text-gray-500">
              <span>📅</span> {new Date(event.eventDate).toLocaleDateString('en-IN', {
                weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
              })}
            </div>
          )}
          <div className="flex items-center gap-2 text-gray-500">
            <span>👤</span> Organised by {event.organiser.name}
          </div>
        </div>

        {/* Live inventory stats */}
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-green-50 rounded-lg p-3 text-center">
            <p className="text-2xl font-bold text-green-700">{stats.availableSeats}</p>
            <p className="text-xs text-green-600">Available</p>
          </div>
          <div className="bg-yellow-50 rounded-lg p-3 text-center">
            <p className="text-2xl font-bold text-yellow-700">{stats.activeHoldSeats}</p>
            <p className="text-xs text-yellow-600">On Hold</p>
          </div>
          <div className="bg-blue-50 rounded-lg p-3 text-center">
            <p className="text-2xl font-bold text-blue-700">{stats.confirmedSeats}</p>
            <p className="text-xs text-blue-600">Confirmed</p>
          </div>
        </div>

        <p className="text-xs text-gray-400 mt-2 text-center">
          Available + On Hold + Confirmed = {stats.availableSeats + stats.activeHoldSeats + stats.confirmedSeats} / {event.capacity} capacity
        </p>
      </div>

      {/* Booking Panel */}
      <div className="card">
        <h2 className="font-semibold text-gray-900 mb-4">Book Seats</h2>

        {message && (
          <div className={`p-3 rounded-lg text-sm mb-4 ${
            message.type === 'success' ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'
          }`}>
            {message.text}
          </div>
        )}

        {!hold ? (
          /* Place Hold */
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                Number of seats
              </label>
              <input
                type="number"
                min={1}
                max={Math.max(1, event.remaining)}
                value={seats}
                onChange={(e) => setSeats(Number(e.target.value))}
                className="input w-32"
              />
            </div>
            <button
              onClick={placeHold}
              disabled={holdLoading || event.remaining === 0}
              className="btn-primary w-full"
            >
              {holdLoading ? 'Placing hold...' : event.remaining === 0 ? 'Sold Out' : `Hold ${seats} seat${seats > 1 ? 's' : ''} (2 min)`}
            </button>
            <p className="text-xs text-gray-400">
              Placing a hold reserves your seats for 2 minutes. You must confirm to finalise your booking.
            </p>
          </div>
        ) : (
          /* Active Hold Panel */
          <div className="space-y-4">
            <div className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
              <div className="flex items-center justify-between mb-2">
                <span className="font-medium text-yellow-800">Active Hold</span>
                <CountdownTimer expiresAt={hold.expiresAt} />
              </div>
              <p className="text-sm text-yellow-700">
                {hold.seats} seat{hold.seats > 1 ? 's' : ''} reserved. Confirm before the timer runs out.
              </p>
            </div>

            <div className="flex gap-3">
              <button
                onClick={confirmHold}
                disabled={confirmLoading}
                className="btn-primary flex-1"
              >
                {confirmLoading ? 'Confirming...' : '✓ Confirm Booking'}
              </button>
              <button onClick={cancelHold} className="btn-danger flex-1">
                ✕ Cancel Hold
              </button>
            </div>

            <p className="text-xs text-gray-400 text-center">
              Hold ID: <code className="bg-gray-100 px-1 rounded">{hold.id}</code>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
