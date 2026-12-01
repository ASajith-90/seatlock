import { NextResponse } from 'next/server';

export function ok<T>(data: T, status = 200) {
  return NextResponse.json({ success: true, data }, { status });
}

export function err(message: string, status: number) {
  return NextResponse.json({ success: false, error: message }, { status });
}

export function handleError(e: unknown) {
  if (e instanceof Error) {
    if (e.message === 'UNAUTHORIZED') return err('Unauthorized', 401);
    if (e.message === 'FORBIDDEN') return err('Forbidden', 403);
    if (e.message === 'NOT_FOUND') return err('Not found', 404);
    if (e.message === 'CONFLICT') return err('Conflict', 409);
    if (e.message.includes('Unique constraint')) return err('Duplicate entry', 409);
    console.error('[API Error]', e.message);
    return err(e.message, 500);
  }
  return err('Internal server error', 500);
}
