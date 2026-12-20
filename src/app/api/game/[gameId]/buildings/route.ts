import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { buildings, gosRealmMemberships, settlements, territories } from '@/db/schema';
import { and, eq, inArray, or } from 'drizzle-orm';
import { requireGM, requireOwnedRealmAccess, resolveSessionFromCookies } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { createBuilding } from '@/lib/rules-action-service';
import type { BuildingSize } from '@/types/game';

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
});

const patchBuildingSchema = z.object({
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

async function getBuildingInGame(gameId: string, buildingId: string) {
  const building = await db.select().from(buildings).where(eq(buildings.id, buildingId)).get();
  if (!building) return { building: null, realmId: null, inGame: false };

  if (building.settlementId) {
    const settlement = await db
      .select({
        realmId: settlements.realmId,
        gameId: territories.gameId,
      })
      .from(settlements)
      .innerJoin(territories, eq(settlements.territoryId, territories.id))
      .where(eq(settlements.id, building.settlementId))
      .get();

    if (!settlement || settlement.gameId !== gameId) {
      return { building: null, realmId: null, inGame: false };
    }

    return { building, realmId: settlement.realmId ?? null, inGame: true };
  }

  if (building.territoryId) {
    const territory = await db
      .select({
        realmId: territories.realmId,
        gameId: territories.gameId,
      })
      .from(territories)
      .where(eq(territories.id, building.territoryId))
      .get();

    if (!territory || territory.gameId !== gameId) {
      return { building: null, realmId: null, inGame: false };
    }

    return { building, realmId: territory.realmId ?? null, inGame: true };
  }

  return { building: null, realmId: null, inGame: false };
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
      const settlement = await db
        .select({ id: settlements.id })
        .from(settlements)
        .innerJoin(territories, eq(settlements.territoryId, territories.id))
        .where(and(
          eq(settlements.id, settlementId),
          eq(territories.gameId, gameId),
        ))
        .get();

      if (!settlement) {
        return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
      }

      const list = await db.select().from(buildings).where(eq(buildings.settlementId, settlementId));
      return NextResponse.json(list);
    }

    if (territoryId) {
      const territory = await db
        .select({ id: territories.id })
        .from(territories)
        .where(and(
          eq(territories.id, territoryId),
          eq(territories.gameId, gameId),
        ))
        .get();

      if (!territory) {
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
    const body = await parseJsonBody(request, createBuildingSchema);

    const input: {
      settlementId?: string | null;
      territoryId?: string | null;
      hexId?: string | null;
      type: string;
      technicalKnowledgeKey?: string | null;
      material?: string | null;
      instant?: boolean;
      ownerGosId?: string | null;
      allottedGosId?: string | null;
      wallSize?: BuildingSize | null;
      gmOverride?: boolean;
    } = {
      type: body.type,
    };

    if (body.settlementId !== undefined) input.settlementId = body.settlementId;
    if (body.territoryId !== undefined) input.territoryId = body.territoryId;
    if (body.hexId !== undefined) input.hexId = body.hexId;
    if (body.technicalKnowledgeKey !== undefined) input.technicalKnowledgeKey = body.technicalKnowledgeKey;
    if (body.material !== undefined) input.material = body.material;
    if (body.instant !== undefined) input.instant = body.instant;
    if (body.ownerGosId !== undefined) input.ownerGosId = body.ownerGosId;
    if (body.allottedGosId !== undefined) input.allottedGosId = body.allottedGosId;
    if (body.wallSize !== undefined) input.wallSize = body.wallSize;
    if (body.gmOverride !== undefined) input.gmOverride = body.gmOverride;

    const created = await createBuilding(gameId, input);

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

      const { building, realmId } = await getBuildingInGame(gameId, body.buildingId);
      if (!building) {
        return NextResponse.json({ error: 'Building not found' }, { status: 404 });
      }

      if (!realmId) {
        return NextResponse.json({ error: 'Building is not attached to a realm' }, { status: 409 });
      }

      await requireOwnedRealmAccess(gameId, realmId);

      const ownerError = await assertGosBelongsToRealm(body.ownerGosId, realmId, 'ownerGosId');
      if (ownerError) return ownerError;

      const allottedError = await assertGosBelongsToRealm(body.allottedGosId, realmId, 'allottedGosId');
      if (allottedError) return allottedError;
    } else {
      await requireGM(gameId);

      const { building } = await getBuildingInGame(gameId, body.buildingId);
      if (!building) {
        return NextResponse.json({ error: 'Building not found' }, { status: 404 });
      }

      if (body.settlementId) {
        const targetSettlement = await db
          .select({ id: settlements.id })
          .from(settlements)
          .innerJoin(territories, eq(settlements.territoryId, territories.id))
          .where(and(
            eq(settlements.id, body.settlementId),
            eq(territories.gameId, gameId),
          ))
          .get();

        if (!targetSettlement) {
          return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
        }
      }

      if (body.territoryId) {
        const targetTerritory = await db
          .select({ id: territories.id })
          .from(territories)
          .where(and(
            eq(territories.id, body.territoryId),
            eq(territories.gameId, gameId),
          ))
          .get();

        if (!targetTerritory) {
          return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
        }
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

    const { building } = await getBuildingInGame(gameId, buildingId);
    if (!building) {
      return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    }

    await db.delete(buildings).where(eq(buildings.id, buildingId));

    return NextResponse.json({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
