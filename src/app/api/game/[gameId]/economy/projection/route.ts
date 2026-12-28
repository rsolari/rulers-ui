import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth';
import { getEconomyProjection } from '@/server/services/economy-service';
import { createRouteHandler } from '@/lib/route-handler';
import { parseTurnQuery, realmQuerySchema, requireTurnRealm, requireTurnSession } from '../../turn/request';

export const GET = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  const session = await requireTurnSession(gameId);
  const { realmId: requestedRealmId } = parseTurnQuery(request, realmQuerySchema);
  const realmId = await requireTurnRealm(gameId, session, session.role === 'gm' ? requestedRealmId : undefined);
  const result = getEconomyProjection(gameId, realmId);
  if (!result) throw new AuthError('Game not found', 404);
  if (!result.projection) throw new AuthError('Realm not found', 404);
  return NextResponse.json(result.projection);
});
