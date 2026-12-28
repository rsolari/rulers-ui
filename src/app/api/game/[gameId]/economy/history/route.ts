import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getEconomyHistory } from '@/server/services/economy-service';
import { createRouteHandler } from '@/lib/route-handler';
import { turnSeasonSchema } from '@/lib/turn-action-input';
import { parseTurnQuery, realmQuerySchema, requireTurnRealm, requireTurnSession } from '../../turn/request';

const historyQuerySchema = realmQuerySchema.extend({
  year: z.string().regex(/^-?\d+$/, 'Invalid year parameter').transform(Number).pipe(z.int()).optional(),
  season: turnSeasonSchema.optional(),
});

export const GET = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  const session = await requireTurnSession(gameId);
  const { realmId: requestedRealmId, year, season } = parseTurnQuery(request, historyQuerySchema);
  const realmId = await requireTurnRealm(gameId, session, session.role === 'gm' ? requestedRealmId : undefined);
  return NextResponse.json(getEconomyHistory(gameId, realmId, { year, season }));
});
