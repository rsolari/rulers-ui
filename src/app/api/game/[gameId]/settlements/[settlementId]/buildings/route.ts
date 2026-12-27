import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { buildings, settlements, territories } from '@/db/schema';
import { and, eq } from 'drizzle-orm';
import { AuthError, requireOwnedRealmAccess } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import {
  createBuilding,
  isRuleValidationError,
  prepareRealmBuildingCreation,
} from '@/lib/rules-action-service';
import { BUILDING_DEFS, BUILDING_SIZE_DATA } from '@/lib/game-logic/constants';
import type { BuildingSize, BuildingType } from '@/types/game';

const BUILDING_SIZE_VALUES = ['Tiny', 'Small', 'Medium', 'Large', 'Colossal'] as const;

const createSettlementBuildingSchema = z.strictObject({
  type: z.string().min(1),
  technicalKnowledgeKey: z.string().min(1).nullable().optional(),
  material: z.string().min(1).nullable().optional(),
  ownerGosId: z.string().min(1).nullable().optional(),
  allottedGosId: z.string().min(1).nullable().optional(),
  wallSize: z.enum(BUILDING_SIZE_VALUES).nullable().optional(),
  gmOverride: z.boolean().optional(),
  instant: z.boolean().optional(),
});

const deleteSettlementBuildingSchema = z.strictObject({
  buildingId: z.string().min(1, 'buildingId required'),
});

async function getGameSettlement(gameId: string, settlementId: string) {
  return db
    .select({
      id: settlements.id,
      realmId: settlements.realmId,
      territoryId: settlements.territoryId,
      kind: settlements.kind,
    })
    .from(settlements)
    .innerJoin(territories, eq(settlements.territoryId, territories.id))
    .where(and(
      eq(settlements.id, settlementId),
      eq(territories.gameId, gameId),
    ))
    .get();
}

const BUILDING_TYPES = Object.keys(BUILDING_DEFS) as BuildingType[];
const FORTIFICATION_TYPES = new Set<BuildingType>(['Gatehouse', 'Walls', 'Watchtower']);

function getBuildingConstructionOptions(
  gameId: string,
  realmId: string,
  settlementId: string,
) {
  return BUILDING_TYPES.map((type) => {
    const def = BUILDING_DEFS[type];
    const sizeData = BUILDING_SIZE_DATA[def.size];

    try {
      const prepared = prepareRealmBuildingCreation(gameId, realmId, {
        type,
        settlementId,
        material: FORTIFICATION_TYPES.has(type) ? 'Timber' : undefined,
      });

      return {
        type,
        category: def.category,
        size: prepared.effectiveSize,
        canBuild: true,
        cost: prepared.cost.total,
        usesTradeAccess: prepared.cost.usesTradeAccess,
        constructionTurns: prepared.constructionTurns,
        prerequisites: def.prerequisites,
        description: def.description,
        takesBuildingSlot: def.takesBuildingSlot !== false,
      };
    } catch (error) {
      if (isRuleValidationError(error)) {
        return {
          type,
          category: def.category,
          size: def.size,
          canBuild: false,
          cost: sizeData.buildCost,
          usesTradeAccess: false,
          constructionTurns: sizeData.buildTime,
          prerequisites: def.prerequisites,
          description: def.description,
          takesBuildingSlot: def.takesBuildingSlot !== false,
          reason: error.code,
          reasonMessage: error.message,
        };
      }

      throw error;
    }
  });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ gameId: string; settlementId: string }> },
) {
  try {
    const { gameId, settlementId } = await params;

    const settlement = await getGameSettlement(gameId, settlementId);

    if (!settlement) {
      return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
    }

    if (settlement.kind && settlement.kind !== 'settlement') {
      return NextResponse.json([]);
    }

    if (!settlement.realmId) {
      return NextResponse.json({ error: 'Settlement is not attached to a realm' }, { status: 409 });
    }
    const { realmId } = await requireOwnedRealmAccess(gameId, settlement.realmId);

    const options = getBuildingConstructionOptions(gameId, realmId, settlementId);
    return NextResponse.json(options);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; settlementId: string }> },
) {
  try {
    const { gameId, settlementId } = await params;

    const settlement = await getGameSettlement(gameId, settlementId);

    if (!settlement) {
      return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
    }

    if (settlement.kind && settlement.kind !== 'settlement') {
      return NextResponse.json({ error: 'Forts, castles, and watchtowers do not have building slots' }, { status: 409 });
    }

    if (!settlement.realmId) {
      return NextResponse.json({ error: 'Settlement is not attached to a realm' }, { status: 409 });
    }
    const { session } = await requireOwnedRealmAccess(gameId, settlement.realmId);
    const isGm = session.role === 'gm' && session.gameId === gameId;

    const body = await parseJsonBody(request, createSettlementBuildingSchema);

    if (!isGm && (body.gmOverride !== undefined || body.instant !== undefined)) {
      throw new AuthError('Only the GM may set gmOverride or instant', 403);
    }

    const input: {
      settlementId: string;
      type: string;
      technicalKnowledgeKey?: string | null;
      material?: string | null;
      ownerGosId?: string | null;
      allottedGosId?: string | null;
      wallSize?: BuildingSize | null;
      gmOverride?: boolean;
      instant?: boolean;
    } = {
      settlementId,
      type: body.type,
    };

    if (body.technicalKnowledgeKey !== undefined) input.technicalKnowledgeKey = body.technicalKnowledgeKey;
    if (body.material !== undefined) input.material = body.material;
    if (body.ownerGosId !== undefined) input.ownerGosId = body.ownerGosId;
    if (body.allottedGosId !== undefined) input.allottedGosId = body.allottedGosId;
    if (body.wallSize !== undefined) input.wallSize = body.wallSize;
    if (isGm && body.gmOverride !== undefined) input.gmOverride = body.gmOverride;
    if (isGm && body.instant !== undefined) input.instant = body.instant;

    const created = await createBuilding(gameId, input, {
      chargeTreasury: true,
    });

    return NextResponse.json({
      id: created.row.id,
      type: created.row.type,
      size: created.effectiveSize,
      constructionTurns: created.constructionTurns,
      cost: created.cost,
      notes: created.notes,
    }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ gameId: string; settlementId: string }> },
) {
  try {
    const { gameId, settlementId } = await params;
    const { buildingId } = await parseJsonBody(request, deleteSettlementBuildingSchema);

    const settlement = await getGameSettlement(gameId, settlementId);

    if (!settlement) {
      return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
    }

    if (!settlement.realmId) {
      return NextResponse.json({ error: 'Settlement is not attached to a realm' }, { status: 409 });
    }
    await requireOwnedRealmAccess(gameId, settlement.realmId);

    const building = await db.select({
      id: buildings.id,
      constructionTurnsRemaining: buildings.constructionTurnsRemaining,
    })
      .from(buildings)
      .where(and(
        eq(buildings.id, buildingId),
        eq(buildings.settlementId, settlementId),
      ))
      .get();

    if (!building) {
      return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    }

    if (building.constructionTurnsRemaining <= 0) {
      return NextResponse.json({ error: 'Only active construction orders can be cancelled' }, { status: 409 });
    }

    await db.delete(buildings)
      .where(and(
        eq(buildings.id, buildingId),
        eq(buildings.settlementId, settlementId),
      ))
      .run();

    return NextResponse.json({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
