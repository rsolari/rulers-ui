import { NextResponse } from 'next/server';
import { createRouteHandler } from '@/lib/route-handler';
import { submitTurn } from '@/server/services/turn-action-service';
import { parseOptionalTurnBody, realmQuerySchema, redactTurnReport, requireTurnRealm, requireTurnSession, turnActor } from '../request';

export const POST = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  const session = await requireTurnSession(gameId);
  const { realmId: requestedRealmId } = await parseOptionalTurnBody(request, realmQuerySchema);
  const realmId = await requireTurnRealm(gameId, session, requestedRealmId);
  const result = submitTurn(gameId, realmId, turnActor(session));
  return NextResponse.json(session.role === 'player' ? redactTurnReport(result) : result);
});
