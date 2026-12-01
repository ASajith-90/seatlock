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

    if (hold.status !== 'ACTIVE') {
      return err(`Hold is already ${hold.status.toLowerCase()}`, 409);
    }

    // Cancel hold and return seats in one transaction
    await prisma.$transaction(async (tx) => {
      await tx.hold.update({
        where: { id: params.id },
        data: { status: 'CANCELLED' },
      });

      // Return the seats to inventory (G5)
      await tx.event.update({
        where: { id: hold.eventId },
        data: { remaining: { increment: hold.seats } },
      });
    });

    return ok({ message: 'Hold cancelled. Seats returned to inventory.' });
  } catch (e) {
    return handleError(e);
  }
}
