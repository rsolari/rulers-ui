import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth';
import { createRouteHandler, parseJsonBody } from '@/lib/route-handler';
import { gmTurnActionPatchSchema, playerTurnActionPatchSchema } from '@/lib/turn-action-input';
import { deleteAction, updateAction } from '@/server/services/turn-action-service';
import { parseTurnQuery, realmQuerySchema, requireTurnRealm, requireTurnSession, turnActor } from '../../request';

export const PATCH = createRouteHandler<{ gameId: string; actionId: string }>(async (request, { params: { gameId, actionId } }) => {
  const session = await requireTurnSession(gameId);
  if (session.role === 'gm') {
    const { realmId, ...patch } = await parseJsonBody(request, gmTurnActionPatchSchema);
    return NextResponse.json({ action: updateAction(gameId, actionId, realmId, turnActor(session), patch) });
  }

  const { realmId: requestedRealmId, ...patch } = await parseJsonBody(request, playerTurnActionPatchSchema);
  const realmId = await requireTurnRealm(gameId, session, requestedRealmId);
  return NextResponse.json({ action: updateAction(gameId, actionId, realmId, turnActor(session), patch) });
});

export const DELETE = createRouteHandler<{ gameId: string; actionId: string }>(async (request, { params: { gameId, actionId } }) => {
  const session = await requireTurnSession(gameId);
  if (session.role !== 'player') throw new AuthError('Player access required', 403);

  const { realmId: requestedRealmId } = parseTurnQuery(request, realmQuerySchema);
  const realmId = await requireTurnRealm(gameId, session, requestedRealmId);
  deleteAction(gameId, actionId, realmId);
  return NextResponse.json({ deleted: true });
});
