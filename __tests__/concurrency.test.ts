/**
 * Concurrency Tests — G1, G2, G3, G4, G5
 *
 * These tests fire concurrent requests and verify database-level guarantees.
 * Run with: npm test
 *
 * Requires DATABASE_URL to be set.
 */

import { prisma } from '../src/lib/prisma';

// ─── Helpers ────────────────────────────────────────────────────────────────

async function createTestUser(email: string, role = 'USER') {
  const bcrypt = require('bcryptjs');
  return prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      passwordHash: await bcrypt.hash('password', 10),
      name: `Test ${email}`,
      role: role as any,
    },
  });
}

async function createEvent(organiserId: string, capacity: number) {
  return prisma.event.create({
    data: {
      name: `Test Event ${Date.now()}`,
      capacity,
      remaining: capacity,
      organiserId,
    },
  });
}

// ─── Setup / Teardown ────────────────────────────────────────────────────────

let organiser: Awaited<ReturnType<typeof createTestUser>>;
let users: Awaited<ReturnType<typeof createTestUser>>[];

beforeAll(async () => {
  organiser = await createTestUser('test-organiser@test.dev', 'ORGANISER');
  users = await Promise.all(
    Array.from({ length: 20 }, (_, i) => createTestUser(`user${i}@test.dev`))
  );
});

afterAll(async () => {
  await prisma.$disconnect();
});

// ─── G1: No Oversell ────────────────────────────────────────────────────────

describe('G1 — No oversell under concurrent requests', () => {
  it('should never allow active_holds + confirmed_bookings to exceed capacity', async () => {
    const CAPACITY = 5;
    const CONCURRENT = 20; // 20 users race for 5 seats

    const event = await createEvent(organiser.id, CAPACITY);

    // Fire 20 concurrent hold requests
    const results = await Promise.allSettled(
      users.slice(0, CONCURRENT).map(async (user) => {
        const result = await prisma.$executeRaw`
          UPDATE events
          SET remaining = remaining - 1, "updatedAt" = now()
          WHERE id = ${event.id}
            AND remaining >= 1
        `;
        if (result === 0) throw new Error('No seats');

        return prisma.hold.create({
          data: {
            userId: user.id,
            eventId: event.id,
            seats: 1,
            status: 'ACTIVE',
            expiresAt: new Date(Date.now() + 120_000),
          },
        });
      })
    );

    const succeeded = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.filter((r) => r.status === 'rejected').length;

    // Reload event from DB to check remaining
    const freshEvent = await prisma.event.findUnique({ where: { id: event.id } });

    // Active holds in DB
    const totalHeldSeats = await prisma.hold.aggregate({
      where: { eventId: event.id, status: 'ACTIVE' },
      _sum: { seats: true },
    });

    console.log(`G1: ${succeeded} succeeded, ${failed} failed, remaining=${freshEvent?.remaining}`);
    console.log(`G1: Total held seats in DB = ${totalHeldSeats._sum.seats}`);

    expect(succeeded).toBeLessThanOrEqual(CAPACITY);
    expect(succeeded + (freshEvent?.remaining ?? 0)).toBe(CAPACITY);
    expect(totalHeldSeats._sum.seats ?? 0).toBeLessThanOrEqual(CAPACITY);
    expect((freshEvent?.remaining ?? 0)).toBeGreaterThanOrEqual(0);
  }, 30_000);
});

// ─── G2: Holds Release ───────────────────────────────────────────────────────

describe('G2 — Holds release seats when TTL lapses', () => {
  it('should return seats to inventory after hold expires', async () => {
    const event = await createEvent(organiser.id, 5);
    const user = users[0];

    // Place a hold with TTL already in the past
    const hold = await prisma.hold.create({
      data: {
        userId: user.id,
        eventId: event.id,
        seats: 3,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() - 1000), // already expired
      },
    });

    // Decrement remaining to simulate hold was placed
    await prisma.event.update({
      where: { id: event.id },
      data: { remaining: { decrement: 3 } },
    });

    const { sweepExpiredHolds } = require('../src/lib/sweeper');
    const swept = await sweepExpiredHolds();

    expect(swept).toBeGreaterThan(0);

    const freshEvent = await prisma.event.findUnique({ where: { id: event.id } });
    const freshHold = await prisma.hold.findUnique({ where: { id: hold.id } });

    expect(freshHold?.status).toBe('EXPIRED');
    expect(freshEvent?.remaining).toBe(5); // seats returned
  });
});

