import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';

// DELETE /api/bookings/[id] - cancel a confirmed booking (G4: owner only)
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    const booking = await prisma.booking.findUnique({
      where: { id: params.id },
      include: { hold: true },
    });

    if (!booking) return err('Booking not found', 404);

    // G4 — Owner check server-side
    if (booking.userId !== user.userId) {
      return err('You can only cancel your own bookings', 403);
    }

    if (booking.status !== 'CONFIRMED') {
      return err('Booking is already cancelled', 409);
    }

    // Cancel booking and return seats in one transaction (G5)
    await prisma.$transaction(async (tx) => {
      await tx.booking.update({
        where: { id: params.id },
        data: { status: 'CANCELLED' },
      });

      await tx.hold.update({
        where: { id: booking.holdId },
        data: { status: 'CANCELLED' },
      });

      // Return seats to inventory
      await tx.event.update({
        where: { id: booking.eventId },
        data: { remaining: { increment: booking.seats } },
      });
    });

    return ok({ message: 'Booking cancelled. Seats returned to inventory.' });
  } catch (e) {
    return handleError(e);
  }
}
