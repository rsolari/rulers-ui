import { handleApiError } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { requireGM } from '@/lib/auth';
import { listCuratedMapDefinitions } from '@/server/services/maps';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);

    return NextResponse.json(await listCuratedMapDefinitions());
  } catch (error) {
    return handleApiError(error);
  }
}
