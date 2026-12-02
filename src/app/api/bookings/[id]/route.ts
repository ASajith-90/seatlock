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

    // Atomically transition CONFIRMED → CANCELLED inside transaction so concurrent cancels
    // cannot double-restore seats (G5)
    const txResult = await prisma.$transaction(async (tx) => {
      const updated = await tx.booking.updateMany({
        where: { id: params.id, userId: user.userId, status: 'CONFIRMED' },
        data: { status: 'CANCELLED' },
      });

      if (updated.count === 0) {
        return { cancelled: false as const };
      }

      await tx.hold.update({
        where: { id: booking.holdId },
        data: { status: 'CANCELLED' },
      });

      // Return seats to inventory
      await tx.event.update({
        where: { id: booking.eventId },
        data: { remaining: { increment: booking.seats } },
      });

      return { cancelled: true as const };
    });

    if (!txResult.cancelled) {
      return err('Booking is already cancelled', 409);
    }

    return ok({ message: 'Booking cancelled. Seats returned to inventory.' });
  } catch (e) {
    return handleError(e);
  }
}
