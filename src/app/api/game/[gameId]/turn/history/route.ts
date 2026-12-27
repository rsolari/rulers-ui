import { NextResponse } from 'next/server';
import { createRouteHandler } from '@/lib/route-handler';
import { getTurnHistory } from '@/server/services/turn-action-service';
import { parseTurnQuery, realmQuerySchema, redactTurnReport, requireTurnRealm, requireTurnSession } from '../request';

export const GET = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  const session = await requireTurnSession(gameId);
  const { realmId: requestedRealmId } = parseTurnQuery(request, realmQuerySchema);
  if (session.role === 'gm' && requestedRealmId === undefined) {
    return NextResponse.json(getTurnHistory(gameId));
  }

  const realmId = await requireTurnRealm(gameId, session, requestedRealmId);
  const result = getTurnHistory(gameId, realmId);
  if (session.role === 'player') {
    for (const bundle of result.history) redactTurnReport(bundle);
  }
  return NextResponse.json(result);
});
