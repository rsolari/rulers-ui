import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { requireGM } from '@/lib/auth';
import { markRealmFallen } from '@/server/services/governance';

import { datedNotesSchema, optionalIdSchema } from '../../../governance/schemas';

const fallSchema = datedNotesSchema.extend({
  survivingRulerNobleId: optionalIdSchema,
  treasuryEscapePercent: z.number().nullish().transform((value) => value ?? undefined),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; realmId: string }> },
) {
  try {
    const { gameId, realmId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, fallSchema);

    db.transaction((tx) => markRealmFallen(tx, {
      gameId,
      realmId,
      year: body.year,
      season: body.season,
      survivingRulerNobleId: body.survivingRulerNobleId ?? null,
      treasuryEscapePercent: body.treasuryEscapePercent,
      notes: body.notes ?? null,
    }));

    return NextResponse.json({
      realmId,
      governanceState: 'realm_fallen',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
