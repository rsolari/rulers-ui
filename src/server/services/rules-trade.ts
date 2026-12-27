import { and, eq, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db as defaultDb, type DatabaseExecutor } from '@/db';
import { realms, resourceSites, tradeRoutes } from '@/db/schema';
import { RESOURCE_RARITY } from '@/domain/constants';
import type { BuildingType, ResourceRarity, ResourceType, TradeRoutePathMode } from '@/domain/types';
import { type IdGenerator, type PlacementSettlement, type PlacementTerritory, RuleValidationError, loadTerritory, loadSettlement, loadOperationalSettlementBuildingTypes } from '@/server/services/rules-context';

interface ResourcePreparationContext {
  gameId: string;
  territory: PlacementTerritory | null;
  settlement: PlacementSettlement | null;
}

interface TradeRouteSettlementContext {
  id: string;
  realmId: string | null;
  territoryId: string;
}

interface TradeRoutePreparationContext {
  gameId: string;
  realm1Id: string;
  realm2Id: string;
  settlement1: TradeRouteSettlementContext | null;
  settlement2: TradeRouteSettlementContext | null;
  territory1: PlacementTerritory | null;
  territory2: PlacementTerritory | null;
  settlement1Buildings: BuildingType[];
  settlement2Buildings: BuildingType[];
}

interface PreparedResourceSiteCreation {
  row: typeof resourceSites.$inferInsert;
}

interface PreparedTradeRouteCreation {
  row: typeof tradeRoutes.$inferInsert;
  exports: {
    productsExported1to2: ResourceType[];
    productsExported2to1: ResourceType[];
  };
}

interface CreateResourceSiteInput {
  territoryId?: string | null;
  settlementId?: string | null;
  resourceType: string;
  rarity?: ResourceRarity | null;
}

interface CreateTradeRouteInput {
  realm1Id?: string | null;
  realm2Id?: string | null;
  settlement1Id?: string | null;
  settlement2Id?: string | null;
  pathMode?: TradeRoutePathMode | null;
}

function assertKnownResourceType(resourceType: string): ResourceType {
  if (!(resourceType in RESOURCE_RARITY)) {
    throw new RuleValidationError('Unknown resource type', 400, 'unknown_resource_type', { resourceType });
  }

  return resourceType as ResourceType;
}

export function prepareResourceSiteCreation(
  input: CreateResourceSiteInput,
  context: ResourcePreparationContext,
  idGenerator: IdGenerator = uuid,
): PreparedResourceSiteCreation {
  const resourceType = assertKnownResourceType(input.resourceType);
  const territory = context.territory;
  const settlement = context.settlement;

  if (!territory) {
    throw new RuleValidationError('Territory not found', 404, 'territory_not_found', {
      territoryId: input.territoryId ?? null,
      gameId: context.gameId,
    });
  }

  if (settlement && settlement.territoryId !== territory.id) {
    throw new RuleValidationError(
      'Settlement does not belong to the specified territory',
      400,
      'territory_settlement_mismatch',
      { settlementId: settlement.id, territoryId: territory.id },
    );
  }

  const rarity = input.rarity ?? RESOURCE_RARITY[resourceType];
  if (rarity !== RESOURCE_RARITY[resourceType]) {
    throw new RuleValidationError(
      'Resource rarity must match the canonical rarity for the resource type',
      400,
      'resource_rarity_mismatch',
      { resourceType, expectedRarity: RESOURCE_RARITY[resourceType], receivedRarity: rarity },
    );
  }

  return {
    row: {
      id: idGenerator(),
      territoryId: territory.id,
      settlementId: settlement?.id ?? null,
      resourceType,
      rarity,
      industryCapacity: 1,
    },
  };
}

