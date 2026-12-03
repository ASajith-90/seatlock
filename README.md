# SeatLock 🎟️

> **Concurrency-safe event seat booking system.**  
> No oversell, ever. Built for correctness under load, not happy-path demos.

- **Live App (Render):** https://seatlock-t9nu.onrender.com
- **Repository:** https://github.com/ASajith-90/seatlock

---

## What It Does

SeatLock lets users sign up, create limited-capacity events, browse live seat availability, place short-lived seat holds (2-minute TTL), confirm holds idempotently into bookings, and cancel holds or confirmed bookings cleanly.

### Core Guarantees (G1–G5)

| Guarantee | Implementation |
|---|---|
| **G1 — No oversell** | Atomic `UPDATE "events" SET "remaining" = "remaining" - n WHERE "id" = $1 AND "remaining" >= n` inside `prisma.$transaction`, backed by PostgreSQL `CHECK ("remaining" >= 0 AND "remaining" <= "capacity")`. |
| **G2 — Holds self-expire** | `expiresAt` column; single atomic CTE in `sweepExpiredHolds()` runs lazily on reads/holds and on `/api/cron/sweep` so expired holds never double-credit seats under concurrent sweeps. |
| **G3 — Idempotent confirm** | Scoped `@@unique([userId, idempotencyKey])` constraint + atomic `updateMany` (`status = 'ACTIVE' AND expiresAt > now`) inside `$transaction` + `P2002` race catch returning the stored booking. |
| **G4 — Owners only** | Server-side `userId` ownership check on every confirm, cancel hold, cancel booking, and scoped idempotency lookup (`403 Forbidden` on mismatch). |
| **G5 — Books reconcile** | `available = capacity - active_holds - confirmed_bookings`; enforced by conditional `updateMany` transitions on cancels/confirms and read inside a `RepeatableRead` transaction on `GET /api/events/:id`. |

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 14 (App Router, TypeScript) |
| Database | PostgreSQL (Neon / Render Postgres) |
| ORM & Migrations | Prisma 5 (`prisma/migrations`) |
| Auth | JWT (`jose`) + `bcryptjs` |
| Styling | Tailwind CSS |
| Deployment | Render Web Service |
| Tests | Jest + `ts-jest` + `@electric-sql/pglite-socket` |

---

## Project Structure

```text
seatlock/
├── prisma/
│   ├── schema.prisma                            # User, Event, Hold, Booking models
│   ├── migrations/
│   │   ├── migration_lock.toml
│   │   ├── 001_init/migration.sql               # Core tables & foreign keys
│   │   └── 002_hardening_constraints/           # Scoped idempotency + CHECK bounds + index
│   │       └── migration.sql
│   └── seed.ts                                  # Demo accounts & sample events
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── auth/{login,signup}/route.ts
│   │   │   ├── events/route.ts                  # GET list, POST create (ORGANISER/ADMIN)
│   │   │   ├── events/[id]/route.ts             # GET detail (RepeatableRead G5 stats), DELETE
│   │   │   ├── holds/route.ts                   # POST place hold (tx), GET my holds
│   │   │   ├── holds/[id]/route.ts              # DELETE cancel hold (atomic guard)
│   │   │   ├── bookings/route.ts                # POST confirm (idempotent), GET my bookings
│   │   │   ├── bookings/[id]/route.ts           # DELETE cancel booking (atomic guard)
│   │   │   ├── me/route.ts                      # GET profile + holds + bookings
│   │   │   └── cron/sweep/route.ts              # GET background hold sweep
│   │   ├── (app)/                               # Authenticated UI pages
│   │   └── page.tsx                             # Login / Sign up
│   └── lib/
│       ├── auth.ts                              # JWT sign/verify helpers
│       ├── prisma.ts                            # Singleton Prisma client
│       ├── response.ts                          # JSON response & error mapping
│       └── sweeper.ts                           # Atomic CTE hold expiry sweeper
├── __tests__/
│   └── concurrency.test.ts                      # API-route concurrency & G1–G5 test suite
├── PROMPTS.md                                   # Dated AI log with commit links
└── README.md
```

---

## Run Locally

