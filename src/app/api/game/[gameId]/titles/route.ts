import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { requireGM } from '@/lib/auth';
import { createGovernanceEvent, grantTitle, requireRealmNoble } from '@/server/services/nobles';
import { datedNotesSchema, idSchema, officeReferencesSchema } from '../governance/schemas';
import { validateOfficeReferences } from '../governance/references';

const titleSchema = datedNotesSchema.merge(officeReferencesSchema).extend({
  realmId: idSchema,
  nobleId: idSchema,
  type: z.enum([
    'settlement_governor', 'army_general', 'fleet_admiral', 'gos_leader',
    'heir_designation', 'honorary', 'custom',
  ]),
  label: z.string(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, titleSchema);

    const title = db.transaction((tx) => {
      validateOfficeReferences(tx, { ...body, gameId });
      requireRealmNoble(tx, body.realmId, body.nobleId);
      const nextTitle = grantTitle(tx, {
        gameId,
        realmId: body.realmId,
        nobleId: body.nobleId,
        type: body.type,
        label: body.label,
        settlementId: body.settlementId ?? null,
        armyId: body.armyId ?? null,
        fleetId: body.fleetId ?? null,
        gosId: body.gosId ?? null,
        year: body.year,
        season: body.season,
        notes: body.notes ?? null,
      });

      createGovernanceEvent(tx, {
        gameId,
        realmId: body.realmId,
        year: body.year,
        season: body.season,
        eventType: 'title_granted',
        nobleId: body.nobleId,
        settlementId: body.settlementId ?? null,
        armyId: body.armyId ?? null,
        fleetId: body.fleetId ?? null,
        gosId: body.gosId ?? null,
        description: body.notes?.trim() || `${body.label} was granted.`,
      });

      return nextTitle;
    });

    return NextResponse.json({ title });
  } catch (error) {
    return handleApiError(error);
  }
}
