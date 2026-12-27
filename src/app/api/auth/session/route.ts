import { NextResponse } from 'next/server';
import { resolveSessionFromCookies } from '@/lib/auth';
import { handleApiError } from '@/lib/route-handler';

export async function GET() {
  try {
    const session = await resolveSessionFromCookies();
    return NextResponse.json(session, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return handleApiError(error);
  }
}
