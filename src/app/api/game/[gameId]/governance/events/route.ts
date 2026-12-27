import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { requireGM } from '@/lib/auth';
import { createGovernanceEvent, requireRealmNoble } from '@/server/services/nobles';
import { idSchema, officeReferencesSchema, optionalIdSchema, turnSchema } from '../schemas';
import { validateOfficeReferences } from '../references';

const eventSchema = turnSchema.merge(officeReferencesSchema).extend({
  realmId: idSchema,
  eventType: z.enum([
    'ruler_appointed', 'heir_designated', 'office_assigned', 'office_removed',
    'title_granted', 'title_revoked', 'noble_captured', 'noble_released', 'noble_died',
    'succession_triggered', 'succession_resolved', 'succession_disputed', 'acting_ruler_set',
    'realm_fell', 'noble_grievance',
  ]),
  description: z.string(),
  nobleId: optionalIdSchema,
  relatedNobleId: optionalIdSchema,
  payload: z.record(z.string(), z.unknown()).nullish(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, eventSchema);

    const event = db.transaction((tx) => {
      validateOfficeReferences(tx, { ...body, gameId });
      if (body.nobleId) requireRealmNoble(tx, body.realmId, body.nobleId);
      if (body.relatedNobleId) requireRealmNoble(tx, body.realmId, body.relatedNobleId);
      return createGovernanceEvent(tx, {
        gameId,
        realmId: body.realmId,
        year: body.year,
        season: body.season,
        eventType: body.eventType,
        nobleId: body.nobleId ?? null,
        relatedNobleId: body.relatedNobleId ?? null,
        settlementId: body.settlementId ?? null,
        armyId: body.armyId ?? null,
        fleetId: body.fleetId ?? null,
        gosId: body.gosId ?? null,
        payload: body.payload ?? {},
        description: body.description,
      });
    });

    return NextResponse.json({ event });
  } catch (error) {
    return handleApiError(error);
  }
}
