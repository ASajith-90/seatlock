# SeatLock 🎟️

> **Concurrency-safe event seat booking system.**  
> No oversell, ever. Built for correctness under load, not just happy-path demos.

[![Live Demo](https://img.shields.io/badge/Live-Demo-brightgreen)](https://https://seatlock-t9nu.onrender.com)
[![GitHub](https://img.shields.io/badge/GitHub-Repo-blue)](https://github.com/ASajith-90/seatlock)

---

## What It Does

SeatLock lets users book seats at limited-capacity events (concerts, workshops, buses). The hard part — handing out **exactly the seats that exist** when hundreds of people click at the same time — is solved at the **database level**, not with an `if` check in application code.

### Core Guarantees

| Guarantee | Implementation |
|---|---|
| **G1 — No oversell** | Atomic `UPDATE events SET remaining = remaining - n WHERE remaining >= n` — 0 rows updated = seat taken |
| **G2 — Holds self-expire** | `expiresAt` column; lazy sweep on every read + Vercel Cron every minute |
| **G3 — Idempotent confirm** | `idempotencyKey` with `UNIQUE` DB constraint; pre-check + race-condition catch |
| **G4 — Owners only** | Server-side `hold.userId !== req.user.userId` check in every mutation route |
| **G5 — Books reconcile** | `available = capacity - active_holds_seats - confirmed_seats`, verified in `/api/events/:id` |

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 14 (App Router, Server Components) |
| Database | PostgreSQL (Neon — serverless, free tier) |
| ORM | Prisma 5 |
| Auth | JWT (jose) + bcrypt |
| Styling | Tailwind CSS |
| Deployment | Vercel |
| Tests | Jest + ts-jest |

---

## Project Structure

```
seatlock/
├── prisma/
│   ├── schema.prisma          # DB schema (User, Event, Hold, Booking)
│   ├── migrations/            # SQL migrations
│   └── seed.ts                # Demo data seeder
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── auth/
│   │   │   │   ├── login/route.ts
│   │   │   │   └── signup/route.ts
│   │   │   ├── events/
│   │   │   │   ├── route.ts           # GET list, POST create
│   │   │   │   └── [id]/route.ts      # GET detail, DELETE
│   │   │   ├── holds/
│   │   │   │   ├── route.ts           # POST place, GET list
│   │   │   │   └── [id]/route.ts      # DELETE cancel
│   │   │   ├── bookings/
│   │   │   │   ├── route.ts           # POST confirm (idempotent), GET list
│   │   │   │   └── [id]/route.ts      # DELETE cancel
│   │   │   ├── me/route.ts            # GET user profile + all holds/bookings
│   │   │   └── cron/sweep/route.ts    # GET sweep expired holds
│   │   ├── (app)/
│   │   │   ├── layout.tsx             # Navbar + auth guard
│   │   │   ├── events/page.tsx        # Event listing with live availability
│   │   │   ├── events/[id]/page.tsx   # Event detail + hold/confirm flow
│   │   │   ├── events/new/page.tsx    # Create event (organiser only)
│   │   │   └── my-bookings/page.tsx   # User's holds + bookings
│   │   ├── page.tsx                   # Login / Sign up
│   │   └── globals.css
│   └── lib/
│       ├── prisma.ts          # Singleton Prisma client
│       ├── auth.ts            # JWT sign/verify/getAuthUser
│       ├── response.ts        # ok() / err() / handleError()
│       └── sweeper.ts         # sweepExpiredHolds()
├── __tests__/
│   └── concurrency.test.ts    # G1–G5 test suite
├── PROMPTS.md                 # AI interaction log
├── vercel.json                # Cron job config
└── README.md
```

---

## Run Locally

### Prerequisites
- Node.js ≥ 18
- A PostgreSQL database (free: [neon.tech](https://neon.tech))

### Steps

```bash
# 1. Clone
git clone https://github.com/ASajith-90/seatlock
cd seatlock

# 2. Install dependencies
npm install

# 3. Set environment variables
cp .env.example .env
# Edit .env and set DATABASE_URL and JWT_SECRET

# 4. Push schema to database
npx prisma db push

# 5. Seed demo data (optional)
npm run db:seed

# 6. Start dev server
npm run dev
```

Open http://localhost:3000

**Demo login:**
- Attendee: `user@seatlock.dev` / `password123`
- Organiser: `organiser@seatlock.dev` / `password123`

### Run Tests

```bash
npm test
```

Tests cover G1 (concurrent no-oversell), G2 (hold expiry), G3 (idempotency), G4 (owner check), G5 (books reconcile).

---

## Deploy to Vercel

```bash
# 1. Install Vercel CLI
npm i -g vercel

# 2. Deploy
vercel

# 3. Set environment variables in Vercel dashboard:
#    DATABASE_URL  — your Neon postgres URL
#    JWT_SECRET    — any random string (use: openssl rand -hex 32)
#    CRON_SECRET   — any random string to protect the sweep endpoint

# 4. Run migrations on production DB
npx prisma migrate deploy
```

Vercel Cron (configured in `vercel.json`) will call `/api/cron/sweep` every minute to clean up expired holds.

---

## API Reference

### Auth
| Method | Endpoint | Body | Description |
|---|---|---|---|
| POST | `/api/auth/signup` | `{email, password, name, role}` | Register |
| POST | `/api/auth/login` | `{email, password}` | Login → JWT |

### Events
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/api/events` | ✓ | List events with live availability |
| POST | `/api/events` | ORGANISER | Create event |
| GET | `/api/events/:id` | ✓ | Event detail with G5 stats |

### Holds
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/holds` | ✓ | Place hold (atomic decrement) |
| GET | `/api/holds` | ✓ | My holds |
| DELETE | `/api/holds/:id` | ✓ (owner) | Cancel hold |

### Bookings
| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/bookings` | ✓ | Confirm hold → booking (idempotent) |
| GET | `/api/bookings` | ✓ | My bookings |
| DELETE | `/api/bookings/:id` | ✓ (owner) | Cancel booking |

---

## Environment Variables

Create `.env.local`:

```env
DATABASE_URL="postgresql://user:pass@host/dbname?sslmode=require"
JWT_SECRET="your-random-secret-here"
CRON_SECRET="your-cron-secret-here"
```

---

## The Critical Code — G1 (No Oversell)

The entire correctness of this system rests on one SQL statement:

```ts
// src/app/api/holds/route.ts
const result = await prisma.$executeRaw`
  UPDATE events
  SET remaining = remaining - ${seats}, "updatedAt" = now()
  WHERE id = ${eventId}
    AND remaining >= ${seats}
`;

if (result === 0) {
  // Seat was taken by a concurrent request — the WHERE clause failed
  return err('Not enough seats available', 409);
}
```

This is a **compare-and-swap** at the database level. Two concurrent requests for the last seat:
- Request A: `remaining = 1`, decrements to 0 ✅
- Request B: arrives nanoseconds later, `remaining = 0`, `0 >= 1` is false → rejected ✅

No lock escalation, no serializable isolation needed, no application-level if-check.

---

## Author

Built as a solo submission for the SnovaSys hiring challenge.  
See `PROMPTS.md` for a detailed log of AI usage and corrections.
