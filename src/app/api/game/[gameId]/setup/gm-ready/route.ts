import { handleApiError } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { writeTransaction } from '@/db';
import { requireGM, requireInitStateIn } from '@/lib/auth';
import { getGameSetupReadiness, setGMSetupState } from '@/server/services/game-init-state';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);

    return writeTransaction((tx) => {
      requireInitStateIn(tx, gameId, 'player_invites_open', 'parallel_final_setup', 'ready_to_start');
      const game = setGMSetupState(gameId, 'ready', tx);
      if (!game) {
        return NextResponse.json({ error: 'Game not found' }, { status: 404 });
      }

      return NextResponse.json({
        gameId,
        initState: game.initState,
        gmSetupState: game.gmSetupState,
        blockers: game.initState === 'ready_to_start'
          ? []
          : getGameSetupReadiness(gameId, tx)?.blockers.map((blocker) => ({
            id: blocker.slotId,
            displayName: blocker.displayName,
            setupState: blocker.setupState,
            missingRequirements: blocker.missingRequirements,
          })) ?? [],
      });
    });
  } catch (error) {
    return handleApiError(error);
  }
}
