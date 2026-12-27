import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { games } from '@/db/schema';
import { requireGM } from '@/lib/auth';
import { getGameSetupReadiness, recomputeGameInitState } from '@/lib/game-init-state';
import { seedGosStartingTreasuries } from '@/lib/gos-income';
import { createRouteHandler } from '@/lib/route-handler';

export const POST = createRouteHandler<{ gameId: string }>(async (_request, { params: { gameId } }) => {
  await requireGM(gameId);

  const game = await recomputeGameInitState(gameId);
  if (!game) {
    return NextResponse.json({ error: 'Game not found' }, { status: 404 });
  }

  if (game.initState === 'active' || game.initState === 'completed') {
    return NextResponse.json({ error: 'Game has already started' }, { status: 409 });
  }

  const readiness = await getGameSetupReadiness(gameId);
  if (!readiness) {
    return NextResponse.json({ error: 'Game not found' }, { status: 404 });
  }

  if (game.initState !== 'ready_to_start' || !readiness.canStart) {
    return NextResponse.json({
      error: 'Game setup is incomplete',
      gmSetupState: readiness.game.gmSetupState,
      blockers: readiness.blockers.map((blocker) => ({
        id: blocker.slotId,
        displayName: blocker.displayName,
        setupState: blocker.setupState,
        missingRequirements: blocker.missingRequirements,
      })),
    }, { status: 409 });
  }

  const started = db.transaction((tx) => {
    const result = tx.update(games)
      .set({ initState: 'active' })
      .where(and(eq(games.id, gameId), eq(games.initState, 'ready_to_start')))
      .run();
    if (!result.changes) return false;
    seedGosStartingTreasuries(tx, gameId);
    return true;
  });
  if (!started) return NextResponse.json({ error: 'Game setup state changed' }, { status: 409 });

  return NextResponse.json({ gameId, initState: 'active' });
});
