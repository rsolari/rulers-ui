import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { requireGM } from '@/lib/auth';
import { releaseNoble } from '@/server/services/governance';

import { datedNotesSchema } from '../../../governance/schemas';

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; nobleId: string }> },
) {
  try {
    const { gameId, nobleId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, datedNotesSchema);

    db.transaction((tx) => releaseNoble(tx, {
      gameId,
      nobleId,
      year: body.year,
      season: body.season,
      notes: body.notes ?? null,
    }));

    return NextResponse.json({ nobleId, isPrisoner: false });
  } catch (error) {
    return handleApiError(error);
  }
}
