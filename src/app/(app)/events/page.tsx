'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';

interface Event {
  id: string;
  name: string;
  description: string;
  venue: string;
  eventDate: string;
  capacity: number;
  remaining: number;
  organiser: { name: string };
}

function AvailabilityBar({ remaining, capacity }: { remaining: number; capacity: number }) {
  const pct = Math.max(0, Math.min(100, (remaining / capacity) * 100));
  const color = pct > 50 ? 'bg-green-500' : pct > 20 ? 'bg-yellow-500' : 'bg-red-500';
  return (
    <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
      <div className={`h-full ${color} transition-all duration-500`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export default function EventsPage() {
  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const fetchEvents = useCallback(async () => {
    const token = localStorage.getItem('token');
    const res = await fetch('/api/events', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      setError('Failed to load events');
      setLoading(false);
      return;
    }
    const data = await res.json();
    setEvents(data.data);
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchEvents();
    // Refresh every 15 seconds for live availability
    const interval = setInterval(fetchEvents, 15000);
    return () => clearInterval(interval);
  }, [fetchEvents]);

  const filtered = events.filter((e) =>
    e.name.toLowerCase().includes(search.toLowerCase()) ||
    (e.venue || '').toLowerCase().includes(search.toLowerCase())
  );

  if (loading) return (
    <div className="flex items-center justify-center h-64">
      <div className="animate-spin w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full" />
    </div>
  );

  return (
    <div>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Events</h1>
          <p className="text-gray-500 text-sm mt-1">Live seat availability updates every 15 seconds</p>
        </div>
        <div className="flex gap-3">
          <input
            className="input w-56"
            placeholder="Search events..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button onClick={fetchEvents} className="btn-secondary text-sm">↻ Refresh</button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 mb-4">{error}</div>
      )}

      {filtered.length === 0 ? (
        <div className="text-center py-16 text-gray-400">
          <p className="text-4xl mb-3">🎪</p>
          <p className="font-medium">No events found</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((ev) => {
            const pct = (ev.remaining / ev.capacity) * 100;
            const sold = ev.remaining === 0;
            const low = pct <= 20 && pct > 0;
            return (
              <div key={ev.id} className="card hover:shadow-md transition-shadow flex flex-col">
                <div className="flex items-start justify-between mb-3">
                  <h2 className="font-semibold text-gray-900 text-lg leading-tight">{ev.name}</h2>
                  {sold && <span className="badge-red flex-shrink-0 ml-2">Sold Out</span>}
                  {low && !sold && <span className="badge-yellow flex-shrink-0 ml-2">Almost Full</span>}
                  {!sold && !low && <span className="badge-green flex-shrink-0 ml-2">Available</span>}
                </div>

                {ev.description && (
                  <p className="text-gray-500 text-sm mb-3 line-clamp-2">{ev.description}</p>
                )}

                <div className="space-y-1 text-sm text-gray-500 mb-4">
                  {ev.venue && <p>📍 {ev.venue}</p>}
                  {ev.eventDate && (
                    <p>📅 {new Date(ev.eventDate).toLocaleDateString('en-IN', {
                      weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
                    })}</p>
                  )}
                  <p>👤 By {ev.organiser.name}</p>
                </div>

                <div className="mt-auto">
                  <div className="flex justify-between text-xs text-gray-500 mb-1">
                    <span>{ev.remaining} seats left</span>
                    <span>{ev.capacity} total</span>
                  </div>
                  <AvailabilityBar remaining={ev.remaining} capacity={ev.capacity} />
                </div>

                <Link
                  href={`/events/${ev.id}`}
                  className={`mt-4 text-center py-2 rounded-lg text-sm font-medium transition-colors ${
                    sold
                      ? 'bg-gray-100 text-gray-400 cursor-not-allowed pointer-events-none'
                      : 'bg-indigo-600 text-white hover:bg-indigo-700'
                  }`}
                >
                  {sold ? 'Sold Out' : 'View & Book'}
                </Link>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
