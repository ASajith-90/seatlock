import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getAuthUser, requireAuth } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';
import { sweepExpiredHolds } from '@/lib/sweeper';

// GET /api/events - list all events with live availability
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    // Lazy sweep expired holds before returning availability (G2)
    await sweepExpiredHolds();

    const events = await prisma.event.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        organiser: { select: { id: true, name: true, email: true } },
        _count: { select: { holds: true, bookings: true } },
      },
    });

    // Compute live availability (G5: books reconcile)
    const enriched = events.map((ev) => ({
      id: ev.id,
      name: ev.name,
      description: ev.description,
      venue: ev.venue,
      eventDate: ev.eventDate,
      capacity: ev.capacity,
      remaining: ev.remaining,
      organiser: ev.organiser,
      createdAt: ev.createdAt,
    }));

    return ok(enriched);
  } catch (e) {
    return handleError(e);
  }
}

// POST /api/events - create an event (ORGANISER or ADMIN only)
const createSchema = z.object({
  name: z.string().min(3),
  description: z.string().optional(),
  venue: z.string().optional(),
  eventDate: z.string().datetime().optional(),
  capacity: z.number().int().min(1, 'Capacity must be at least 1'),
});

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    requireAuth(user);

    if (user.role !== 'ORGANISER' && user.role !== 'ADMIN') {
      return err('Only organisers can create events', 403);
    }

    const body = await req.json();
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return err(parsed.error.errors[0].message, 400);

    const { name, description, venue, eventDate, capacity } = parsed.data;

    const event = await prisma.event.create({
      data: {
        name,
        description,
        venue,
        eventDate: eventDate ? new Date(eventDate) : undefined,
        capacity,
        remaining: capacity,
        organiserId: user.userId,
      },
    });

    return ok(event, 201);
  } catch (e) {
    return handleError(e);
  }
}