export function prepareTradeRouteCreation(
  input: CreateTradeRouteInput,
  context: TradeRoutePreparationContext,
  idGenerator: IdGenerator = uuid,
): PreparedTradeRouteCreation {
  const realm1Id = input.realm1Id;
  const realm2Id = input.realm2Id;
  const settlement1 = context.settlement1;
  const settlement2 = context.settlement2;
  const territory1 = context.territory1;
  const territory2 = context.territory2;
  const pathMode = input.pathMode ?? 'land';

  if (!realm1Id || !realm2Id) {
    throw new RuleValidationError('Both trade route realms are required', 400, 'trade_route_realm_required');
  }

  if (realm1Id === realm2Id) {
    throw new RuleValidationError('Trade routes require two different realms', 400, 'trade_route_realms_must_differ');
  }

  if (!settlement1 || !settlement2) {
    throw new RuleValidationError('Trade routes require two settlements', 404, 'trade_route_settlement_not_found');
  }

  if (settlement1.realmId !== realm1Id || settlement2.realmId !== realm2Id) {
    throw new RuleValidationError(
      'Each trade route settlement must belong to the matching realm',
      400,
      'trade_route_settlement_realm_mismatch',
      {
        settlement1Id: settlement1.id,
        settlement2Id: settlement2.id,
        realm1Id,
        realm2Id,
      },
    );
  }

  if (!territory1 || !territory2) {
    throw new RuleValidationError('Trade route territories not found', 404, 'trade_route_territory_not_found');
  }

  if (pathMode !== 'land') {
    const settlement1HasPort = context.settlement1Buildings.includes('Port');
    const settlement2HasPort = context.settlement2Buildings.includes('Port');
    if (!settlement1HasPort || !settlement2HasPort) {
      throw new RuleValidationError(
        'Water trade routes require a Port at both endpoint settlements',
        409,
        'trade_route_port_required',
        { settlement1Id: settlement1.id, settlement2Id: settlement2.id, pathMode },
      );
    }

    const endpointSupportsWater = (
      currentTerritory: PlacementTerritory,
      currentPathMode: TradeRoutePathMode,
    ) => {
      if (currentPathMode === 'river') return currentTerritory.hasRiverAccess;
      if (currentPathMode === 'sea') return currentTerritory.hasSeaAccess;
      return currentTerritory.hasRiverAccess || currentTerritory.hasSeaAccess;
    };

    if (!endpointSupportsWater(territory1, pathMode) || !endpointSupportsWater(territory2, pathMode)) {
      throw new RuleValidationError(
        'Selected trade route path requires matching water access on both territories',
        409,
        'trade_route_water_access_required',
        { settlement1Id: settlement1.id, settlement2Id: settlement2.id, pathMode },
      );
    }
  }

  return {
    row: {
      id: idGenerator(),
      gameId: context.gameId,
      realm1Id,
      realm2Id,
      settlement1Id: settlement1.id,
      settlement2Id: settlement2.id,
      isActive: true,
      pathMode,
      productsExported1to2: JSON.stringify([]),
      productsExported2to1: JSON.stringify([]),
      protectedProducts: '[]',
      importSelectionState: '[]',
    },
    exports: {
      productsExported1to2: [],
      productsExported2to1: [],
    },
  };
}

export async function createResourceSite(
  gameId: string,
  input: CreateResourceSiteInput,
  options: { database?: DatabaseExecutor; idGenerator?: IdGenerator } = {},
) {
  const database = options.database ?? defaultDb;
  return database.transaction((tx) => {
    const territory = loadTerritory(tx, gameId, input.territoryId);
    const settlement = loadSettlement(tx, gameId, input.settlementId);

    if (input.settlementId && !settlement) {
      throw new RuleValidationError('Settlement not found', 404, 'settlement_not_found', { settlementId: input.settlementId });
    }

    const prepared = prepareResourceSiteCreation(input, { gameId, territory, settlement }, options.idGenerator);
    tx.insert(resourceSites).values(prepared.row).run();
    return prepared;
  }, { behavior: 'immediate' });
}

export async function createTradeRoute(
  gameId: string,
  input: CreateTradeRouteInput,
  options: { database?: DatabaseExecutor; idGenerator?: IdGenerator } = {},
) {
  const database = options.database ?? defaultDb;
  return database.transaction((tx) => {
    const { realm1Id, realm2Id } = input;
    if (realm1Id && realm2Id && realm1Id !== realm2Id) {
      const endpoints = tx.select({ id: realms.id }).from(realms)
        .where(and(eq(realms.gameId, gameId), inArray(realms.id, [realm1Id, realm2Id]))).all();
      if (endpoints.length !== 2) {
        throw new RuleValidationError('Trade route realm not found', 404, 'trade_route_realm_not_found');
      }
    }
    const settlement1 = loadSettlement(tx, gameId, input.settlement1Id);
    const settlement2 = loadSettlement(tx, gameId, input.settlement2Id);
    const needsPorts = input.pathMode != null && input.pathMode !== 'land';
    const prepared = prepareTradeRouteCreation(input, {
      gameId,
      realm1Id: realm1Id ?? '',
      realm2Id: realm2Id ?? '',
      settlement1,
      settlement2,
      territory1: loadTerritory(tx, gameId, settlement1?.territoryId),
      territory2: loadTerritory(tx, gameId, settlement2?.territoryId),
      settlement1Buildings: needsPorts ? loadOperationalSettlementBuildingTypes(tx, settlement1?.id) : [],
      settlement2Buildings: needsPorts ? loadOperationalSettlementBuildingTypes(tx, settlement2?.id) : [],
    }, options.idGenerator);

    tx.insert(tradeRoutes).values(prepared.row).run();
    return prepared;
  }, { behavior: 'immediate' });
}
