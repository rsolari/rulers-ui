import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { armies, realms } from '@/db/schema';
import { requireGameParticipant, requireOwnedRealmAccess } from '@/lib/auth';
import { assignArmyGeneral } from '@/server/services/governance';

import { officeAssignmentSchema } from '../../../governance/schemas';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; armyId: string }> },
) {
  try {
    const { gameId, armyId } = await params;
    const { game } = await requireGameParticipant(gameId);
    const body = await parseJsonBody(request, officeAssignmentSchema);
    const army = await db.select({ realmId: armies.realmId }).from(armies)
      .innerJoin(realms, eq(realms.id, armies.realmId))
      .where(and(eq(armies.id, armyId), eq(realms.gameId, gameId)))
      .get();

    if (!army) {
      return NextResponse.json({ error: 'Army not found' }, { status: 404 });
    }

    await requireOwnedRealmAccess(gameId, army.realmId);

    const generalId = db.transaction((tx) => assignArmyGeneral(tx, {
      gameId,
      armyId,
      nobleId: body.nobleId ?? null,
      year: body.year ?? game.currentYear,
      season: body.season ?? game.currentSeason,
      notes: body.notes ?? null,
    }));

    return NextResponse.json({ armyId, generalId });
  } catch (error) {
    return handleApiError(error);
  }
}
