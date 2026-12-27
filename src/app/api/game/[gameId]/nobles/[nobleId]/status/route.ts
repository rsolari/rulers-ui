import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { nobles, realms } from '@/db/schema';
import { requireGM } from '@/lib/auth';


const statusSchema = z.object({
  gmStatusText: z.string({ error: 'gmStatusText must be a string or null' }).nullable(),
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ gameId: string; nobleId: string }> },
) {
  try {
    const { gameId, nobleId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, statusSchema);

    const noble = await db.select({ id: nobles.id })
      .from(nobles)
      .innerJoin(realms, eq(nobles.realmId, realms.id))
      .where(and(
        eq(nobles.id, nobleId),
        eq(realms.gameId, gameId),
      ))
      .get();

    if (!noble) {
      return NextResponse.json({ error: 'Noble not found' }, { status: 404 });
    }

    await db.update(nobles)
      .set({ gmStatusText: body.gmStatusText })
      .where(eq(nobles.id, nobleId));

    return NextResponse.json({
      nobleId,
      gmStatusText: body.gmStatusText,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
