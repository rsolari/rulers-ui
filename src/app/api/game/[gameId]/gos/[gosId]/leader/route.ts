import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { guildsOrdersSocieties, realms } from '@/db/schema';
import { requireGameParticipant, requireOwnedRealmAccess } from '@/lib/auth';
import { assignGosLeader } from '@/server/services/governance';

import { officeAssignmentSchema } from '../../../governance/schemas';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; gosId: string }> },
) {
  try {
    const { gameId, gosId } = await params;
    const { game } = await requireGameParticipant(gameId);
    const body = await parseJsonBody(request, officeAssignmentSchema);
    const gos = await db.select({ ownerRealmId: guildsOrdersSocieties.ownerRealmId }).from(guildsOrdersSocieties)
      .innerJoin(realms, eq(realms.id, guildsOrdersSocieties.ownerRealmId))
      .where(and(eq(guildsOrdersSocieties.id, gosId), eq(realms.gameId, gameId)))
      .get();

    if (!gos) {
      return NextResponse.json({ error: 'Guild, order, or society not found' }, { status: 404 });
    }

    await requireOwnedRealmAccess(gameId, gos.ownerRealmId);

    const leaderId = db.transaction((tx) => assignGosLeader(tx, {
      gameId,
      gosId,
      nobleId: body.nobleId ?? null,
      year: body.year ?? game.currentYear,
      season: body.season ?? game.currentSeason,
      notes: body.notes ?? null,
    }));

    return NextResponse.json({ gosId, leaderId });
  } catch (error) {
    return handleApiError(error);
  }
}
