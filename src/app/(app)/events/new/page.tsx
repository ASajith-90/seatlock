'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

export default function NewEventPage() {
  const [form, setForm] = useState({
    name: '',
    description: '',
    venue: '',
    eventDate: '',
    capacity: '',
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const router = useRouter();

  useEffect(() => {
    const raw = localStorage.getItem('user');
    if (!raw) {
      router.push('/');
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      setAuthorized(parsed.role === 'ORGANISER' || parsed.role === 'ADMIN');
    } catch {
      setAuthorized(false);
    }
  }, [router]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    const token = localStorage.getItem('token');
    const res = await fetch('/api/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...form,
        capacity: parseInt(form.capacity),
        eventDate: form.eventDate ? new Date(form.eventDate).toISOString() : undefined,
      }),
    });

    const data = await res.json();
    setLoading(false);

    if (!res.ok) {
      setError(data.error);
    } else {
      router.push(`/events/${data.data.id}`);
    }
  };

  if (authorized === null) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full" />
      </div>
    );
  }

  if (!authorized) {
    return (
      <div className="max-w-xl mx-auto">
        <div className="card text-center space-y-4">
          <h1 className="text-xl font-bold text-gray-900">Organiser Access Required</h1>
          <p className="text-sm text-gray-600">
            Only organiser accounts can create events. Sign up with an Organiser role to host an event.
          </p>
          <button onClick={() => router.push('/events')} className="btn-primary">
            Back to Events
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto">
      <button
        onClick={() => router.push('/events')}
        className="text-sm text-gray-500 hover:text-gray-700 mb-6 flex items-center gap-1"
      >
        ← Back to events
      </button>

      <div className="card">
        <h1 className="text-xl font-bold text-gray-900 mb-6">Create New Event</h1>

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Event Name *</label>
            <input
              className="input"
              placeholder="e.g. Rock Concert — Hyderabad"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
            <textarea
              className="input resize-none"
              rows={3}
              placeholder="Describe the event..."
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Venue</label>
            <input
              className="input"
              placeholder="e.g. HITEX Exhibition Centre, Hyderabad"
              value={form.venue}
              onChange={(e) => setForm({ ...form, venue: e.target.value })}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Event Date & Time</label>
            <input
              type="datetime-local"
              className="input"
              value={form.eventDate}
              onChange={(e) => setForm({ ...form, eventDate: e.target.value })}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Total Capacity *</label>
            <input
              type="number"
              min={1}
              className="input w-40"
              placeholder="e.g. 100"
              value={form.capacity}
              onChange={(e) => setForm({ ...form, capacity: e.target.value })}
              required
            />
            <p className="text-xs text-gray-400 mt-1">Fixed — cannot be changed after creation.</p>
          </div>

          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>
          )}

          <button type="submit" className="btn-primary w-full" disabled={loading}>
            {loading ? 'Creating...' : 'Create Event'}
          </button>
        </form>
      </div>
    </div>
  );
}
