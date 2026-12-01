import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';
import { sweepExpiredHolds } from '@/lib/sweeper';

const HOLD_TTL_MINUTES = 2;

const holdSchema = z.object({
  eventId: z.string().min(1),
  seats: z.number().int().min(1).max(10),
});

// POST /api/holds - place a hold (G1: atomic decrement, G2: TTL set)
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    // Lazy sweep expired holds first (G2)
    await sweepExpiredHolds();

    const body = await req.json();
    const parsed = holdSchema.safeParse(body);
    if (!parsed.success) return err(parsed.error.errors[0].message, 400);

    const { eventId, seats } = parsed.data;

    // ============================================================
    // G1 — THE CRITICAL SECTION
    // We use a raw UPDATE with WHERE remaining >= seats.
    // If 0 rows are updated, the event is at capacity.
    // This is a database-level guarantee, NOT an if-check.
    // Two concurrent requests for the last seat: only one wins.
    // ============================================================
    const result = await prisma.$executeRaw`
      UPDATE events
      SET remaining = remaining - ${seats}, "updatedAt" = now()
      WHERE id = ${eventId}
        AND remaining >= ${seats}
    `;

    if (result === 0) {
      // Either not found or not enough seats — check which
      const event = await prisma.event.findUnique({ where: { id: eventId } });
      if (!event) return err('Event not found', 404);
      return err(`Not enough seats. Only ${event.remaining} remaining.`, 409);
    }

    // Seats reserved — create the hold record
    const expiresAt = new Date(Date.now() + HOLD_TTL_MINUTES * 60 * 1000);

    const hold = await prisma.hold.create({
      data: {
        userId: user.userId,
        eventId,
        seats,
        status: 'ACTIVE',
        expiresAt,
      },
      include: {
        event: { select: { id: true, name: true, remaining: true } },
      },
    });

    return ok(
      {
        hold,
        ttlSeconds: HOLD_TTL_MINUTES * 60,
        expiresAt,
        message: `Hold placed! You have ${HOLD_TTL_MINUTES} minutes to confirm.`,
      },
      201
    );
  } catch (e) {
    return handleError(e);
  }
}

// GET /api/holds - list current user's active holds
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    await sweepExpiredHolds();

    const holds = await prisma.hold.findMany({
      where: { userId: user.userId },
      orderBy: { createdAt: 'desc' },
      include: {
        event: { select: { id: true, name: true, venue: true } },
        booking: true,
      },
    });

    return ok(holds);
  } catch (e) {
    return handleError(e);
  }
}
