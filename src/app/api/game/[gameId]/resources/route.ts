import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { resourceSites, territories } from '@/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { AuthError, requireGM, requireGameParticipant } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { createResourceSite } from '@/server/services/rules-trade';
import { entityIdSchema, resourceRaritySchema, resourceTypeSchema } from '@/lib/world-input-schemas';

const createResourceSchema = z.strictObject({
  territoryId: entityIdSchema,
  settlementId: entityIdSchema.nullish(),
  resourceType: resourceTypeSchema,
  rarity: resourceRaritySchema.nullish(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const { isGm, realmId: sessionRealmId } = await requireGameParticipant(gameId);
    const url = new URL(request.url);
    const requestedRealmId = url.searchParams.get('realmId');

    if (!isGm && requestedRealmId && requestedRealmId !== sessionRealmId) {
      throw new AuthError('Realm ownership required', 403);
    }

    const effectiveRealmId = isGm ? requestedRealmId : sessionRealmId;
    if (!isGm && !effectiveRealmId) {
      return NextResponse.json([]);
    }

    const condition = effectiveRealmId
      ? and(eq(territories.gameId, gameId), eq(territories.realmId, effectiveRealmId))
      : eq(territories.gameId, gameId);

    const terrs = await db.select().from(territories).where(condition);
    const terrIds = terrs.map(t => t.id);

    if (terrIds.length === 0) return NextResponse.json([]);

    const list = await db.select().from(resourceSites).where(inArray(resourceSites.territoryId, terrIds));
    return NextResponse.json(list);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, createResourceSchema);
    const created = await createResourceSite(gameId, body);

    return NextResponse.json(created.row, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
