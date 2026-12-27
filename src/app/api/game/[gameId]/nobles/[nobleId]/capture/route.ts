import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { requireGM } from '@/lib/auth';
import { captureNoble } from '@/server/services/governance';

import { datedNotesSchema, idSchema } from '../../../governance/schemas';

const captureSchema = datedNotesSchema.extend({ captorRealmId: idSchema });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; nobleId: string }> },
) {
  try {
    const { gameId, nobleId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, captureSchema);

    const result = db.transaction((tx) => captureNoble(tx, {
      gameId,
      nobleId,
      captorRealmId: body.captorRealmId,
      year: body.year,
      season: body.season,
      notes: body.notes ?? null,
    }));

    return NextResponse.json({
      nobleId,
      isPrisoner: true,
      captorRealmId: body.captorRealmId,
      governanceState: result.governanceState,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
