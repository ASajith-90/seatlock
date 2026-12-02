/**
 * API-Route Concurrency & Guarantee Tests — G1, G2, G3, G4, G5
 *
 * Exercises the actual Next.js API route handlers concurrently against PostgreSQL.
 * Uses process.env.DATABASE_URL when provided, or boots an ephemeral PGlite
 * PostgreSQL socket server with all SQL migrations applied when run standalone.
 */

import fs from 'fs';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import type { PrismaClient } from '@prisma/client';

let prisma: PrismaClient;
let pgliteProc: ChildProcess | null = null;

// Route handlers & helpers imported after DATABASE_URL is configured
let signToken: typeof import('../src/lib/auth')['signToken'];
let sweepExpiredHolds: typeof import('../src/lib/sweeper')['sweepExpiredHolds'];
let eventsPost: typeof import('../src/app/api/events/route')['POST'];
let eventGet: typeof import('../src/app/api/events/[id]/route')['GET'];
let holdsPost: typeof import('../src/app/api/holds/route')['POST'];
let holdDelete: typeof import('../src/app/api/holds/[id]/route')['DELETE'];
let bookingsPost: typeof import('../src/app/api/bookings/route')['POST'];
let bookingDelete: typeof import('../src/app/api/bookings/[id]/route')['DELETE'];

function makeRequest(
  urlPath: string,
  method: string,
  token: string,
  body?: unknown
): NextRequest {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
  };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    return new NextRequest(`http://localhost:3000${urlPath}`, {
      method,
      headers,
      body: JSON.stringify(body),
    });
  }
  return new NextRequest(`http://localhost:3000${urlPath}`, { method, headers });
}

async function createTestUser(email: string, role: 'USER' | 'ORGANISER' = 'USER') {
  const user = await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      passwordHash: await bcrypt.hash('password123', 4),
      name: `Test ${email}`,
      role,
    },
  });
  const token = await signToken({ userId: user.id, email: user.email, role: user.role });
  return { user, token };
}