### Prerequisites
- Node.js ≥ 18
- A PostgreSQL database (e.g., local PostgreSQL or [neon.tech](https://neon.tech))

### Setup Steps

```bash
# 1. Clone the repository
git clone https://github.com/ASajith-90/seatlock.git
cd seatlock

# 2. Install dependencies
npm install

# 3. Configure environment variables
cp .env.example .env
# Set DATABASE_URL, JWT_SECRET, and CRON_SECRET inside .env

# 4. Apply SQL migrations
npx prisma generate
npx prisma migrate deploy

# 5. (Optional) Seed demo accounts and events
npm run db:seed

# 6. Start the development server
npm run dev
```

Open http://localhost:3000.

**Demo credentials (if seeded):**
- Attendee (`USER`): `user@seatlock.dev` / `password123`
- Organiser (`ORGANISER`): `organiser@seatlock.dev` / `password123`

---

## Run Tests

The test suite in `__tests__/concurrency.test.ts` exercises the actual Next.js API route handlers concurrently (30 parallel hold requests, 10 concurrent idempotent confirm retries, concurrent expiry sweeps, parallel cancel races, cross-user ownership attacks, and PostgreSQL `CHECK` constraints):

```bash
# Runs standalone against an ephemeral PGlite PostgreSQL instance with all migrations applied,
# OR against your own Postgres if DATABASE_URL is exported in the environment.
npm test
```

To verify TypeScript and production build:

```bash
npx tsc --noEmit
npm run build
```

---

## Deploy to Render

1. Create a **PostgreSQL** database (Render Postgres or Neon) and copy the connection string.
2. Create a new **Web Service** on [Render](https://render.com) connected to your GitHub repository:
   - **Runtime:** Node
   - **Build Command:**
     ```bash
     npm ci && npx prisma generate && npx prisma migrate deploy && npm run build
     ```
     *(If the database was previously initialized via `prisma db push` without migration history, run `npx prisma migrate resolve --applied 001_init` once before `npx prisma migrate deploy`.)*
   - **Start Command:**
     ```bash
     npm start
     ```
3. Set these **Environment Variables** in Render:
   - `DATABASE_URL` — PostgreSQL connection string (`?sslmode=require`)
   - `JWT_SECRET` — random 32+ byte secret (`openssl rand -hex 32`)
   - `CRON_SECRET` — random secret protecting `GET /api/cron/sweep` (`Authorization: Bearer <CRON_SECRET>`)
   - `NODE_ENV` — `production`
4. *(Optional)* Configure an external cron job (e.g., cron-job.org every minute) to hit `GET /api/cron/sweep` with header `Authorization: Bearer <CRON_SECRET>`. Even without a cron ping, every read and hold creation runs `sweepExpiredHolds()` lazily inside PostgreSQL.

---

## API Reference

### Auth
| Method | Endpoint | Body | Description |
|---|---|---|---|
| `POST` | `/api/auth/signup` | `{ email, password, name, role }` | Register (`USER` or `ORGANISER`) |
| `POST` | `/api/auth/login` | `{ email, password }` | Login → JWT |

### Events
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/events` | ✓ | List events with live availability (after sweep) |
| `POST` | `/api/events` | `ORGANISER` / `ADMIN` | Create event with fixed capacity |
| `GET` | `/api/events/:id` | ✓ | Event detail with `RepeatableRead` G5 stats |
| `DELETE` | `/api/events/:id` | Organiser owner / `ADMIN` | Delete event |

### Holds
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/api/holds` | ✓ | Place hold on `1..N` seats (atomic decrement + insert tx) |
| `GET` | `/api/holds` | ✓ | List signed-in user's holds |
| `DELETE` | `/api/holds/:id` | ✓ (owner) | Cancel active hold & restore seats atomically |

### Bookings
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/api/bookings` | ✓ (owner) | Confirm hold → booking (idempotent via `(userId, idempotencyKey)`) |
| `GET` | `/api/bookings` | ✓ | List signed-in user's bookings |
| `DELETE` | `/api/bookings/:id` | ✓ (owner) | Cancel confirmed booking & restore seats atomically |
| `GET` | `/api/me` | ✓ | Profile + user's holds and bookings |
