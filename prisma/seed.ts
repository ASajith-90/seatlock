import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding database...');

  // Create organiser
  const organiser = await prisma.user.upsert({
    where: { email: 'organiser@seatlock.dev' },
    update: {},
    create: {
      email: 'organiser@seatlock.dev',
      passwordHash: await bcrypt.hash('password123', 12),
      name: 'Event Organiser',
      role: 'ORGANISER',
    },
  });

  // Create regular user
  const user = await prisma.user.upsert({
    where: { email: 'user@seatlock.dev' },
    update: {},
    create: {
      email: 'user@seatlock.dev',
      passwordHash: await bcrypt.hash('password123', 12),
      name: 'John Doe',
      role: 'USER',
    },
  });

  // Create sample events
  const events = [
    {
      name: 'Rock Concert — Hyderabad Live',
      description: 'An electric night with the best rock bands from across India.',
      venue: 'HITEX Exhibition Centre, Hyderabad',
      eventDate: new Date('2027-02-14T19:00:00Z'),
      capacity: 500,
    },
    {
      name: 'JavaScript Workshop',
      description: 'Hands-on workshop covering React 18, Next.js 14, and TypeScript.',
      venue: 'T-Hub, Madhapur',
      eventDate: new Date('2027-01-20T10:00:00Z'),
      capacity: 50,
    },
    {
      name: 'Hyderabad → Bangalore Express Bus',
      description: 'Luxury AC sleeper bus. Departs 10 PM, arrives 6 AM.',
      venue: 'Mahatma Gandhi Bus Station',
      eventDate: new Date('2026-12-15T22:00:00Z'),
      capacity: 40,
    },
  ];

  for (const ev of events) {
    await prisma.event.upsert({
      where: { id: `seed-${ev.name.slice(0, 10)}` },
      update: {},
      create: {
        id: `seed-${ev.name.slice(0, 10)}`,
        ...ev,
        remaining: ev.capacity,
        organiserId: organiser.id,
      },
    });
  }

  console.log('✅ Seed complete');
  console.log('  Organiser: organiser@seatlock.dev / password123');
  console.log('  User:      user@seatlock.dev / password123');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
