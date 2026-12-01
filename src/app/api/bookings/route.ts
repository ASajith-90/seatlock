import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';

const confirmSchema = z.object({
  holdId: z.string().min(1),
  idempotencyKey: z.string().min(1, 'idempotencyKey is required'),
});

// POST /api/bookings - confirm a hold into a booking
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    const body = await req.json();
    const parsed = confirmSchema.safeParse(body);
    if (!parsed.success) return err(parsed.error.errors[0].message, 400);

    const { holdId, idempotencyKey } = parsed.data;

    // ============================================================
    // G3 — IDEMPOTENCY CHECK
    // If a booking with this key already exists, return it immediately.
    // This handles retries: same key → same result, never double-book.
    // ============================================================
    const existing = await prisma.booking.findUnique({
      where: { idempotencyKey },
      include: { event: { select: { id: true, name: true } } },
    });

    if (existing) {
      return ok({ booking: existing, idempotent: true });
    }

    // Fresh confirm — look up the hold
    const hold = await prisma.hold.findUnique({
      where: { id: holdId },
      include: { event: true },
    });

    if (!hold) return err('Hold not found', 404);

    // G4 — Owner check server-side (not hidden in UI)
    if (hold.userId !== user.userId) {
      return err('You can only confirm your own holds', 403);
    }

    if (hold.status !== 'ACTIVE') {
      return err(`Hold is ${hold.status.toLowerCase()} — cannot confirm`, 409);
    }

    // Check expiry
    if (hold.expiresAt < new Date()) {
      return err('Hold has expired. Please place a new hold.', 410);
    }

    // Confirm the hold → booking in a transaction
    // Note: seats are already decremented from inventory when the hold was placed,
    // so we do NOT decrement again here. We just convert the hold status.
    const booking = await prisma.$transaction(async (tx) => {
      await tx.hold.update({
        where: { id: holdId },
        data: { status: 'CONFIRMED' },
      });

      return await tx.booking.create({
        data: {
          userId: user.userId,
          eventId: hold.eventId,
          holdId,
          seats: hold.seats,
          status: 'CONFIRMED',
          idempotencyKey,
        },
        include: {
          event: { select: { id: true, name: true, venue: true } },
        },
      });
    });

    return ok({ booking, idempotent: false }, 201);
  } catch (e) {
    // Unique constraint on idempotencyKey → another request won the race
    // but the key is the same → idempotent, return existing
    if (e instanceof Error && e.message.includes('Unique constraint')) {
      const existing = await prisma.booking.findUnique({
        where: { idempotencyKey: (await (req.json().catch(() => ({})) as Promise<Record<string,string>>)).idempotencyKey },
      });
      if (existing) return ok({ booking: existing, idempotent: true });
    }
    return handleError(e);
  }
}

// GET /api/bookings - list current user's bookings
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    const bookings = await prisma.booking.findMany({
      where: { userId: user.userId },
      orderBy: { createdAt: 'desc' },
      include: {
        event: { select: { id: true, name: true, venue: true, eventDate: true } },
        hold: { select: { expiresAt: true, status: true } },
      },
    });

    return ok(bookings);
  } catch (e) {
    return handleError(e);
  }
}
