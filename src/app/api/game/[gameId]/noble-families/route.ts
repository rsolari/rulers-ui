import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { z } from 'zod';
import { db } from '@/db';
import { nobleFamilies, nobles, realms } from '@/db/schema';
import { requireOwnedRealmAccess } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const createNobleFamilySchema = z.object({
  realmId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1, 'name is required'),
  isRulingFamily: z.boolean().optional(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const url = new URL(request.url);
    const requestedRealmId = url.searchParams.get('realmId');

    if (!requestedRealmId) {
      return NextResponse.json({ error: 'realmId required' }, { status: 400 });
    }

    const { realmId } = await requireOwnedRealmAccess(gameId, requestedRealmId);

    const families = await db.select().from(nobleFamilies).where(eq(nobleFamilies.realmId, realmId));
    const realm = await db.select({
      rulerNobleId: realms.rulerNobleId,
    }).from(realms).where(and(eq(realms.id, realmId), eq(realms.gameId, gameId))).get();

    const ruler = realm?.rulerNobleId
      ? await db.select({
        familyId: nobles.familyId,
      }).from(nobles).where(and(eq(nobles.id, realm.rulerNobleId), eq(nobles.realmId, realmId))).get()
      : null;

    return NextResponse.json(families.map((family) => ({
      ...family,
      isRulingFamily: family.id === ruler?.familyId,
    })));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const body = await parseJsonBody(request, createNobleFamilySchema);
    const { realmId } = await requireOwnedRealmAccess(gameId, body.realmId);

    const id = uuid();
    await db.insert(nobleFamilies).values({
      id,
      realmId,
      name: body.name,
    });

    return NextResponse.json({
      id,
      realmId,
      name: body.name,
      isRulingFamily: Boolean(body.isRulingFamily),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
