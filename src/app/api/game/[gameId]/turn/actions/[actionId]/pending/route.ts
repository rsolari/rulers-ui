import { NextResponse } from 'next/server';
import { requireGM } from '@/lib/auth';
import { createRouteHandler } from '@/lib/route-handler';
import { updateAction } from '@/server/services/turn-action-service';
import { parseOptionalTurnBody, realmQuerySchema } from '../../../request';

export const POST = createRouteHandler<{ gameId: string; actionId: string }>(async (request, { params: { gameId, actionId } }) => {
  await requireGM(gameId);
  const { realmId } = await parseOptionalTurnBody(request, realmQuerySchema);
  return NextResponse.json({
    action: updateAction(gameId, actionId, realmId, { role: 'gm', label: 'GM' }, {
      status: 'pending',
      outcome: 'pending',
    }),
  });
});
