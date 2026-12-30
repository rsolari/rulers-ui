import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { buildings, settlements, territories } from '@/db/schema';
import { requireOwnedRealmAccess } from '@/lib/auth';
import { runDirectRealmAction } from '@/lib/direct-realm-action';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import {
  BUILDING_DEFS,
  BUILDING_SIZE_DATA,
  formatBuildingPrerequisite,
  getEligibleBuildingUpgradeTargets,
} from '@/domain/constants';
import { isRuleValidationError } from '@/server/services/rules-context';
import { loadSettlementBuildingUpgradePreparer, upgradeBuilding } from '@/server/services/rules-buildings';
import type { BuildingSize, BuildingType } from '@/domain/types';

const upgradeBuildingSchema = z.strictObject({
  targetType: z.string().min(1),
});

async function getGameSettlement(gameId: string, settlementId: string) {
  return db
    .select({
      id: settlements.id,
      realmId: settlements.realmId,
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

function getBuildingUpgradeOptions(
  gameId: string,
  realmId: string,
  settlementId: string,
  building: Pick<typeof buildings.$inferSelect, 'id' | 'type' | 'size'>,
) {
  const currentSize = building.size as BuildingSize;
  const targets = getEligibleBuildingUpgradeTargets(building.type as BuildingType, currentSize);
  if (targets.length === 0) return [];

  const currentSizeData = BUILDING_SIZE_DATA[currentSize];
  const prepare = loadSettlementBuildingUpgradePreparer(gameId, realmId, settlementId, building.id, db);
  return targets.map((targetType) => {
    const def = BUILDING_DEFS[targetType];
    const sizeData = BUILDING_SIZE_DATA[def.size];

    try {
      const prepared = prepare(targetType);

      return {
        targetType,
        category: def.category,
        targetSize: prepared.effectiveSize,
        canUpgrade: true,
        cost: prepared.cost.total,
        usesTradeAccess: prepared.cost.usesTradeAccess,
        constructionTurns: prepared.constructionTurns,
        prerequisites: def.prerequisites.map(formatBuildingPrerequisite),
        description: def.description,
      };
    } catch (error) {
      if (isRuleValidationError(error)) {
        return {
          targetType,
          category: def.category,
          targetSize: def.size,
          canUpgrade: false,
          cost: Math.max(0, sizeData.buildCost - currentSizeData.buildCost),
          usesTradeAccess: false,
          constructionTurns: Math.max(1, sizeData.buildTime - currentSizeData.buildTime),
          prerequisites: def.prerequisites.map(formatBuildingPrerequisite),
          description: def.description,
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
  { params }: { params: Promise<{ gameId: string; settlementId: string; buildingId: string }> },
) {
  try {
    const { gameId, settlementId, buildingId } = await params;
    const settlement = await getGameSettlement(gameId, settlementId);

    if (!settlement) {
      return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
    }

    if (settlement.kind && settlement.kind !== 'settlement') {
      return NextResponse.json({ error: 'Forts, castles, and watchtowers do not have building upgrades here' }, { status: 409 });
    }

    const building = await db.select({
      id: buildings.id,
      type: buildings.type,
      size: buildings.size,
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

    if (!settlement.realmId) {
      return NextResponse.json({ error: 'Settlement is not attached to a realm' }, { status: 409 });
    }
    const { realmId } = await requireOwnedRealmAccess(gameId, settlement.realmId);

    return NextResponse.json({
      buildingId,
      currentType: building.type,
      currentSize: building.size,
      options: getBuildingUpgradeOptions(gameId, realmId, settlementId, building),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string; settlementId: string; buildingId: string }> },
) {
  try {
    const { gameId, settlementId, buildingId } = await params;
    const settlement = await getGameSettlement(gameId, settlementId);

    if (!settlement) {
      return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
    }

    if (settlement.kind && settlement.kind !== 'settlement') {
      return NextResponse.json({ error: 'Forts, castles, and watchtowers do not have building upgrades here' }, { status: 409 });
    }

    const building = await db.select({ id: buildings.id })
      .from(buildings)
      .where(and(
        eq(buildings.id, buildingId),
        eq(buildings.settlementId, settlementId),
      ))
      .get();

    if (!building) {
      return NextResponse.json({ error: 'Building not found' }, { status: 404 });
    }

    if (!settlement.realmId) {
      return NextResponse.json({ error: 'Settlement is not attached to a realm' }, { status: 409 });
    }
    const { targetType } = await parseJsonBody(request, upgradeBuildingSchema);
    const { session } = await requireOwnedRealmAccess(gameId, settlement.realmId);
    const upgraded = runDirectRealmAction(gameId, session, 'upgrade', (tx) => (
      upgradeBuilding(gameId, { buildingId, targetType }, { database: tx, chargeTreasury: true })
    ));

    return NextResponse.json({
      id: upgraded.row.id,
      previousType: upgraded.previousType,
      previousSize: upgraded.previousSize,
      type: upgraded.row.type,
      size: upgraded.effectiveSize,
      constructionTurns: upgraded.constructionTurns,
      cost: upgraded.cost,
      notes: upgraded.notes,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