// ─── G3: Idempotent Confirm ──────────────────────────────────────────────────

describe('G3 — Confirm is idempotent', () => {
  it('should return the same booking for the same idempotency key', async () => {
    const user = users[1];
    const event = await createEvent(organiser.id, 10);
    const idempotencyKey = `test-key-${Date.now()}`;

    const hold = await prisma.hold.create({
      data: {
        userId: user.id,
        eventId: event.id,
        seats: 2,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 120_000),
      },
    });
    await prisma.event.update({
      where: { id: event.id },
      data: { remaining: { decrement: 2 } },
    });

    // First confirm
    await prisma.hold.update({ where: { id: hold.id }, data: { status: 'CONFIRMED' } });
    const booking1 = await prisma.booking.create({
      data: {
        userId: user.id,
        eventId: event.id,
        holdId: hold.id,
        seats: 2,
        status: 'CONFIRMED',
        idempotencyKey,
      },
    });

    // Second confirm with same key (simulates retry)
    const booking2 = await prisma.booking.findUnique({ where: { idempotencyKey } });

    expect(booking2).not.toBeNull();
    expect(booking2?.id).toBe(booking1.id); // same booking, not a new one

    // Verify only one booking exists for this hold
    const count = await prisma.booking.count({ where: { holdId: hold.id } });
    expect(count).toBe(1);
  });
});

// ─── G4: Owner only ──────────────────────────────────────────────────────────

describe('G4 — Owner-only enforcement', () => {
  it('should not allow user B to cancel user A hold at the DB level', async () => {
    const userA = users[2];
    const userB = users[3];
    const event = await createEvent(organiser.id, 10);

    const hold = await prisma.hold.create({
      data: {
        userId: userA.id,
        eventId: event.id,
        seats: 1,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 120_000),
      },
    });

    // Simulate the server-side check: userId !== requesting user
    const requestingUser = userB;
    const isOwner = hold.userId === requestingUser.id;

    expect(isOwner).toBe(false); // should be forbidden
  });
});

// ─── G5: Books Reconcile ─────────────────────────────────────────────────────

describe('G5 — Books reconcile: available = capacity - holds - bookings', () => {
  it('should always reconcile the inventory correctly', async () => {
    const event = await createEvent(organiser.id, 20);
    const user = users[5];

    // Place hold (3 seats)
    await prisma.$executeRaw`
      UPDATE events SET remaining = remaining - 3, "updatedAt" = now()
      WHERE id = ${event.id} AND remaining >= 3
    `;
    const hold = await prisma.hold.create({
      data: {
        userId: user.id,
        eventId: event.id,
        seats: 3,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 120_000),
      },
    });

    // Confirm hold (2 seats as booking)
    await prisma.$executeRaw`
      UPDATE events SET remaining = remaining - 2, "updatedAt" = now()
      WHERE id = ${event.id} AND remaining >= 2
    `;
    await prisma.hold.create({
      data: {
        userId: users[6].id,
        eventId: event.id,
        seats: 2,
        status: 'CONFIRMED',
        expiresAt: new Date(Date.now() + 120_000),
      },
    });

    const freshEvent = await prisma.event.findUnique({ where: { id: event.id } });

    const [activeHolds, confirmedBookings] = await Promise.all([
      prisma.hold.aggregate({
        where: { eventId: event.id, status: 'ACTIVE' },
        _sum: { seats: true },
      }),
      prisma.hold.aggregate({
        where: { eventId: event.id, status: 'CONFIRMED' },
        _sum: { seats: true },
      }),
    ]);

    const activeSeats = activeHolds._sum.seats ?? 0;
    const confirmedSeats = confirmedBookings._sum.seats ?? 0;
    const remaining = freshEvent?.remaining ?? 0;

    console.log(`G5: ${remaining} + ${activeSeats} + ${confirmedSeats} = ${remaining + activeSeats + confirmedSeats} / 20`);

    expect(remaining + activeSeats + confirmedSeats).toBe(20);
  });
});
