'use client';

import { ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, usePathname } from 'next/navigation';

interface NavItem { label: string; href: string }
const navItems: NavItem[] = [
  { label: 'Events', href: '/events' },
  { label: 'My Bookings', href: '/my-bookings' },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const path = usePathname();
  const [user, setUser] = useState<{ name: string; role: string } | null>(null);

  useEffect(() => {
    const stored = localStorage.getItem('user');
    if (!stored) { router.push('/'); return; }
    setUser(JSON.parse(stored));
  }, [router]);

  const logout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    router.push('/');
  };

  return (
    <div className="min-h-screen flex flex-col">
      <nav className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-8">
            <Link href="/events" className="flex items-center gap-2 font-bold text-indigo-600 text-lg">
              🎟️ SeatLock
            </Link>
            <div className="hidden md:flex gap-1">
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    path.startsWith(item.href)
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                  }`}
                >
                  {item.label}
                </Link>
              ))}
              {user?.role === 'ORGANISER' || user?.role === 'ADMIN' ? (
                <Link
                  href="/events/new"
                  className={`px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    path === '/events/new'
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                  }`}
                >
                  + Create Event
                </Link>
              ) : null}
            </div>
          </div>
          <div className="flex items-center gap-3">
            {user && (
              <span className="text-sm text-gray-600 hidden md:block">
                {user.name}{' '}
                <span className={`text-xs px-1.5 py-0.5 rounded ${user.role === 'ORGANISER' ? 'bg-purple-100 text-purple-700' : 'bg-blue-100 text-blue-700'}`}>
                  {user.role}
                </span>
              </span>
            )}
            <button onClick={logout} className="btn-secondary text-sm py-1.5">
              Logout
            </button>
          </div>
        </div>
        {/* Mobile / narrow-viewport navigation links */}
        <div className="flex md:hidden border-t border-gray-100 px-4 py-2 gap-2 overflow-x-auto">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                path.startsWith(item.href)
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
              }`}
            >
              {item.label}
            </Link>
          ))}
          {user?.role === 'ORGANISER' || user?.role === 'ADMIN' ? (
            <Link
              href="/events/new"
              className={`px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
                path === '/events/new'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-gray-600 hover:text-gray-900 hover:bg-gray-100'
              }`}
            >
              + Create Event
            </Link>
          ) : null}
        </div>
      </nav>
      <main className="flex-1 max-w-6xl mx-auto w-full px-4 py-8">
        {children}
      </main>
      <footer className="border-t border-gray-200 py-4 text-center text-xs text-gray-400">
        SeatLock — Concurrency-safe event booking · Built with Next.js + PostgreSQL
      </footer>
    </div>
  );
}
