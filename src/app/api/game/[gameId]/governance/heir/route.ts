import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { requireGame, requireOwnedRealmAccess } from '@/lib/auth';
import { designateHeir } from '@/server/services/governance';

import { idSchema, officeAssignmentSchema } from '../schemas';

const heirSchema = officeAssignmentSchema.extend({ realmId: idSchema });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const body = await parseJsonBody(request, heirSchema);
    await requireOwnedRealmAccess(gameId, body.realmId);

    const game = await requireGame(gameId);
    const result = db.transaction((tx) => designateHeir(tx, {
      gameId,
      realmId: body.realmId,
      nobleId: body.nobleId ?? null,
      year: body.year ?? game.currentYear,
      season: body.season ?? game.currentSeason,
      notes: body.notes ?? null,
    }));

    return NextResponse.json({
      realmId: body.realmId,
      heirNobleId: result?.id ?? null,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
