import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { signToken } from '@/lib/auth';
import { ok, err, handleError } from '@/lib/response';

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name: z.string().min(2),
  role: z.enum(['USER', 'ORGANISER']).default('USER'),
});

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      return err(parsed.error.errors[0].message, 400);
    }

    const { email, password, name, role } = parsed.data;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return err('Email already registered', 409);

    const passwordHash = await bcrypt.hash(password, 12);

    const user = await prisma.user.create({
      data: { email, passwordHash, name, role },
    });

    const token = await signToken({ userId: user.id, email: user.email, role: user.role });

    return ok(
      { token, user: { id: user.id, email: user.email, name: user.name, role: user.role } },
      201
    );
  } catch (e) {
    return handleError(e);
  }
}
