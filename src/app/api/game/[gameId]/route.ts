import { NextResponse } from 'next/server';
import { requireGameParticipant } from '@/lib/auth';
import { toGameDto } from '@/lib/dto';
import { createRouteHandler } from '@/lib/route-handler';

export const GET = createRouteHandler<{ gameId: string }>(async (_request, { params }) => {
  const { game, isGm } = await requireGameParticipant(params.gameId);
  return NextResponse.json(toGameDto(game, isGm), { headers: { 'Cache-Control': 'private, no-store' } });
});
