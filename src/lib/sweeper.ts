/**
 * Expire stale holds — called on each read AND by the /api/cron/sweep endpoint.
 * Uses a single atomic CTE inside a transaction so concurrent sweeps cannot
 * double-credit seats or race against confirm/cancel transitions.
 *
 * Returns the number of holds that were expired.
 */
import { prisma } from './prisma';

export async function sweepExpiredHolds(): Promise<number> {
  const expiredCount = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ expiredCount: number }>>`
      WITH expired AS (
        UPDATE "holds"
        SET "status" = 'EXPIRED', "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE "status" = 'ACTIVE'
          AND "expiresAt" < (now() AT TIME ZONE 'UTC')
        RETURNING "id", "eventId", "seats"
      ),
      aggregated AS (
        SELECT "eventId", SUM("seats")::int AS total_seats
        FROM expired
        GROUP BY "eventId"
      ),
      restored AS (
        UPDATE "events" e
        SET "remaining" = e."remaining" + a.total_seats,
            "updatedAt" = (now() AT TIME ZONE 'UTC')
        FROM aggregated a
        WHERE e."id" = a."eventId"
      )
      SELECT COUNT(*)::int AS "expiredCount" FROM expired;
    `;

    return rows[0]?.expiredCount ?? 0;
  });

  if (expiredCount > 0) {
    console.log(`[sweep] Expired ${expiredCount} hold(s), seats returned to inventory.`);
  }
  return expiredCount;
}
