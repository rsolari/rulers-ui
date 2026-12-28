import { NextResponse } from 'next/server';
import { createRouteHandler } from '@/lib/route-handler';
import { getCurrentTurn } from '@/server/services/turn-action-service';
import { parseTurnQuery, realmQuerySchema, redactTurnReport, requireTurnRealm, requireTurnSession } from './request';

export const GET = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  const session = await requireTurnSession(gameId);
  const { realmId: requestedRealmId } = parseTurnQuery(request, realmQuerySchema);
  if (session.role === 'gm' && requestedRealmId === undefined) {
    return NextResponse.json(getCurrentTurn(gameId));
  }

  const realmId = await requireTurnRealm(gameId, session, session.role === 'gm' ? requestedRealmId : undefined);
  const turn = getCurrentTurn(gameId, realmId);
  if (session.role === 'player' && turn.realm) redactTurnReport(turn.realm);
  return NextResponse.json(turn);
});
