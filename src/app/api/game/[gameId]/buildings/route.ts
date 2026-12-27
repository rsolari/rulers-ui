import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { buildings, gosRealmMemberships, settlements, territories } from '@/db/schema';
import { and, eq, inArray, or } from 'drizzle-orm';
import { requireGM, requireOwnedRealmAccess, resolveSessionFromCookies } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { createBuilding } from '@/lib/rules-action-service';

const BUILDING_SIZE_VALUES = ['Tiny', 'Small', 'Medium', 'Large', 'Colossal'] as const;
const BUILDING_CATEGORY_VALUES = ['Civic', 'Industrial', 'Military', 'Fortification'] as const;
const BUILDING_MATERIAL_VALUES = ['Timber', 'Stone'] as const;
const BUILDING_MAINTENANCE_VALUES = ['active', 'suspended-unpaid'] as const;

const PLAYER_EDITABLE_FIELDS = new Set(['buildingId', 'ownerGosId', 'allottedGosId']);

const createBuildingSchema = z.object({
  settlementId: z.string().min(1).nullable().optional(),
  territoryId: z.string().min(1).nullable().optional(),
  hexId: z.string().min(1).nullable().optional(),
  type: z.string().min(1),
  technicalKnowledgeKey: z.string().min(1).nullable().optional(),
  material: z.string().min(1).nullable().optional(),
  instant: z.boolean().optional(),
  ownerGosId: z.string().min(1).nullable().optional(),
  allottedGosId: z.string().min(1).nullable().optional(),
  wallSize: z.enum(BUILDING_SIZE_VALUES).nullable().optional(),
  gmOverride: z.boolean().optional(),
  chargeGosId: z.string().trim().nullable().optional(),
});

const patchBuildingSchema = z.strictObject({
  buildingId: z.string().min(1, 'buildingId required'),
  type: z.string().min(1).optional(),
  category: z.enum(BUILDING_CATEGORY_VALUES).optional(),
  size: z.enum(BUILDING_SIZE_VALUES).optional(),
  material: z.enum(BUILDING_MATERIAL_VALUES).nullable().optional(),
  isOperational: z.boolean().optional(),
  maintenanceState: z.enum(BUILDING_MAINTENANCE_VALUES).optional(),
  constructionTurnsRemaining: z.number().int().min(0).optional(),
  ownerGosId: z.string().nullable().optional(),
  allottedGosId: z.string().nullable().optional(),
  settlementId: z.string().min(1).nullable().optional(),
  territoryId: z.string().min(1).nullable().optional(),
});

const deleteBuildingSchema = z.object({
  buildingId: z.string().min(1, 'buildingId required'),
});

async function getSettlementRealmForGame(gameId: string, settlementId: string) {
  return db.select({ realmId: settlements.realmId })
    .from(settlements)
    .innerJoin(territories, eq(settlements.territoryId, territories.id))
    .where(and(
      eq(settlements.id, settlementId),
      eq(territories.gameId, gameId),
    ))
    .get();
}

async function getTerritoryRealmForGame(gameId: string, territoryId: string) {
  return db.select({ realmId: territories.realmId })
    .from(territories)
    .where(and(
      eq(territories.id, territoryId),
      eq(territories.gameId, gameId),
    ))
    .get();
}

async function getBuildingAccess(gameId: string, buildingId: string) {
  const building = await db.select().from(buildings).where(eq(buildings.id, buildingId)).get();
  const scope = building?.settlementId
    ? await getSettlementRealmForGame(gameId, building.settlementId)
    : building?.territoryId
      ? await getTerritoryRealmForGame(gameId, building.territoryId)
      : undefined;
  return scope ? { building, realmId: scope.realmId } : { building: null, realmId: null };
}

