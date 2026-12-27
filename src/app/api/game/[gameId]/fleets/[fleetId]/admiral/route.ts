import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { fleets, realms } from '@/db/schema';
import { requireGameParticipant, requireOwnedRealmAccess } from '@/lib/auth';
import { assignFleetAdmiral } from '@/server/services/governance';

import { officeAssignmentSchema } from '../../../governance/schemas';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; fleetId: string }> },
) {
  try {
    const { gameId, fleetId } = await params;
    const { game } = await requireGameParticipant(gameId);
    const body = await parseJsonBody(request, officeAssignmentSchema);
    const fleet = await db.select({ realmId: fleets.realmId }).from(fleets)
      .innerJoin(realms, eq(realms.id, fleets.realmId))
      .where(and(eq(fleets.id, fleetId), eq(realms.gameId, gameId)))
      .get();

    if (!fleet) {
      return NextResponse.json({ error: 'Fleet not found' }, { status: 404 });
    }

    await requireOwnedRealmAccess(gameId, fleet.realmId);

    const admiralId = db.transaction((tx) => assignFleetAdmiral(tx, {
      gameId,
      fleetId,
      nobleId: body.nobleId ?? null,
      year: body.year ?? game.currentYear,
      season: body.season ?? game.currentSeason,
      notes: body.notes ?? null,
    }));

    return NextResponse.json({ fleetId, admiralId });
  } catch (error) {
    return handleApiError(error);
  }
}
