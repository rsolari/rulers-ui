import { handleApiError } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { writeTransaction } from '@/db';
import { requirePlayerSlot } from '@/lib/auth';
import { getGameSetupReadiness, recomputeGameInitState } from '@/server/services/game-init-state';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const slot = await requirePlayerSlot(gameId);

    const readiness = writeTransaction((tx) => {
      recomputeGameInitState(gameId, tx);
      return getGameSetupReadiness(gameId, tx);
    });
    if (!readiness) {
      return NextResponse.json({ error: 'Game not found' }, { status: 404 });
    }

    const playerStatus = readiness.playerStatuses.find(
      (status) => status.slotId === slot.id
    );

    if (!playerStatus) {
      return NextResponse.json({ error: 'Player slot not found' }, { status: 404 });
    }

    if (playerStatus.setupState !== 'ready') {
      return NextResponse.json({
        error: 'Setup is not complete',
        missingRequirements: playerStatus.missingRequirements,
        checklist: playerStatus.checklist,
      }, { status: 400 });
    }

    return NextResponse.json({
      setupState: playerStatus.setupState,
      checklist: playerStatus.checklist,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
