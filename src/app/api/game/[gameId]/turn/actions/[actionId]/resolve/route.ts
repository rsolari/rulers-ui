import { NextResponse } from 'next/server';
import { requireGM } from '@/lib/auth';
import { createRouteHandler, parseJsonBody } from '@/lib/route-handler';
import { gmTurnActionPatchSchema } from '@/lib/turn-action-input';
import { updateAction } from '@/server/services/turn-action-service';

export const POST = createRouteHandler<{ gameId: string; actionId: string }>(async (request, { params: { gameId, actionId } }) => {
  await requireGM(gameId);
  const { realmId, ...patch } = await parseJsonBody(request, gmTurnActionPatchSchema);
  return NextResponse.json({
    action: updateAction(gameId, actionId, realmId, { role: 'gm', label: 'GM' }, { ...patch, status: 'resolved' }),
  });
});
