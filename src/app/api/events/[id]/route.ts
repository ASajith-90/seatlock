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

    const event = await prisma.event.findUnique({
      where: { id: params.id },
      include: {
        organiser: { select: { id: true, name: true, email: true } },
      },
    });

    if (!event) return err('Event not found', 404);

    // Count active holds and confirmed bookings for transparency (G5)
    const [activeHolds, confirmedBookings] = await Promise.all([
      prisma.hold.aggregate({
        where: { eventId: params.id, status: 'ACTIVE' },
        _sum: { seats: true },
      }),
      prisma.booking.aggregate({
        where: { eventId: params.id, status: 'CONFIRMED' },
        _sum: { seats: true },
      }),
    ]);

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