async function createEvent(organiserId: string, capacity: number) {
  return prisma.event.create({
    data: {
      name: `Test Event ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      capacity,
      remaining: capacity,
      organiserId,
    },
  });
}

async function startEphemeralPostgres(): Promise<{ connStr: string; proc: ChildProcess }> {
  const migrations = ['001_init', '002_hardening_constraints'].map((dir) =>
    fs.readFileSync(path.join(process.cwd(), 'prisma', 'migrations', dir, 'migration.sql'), 'utf8')
  );

  const serverScript = `
    const { PGlite } = require('@electric-sql/pglite');
    const { PGLiteSocketServer } = require('@electric-sql/pglite-socket');
    (async () => {
      const db = new PGlite();
      await db.waitReady;
      const migrations = JSON.parse(process.env.SEATLOCK_TEST_MIGRATIONS);
      for (const sql of migrations) {
        await db.exec(sql);
      }
      const server = new PGLiteSocketServer({ db, port: 0, host: '127.0.0.1', maxConnections: 32 });
      await server.start();
      process.stdout.write('READY:' + server.getServerConn() + '\\n');
      process.stdin.resume();
      const shutdown = async () => {
        await server.stop();
        await db.close();
        process.exit(0);
      };
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
      process.stdin.on('end', shutdown);
    })().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  `;

  const proc = spawn(process.execPath, ['-e', serverScript], {
    env: { ...process.env, SEATLOCK_TEST_MIGRATIONS: JSON.stringify(migrations) },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const connStr = await new Promise<string>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
      const match = stdout.match(/READY:([^\r\n]+)/);
      if (match) resolve(match[1].trim());
    });
    proc.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.once('exit', (code) => {
      reject(new Error(`PGlite socket server exited early (${code}): ${stderr}`));
    });
  });

  return { connStr, proc };
}

let organiser: Awaited<ReturnType<typeof createTestUser>>;
let users: Array<Awaited<ReturnType<typeof createTestUser>>>;

beforeAll(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'seatlock-test-secret';

  if (!process.env.DATABASE_URL) {
    const started = await startEphemeralPostgres();
    pgliteProc = started.proc;
    process.env.DATABASE_URL = started.connStr.startsWith('postgres')
      ? `${started.connStr}?sslmode=disable&connection_limit=5`
      : `postgresql://postgres:postgres@${started.connStr}/postgres?sslmode=disable&connection_limit=5`;
  }

  ({ prisma } = await import('../src/lib/prisma'));
  ({ signToken } = await import('../src/lib/auth'));
  ({ sweepExpiredHolds } = await import('../src/lib/sweeper'));
  ({ POST: eventsPost } = await import('../src/app/api/events/route'));
  ({ GET: eventGet } = await import('../src/app/api/events/[id]/route'));
  ({ POST: holdsPost } = await import('../src/app/api/holds/route'));
  ({ DELETE: holdDelete } = await import('../src/app/api/holds/[id]/route'));
  ({ POST: bookingsPost } = await import('../src/app/api/bookings/route'));
  ({ DELETE: bookingDelete } = await import('../src/app/api/bookings/[id]/route'));

  organiser = await createTestUser(`org-${Date.now()}@test.dev`, 'ORGANISER');
  users = await Promise.all(
    Array.from({ length: 30 }, (_, i) => createTestUser(`user-${i}-${Date.now()}@test.dev`, 'USER'))
  );
}, 30_000);

afterAll(async () => {
  if (prisma) await prisma.$disconnect();
  if (pgliteProc) {
    pgliteProc.kill('SIGTERM');
  }
});

describe('G1 — No oversell under concurrent POST /api/holds requests', () => {
  it('grants at most capacity seats across 30 concurrent single-seat requests', async () => {
    const CAPACITY = 5;
    const event = await createEvent(organiser.user.id, CAPACITY);

    const responses = await Promise.all(
      users.map((u) =>
        holdsPost(makeRequest('/api/holds', 'POST', u.token, { eventId: event.id, seats: 1 }))
      )
    );

    const statuses = responses.map((r) => r.status);
    const created = statuses.filter((s) => s === 201).length;
    const rejected = statuses.filter((s) => s === 409).length;

    expect(created).toBe(CAPACITY);
    expect(rejected).toBe(users.length - CAPACITY);

    const freshEvent = await prisma.event.findUnique({ where: { id: event.id } });
    const heldAgg = await prisma.hold.aggregate({
      where: { eventId: event.id, status: 'ACTIVE' },
      _sum: { seats: true },
    });

    expect(freshEvent?.remaining).toBe(0);
    expect(heldAgg._sum.seats).toBe(CAPACITY);
  }, 30_000);

  it('prevents oversell on concurrent multi-seat requests and allows >10 seats', async () => {
    const event = await createEvent(organiser.user.id, 15);

    const bigHold = await holdsPost(
      makeRequest('/api/holds', 'POST', users[0].token, { eventId: event.id, seats: 12 })
    );
    expect(bigHold.status).toBe(201);

    // 10 concurrent users try to grab 2 seats each when only 3 remain
    const races = await Promise.all(
      users.slice(1, 11).map((u) =>
        holdsPost(makeRequest('/api/holds', 'POST', u.token, { eventId: event.id, seats: 2 }))
      )
    );

    expect(races.filter((r) => r.status === 201).length).toBe(1);
    expect(races.filter((r) => r.status === 409).length).toBe(9);

    const freshEvent = await prisma.event.findUnique({ where: { id: event.id } });
    expect(freshEvent?.remaining).toBe(1);
  }, 30_000);
});

describe('G2 — Holds release cleanly under concurrent sweeps', () => {
  it('expires lapsed holds exactly once even when swept concurrently', async () => {
    const event = await createEvent(organiser.user.id, 5);

    const hold = await prisma.hold.create({
      data: {
        userId: users[0].user.id,
        eventId: event.id,
        seats: 4,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() - 5_000),
      },
    });
    await prisma.event.update({
      where: { id: event.id },
      data: { remaining: 1 },
    });

    const sweepResults = await Promise.all([
      sweepExpiredHolds(),
      sweepExpiredHolds(),
      sweepExpiredHolds(),
      eventGet(makeRequest(`/api/events/${event.id}`, 'GET', users[1].token), {
        params: { id: event.id },
      }),
      eventGet(makeRequest(`/api/events/${event.id}`, 'GET', users[2].token), {
        params: { id: event.id },
      }),
    ]);

    const totalSwept = (sweepResults.slice(0, 3) as number[]).reduce((a, b) => a + b, 0);
    expect(totalSwept).toBeLessThanOrEqual(1);

    const freshEvent = await prisma.event.findUnique({ where: { id: event.id } });
    const freshHold = await prisma.hold.findUnique({ where: { id: hold.id } });

    expect(freshHold?.status).toBe('EXPIRED');
    expect(freshEvent?.remaining).toBe(5);

    const rebook = await holdsPost(
      makeRequest('/api/holds', 'POST', users[3].token, { eventId: event.id, seats: 5 })
    );
    expect(rebook.status).toBe(201);
  }, 30_000);
});

