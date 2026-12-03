# PROMPTS.md — AI Interaction & Engineering Log

> Every entry records: date, what I asked for, what the AI produced, what was wrong with it, what I changed instead, and the matching GitHub commit.

---

## Entry 1 — 2026-12-01 | Initial architecture & no-oversell hold mechanism

**What I asked:**
> "Build a seat booking backend in Next.js + Prisma + PostgreSQL that prevents overselling under concurrent requests, supports 2-minute expiring holds, idempotent booking confirmation, and owner-only cancel/confirm."

**What the AI produced:**
An initial draft using a read-modify-write check (`SELECT remaining` in Prisma, then `if (remaining >= seats)` in TypeScript, then `UPDATE events`).

**What was wrong:**
An application-level `if` check is a classic TOCTOU race condition: two concurrent requests can both read `remaining = 1`, both pass `if (remaining >= 1)`, and both decrement, overselling the event (**violates G1**).

**What I did instead:**
Replaced the check-then-update with an atomic database compare-and-decrement (`UPDATE "events" SET "remaining" = "remaining" - seats WHERE "id" = eventId AND "remaining" >= seats`) and checked affected rows (`0` → `409 Conflict`).

**Commit:** [`4f74134`](https://github.com/ASajith-90/seatlock/commit/4f74134c0b7effa3d64d0289568ee9d5a04e4996)

---

## Entry 2 — 2026-12-02 | Database invariants & per-user idempotency scoping (G1 / G3 / G4 / G5)

**What I asked:**
> "Audit the Prisma schema and SQL migration for edge cases where bad seat counts or cross-user idempotency keys could break invariants."

**What the AI produced:**
In the initial schema, `Booking.idempotencyKey` was globally `@unique`, `events` had no SQL `CHECK` constraints on `capacity` or `remaining`, and `holds` had no composite index on `(status, expiresAt)`.

**What was wrong:**
1. A global `@unique` on `idempotencyKey` allowed User B sending the same key string as User A to match User A's booking in pre-checks or collide with another user's valid retry.
2. Without database `CHECK` constraints, any bug in application logic or a raw SQL update could push `remaining < 0` or `remaining > capacity`.

**What I did instead:**
Created migration `002_hardening_constraints` scoping uniqueness to `@@unique([userId, idempotencyKey])`, indexing `Hold(status, expiresAt)`, and adding PostgreSQL `CHECK` constraints (`events_capacity_positive`, `events_remaining_bounds`, `holds_seats_positive`, `bookings_seats_positive`).

**Commit:** [`3a496e3`](https://github.com/ASajith-90/seatlock/commit/3a496e38f90cdfb7e6cc0a00cf6a0e9945531cca)

---

## Entry 3 — 2026-12-02 | Fixing the expiry sweeper concurrency race (G1 / G2 / G5)

**What I asked:**
> "Review `sweepExpiredHolds()` under concurrent traffic right when a hold's 2-minute TTL expires."

**What the AI produced:**
`sweepExpiredHolds()` ran `prisma.hold.findMany({ where: { status: 'ACTIVE', expiresAt: { lt: now } } })` first, then looped inside `prisma.$transaction` calling `tx.hold.update({ where: { id: hold.id }, data: { status: 'EXPIRED' } })` and incrementing `events.remaining` for every hold found.

**What was wrong:**
1. **Double-restoration race:** Because `sweepExpiredHolds()` is called lazily on reads and holds, two simultaneous requests right after a hold expires both read the same `ACTIVE` hold from `findMany`, and both enter `$transaction` and increment `events.remaining` twice (because `update` only matched `{ id: hold.id }`, not `status: 'ACTIVE'`), inflating `remaining > capacity` and enabling overselling.
2. Comparing `"expiresAt" < now()` against `TIMESTAMP(3)` (without timezone) could also break if PostgreSQL's session `TimeZone` is non-UTC.
3. `/api/cron/sweep` allowed unauthenticated requests if `CRON_SECRET` was unset.

**What I did instead:**
Replaced the read-then-loop with a single atomic PostgreSQL CTE (`WITH expired AS (UPDATE "holds" SET "status" = 'EXPIRED' WHERE "status" = 'ACTIVE' AND "expiresAt" < (now() AT TIME ZONE 'UTC') RETURNING ...)`) that aggregates freed seats and updates `events.remaining` in one transaction, and enforced `CRON_SECRET` in production.

**Commit:** [`41d659a`](https://github.com/ASajith-90/seatlock/commit/41d659ab381607eadfa6adad400bcc22fbcc71a6)

---

## Entry 4 — 2026-12-02 | Wrapping hold seat decrement + insert in one transaction (G1 / G5)

**What I asked:**
> "Check `POST /api/holds` for partial-failure leaks and seat-count limits."

**What the AI produced:**
The AI ran `prisma.$executeRaw\`UPDATE events SET remaining = remaining - ...\`` as a standalone query and only afterwards ran `prisma.hold.create(...)` outside any transaction, and hardcoded `.max(10)` on `seats`.

**What was wrong:**
If `hold.create` failed (DB timeout or disconnect) after `UPDATE events` committed, `events.remaining` stayed decremented with no `Hold` row—permanently losing seats and breaking G5 reconciliation. Also `.max(10)` arbitrarily rejected valid requests like booking 12 of 15 seats.

**What I did instead:**
Wrapped the conditional `UPDATE "events"` and `tx.hold.create` inside a single `prisma.$transaction`, and removed the artificial 10-seat cap so any integer `1..remaining` works safely.

**Commit:** [`c3193cb`](https://github.com/ASajith-90/seatlock/commit/c3193cbf66de170615756c24a7bb1c92c859156b)

---

## Entry 5 — 2026-12-02 | Fixing idempotent confirm `req.json()` crash & concurrent cancel double-restore (G3 / G4 / G5)

**What I asked:**
> "Trace what happens when two identical `POST /api/bookings` confirm requests arrive at the exact same millisecond, or when two `DELETE` cancel requests race."

**What the AI produced:**
1. In `POST /api/bookings`, the `catch` block handled unique-constraint errors by calling `await req.json()` a **second time** to extract `idempotencyKey`.
2. `POST /api/bookings` returned any matching `idempotencyKey` without checking `userId` or `holdId`, and updated `hold.status` unconditionally inside `$transaction`.
3. `DELETE /api/holds/[id]` and `DELETE /api/bookings/[id]` checked `status === 'ACTIVE'` / `'CONFIRMED'` *before* `$transaction` and updated unconditionally inside `$transaction`.

**What was wrong:**
1. In Next.js / Fetch `Request`, the body stream can only be consumed once—calling `req.json()` inside `catch` throws `"Body already used"`, silently turns `idempotencyKey` into `undefined`, and causes a **500 error** on concurrent retries (**breaks G3**).
2. Global `idempotencyKey` lookup leaked User A's booking to User B if User B guessed/sent the same key (**breaks G4**), and returned an old booking even for a different `holdId`.
3. Two concurrent `DELETE` requests both passed the pre-check and both incremented `events.remaining` twice (**breaks G1 & G5**).

**What I did instead:**
- Stored parsed `{ userId, holdId, idempotencyKey }` before the transaction, scoped lookups to `userId_idempotencyKey`, rejected mismatched `holdId` with `409`, and handled Prisma `P2002` safely without re-reading `req.json()`.
- Used atomic conditional `tx.hold.updateMany({ where: { id, userId, status: 'ACTIVE', expiresAt: { gt: now } } })` in confirm and `updateMany` status guards in both `DELETE` handlers before incrementing `remaining`.
- Wrapped `GET /api/events/[id]` stats reads in a `RepeatableRead` transaction and required `JWT_SECRET` in production.

**Commit:** [`7c11709`](https://github.com/ASajith-90/seatlock/commit/7c117099404c50f4faf973c17f2c45bf5b3d42ba)

---

## Entry 6 — 2026-12-02 | Fixing UI navigation bugs, per-event hold filtering, and real API concurrency tests

**What I asked:**
> "Audit the deployed UI on narrow screens and rewrite the Jest tests to hit the real Next.js API routes concurrently."

**What the AI produced:**
1. The navbar used `hidden md:flex` with no mobile fallback, hiding `My Bookings` and `+ Create Event` on narrow viewports.
2. `events/[id]/page.tsx` picked `data.data.find(h => h.status === 'ACTIVE')` without checking `h.eventId === params.id`, showing Event A's hold on Event B's page, and didn't clear hold state on confirm.
3. `__tests__/concurrency.test.ts` duplicated raw SQL directly against Prisma and tested `hold.userId === requestingUser.id` in JavaScript instead of calling the actual API handlers—which is why the `req.json()` and cancel race bugs were missed.

**What I did instead:**
- Added mobile/narrow-screen nav links in `layout.tsx`, filtered holds by `h.eventId === params.id`, persisted confirm `idempotencyKey` in `sessionStorage`, cleared hold state on confirm, and added an organiser check on `/events/new`.
- Rewrote `__tests__/concurrency.test.ts` to call the actual `POST`/`GET`/`DELETE` route handlers concurrently against PostgreSQL (via `DATABASE_URL` or ephemeral `PGliteSocketServer` with migrations applied), verifying G1–G5, concurrent cancel races, `P2002` confirm retries, `idempotencyKey` cross-user isolation, and DB `CHECK` bounds.

**Commits:** [`3327a29`](https://github.com/ASajith-90/seatlock/commit/3327a2942ae7374e28147d6e81b9d1d0f358cd9e) and [`1544902`](https://github.com/ASajith-90/seatlock/commit/1544902418b72c3ad86ab7b6e1fd1eceac37cecb)
