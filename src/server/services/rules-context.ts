import { and, eq, inArray, or } from 'drizzle-orm';
import { type DatabaseExecutor } from '@/db';
import { buildings, gameMaps, guildsOrdersSocieties, gosRealmMemberships, mapHexes, realms, resourceSites, settlements, territories, tradeRoutes } from '@/db/schema';
import { SETTLEMENT_DATA } from '@/domain/constants';
import type { BuildingType, GOSType, ResourceType, SettlementSize, Tradition } from '@/domain/types';

export type IdGenerator = () => string;

export type AccessSource = 'local' | 'traded' | 'none';

export interface GosReference {
  id: string;
  type: GOSType;
}

export interface PlacementSettlement {
  id: string;
  territoryId: string;
  hexId?: string | null;
  realmId: string | null;
  name: string;
  kind?: string;
  size: SettlementSize;
}

export interface PlacementTerritory {
  id: string;
  gameId: string;
  realmId: string | null;
  name: string;
  foodCapBase: number;
  foodCapBonus: number;
  hasRiverAccess: boolean;
  hasSeaAccess: boolean;
}

export interface ExistingBuilding {
  id: string;
  type: string;
  takesBuildingSlot: boolean;
  constructionTurnsRemaining: number;
}

export interface BuildingPreparationContext {
  gameId: string;
  settlement: PlacementSettlement | null;
  territory: PlacementTerritory | null;
  existingBuildings: ExistingBuilding[];
  localResources: ResourceType[];
  tradedResources: ResourceType[];
  localBuildings: BuildingType[];
  tradedBuildings: BuildingType[];
  gos: GosReference[];
  traditions: Tradition[];
  localTechnicalKnowledge: string[];
  tradedTechnicalKnowledge: string[];
  hasFoodAccess: boolean;
  allRealmBuildingTypes?: BuildingType[];
}

export interface CostSummary {
  base: number;
  surcharge: number;
  total: number;
  usesTradeAccess: boolean;
}

export interface RuleNote {
  code: string;
  message: string;
}

