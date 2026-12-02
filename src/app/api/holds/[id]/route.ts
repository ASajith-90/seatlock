import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';

// DELETE /api/holds/[id] - cancel a hold (G4: owner only)
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    const hold = await prisma.hold.findUnique({
      where: { id: params.id },
      include: { booking: true },
    });

    if (!hold) return err('Hold not found', 404);

    // G4 — Owner check server-side
    if (hold.userId !== user.userId) {
      return err('You can only cancel your own holds', 403);
    }

    // Atomically transition ACTIVE → CANCELLED inside transaction so concurrent cancels
    // cannot double-restore seats (G5)
    const txResult = await prisma.$transaction(async (tx) => {
      const updated = await tx.hold.updateMany({
        where: { id: params.id, userId: user.userId, status: 'ACTIVE' },
        data: { status: 'CANCELLED' },
      });

      if (updated.count === 0) {
        const fresh = await tx.hold.findUnique({
          where: { id: params.id },
          select: { status: true },
        });
        return { cancelled: false as const, status: fresh?.status ?? hold.status };
      }

      // Return the seats to inventory (G5)
      await tx.event.update({
        where: { id: hold.eventId },
        data: { remaining: { increment: hold.seats } },
      });

      return { cancelled: true as const };
    });

    if (!txResult.cancelled) {
      return err(`Hold is already ${txResult.status.toLowerCase()}`, 409);
    }

    return ok({ message: 'Hold cancelled. Seats returned to inventory.' });
  } catch (e) {
    return handleError(e);
  }
}
