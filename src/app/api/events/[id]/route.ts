import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';
import { sweepExpiredHolds } from '@/lib/sweeper';

// GET /api/events/[id] - get a single event with live stats
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    // Lazy sweep (G2)
    await sweepExpiredHolds();

    // Read event and counts in a single RepeatableRead snapshot so stats reconcile (G5)
    const snapshot = await prisma.$transaction(
      async (tx) => {
        const event = await tx.event.findUnique({
          where: { id: params.id },
          include: {
            organiser: { select: { id: true, name: true, email: true } },
          },
        });
        if (!event) return null;

        const [activeHolds, confirmedBookings] = await Promise.all([
          tx.hold.aggregate({
            where: { eventId: params.id, status: 'ACTIVE' },
            _sum: { seats: true },
          }),
          tx.booking.aggregate({
            where: { eventId: params.id, status: 'CONFIRMED' },
            _sum: { seats: true },
          }),
        ]);

        return { event, activeHolds, confirmedBookings };
      },
      { isolationLevel: 'RepeatableRead' }
    );

    if (!snapshot) return err('Event not found', 404);
    const { event, activeHolds, confirmedBookings } = snapshot;

    return ok({
      ...event,
      stats: {
        activeHoldSeats: activeHolds._sum.seats ?? 0,
        confirmedSeats: confirmedBookings._sum.seats ?? 0,
        availableSeats: event.remaining,
        // G5 assertion: these should always match
        reconciled: event.capacity - (activeHolds._sum.seats ?? 0) - (confirmedBookings._sum.seats ?? 0),
      },
    });
  } catch (e) {
    return handleError(e);
  }
}

// DELETE /api/events/[id] - organiser cancels their own event
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    const event = await prisma.event.findUnique({ where: { id: params.id } });
    if (!event) return err('Event not found', 404);

    if (event.organiserId !== user.userId && user.role !== 'ADMIN') {
      return err('Forbidden', 403);
    }

    await prisma.event.delete({ where: { id: params.id } });
    return ok({ message: 'Event deleted' });
  } catch (e) {
    return handleError(e);
  }
}
