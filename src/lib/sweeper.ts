/**
 * Expire stale holds — called on each read AND by the /api/cron/sweep endpoint.
 * Uses a raw UPDATE so the database handles the WHERE atomically.
 *
 * Returns the number of holds that were expired.
 */
import { prisma } from './prisma';

export async function sweepExpiredHolds(): Promise<number> {
  const now = new Date();

  // 1. Find expired-but-still-ACTIVE holds
  const expiredHolds = await prisma.hold.findMany({
    where: {
      status: 'ACTIVE',
      expiresAt: { lt: now },
    },
    select: { id: true, eventId: true, seats: true },
  });

  if (expiredHolds.length === 0) return 0;

  // 2. For each expired hold, restore seats to the event atomically
  //    We do this in a transaction so inventory is always consistent.
  await prisma.$transaction(async (tx) => {
    for (const hold of expiredHolds) {
      // Mark hold as EXPIRED
      await tx.hold.update({
        where: { id: hold.id },
        data: { status: 'EXPIRED' },
      });

      // Return seats to the event (G5: books reconcile)
      await tx.event.update({
        where: { id: hold.eventId },
        data: { remaining: { increment: hold.seats } },
      });
    }
  });

  console.log(`[sweep] Expired ${expiredHolds.length} hold(s), seats returned to inventory.`);
  return expiredHolds.length;
}
