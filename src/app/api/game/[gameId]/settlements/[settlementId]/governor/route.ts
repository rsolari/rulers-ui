import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { settlements, realms, territories } from '@/db/schema';
import { and, eq } from 'drizzle-orm';
import { requireGameParticipant, requireGM, requireOwnedRealmAccess } from '@/lib/auth';
import { assignSettlementGovernor } from '@/server/services/governance';

import { officeAssignmentSchema, optionalIdSchema } from '../../../governance/schemas';

const governorAssignmentSchema = officeAssignmentSchema.extend({ grievanceNobleId: optionalIdSchema });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; settlementId: string }> },
) {
  try {
    const { gameId, settlementId } = await params;
    const { game } = await requireGameParticipant(gameId);
    const body = await parseJsonBody(request, governorAssignmentSchema);
    if (body.grievanceNobleId) await requireGM(gameId);
    const settlement = await db.select({ realmId: settlements.realmId }).from(settlements)
      .innerJoin(realms, eq(realms.id, settlements.realmId))
      .innerJoin(territories, eq(territories.id, settlements.territoryId))
      .where(and(eq(settlements.id, settlementId), eq(realms.gameId, gameId), eq(territories.gameId, gameId)))
      .get();

    if (!settlement?.realmId) {
      return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
    }

    await requireOwnedRealmAccess(gameId, settlement.realmId);

    const governingNobleId = await db.transaction((tx) => assignSettlementGovernor(tx, {
      gameId,
      settlementId,
      nobleId: body.nobleId ?? null,
      year: body.year ?? game.currentYear,
      season: body.season ?? game.currentSeason,
      notes: body.notes ?? null,
      grievanceNobleId: body.grievanceNobleId ?? null,
    }));

    return NextResponse.json({
      settlementId,
      governingNobleId,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
