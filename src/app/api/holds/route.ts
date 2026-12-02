import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';
import { sweepExpiredHolds } from '@/lib/sweeper';

const HOLD_TTL_MINUTES = 2;

const holdSchema = z.object({
  eventId: z.string().min(1),
  seats: z.number().int().min(1, 'Seats must be at least 1'),
});

// POST /api/holds - place a hold (G1: atomic decrement, G2: TTL set)
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return err('Invalid JSON body', 400);
    }

    const parsed = holdSchema.safeParse(body);
    if (!parsed.success) return err(parsed.error.errors[0].message, 400);

    const { eventId, seats } = parsed.data;

    // Lazy sweep expired holds first so expired seats are immediately bookable (G2)
    await sweepExpiredHolds();

    // ============================================================
    // G1 — THE CRITICAL SECTION
    // Atomic conditional UPDATE + hold INSERT inside a single transaction.
    // If 0 rows are updated, the event is missing or lacks enough seats.
    // If hold.create fails, the entire transaction rolls back so seats never leak.
    // ============================================================
    const txResult = await prisma.$transaction(async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE "events"
        SET "remaining" = "remaining" - ${seats}, "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE "id" = ${eventId}
          AND "remaining" >= ${seats}
      `;

      if (updated === 0) {
        const event = await tx.event.findUnique({
          where: { id: eventId },
          select: { remaining: true },
        });
        if (!event) {
          return { kind: 'not_found' as const };
        }
        return { kind: 'insufficient' as const, remaining: event.remaining };
      }

      const expiresAt = new Date(Date.now() + HOLD_TTL_MINUTES * 60 * 1000);
      const hold = await tx.hold.create({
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

      return { kind: 'created' as const, hold, expiresAt };
    });

    if (txResult.kind === 'not_found') return err('Event not found', 404);
    if (txResult.kind === 'insufficient') {
      return err(`Not enough seats. Only ${txResult.remaining} remaining.`, 409);
    }

    return ok(
      {
        hold: txResult.hold,
        ttlSeconds: HOLD_TTL_MINUTES * 60,
        expiresAt: txResult.expiresAt,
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