export class RuleValidationError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(message: string, status: number, code: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isRuleValidationError(error: unknown): error is RuleValidationError {
  return error instanceof RuleValidationError;
}

// Placement failures still belong to each option, just like failures from its calculator.
export function bindRuleOptionContext<Input, Prepared>(load: () => (input: Input) => Prepared) {
  try {
    return load();
  } catch (error) {
    if (!isRuleValidationError(error)) throw error;
    return (_input: Input): Prepared => { throw error; };
  }
}

function dedupe<T>(values: T[]) {
  return [...new Set(values)];
}

export function resolveResourceAccess(
  resourceType: ResourceType,
  context: Pick<BuildingPreparationContext, 'localResources' | 'tradedResources' | 'localBuildings' | 'tradedBuildings'>,
): AccessSource {
  const hasLocalResource = context.localResources.includes(resourceType);
  if (hasLocalResource) return 'local';

  const hasTradedResource = context.tradedResources.includes(resourceType);
  if (hasTradedResource) return 'traded';

  if (resourceType !== 'Stone') {
    return 'none';
  }

  const claySource = context.localResources.includes('Clay')
    ? 'local'
    : context.tradedResources.includes('Clay')
      ? 'traded'
      : 'none';

  if (claySource === 'none') {
    return 'none';
  }

  if (context.localBuildings.includes('BrickMakers')) {
    return claySource;
  }

  if (context.tradedBuildings.includes('BrickMakers')) {
    return 'traded';
  }

  return 'none';
}

export function validateOwnerGos(
  ownerGosId: string | null | undefined,
  gos: GosReference[],
) {
  if (!ownerGosId) {
    throw new RuleValidationError('ownerGosId is required for G.O.S.-owned buildings', 400, 'owner_gos_required');
  }

  const owner = gos.find((entry) => entry.id === ownerGosId);
  if (!owner) {
    throw new RuleValidationError('G.O.S. owner must belong to this realm', 404, 'owner_gos_invalid', {
      ownerGosId,
    });
  }
}

function selectBuildingRows(
  database: DatabaseExecutor,
  settlementIds: string[],
  territoryIds: string[],
) {
  const clauses = [];

  if (settlementIds.length > 0) {
    clauses.push(inArray(buildings.settlementId, settlementIds));
  }

  if (territoryIds.length > 0) {
    clauses.push(inArray(buildings.territoryId, territoryIds));
  }

  if (clauses.length === 0) {
    return [];
  }

  return database.select().from(buildings)
    .where(clauses.length === 1 ? clauses[0] : or(...clauses))
    .all();
}

export function loadTerritory(database: DatabaseExecutor, gameId: string, territoryId?: string | null): PlacementTerritory | null {
  if (!territoryId) return null;

  const territory = database.select().from(territories)
    .where(and(
      eq(territories.id, territoryId),
      eq(territories.gameId, gameId),
    ))
    .get();

  if (!territory) {
    return null;
  }

  return {
    id: territory.id,
    gameId: territory.gameId,
    realmId: territory.realmId ?? null,
    name: territory.name,
    foodCapBase: territory.foodCapBase,
    foodCapBonus: territory.foodCapBonus,
    hasRiverAccess: territory.hasRiverAccess,
    hasSeaAccess: territory.hasSeaAccess,
  };
}

const placementSettlementFields = {
  id: settlements.id,
  territoryId: settlements.territoryId,
  hexId: settlements.hexId,
  realmId: settlements.realmId,
  name: settlements.name,
  kind: settlements.kind,
  size: settlements.size,
};

export function loadSettlement(database: DatabaseExecutor, gameId: string, settlementId?: string | null): PlacementSettlement | null {
  if (!settlementId) return null;

  return database.select(placementSettlementFields).from(settlements)
    .innerJoin(territories, eq(settlements.territoryId, territories.id))
    .where(and(eq(settlements.id, settlementId), eq(territories.gameId, gameId)))
    .get() ?? null;
}

export function loadRealmSettlementPlacements(database: DatabaseExecutor, gameId: string, realmId: string) {
  return database.select({
    settlement: placementSettlementFields,
    territory: {
      id: territories.id,
      gameId: territories.gameId,
      realmId: territories.realmId,
      name: territories.name,
      foodCapBase: territories.foodCapBase,
      foodCapBonus: territories.foodCapBonus,
      hasRiverAccess: territories.hasRiverAccess,
      hasSeaAccess: territories.hasSeaAccess,
    },
  }).from(settlements)
    .innerJoin(territories, eq(settlements.territoryId, territories.id))
    .where(and(
      eq(settlements.realmId, realmId),
      eq(settlements.kind, 'settlement'),
      eq(territories.gameId, gameId),
    ))
    .all();
}

export function loadOperationalSettlementBuildingTypes(database: DatabaseExecutor, settlementId?: string | null) {
  if (!settlementId) return [] as BuildingType[];

  return database.select({ type: buildings.type })
    .from(buildings)
    .where(and(
      eq(buildings.settlementId, settlementId),
      eq(buildings.constructionTurnsRemaining, 0),
      eq(buildings.isOperational, true),
    ))
    .all()
    .map((row) => row.type as BuildingType);
}

function hasRealmFoodAccess(
  realmTerritories: Array<typeof territories.$inferSelect>,
  realmSettlements: Array<typeof settlements.$inferSelect>,
  realmBuildingRows: Array<typeof buildings.$inferSelect>,
) {
  const occupiedSlotsBySettlement = new Map<string, number>();

  for (const building of realmBuildingRows) {
    if (!building.settlementId || !building.takesBuildingSlot) continue;
    occupiedSlotsBySettlement.set(
      building.settlementId,
      (occupiedSlotsBySettlement.get(building.settlementId) ?? 0) + 1,
    );
  }

  const settlementsByTerritory = new Map<string, Array<typeof settlements.$inferSelect>>();
  for (const settlement of realmSettlements) {
    if (settlement.kind !== 'settlement') continue;
    const territorySettlements = settlementsByTerritory.get(settlement.territoryId) ?? [];
    territorySettlements.push(settlement);
    settlementsByTerritory.set(settlement.territoryId, territorySettlements);
  }

  for (const territory of realmTerritories) {
    const territoryFoodCapacity = Math.max(territory.foodCapBase + territory.foodCapBonus, 0);
    if (territoryFoodCapacity <= 0) continue;

    const uncappedFoodProduced = (settlementsByTerritory.get(territory.id) ?? []).reduce((sum, settlement) => {
      const totalSlots = SETTLEMENT_DATA[settlement.size as SettlementSize].buildingSlots;
      const occupiedSlots = occupiedSlotsBySettlement.get(settlement.id) ?? 0;
      return sum + Math.max(totalSlots - occupiedSlots, 0);
    }, 0);

    if (Math.min(uncappedFoodProduced, territoryFoodCapacity) > 0) {
      return true;
    }
  }

  return false;
}

export function loadLandHex(database: DatabaseExecutor, gameId: string, hexId?: string | null) {
  if (!hexId) return null;

  return database.select({
    id: mapHexes.id,
    territoryId: mapHexes.territoryId,
  })
    .from(mapHexes)
    .innerJoin(gameMaps, eq(gameMaps.id, mapHexes.gameMapId))
    .where(and(
      eq(mapHexes.id, hexId),
      eq(mapHexes.hexKind, 'land'),
      eq(gameMaps.gameId, gameId),
    ))
    .get();
}

export function loadFirstLandHexForTerritory(database: DatabaseExecutor, territoryId?: string | null) {
  if (!territoryId) return null;

  return database.select({ id: mapHexes.id })
    .from(mapHexes)
    .where(and(
      eq(mapHexes.territoryId, territoryId),
      eq(mapHexes.hexKind, 'land'),
    ))
    .get();
}

export function loadRealmRuleAccess(database: DatabaseExecutor, gameId: string, realmId: string | null) {
  if (!realmId) {
    return {
      localResources: [] as ResourceType[],
      tradedResources: [] as ResourceType[],
      localBuildings: [] as BuildingType[],
      tradedBuildings: [] as BuildingType[],
      gos: [] as GosReference[],
      traditions: [] as Tradition[],
      localTechnicalKnowledge: [] as string[],
      tradedTechnicalKnowledge: [] as string[],
      hasFoodAccess: false,
    };
  }

  const realm = database.select().from(realms)
    .where(and(
      eq(realms.id, realmId),
      eq(realms.gameId, gameId),
    ))
    .get();

  if (!realm) {
    throw new RuleValidationError('Realm not found', 404, 'realm_not_found', { realmId, gameId });
  }

  const realmTerritories = database.select().from(territories)
    .where(and(eq(territories.realmId, realm.id), eq(territories.gameId, gameId))).all();
  const territoryIds = realmTerritories.map((territory) => territory.id);
  const realmSettlements = territoryIds.length > 0
    ? database.select().from(settlements).where(inArray(settlements.territoryId, territoryIds)).all()
    : [];
  const settlementIds = realmSettlements.map((settlement) => settlement.id);
  const realmBuildingRows = selectBuildingRows(database, settlementIds, territoryIds);
  const realmResources = territoryIds.length > 0
    ? database.select().from(resourceSites).where(inArray(resourceSites.territoryId, territoryIds)).all()
    : [];
  const realmTradeRoutes = database.select().from(tradeRoutes)
    .where(and(
      eq(tradeRoutes.gameId, gameId),
      eq(tradeRoutes.isActive, true),
      or(
        eq(tradeRoutes.realm1Id, realm.id),
        eq(tradeRoutes.realm2Id, realm.id),
      ),
    ))
    .all();

  const partnerRealmIds = dedupe(realmTradeRoutes.map((route) => (
    route.realm1Id === realm.id ? route.realm2Id : route.realm1Id
  )));

  const partnerRealms = partnerRealmIds.length > 0
    ? database.select().from(realms).where(and(eq(realms.gameId, gameId), inArray(realms.id, partnerRealmIds))).all()
    : [];
  const partnerTerritories = partnerRealmIds.length > 0
    ? database.select().from(territories).where(and(eq(territories.gameId, gameId), inArray(territories.realmId, partnerRealmIds))).all()
    : [];
  const partnerTerritoryIds = partnerTerritories.map((territory) => territory.id);
  const partnerSettlements = partnerTerritoryIds.length > 0
    ? database.select().from(settlements).where(inArray(settlements.territoryId, partnerTerritoryIds)).all()
    : [];
  const partnerSettlementIds = partnerSettlements.map((settlement) => settlement.id);
  const partnerBuildingRows = selectBuildingRows(database, partnerSettlementIds, partnerTerritoryIds);
  const partnerResources = partnerTerritoryIds.length > 0
    ? database.select().from(resourceSites).where(inArray(resourceSites.territoryId, partnerTerritoryIds)).all()
    : [];
  const gosRows = database.select({
    id: guildsOrdersSocieties.id,
    type: guildsOrdersSocieties.type,
  })
    .from(guildsOrdersSocieties)
    .innerJoin(gosRealmMemberships, eq(gosRealmMemberships.gosId, guildsOrdersSocieties.id))
    .innerJoin(realms, eq(realms.id, guildsOrdersSocieties.ownerRealmId))
    .where(and(eq(gosRealmMemberships.realmId, realm.id), eq(realms.gameId, gameId)))
    .all();

  return {
    localResources: dedupe(realmResources.map((site) => site.resourceType as ResourceType)),
    tradedResources: dedupe(partnerResources.map((site) => site.resourceType as ResourceType)),
    localBuildings: dedupe(realmBuildingRows
      .filter((building) => building.isOperational && building.constructionTurnsRemaining <= 0)
      .map((building) => building.type as BuildingType)),
    tradedBuildings: dedupe(partnerBuildingRows
      .filter((building) => building.isOperational && building.constructionTurnsRemaining <= 0)
      .map((building) => building.type as BuildingType)),
    gos: gosRows.map((row) => ({ id: row.id, type: row.type as GOSType })),
    traditions: realm.traditions,
    localTechnicalKnowledge: realm.technicalKnowledge,
    tradedTechnicalKnowledge: dedupe(partnerRealms.flatMap((partnerRealm) => partnerRealm.technicalKnowledge)),
    hasFoodAccess: hasRealmFoodAccess(realmTerritories, realmSettlements, realmBuildingRows),
    allRealmBuildingTypes: dedupe(realmBuildingRows.map((building) => building.type as BuildingType)),
  };
}
