import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { nobleTitles, realms } from '@/db/schema';
import { requireGM } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { createGovernanceEvent, GovernanceError } from '@/server/services/nobles';
import { datedNotesSchema } from '../../../governance/schemas';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; titleId: string }> },
) {
  try {
    const { gameId, titleId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, datedNotesSchema);

    const title = db.transaction((tx) => {
      const result = tx.select({ title: nobleTitles }).from(nobleTitles)
        .innerJoin(realms, eq(realms.id, nobleTitles.realmId))
        .where(and(eq(nobleTitles.id, titleId), eq(nobleTitles.gameId, gameId), eq(realms.gameId, gameId)))
        .get();

      if (!result) {
        throw new GovernanceError('Title not found', 404);
      }
      const current = result.title;

      tx.update(nobleTitles)
        .set({
          isActive: false,
          revokedYear: body.year,
          revokedSeason: body.season,
          notes: body.notes ?? current.notes,
        })
        .where(eq(nobleTitles.id, titleId))
        .run();

      createGovernanceEvent(tx, {
        gameId,
        realmId: current.realmId,
        year: body.year,
        season: body.season,
        eventType: 'title_revoked',
        nobleId: current.nobleId,
        settlementId: current.settlementId,
        armyId: current.armyId,
        fleetId: current.fleetId,
        gosId: current.gosId,
        description: body.notes?.trim() || `${current.label} was revoked.`,
      });

      return current;
    });

    return NextResponse.json({ titleId: title.id, isActive: false });
  } catch (error) {
    return handleApiError(error);
  }
}
