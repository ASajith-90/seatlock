import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, handleError } from '@/lib/response';
import { sweepExpiredHolds } from '@/lib/sweeper';

// GET /api/me - get current user's holds + bookings (My Bookings page)
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    await sweepExpiredHolds();

    const [profile, holds, bookings] = await Promise.all([
      prisma.user.findUnique({
        where: { id: user.userId },
        select: { id: true, email: true, name: true, role: true, createdAt: true },
      }),
      prisma.hold.findMany({
        where: { userId: user.userId },
        orderBy: { createdAt: 'desc' },
        include: { event: { select: { id: true, name: true, venue: true } } },
      }),
      prisma.booking.findMany({
        where: { userId: user.userId },
        orderBy: { createdAt: 'desc' },
        include: { event: { select: { id: true, name: true, venue: true, eventDate: true } } },
      }),
    ]);

    return ok({ profile, holds, bookings });
  } catch (e) {
    return handleError(e);
  }
}