describe('G3 — Confirm is idempotent under concurrent retries', () => {
  it('returns the exact same booking across 10 concurrent retries without 500s', async () => {
    const event = await createEvent(organiser.user.id, 10);
    const holdRes = await holdsPost(
      makeRequest('/api/holds', 'POST', users[0].token, { eventId: event.id, seats: 2 })
    );
    const holdBody = await holdRes.json();
    const holdId = holdBody.data.hold.id as string;
    const idempotencyKey = `idem-${Date.now()}`;

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        bookingsPost(makeRequest('/api/bookings', 'POST', users[0].token, { holdId, idempotencyKey }))
      )
    );

    const payloads = await Promise.all(responses.map((r) => r.json()));
    for (let i = 0; i < responses.length; i++) {
      expect([200, 201]).toContain(responses[i].status);
      expect(payloads[i].success).toBe(true);
    }

    const uniqueBookingIds = new Set(payloads.map((p) => p.data.booking.id));
    expect(uniqueBookingIds.size).toBe(1);

    const count = await prisma.booking.count({ where: { holdId } });
    expect(count).toBe(1);

    // Reusing the same idempotencyKey for a different hold must return 409
    const hold2Res = await holdsPost(
      makeRequest('/api/holds', 'POST', users[0].token, { eventId: event.id, seats: 1 })
    );
    const hold2Id = (await hold2Res.json()).data.hold.id as string;
    const mismatchRes = await bookingsPost(
      makeRequest('/api/bookings', 'POST', users[0].token, { holdId: hold2Id, idempotencyKey })
    );
    expect(mismatchRes.status).toBe(409);
  }, 30_000);

  it('rejects confirming an expired hold with 410 and returns its seats', async () => {
    const event = await createEvent(organiser.user.id, 4);
    const hold = await prisma.hold.create({
      data: {
        userId: users[4].user.id,
        eventId: event.id,
        seats: 2,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() - 2_000),
      },
    });
    await prisma.event.update({ where: { id: event.id }, data: { remaining: 2 } });

    const res = await bookingsPost(
      makeRequest('/api/bookings', 'POST', users[4].token, {
        holdId: hold.id,
        idempotencyKey: `expired-${Date.now()}`,
      })
    );
    expect(res.status).toBe(410);

    const freshEvent = await prisma.event.findUnique({ where: { id: event.id } });
    expect(freshEvent?.remaining).toBe(4);
  });
});

describe('G4 — Server-side ownership and role enforcement', () => {
  it('blocks User B from confirming, cancelling, or hijacking idempotency keys of User A', async () => {
    const event = await createEvent(organiser.user.id, 10);
    const userA = users[5];
    const userB = users[6];

    const holdRes = await holdsPost(
      makeRequest('/api/holds', 'POST', userA.token, { eventId: event.id, seats: 2 })
    );
    const holdId = (await holdRes.json()).data.hold.id as string;

    // User B tries to cancel User A's hold
    const cancelHoldByB = await holdDelete(
      makeRequest(`/api/holds/${holdId}`, 'DELETE', userB.token),
      { params: { id: holdId } }
    );
    expect(cancelHoldByB.status).toBe(403);

    // User B tries to confirm User A's hold
    const confirmByB = await bookingsPost(
      makeRequest('/api/bookings', 'POST', userB.token, {
        holdId,
        idempotencyKey: `steal-${Date.now()}`,
      })
    );
    expect(confirmByB.status).toBe(403);

    // User A confirms with key K
    const sharedKey = `shared-key-${Date.now()}`;
    const confirmByA = await bookingsPost(
      makeRequest('/api/bookings', 'POST', userA.token, { holdId, idempotencyKey: sharedKey })
    );
    expect(confirmByA.status).toBe(201);
    const bookingId = (await confirmByA.json()).data.booking.id as string;

    // User B tries to replay User A's idempotencyKey
    const replayByB = await bookingsPost(
      makeRequest('/api/bookings', 'POST', userB.token, { holdId, idempotencyKey: sharedKey })
    );
    expect(replayByB.status).toBe(403);

    // User B tries to cancel User A's confirmed booking
    const cancelBookingByB = await bookingDelete(
      makeRequest(`/api/bookings/${bookingId}`, 'DELETE', userB.token),
      { params: { id: bookingId } }
    );
    expect(cancelBookingByB.status).toBe(403);

    // Non-organiser cannot create events
    const createByUser = await eventsPost(
      makeRequest('/api/events', 'POST', userB.token, { name: 'Forbidden Event', capacity: 10 })
    );
    expect(createByUser.status).toBe(403);
  });
});

