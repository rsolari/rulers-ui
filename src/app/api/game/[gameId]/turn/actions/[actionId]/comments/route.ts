import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createRouteHandler, parseJsonBody } from '@/lib/route-handler';
import { createComment, listComments } from '@/server/services/turn-action-service';
import { requireTurnRealm, requireTurnSession, turnActor } from '../../../request';

const commentSchema = z.strictObject({ body: z.string().trim().min(1, 'Comments may not be empty.') });

export const GET = createRouteHandler<{ gameId: string; actionId: string }>(async (_request, { params: { gameId, actionId } }) => {
  const session = await requireTurnSession(gameId);
  const realmId = session.role === 'gm' ? undefined : await requireTurnRealm(gameId, session);
  return NextResponse.json({ comments: listComments(gameId, actionId, realmId) });
});

export const POST = createRouteHandler<{ gameId: string; actionId: string }>(async (request, { params: { gameId, actionId } }) => {
  const session = await requireTurnSession(gameId);
  const { body } = await parseJsonBody(request, commentSchema);
  const realmId = session.role === 'gm' ? undefined : await requireTurnRealm(gameId, session);
  return NextResponse.json({ comment: createComment(gameId, actionId, turnActor(session), body, realmId) });
});
