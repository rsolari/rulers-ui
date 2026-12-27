import { NextResponse } from 'next/server';
import { AuthError, requireGM } from '@/lib/auth';
import { getEconomyOverview } from '@/server/services/economy-service';
import { createRouteHandler } from '@/lib/route-handler';

export const GET = createRouteHandler<{ gameId: string }>(async (_request, { params: { gameId } }) => {
  await requireGM(gameId);
  const result = getEconomyOverview(gameId);
  if (!result) throw new AuthError('Game not found', 404);
  return NextResponse.json({ realms: result.realms });
});
