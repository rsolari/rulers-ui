import { NextResponse } from 'next/server';
import { createRouteHandler, parseJsonBody } from '@/lib/route-handler';
import { turnActionCreateSchema } from '@/lib/turn-action-input';
import { createAction, listCurrentActions } from '@/server/services/turn-action-service';
import { parseTurnQuery, realmQuerySchema, redactTurnReport, requireTurnRealm, requireTurnSession } from '../request';

export const GET = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  const session = await requireTurnSession(gameId);
  const { realmId: requestedRealmId } = parseTurnQuery(request, realmQuerySchema);
  const realmId = await requireTurnRealm(gameId, session, requestedRealmId);
  const result = listCurrentActions(gameId, realmId);
  return NextResponse.json(session.role === 'player' ? redactTurnReport(result) : result);
});

export const POST = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  const session = await requireTurnSession(gameId);
  const { realmId: requestedRealmId, ...draft } = await parseJsonBody(request, turnActionCreateSchema);
  const realmId = await requireTurnRealm(gameId, session, requestedRealmId);
  return NextResponse.json({ action: createAction(gameId, realmId, draft) });
});
