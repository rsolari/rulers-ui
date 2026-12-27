import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { writeTransaction } from '@/db';
import { games } from '@/db/schema';
import { requireGM } from '@/lib/auth';
import { getGameSetupReadiness, recomputeGameInitState } from '@/server/services/game-init-state';
import { seedGosStartingTreasuries } from '@/server/services/gos-income';
import { createRouteHandler } from '@/lib/route-handler';

export const POST = createRouteHandler<{ gameId: string }>(async (_request, { params: { gameId } }) => {
  await requireGM(gameId);

  return writeTransaction((tx) => {
    const game = recomputeGameInitState(gameId, tx);
    if (!game) {
      return NextResponse.json({ error: 'Game not found' }, { status: 404 });
    }

    if (game.initState === 'active' || game.initState === 'completed') {
      return NextResponse.json({ error: 'Game has already started' }, { status: 409 });
    }

    if (game.initState !== 'ready_to_start') {
      const readiness = getGameSetupReadiness(gameId, tx);
      return NextResponse.json({
        error: 'Game setup is incomplete',
        gmSetupState: game.gmSetupState,
        blockers: readiness?.blockers.map((blocker) => ({
          id: blocker.slotId,
          displayName: blocker.displayName,
          setupState: blocker.setupState,
          missingRequirements: blocker.missingRequirements,
        })) ?? [],
      }, { status: 409 });
    }

    tx.update(games)
      .set({ initState: 'active' })
      .where(eq(games.id, gameId))
      .run();
    seedGosStartingTreasuries(tx, gameId);

    return NextResponse.json({ gameId, initState: 'active' });
  });
});
