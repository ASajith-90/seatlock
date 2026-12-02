import { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';
import { sweepExpiredHolds } from '@/lib/sweeper';

const confirmSchema = z.object({
  holdId: z.string().min(1),
  idempotencyKey: z.string().min(1, 'idempotencyKey is required'),
});

// POST /api/bookings - confirm a hold into a booking
export async function POST(req: NextRequest) {
  let parsedRequest: { userId: string; holdId: string; idempotencyKey: string } | null = null;

  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return err('Invalid JSON body', 400);
    }

    const parsed = confirmSchema.safeParse(body);
    if (!parsed.success) return err(parsed.error.errors[0].message, 400);

    const { holdId, idempotencyKey } = parsed.data;
    parsedRequest = { userId: user.userId, holdId, idempotencyKey };

    // ============================================================
    // G3 — IDEMPOTENCY CHECK (scoped per user)
    // If a booking with this (userId, idempotencyKey) already exists,
    // verify the holdId matches and return the stored booking.
    // ============================================================
    const existing = await prisma.booking.findUnique({
      where: {
        userId_idempotencyKey: {
          userId: user.userId,
          idempotencyKey,
        },
      },
      include: { event: { select: { id: true, name: true, venue: true } } },
    });

    if (existing) {
      if (existing.holdId !== holdId) {
        return err('Idempotency key already used for a different hold', 409);
      }
      return ok({ booking: existing, idempotent: true });
    }

    // Fresh confirm — look up the hold and check ownership (G4)
    const hold = await prisma.hold.findUnique({
      where: { id: holdId },
      select: { id: true, userId: true, eventId: true, seats: true, status: true, expiresAt: true },
    });

    if (!hold) return err('Hold not found', 404);

    // G4 — Owner check server-side (not hidden in UI)
    if (hold.userId !== user.userId) {
      return err('You can only confirm your own holds', 403);
    }

    // Atomically transition ACTIVE & unexpired hold → CONFIRMED and create booking
    // inside one transaction. Seats were already decremented when the hold was placed.
    const txResult = await prisma.$transaction(async (tx) => {
      const now = new Date();
      const claimed = await tx.hold.updateMany({
        where: {
          id: holdId,
          userId: user.userId,
          status: 'ACTIVE',
          expiresAt: { gt: now },
        },
        data: { status: 'CONFIRMED' },
      });

      if (claimed.count === 0) {
        const freshHold = await tx.hold.findUnique({
          where: { id: holdId },
          include: {
            booking: {
              include: { event: { select: { id: true, name: true, venue: true } } },
            },
          },
        });

        if (!freshHold) {
          return { kind: 'not_found' as const };
        }
        if (freshHold.status === 'CONFIRMED') {
          if (
            freshHold.booking &&
            freshHold.booking.userId === user.userId &&
            freshHold.booking.idempotencyKey === idempotencyKey
          ) {
            return { kind: 'idempotent' as const, booking: freshHold.booking };
          }
          return { kind: 'conflict' as const, message: 'Hold is confirmed — cannot confirm' };
        }
        if (freshHold.status === 'EXPIRED' || (freshHold.status === 'ACTIVE' && freshHold.expiresAt <= now)) {
          return { kind: 'expired' as const };
        }
        return { kind: 'conflict' as const, message: `Hold is ${freshHold.status.toLowerCase()} — cannot confirm` };
      }

      const booking = await tx.booking.create({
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

      return { kind: 'created' as const, booking };
    });

    if (txResult.kind === 'not_found') return err('Hold not found', 404);
    if (txResult.kind === 'expired') {
      await sweepExpiredHolds();
      return err('Hold has expired. Please place a new hold.', 410);
    }
    if (txResult.kind === 'conflict') return err(txResult.message, 409);
    if (txResult.kind === 'idempotent') return ok({ booking: txResult.booking, idempotent: true });

    return ok({ booking: txResult.booking, idempotent: false }, 201);
  } catch (e) {
    // Unique constraint on (userId, idempotencyKey) or holdId → another request won the race
    if (
      parsedRequest &&
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === 'P2002'
    ) {
      const existing = await prisma.booking.findUnique({
        where: {
          userId_idempotencyKey: {
            userId: parsedRequest.userId,
            idempotencyKey: parsedRequest.idempotencyKey,
          },
        },
        include: { event: { select: { id: true, name: true, venue: true } } },
      });
      if (existing) {
        if (existing.holdId !== parsedRequest.holdId) {
          return err('Idempotency key already used for a different hold', 409);
        }
        return ok({ booking: existing, idempotent: true });
      }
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