describe('G5 — Concurrent cancels & strict reconciliation + DB CHECK constraints', () => {
  it('never double-restores seats on concurrent hold or booking cancellations', async () => {
    const event = await createEvent(organiser.user.id, 10);

    // 1. Place 3-seat hold and cancel 5 times concurrently
    const hold1Res = await holdsPost(
      makeRequest('/api/holds', 'POST', users[7].token, { eventId: event.id, seats: 3 })
    );
    const hold1Id = (await hold1Res.json()).data.hold.id as string;

    const holdCancels = await Promise.all(
      Array.from({ length: 5 }, () =>
        holdDelete(makeRequest(`/api/holds/${hold1Id}`, 'DELETE', users[7].token), {
          params: { id: hold1Id },
        })
      )
    );
    expect(holdCancels.filter((r) => r.status === 200).length).toBe(1);
    expect(holdCancels.filter((r) => r.status === 409).length).toBe(4);

    // 2. Place 4-seat hold, confirm, and cancel booking 5 times concurrently
    const hold2Res = await holdsPost(
      makeRequest('/api/holds', 'POST', users[8].token, { eventId: event.id, seats: 4 })
    );
    const hold2Id = (await hold2Res.json()).data.hold.id as string;
    const confirmRes = await bookingsPost(
      makeRequest('/api/bookings', 'POST', users[8].token, {
        holdId: hold2Id,
        idempotencyKey: `cancel-race-${Date.now()}`,
      })
    );
    const bookingId = (await confirmRes.json()).data.booking.id as string;

    const bookingCancels = await Promise.all(
      Array.from({ length: 5 }, () =>
        bookingDelete(makeRequest(`/api/bookings/${bookingId}`, 'DELETE', users[8].token), {
          params: { id: bookingId },
        })
      )
    );
    expect(bookingCancels.filter((r) => r.status === 200).length).toBe(1);
    expect(bookingCancels.filter((r) => r.status === 409).length).toBe(4);

    // 3. Verify event stats reconcile exactly back to 10
    const detailRes = await eventGet(
      makeRequest(`/api/events/${event.id}`, 'GET', users[8].token),
      { params: { id: event.id } }
    );
    const detail = await detailRes.json();
    expect(detail.data.remaining).toBe(10);
    expect(detail.data.stats.availableSeats).toBe(10);
    expect(detail.data.stats.activeHoldSeats).toBe(0);
    expect(detail.data.stats.confirmedSeats).toBe(0);
    expect(detail.data.stats.reconciled).toBe(10);
  });

  it('rejects invalid seat quantities and enforces PostgreSQL CHECK bounds', async () => {
    const event = await createEvent(organiser.user.id, 5);

    for (const invalidSeats of [0, -2, 1.5]) {
      const res = await holdsPost(
        makeRequest('/api/holds', 'POST', users[9].token, {
          eventId: event.id,
          seats: invalidSeats,
        })
      );
      expect(res.status).toBe(400);
    }

    await expect(
      prisma.$executeRaw`UPDATE "events" SET "remaining" = -1 WHERE "id" = ${event.id}`
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`UPDATE "events" SET "remaining" = 999 WHERE "id" = ${event.id}`
    ).rejects.toThrow();
  });
});