async function assertGosBelongsToRealm(gosId: unknown, realmId: string, field: string) {
  if (gosId === undefined || gosId === null || gosId === '') return null;
  if (typeof gosId !== 'string') {
    return NextResponse.json({ error: `${field} must be a string or null` }, { status: 400 });
  }

  const membership = await db.select({ gosId: gosRealmMemberships.gosId })
    .from(gosRealmMemberships)
    .where(and(
      eq(gosRealmMemberships.gosId, gosId),
      eq(gosRealmMemberships.realmId, realmId),
    ))
    .get();

  if (!membership) {
    return NextResponse.json({ error: `${field} must belong to this realm` }, { status: 403 });
  }

  return null;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const url = new URL(request.url);
    const settlementId = url.searchParams.get('settlementId');
    const territoryId = url.searchParams.get('territoryId');

    if (settlementId) {
      if (!(await getSettlementRealmForGame(gameId, settlementId))) {
        return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
      }

      const list = await db.select().from(buildings).where(eq(buildings.settlementId, settlementId));
      return NextResponse.json(list);
    }

    if (territoryId) {
      if (!(await getTerritoryRealmForGame(gameId, territoryId))) {
        return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
      }

      const list = await db.select().from(buildings).where(eq(buildings.territoryId, territoryId));
      return NextResponse.json(list);
    }

    const territoryList = await db.select().from(territories).where(eq(territories.gameId, gameId));
    const territoryIds = territoryList.map((t) => t.id);
    if (territoryIds.length === 0) {
      return NextResponse.json([]);
    }

    const settList = await db.select().from(settlements).where(inArray(settlements.territoryId, territoryIds));
    const settIds = settList.map((s) => s.id);
    const list = settIds.length > 0
      ? await db.select().from(buildings).where(or(
        inArray(buildings.settlementId, settIds),
        inArray(buildings.territoryId, territoryIds),
      ))
      : await db.select().from(buildings).where(inArray(buildings.territoryId, territoryIds));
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
    const { chargeGosId, ...input } = await parseJsonBody(request, createBuildingSchema);
    const created = await createBuilding(gameId, input, { chargeGosId: chargeGosId || null });

    return NextResponse.json({
      id: created.row.id,
      type: created.row.type,
      size: created.effectiveSize,
      locationType: created.row.locationType,
      settlementId: created.row.settlementId,
      territoryId: created.row.territoryId,
      hexId: created.row.hexId,
      constructionTurns: created.constructionTurns,
      cost: created.cost,
      notes: created.notes,
    }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const body = await parseJsonBody(request, patchBuildingSchema);

    const session = await resolveSessionFromCookies();
    const isGm = session.gameId === gameId && session.role === 'gm';

    if (!isGm) {
      const unsupportedField = Object.keys(body).find((key) => !PLAYER_EDITABLE_FIELDS.has(key));
      if (unsupportedField) {
        return NextResponse.json({ error: 'Player building edits may only assign G.O.S. ownership or allotment' }, { status: 403 });
      }
    } else {
      await requireGM(gameId);
    }

    const { building, realmId } = await getBuildingAccess(gameId, body.buildingId);

    if (!building) {
      return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    }

    if (!isGm) {
      if (!realmId) {
        return NextResponse.json({ error: 'Building is not attached to a realm' }, { status: 409 });
      }

      await requireOwnedRealmAccess(gameId, realmId);

      const ownerError = await assertGosBelongsToRealm(body.ownerGosId, realmId, 'ownerGosId');
      if (ownerError) return ownerError;

      const allottedError = await assertGosBelongsToRealm(body.allottedGosId, realmId, 'allottedGosId');
      if (allottedError) return allottedError;
    } else {
      if (body.settlementId && !(await getSettlementRealmForGame(gameId, body.settlementId))) {
        return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
      }

      if (body.territoryId && !(await getTerritoryRealmForGame(gameId, body.territoryId))) {
        return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
      }
    }

    const updates: Record<string, unknown> = {};
    if (body.type !== undefined) updates.type = body.type;
    if (body.category !== undefined) updates.category = body.category;
    if (body.size !== undefined) updates.size = body.size;
    if (body.material !== undefined) updates.material = body.material;
    if (body.isOperational !== undefined) updates.isOperational = body.isOperational;
    if (body.maintenanceState !== undefined) updates.maintenanceState = body.maintenanceState;
    if (body.constructionTurnsRemaining !== undefined) updates.constructionTurnsRemaining = body.constructionTurnsRemaining;
    if (body.ownerGosId !== undefined) updates.ownerGosId = body.ownerGosId;
    if (body.allottedGosId !== undefined) updates.allottedGosId = body.allottedGosId;
    if (body.settlementId !== undefined) updates.settlementId = body.settlementId;
    if (body.territoryId !== undefined) updates.territoryId = body.territoryId;

    await db.update(buildings)
      .set(updates)
      .where(eq(buildings.id, body.buildingId));

    return NextResponse.json({ updated: true });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const { buildingId } = await parseJsonBody(request, deleteBuildingSchema);

    const { building } = await getBuildingAccess(gameId, buildingId);
    if (!building) {
      return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    }

    await db.delete(buildings).where(eq(buildings.id, buildingId));

    return NextResponse.json({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
