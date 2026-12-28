import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { requireGM } from '@/lib/auth';
import { recordNobleDeath } from '@/server/services/governance';

import { datedNotesSchema } from '../../../governance/schemas';

const deathSchema = datedNotesSchema.extend({ cause: z.string() });

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; nobleId: string }> },
) {
  try {
    const { gameId, nobleId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, deathSchema);

    const result = db.transaction((tx) => recordNobleDeath(tx, {
      gameId,
      nobleId,
      year: body.year,
      season: body.season,
      cause: body.cause,
      notes: body.notes ?? null,
    }));

    return NextResponse.json({
      nobleId,
      isAlive: false,
      realmId: result.noble.realmId,
      governanceState: result.governanceState,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
