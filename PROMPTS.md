# PROMPTS.md — AI Interaction Log

> Every entry has: date, what I asked for, what the tool produced, what was wrong with it, and what I did instead.
> At least two entries cover concurrency, idempotency, or authorisation — the hard parts.

---

## Entry 1 — 2026-11-28 | Initial architecture prompt

**What I asked:**
> "Design a seat booking system in Next.js with PostgreSQL that handles concurrent seat requests without overselling."

**What the AI produced:**
An architecture using `SELECT` then `UPDATE` — first check if `remaining >= seats`, then update. Classic read-modify-write pattern.

**What was wrong:**
This is a **race condition**. Between the SELECT and the UPDATE, another request can read the same `remaining` value. Two concurrent requests could both pass the `if (remaining >= seats)` check and both decrement, resulting in overselling. This is **exactly what the problem says not to do** — an `if` check in application code is not a database guarantee.

**What I did instead:**
Replaced with a single atomic `UPDATE ... WHERE remaining >= :n` and checked rows-affected:
```sql
UPDATE events
SET remaining = remaining - :seats
WHERE id = :eventId AND remaining >= :seats
```
If `rowsAffected === 0`, the seat is taken. No race condition possible — the database handles the compare-and-decrement atomically.

**Commit:** `feat: atomic seat decrement via conditional UPDATE`

---

## Entry 2 — 2026-11-28 | Idempotency implementation

**What I asked:**
> "Implement idempotent confirm endpoint — same idempotency key should return same booking."

**What the AI produced:**
```js
// AI's approach
const existing = await prisma.booking.findFirst({ where: { holdId } });
if (existing) return existing;
// then create...
```

**What was wrong:**
Two concurrent retries of the same request (network timeout → client retries) could both reach the `findFirst` check simultaneously, both see `null`, and both proceed to `create`. Result: two bookings for the same hold. The check and create are not atomic.

**What I did instead:**
Two-layer defence:
1. `idempotencyKey` field with a **UNIQUE database constraint** — the DB rejects duplicates at the index level, even under concurrent inserts.
2. Check by `idempotencyKey` (not `holdId`) before attempting create, so the common retry path fast-returns without hitting the constraint.
3. Catch the unique-constraint error on the rare race and return the existing booking.

The unique constraint is in the schema:
```prisma
idempotencyKey String @unique
```

**Commit:** `feat: idempotent confirm with unique constraint + pre-check`

---

## Entry 3 — 2026-11-28 | Authorisation (G4)

**What I asked:**
> "Make cancel hold/booking check that the user owns it."

**What the AI produced:**
A middleware that checked the `userId` in the JWT, but only on the frontend — it hid the cancel button if `hold.userId !== currentUser.id`.

**What was wrong:**
Hiding a button in the UI is **not a security check**. Anyone can call `DELETE /api/holds/:id` with a different user's hold ID using curl. The check must be **server-side, in the API route**, not hidden in the UI. The problem statement calls this out explicitly (G4).

**What I did instead:**
In every mutation route (`DELETE /api/holds/[id]`, `DELETE /api/bookings/[id]`, `POST /api/bookings`):
```ts
if (hold.userId !== user.userId) {
  return err('You can only cancel your own holds', 403);
}
```
The UI still hides the button for UX, but the API enforces ownership independently.

**Commit:** `fix: enforce owner-only server-side in all mutation routes`

---

## Entry 4 — 2026-11-28 | Prisma singleton for Next.js

**What I asked:**
> "Set up Prisma with Next.js."

**What the AI produced:**
```ts
export const prisma = new PrismaClient();
```
One line, exported directly.

**What was wrong:**
In Next.js development, hot reloading re-imports modules repeatedly. Each reload creates a new `PrismaClient` instance. Each instance opens its own connection pool. After a few reloads you exhaust the database connection limit (Neon free tier: 10 connections).

**What I did instead:**
The recommended [Next.js + Prisma singleton pattern](https://www.prisma.io/docs/guides/other/troubleshooting-orm/help-articles/nextjs-prisma-client-dev-practices):
```ts
const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };
export const prisma = globalForPrisma.prisma || new PrismaClient();
if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
```

**Commit:** `fix: prisma singleton to prevent connection exhaustion in dev`

---

## Entry 5 — 2026-11-28 | TTL expiry approach

**What I asked:**
> "Implement automatic hold expiry after 2 minutes."

**What the AI produced:**
A `setTimeout` in Node.js:
```ts
setTimeout(async () => {
  await releaseHold(holdId);
}, 2 * 60 * 1000);
```

**What was wrong:**
Vercel serverless functions are **stateless and ephemeral** — they spin up for a request and spin down afterwards. A `setTimeout` scheduled in one function invocation dies when the function completes. The hold would never be released. Even on a traditional server, server restarts would lose all pending timeouts.

**What I did instead:**
Lazy expiry: every read that touches inventory (listing events, placing a hold, viewing an event) first calls `sweepExpiredHolds()`, which does:
```sql
-- Find holds with expiresAt < now() AND status = ACTIVE
-- Then UPDATE them to EXPIRED and return seats to remaining
```
Additionally, Vercel Cron fires `GET /api/cron/sweep` every minute as a background sweep. Both approaches together mean: a stranger browsing the site always sees accurate availability, and expired seats are reclaimed within 1 minute even without user activity.

**Commit:** `feat: lazy expiry sweep + vercel cron for G2`

---
