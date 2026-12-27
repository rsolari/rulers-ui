import { handleApiError } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import {
  armies,
  buildings,
  fleets,
  guildsOrdersSocieties,
  industries,
  realms,
  resourceSites,
  settlements,
  ships,
  territories,
  troops,
} from '@/db/schema';
import { and, eq, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { AuthError, requireGameParticipant } from '@/lib/auth';
import { loadGuildIncomeDetailForGos } from '@/server/services/gos-income';

const buildingSettlementTerritory = alias(territories, 'building_settlement_territory');

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ gameId: string; gosId: string }> },
) {
  try {
    const { gameId, gosId } = await params;

    const { isGm, realmId } = await requireGameParticipant(gameId);
    const gos = await db.select({ ownerRealmId: guildsOrdersSocieties.ownerRealmId }).from(guildsOrdersSocieties)
      .innerJoin(realms, eq(realms.id, guildsOrdersSocieties.ownerRealmId))
      .where(and(eq(guildsOrdersSocieties.id, gosId), eq(realms.gameId, gameId)))
      .get();

    if (!gos) {
      return NextResponse.json({ error: 'GOS not found' }, { status: 404 });
    }

    if (!isGm && realmId !== gos.ownerRealmId) {
      throw new AuthError('Realm ownership required', 403);
    }

    const buildingInGame = and(
      or(eq(territories.gameId, gameId), eq(buildingSettlementTerritory.gameId, gameId)),
      or(isNull(buildings.territoryId), eq(territories.gameId, gameId)),
      or(isNull(buildings.settlementId), eq(buildingSettlementTerritory.gameId, gameId)),
    );

    const [
      ownedBuildings,
      allottedBuildings,
      ownedResourceSites,
      gosTroops,
      gosArmies,
      gosShips,
      gosFleets,
    ] = await Promise.all([
      db.select({
        id: buildings.id,
        type: buildings.type,
        category: buildings.category,
        size: buildings.size,
        material: buildings.material,
        isOperational: buildings.isOperational,
        maintenanceState: buildings.maintenanceState,
        constructionTurnsRemaining: buildings.constructionTurnsRemaining,
        settlementId: buildings.settlementId,
        territoryId: buildings.territoryId,
        settlementName: settlements.name,
        territoryName: territories.name,
      })
        .from(buildings)
        .leftJoin(settlements, eq(buildings.settlementId, settlements.id))
        .leftJoin(territories, eq(buildings.territoryId, territories.id))
        .leftJoin(buildingSettlementTerritory, eq(buildingSettlementTerritory.id, settlements.territoryId))
        .where(and(eq(buildings.ownerGosId, gosId), buildingInGame)),
      db.select({
        id: buildings.id,
        type: buildings.type,
        category: buildings.category,
        size: buildings.size,
        settlementName: settlements.name,
      })
        .from(buildings)
        .leftJoin(settlements, eq(buildings.settlementId, settlements.id))
        .leftJoin(territories, eq(buildings.territoryId, territories.id))
        .leftJoin(buildingSettlementTerritory, eq(buildingSettlementTerritory.id, settlements.territoryId))
        .where(and(eq(buildings.allottedGosId, gosId), buildingInGame)),
      db.select({
        id: resourceSites.id,
        resourceType: resourceSites.resourceType,
        rarity: resourceSites.rarity,
        territoryId: resourceSites.territoryId,
        territoryName: territories.name,
        settlementId: settlements.id,
        settlementName: settlements.name,
        industryId: industries.id,
        industryProduct: industries.outputProduct,
        industryQuality: industries.quality,
        industryWealthGenerated: industries.wealthGenerated,
        industryIsOperational: industries.isOperational,
      })
        .from(resourceSites)
        .innerJoin(territories, eq(resourceSites.territoryId, territories.id))
        .leftJoin(settlements, and(eq(resourceSites.settlementId, settlements.id), eq(settlements.territoryId, territories.id)))
        .leftJoin(industries, eq(industries.resourceSiteId, resourceSites.id))
        .where(and(eq(resourceSites.ownerGosId, gosId), eq(territories.gameId, gameId))),
      db.select({
        id: troops.id,
        type: troops.type,
        class: troops.class,
        armourType: troops.armourType,
        condition: troops.condition,
        armyId: armies.id,
        recruitmentTurnsRemaining: troops.recruitmentTurnsRemaining,
      })
        .from(troops)
        .innerJoin(realms, eq(realms.id, troops.realmId))
        .leftJoin(armies, and(eq(armies.id, troops.armyId), eq(armies.realmId, troops.realmId)))
        .where(and(eq(troops.gosId, gosId), eq(realms.gameId, gameId))),
      db.select({
        id: armies.id,
        name: armies.name,
        realmId: armies.realmId,
      })
        .from(armies)
        .innerJoin(realms, eq(realms.id, armies.realmId))
        .where(and(eq(armies.gosId, gosId), eq(realms.gameId, gameId))),
      db.select({
        id: ships.id,
        type: ships.type,
        class: ships.class,
        quality: ships.quality,
        condition: ships.condition,
        fleetId: fleets.id,
        constructionTurnsRemaining: ships.constructionTurnsRemaining,
      })
        .from(ships)
        .innerJoin(realms, eq(realms.id, ships.realmId))
        .leftJoin(fleets, and(eq(fleets.id, ships.fleetId), eq(fleets.realmId, ships.realmId)))
        .where(and(eq(ships.gosId, gosId), eq(realms.gameId, gameId))),
      db.select({
        id: fleets.id,
        name: fleets.name,
        realmId: fleets.realmId,
      })
        .from(fleets)
        .innerJoin(realms, eq(realms.id, fleets.realmId))
        .where(and(eq(fleets.gosId, gosId), eq(realms.gameId, gameId))),
    ]);

    // Also fetch industries owned directly by the GOS
    const ownedIndustries = await db.select({
      id: industries.id,
      outputProduct: industries.outputProduct,
      quality: industries.quality,
      wealthGenerated: industries.wealthGenerated,
      isOperational: industries.isOperational,
      resourceSiteId: industries.resourceSiteId,
    })
      .from(industries)
      .innerJoin(resourceSites, eq(resourceSites.id, industries.resourceSiteId))
      .innerJoin(territories, eq(territories.id, resourceSites.territoryId))
      .where(and(eq(industries.ownerGosId, gosId), eq(territories.gameId, gameId)));

    const income = loadGuildIncomeDetailForGos(db, gameId, gosId);

    return NextResponse.json({
      ownedBuildings,
      allottedBuildings,
      resourceSites: ownedResourceSites,
      ownedIndustries,
      troops: gosTroops,
      armies: gosArmies,
      ships: gosShips,
      fleets: gosFleets,
      income,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
