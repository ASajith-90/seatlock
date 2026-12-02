import { NextRequest } from 'next/server';
import { sweepExpiredHolds } from '@/lib/sweeper';
import { ok, err } from '@/lib/response';

/**
 * GET /api/cron/sweep
 * Called by Vercel Cron (or any external scheduler) to sweep expired holds.
 * Protected by CRON_SECRET so only the scheduler can call it.
 * Also works as a lazy-sweep fallback on the event listing endpoints.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  const cronSecret = process.env.CRON_SECRET;

  if (process.env.NODE_ENV === 'production' && !cronSecret) {
    return err('Unauthorized', 401);
  }

  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return err('Unauthorized', 401);
  }

  const count = await sweepExpiredHolds();
  return ok({ swept: count, timestamp: new Date().toISOString() });
}
