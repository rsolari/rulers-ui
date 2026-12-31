import { NextResponse } from 'next/server';
import { createRouteHandler } from '@/lib/route-handler';
import { getCurrentTurn } from '@/server/services/turn-action-service';
import type { CurrentTurnResponseDto, TurnReportBundle } from '@/types/turn';
import { parseTurnQuery, realmQuerySchema, redactTurnReport, requireTurnRealm, requireTurnSession } from './request';

function stripBundle(bundle: TurnReportBundle): TurnReportBundle {
  return {
    ...bundle,
    actions: bundle.actions.filter((action) => action.status !== 'draft'),
  };
}

function stripDraftActions(turn: CurrentTurnResponseDto): CurrentTurnResponseDto {
  const strip = stripBundle;

  if (turn.realms) {
    return { ...turn, realms: turn.realms.map(strip) };
  }

  if (turn.realm) {
    return { ...turn, realm: strip(turn.realm) };
  }

  return turn;
}

export const GET = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  const session = await requireTurnSession(gameId);
  const { realmId: requestedRealmId } = parseTurnQuery(request, realmQuerySchema);
  if (session.role === 'gm' && requestedRealmId === undefined) {
    return NextResponse.json(stripDraftActions(getCurrentTurn(gameId)));
  }

  const realmId = await requireTurnRealm(gameId, session, session.role === 'gm' ? requestedRealmId : undefined);
  const turn = getCurrentTurn(gameId, realmId);
  if (session.role === 'player' && turn.realm) redactTurnReport(turn.realm);
  return NextResponse.json(session.role === 'gm' ? stripDraftActions(turn) : turn);
});
