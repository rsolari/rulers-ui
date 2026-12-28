import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { requireGM } from '@/lib/auth';
import { resolveSuccession } from '@/server/services/governance';

import { idSchema, optionalIdSchema, turnSchema } from '../../schemas';

const successionSchema = turnSchema.extend({
  realmId: idSchema,
  newRulerNobleId: idSchema,
  newHeirNobleId: optionalIdSchema,
  actingRulerNobleId: optionalIdSchema,
  description: z.string(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, successionSchema);

    const result = db.transaction((tx) => resolveSuccession(tx, {
      gameId,
      realmId: body.realmId,
      newRulerNobleId: body.newRulerNobleId,
      newHeirNobleId: body.newHeirNobleId ?? null,
      actingRulerNobleId: body.actingRulerNobleId ?? null,
      year: body.year,
      season: body.season,
      description: body.description,
    }));

    return NextResponse.json({
      realmId: body.realmId,
      rulerNobleId: result.rulerNobleId,
      heirNobleId: result.heirNobleId,
      actingRulerNobleId: result.actingRulerNobleId,
      governanceState: 'stable',
    });
  } catch (error) {
    return handleApiError(error);
  }
}
