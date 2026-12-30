import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db as defaultDb, type DatabaseExecutor } from '@/db';
import { buildings, guildsOrdersSocieties, realms } from '@/db/schema';
import { BUILDING_DEFS, BUILDING_SIZE_DATA, SETTLEMENT_DATA, formatBuildingPrerequisite, getBuildingAllotmentType, getEligibleBuildingUpgradeTargets, type BuildingPrerequisite } from '@/domain/constants';
import { getBuildingCost, getBuildCostForSize } from '@/domain/recruitment';
import type { BuildingLocationType, BuildingSize, BuildingType, FortificationMaterial, GOSType, SettlementSize, Tradition } from '@/domain/types';
import { type BuildingPreparationContext, type PlacementSettlement, type IdGenerator, type AccessSource, type GosReference, type CostSummary, type RuleNote, RuleValidationError, bindRuleOptionContext, resolveResourceAccess, validateOwnerGos, loadTerritory, loadSettlement, loadLandHex, loadFirstLandHexForTerritory, loadRealmRuleAccess } from '@/server/services/rules-context';

const OUTSIDE_SETTLEMENT_TYPES = new Set<BuildingType>(['Castle', 'Fort', 'Walls', 'Watchtower']);

const SLOTLESS_SETTLEMENT_TYPES = new Set<BuildingType>(['Gatehouse', 'Walls', 'Watchtower']);

const VARIABLE_MATERIAL_TYPES = new Set<BuildingType>(['Gatehouse', 'Walls', 'Watchtower']);

/** Building types that should not be duplicated inside the same settlement. */
const UNIQUE_BUILDING_TYPES = new Set<BuildingType>([
  'Armoursmith', 'BrickMakers', 'CannonFoundry', 'Castle', 'Coliseum',
  'Fort', 'Gunsmith', 'Weaponsmith', 'Watchtower', 'Walls', 'Stables',
  'Port', 'SiegeWorkshop', 'Academy', 'University', 'Bank', 'College',
]);

const VALID_WALL_SIZES: BuildingSize[] = ['Small', 'Medium', 'Large'];

const SETTLEMENT_MAX_BUILDING_SIZE: Record<SettlementSize, BuildingSize> = {
  Village: 'Medium',
  Town: 'Large',
  City: 'Colossal',
};

const SIZE_ORDER: Record<BuildingSize, number> = {
  Tiny: 0,
  Small: 1,
  Medium: 2,
  Large: 3,
  Colossal: 4,
};

const WALL_SIZE_BY_SETTLEMENT: Record<SettlementSize, BuildingSize> = {
  Village: 'Small',
  Town: 'Medium',
  City: 'Large',
};

export interface PreparedBuildingCreation {
  row: typeof buildings.$inferInsert;
  cost: CostSummary;
  notes: RuleNote[];
  constructionTurns: number;
  effectiveSize: BuildingSize;
}

interface PreparedBuildingUpgrade {
  buildingId: string;
  previousType: BuildingType;
  previousSize: BuildingSize;
  row: typeof buildings.$inferInsert;
  cost: CostSummary;
  notes: RuleNote[];
  constructionTurns: number;
  effectiveSize: BuildingSize;
}

interface CreateBuildingInput {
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
}

interface UpgradeBuildingInput {
  buildingId: string;
  targetType: string;
}

function assertKnownBuildingType(type: string): BuildingType {
  if (!(type in BUILDING_DEFS)) {
    throw new RuleValidationError('Unknown building type', 400, 'unknown_building_type', { type });
  }

  return type as BuildingType;
}

function assertKnownBuildingSize(size: string): BuildingSize {
  if (!(size in SIZE_ORDER)) {
    throw new RuleValidationError('Unknown building size', 400, 'unknown_building_size', { size });
  }

  return size as BuildingSize;
}

function getEffectiveWallSize(settlementSize: SettlementSize | null, requestedSize?: BuildingSize | null) {
  if (settlementSize) {
    return WALL_SIZE_BY_SETTLEMENT[settlementSize];
  }

  if (!requestedSize) {
    throw new RuleValidationError(
      'Standalone Walls require an explicit wallSize because the rulebook leaves the size to GM discretion',
      400,
      'wall_size_required',
    );
  }

  if (!VALID_WALL_SIZES.includes(requestedSize)) {
    throw new RuleValidationError(
      'Standalone Walls must be Small, Medium, or Large',
      400,
      'invalid_wall_size',
      { wallSize: requestedSize },
    );
  }

  return requestedSize;
}

function getBuildingConstructionTurns(
  buildingType: BuildingType,
  size: BuildingSize,
  traditions: Tradition[],
  instant?: boolean,
) {
  if (instant) return 0;

  const baseTurns = BUILDING_SIZE_DATA[size].buildTime;
  const isCivic = BUILDING_DEFS[buildingType].category === 'Civic';
  const isFortification = BUILDING_DEFS[buildingType].category === 'Fortification';
  const turnReduction = (
    (isCivic && traditions.includes('Architectural')) ||
    (isFortification && traditions.includes('EncouragedLabour'))
  ) ? 1 : 0;

  return Math.max(1, baseTurns - turnReduction);
}

function resolveRequirementSource(
  requirement: Exclude<BuildingPrerequisite, { kind: 'allotment' }>,
  context: BuildingPreparationContext,
  technicalKnowledgeKey: string,
): AccessSource {
  switch (requirement.kind) {
    case 'technicalKnowledge':
      if (technicalKnowledgeKey && context.localTechnicalKnowledge.includes(technicalKnowledgeKey)) return 'local';
      if (technicalKnowledgeKey && context.tradedTechnicalKnowledge.includes(technicalKnowledgeKey)) return 'traded';
      return 'none';
    case 'food':
      return context.hasFoodAccess ? 'local' : 'none';
    case 'building':
      if (context.localBuildings.includes(requirement.buildingType)) return 'local';
      if (context.tradedBuildings.includes(requirement.buildingType)) return 'traded';
      return 'none';
    case 'resource': {
      let result: AccessSource = 'none';
      for (const option of requirement.anyOf) {
        const source = resolveResourceAccess(option, context);
        if (source === 'local') return 'local';
        if (source === 'traded') result = 'traded';
      }
      return result;
    }
  }
}

function validateAllottedGos(
  requiredType: GOSType,
  allottedGosId: string | null | undefined,
  gos: GosReference[],
) {
  if (!allottedGosId) {
    throw new RuleValidationError(
      `${requiredType} allotment is required for this building`,
      400,
      'allotted_gos_required',
      { requiredType },
    );
  }

  const allotted = gos.find((entry) => entry.id === allottedGosId);
  if (!allotted || allotted.type !== requiredType) {
    throw new RuleValidationError(
      `${requiredType} allotment must belong to this realm`,
      404,
      'allotted_gos_invalid',
      { allottedGosId, requiredType },
    );
  }
}

function getDefaultAllottedGosId(requiredType: GOSType | null, gos: GosReference[]) {
  if (!requiredType) return null;
  return gos.find((entry) => entry.type === requiredType)?.id ?? null;
}

export function prepareBuildingCreation(
  input: CreateBuildingInput,
  context: BuildingPreparationContext,
  idGenerator: IdGenerator = uuid,
): PreparedBuildingCreation {
  const buildingType = assertKnownBuildingType(input.type);
  const notes: RuleNote[] = [];
  const def = BUILDING_DEFS[buildingType];
  const settlement = context.settlement;
  const territory = context.territory;

  if (settlement && territory && settlement.territoryId !== territory.id) {
    throw new RuleValidationError(
      'Settlement does not belong to the specified territory',
      400,
      'territory_settlement_mismatch',
      { settlementId: settlement.id, territoryId: territory.id },
    );
  }

  if (!settlement && !territory) {
    throw new RuleValidationError('Building placement requires a settlement or territory', 400, 'building_location_required');
  }

  if (!settlement && !OUTSIDE_SETTLEMENT_TYPES.has(buildingType)) {
    throw new RuleValidationError(
      'This building must be placed in a settlement',
      400,
      'building_settlement_required',
      { type: buildingType },
    );
  }

  if (settlement && settlement.kind && settlement.kind !== 'settlement') {
    throw new RuleValidationError(
      'Forts, castles, and watchtowers do not have building slots',
      409,
      'stronghold_has_no_building_slots',
      { settlementId: settlement.id, kind: settlement.kind },
    );
  }

  const locationType: BuildingLocationType = settlement ? 'settlement' : 'territory';
  const effectiveSize = buildingType === 'Walls'
    ? getEffectiveWallSize(settlement?.size ?? null, input.wallSize ?? null)
    : def.size;

  if (VARIABLE_MATERIAL_TYPES.has(buildingType)) {
    if (!input.material) {
      throw new RuleValidationError(
        'This fortification requires a material of Timber or Stone',
        400,
        'building_material_required',
        { type: buildingType },
      );
    }

    if (input.material !== 'Timber' && input.material !== 'Stone') {
      throw new RuleValidationError(
        'Fortification material must be Timber or Stone',
        400,
        'invalid_fortification_material',
        { material: input.material },
      );
    }
  }

  const takesBuildingSlot = settlement ? !SLOTLESS_SETTLEMENT_TYPES.has(buildingType) : false;

  if (settlement) {
    const maxSize = SETTLEMENT_MAX_BUILDING_SIZE[settlement.size];
    if (SIZE_ORDER[effectiveSize] > SIZE_ORDER[maxSize]) {
      throw new RuleValidationError(
        `${settlement.size}s cannot hold ${effectiveSize} buildings`,
        409,
        'building_size_limit_exceeded',
        { settlementId: settlement.id, settlementSize: settlement.size, buildingSize: effectiveSize },
      );
    }

    if (takesBuildingSlot) {
      const occupiedSlots = context.existingBuildings.reduce(
        (sum, building) => sum + (building.takesBuildingSlot ? 1 : 0),
        0,
      );
      const totalSlots = SETTLEMENT_DATA[settlement.size].buildingSlots;

      if (occupiedSlots >= totalSlots) {
        throw new RuleValidationError(
          'Settlement has no free building slots',
          409,
          'building_slot_limit_exceeded',
          { settlementId: settlement.id, occupiedSlots, totalSlots },
        );
      }
    }
  }

  if (!input.gmOverride && UNIQUE_BUILDING_TYPES.has(buildingType)) {
    const alreadyInSettlement = context.existingBuildings.some((b) => b.type === buildingType);
    if (alreadyInSettlement) {
      throw new RuleValidationError(
        `This settlement already has a ${buildingType}`,
        409,
        'building_duplicate_in_settlement',
        { type: buildingType, settlementId: settlement?.id ?? null },
      );
    }
  }

  if (input.ownerGosId) {
    validateOwnerGos(input.ownerGosId, context.gos);
  }

  const requiredAllotment = getBuildingAllotmentType(buildingType);
  const defaultAllottedGosId = getDefaultAllottedGosId(requiredAllotment, context.gos);
  const effectiveAllottedGosId = input.allottedGosId
    ?? (requiredAllotment === 'Guild' ? input.ownerGosId ?? defaultAllottedGosId : defaultAllottedGosId);
  if (requiredAllotment) {
    validateAllottedGos(requiredAllotment, effectiveAllottedGosId, context.gos);
  } else if (effectiveAllottedGosId && !context.gos.some((entry) => entry.id === effectiveAllottedGosId)) {
    throw new RuleValidationError('G.O.S. allotment must belong to this realm', 404, 'allotted_gos_invalid', {
      allottedGosId: effectiveAllottedGosId,
    });
  }

  const requiredTechnicalKnowledgeKey = input.technicalKnowledgeKey ?? buildingType;
  let usesTradeAccess = false;
  if (!input.gmOverride) {
    for (const requirement of def.prerequisites) {
      if (requirement.kind === 'allotment') continue;

      const source = resolveRequirementSource(requirement, context, requiredTechnicalKnowledgeKey);
      if (source === 'none') {
        const label = formatBuildingPrerequisite(requirement);
        throw new RuleValidationError(
          `Missing prerequisite for ${buildingType}: ${label}`,
          409,
          'building_prerequisite_unmet',
          { type: buildingType, missingPrerequisite: label },
        );
      }

      if (source === 'traded') {
        usesTradeAccess = true;
      }
    }
  }

  const baseCost = input.gmOverride ? 0 : getBuildingCost(buildingType, false, effectiveSize);
  const totalCost = input.gmOverride ? 0 : getBuildingCost(buildingType, usesTradeAccess, effectiveSize);
  const constructionTurns = input.gmOverride ? 0 : getBuildingConstructionTurns(buildingType, effectiveSize, context.traditions, input.instant);

  return {
    row: {
      id: idGenerator(),
      settlementId: settlement?.id ?? null,
      territoryId: settlement?.territoryId ?? territory?.id ?? null,
      locationType,
      type: buildingType,
      category: def.category,
      size: effectiveSize,
      material: (input.material ?? null) as FortificationMaterial | null,
      takesBuildingSlot,
      isOperational: true,
      maintenanceState: 'active',
      constructionTurnsRemaining: constructionTurns,
      ownerGosId: input.ownerGosId ?? null,
      allottedGosId: effectiveAllottedGosId ?? null,
      customDefinitionId: null,
    },
    cost: {
      base: baseCost,
      surcharge: totalCost - baseCost,
      total: totalCost,
      usesTradeAccess,
    },
    notes,
    constructionTurns,
    effectiveSize,
  };
}

function createUpgradeCostSummary(
  currentSize: BuildingSize,
  targetCost: CostSummary,
) {
  const currentBaseCost = BUILDING_SIZE_DATA[currentSize].buildCost;
  const currentTotalCost = getBuildCostForSize(currentSize, targetCost.usesTradeAccess);
  const base = Math.max(0, targetCost.base - currentBaseCost);
  const total = Math.max(0, targetCost.total - currentTotalCost);

  return {
    base,
    surcharge: total - base,
    total,
    usesTradeAccess: targetCost.usesTradeAccess,
  };
}

function createUpgradeConstructionTurns(
  currentType: BuildingType,
  currentSize: BuildingSize,
  targetType: BuildingType,
  targetSize: BuildingSize,
  traditions: Tradition[],
) {
  const currentTurns = getBuildingConstructionTurns(currentType, currentSize, traditions, false);
  const targetTurns = getBuildingConstructionTurns(targetType, targetSize, traditions, false);
  return Math.max(1, targetTurns - currentTurns);
}

function prepareBuildingUpgradeFromContext(
  input: UpgradeBuildingInput,
  context: BuildingPreparationContext,
  currentBuilding: typeof buildings.$inferSelect,
): PreparedBuildingUpgrade {
  const currentType = assertKnownBuildingType(currentBuilding.type);
  const currentSize = assertKnownBuildingSize(currentBuilding.size);
  const targetType = assertKnownBuildingType(input.targetType);
  const eligibleTargets = getEligibleBuildingUpgradeTargets(currentType, currentSize);

  if (!eligibleTargets.includes(targetType)) {
    throw new RuleValidationError(
      `${currentType} cannot be upgraded to ${targetType}`,
      409,
      'building_upgrade_target_invalid',
      { buildingId: currentBuilding.id, currentType, targetType },
    );
  }

  const preparedTarget = prepareBuildingCreation({
    settlementId: currentBuilding.settlementId,
    territoryId: currentBuilding.territoryId,
    type: targetType,
    material: currentBuilding.material,
    ownerGosId: currentBuilding.ownerGosId,
    allottedGosId: currentBuilding.allottedGosId,
  }, {
    ...context,
    existingBuildings: context.existingBuildings.filter((building) => building.id !== currentBuilding.id),
  });

  const constructionTurns = createUpgradeConstructionTurns(
    currentType,
    currentSize,
    targetType,
    preparedTarget.effectiveSize,
    context.traditions,
  );

  return {
    buildingId: currentBuilding.id,
    previousType: currentType,
    previousSize: currentSize,
    row: {
      ...currentBuilding,
      type: preparedTarget.row.type,
      category: preparedTarget.row.category,
      size: preparedTarget.effectiveSize,
      material: preparedTarget.row.material,
      takesBuildingSlot: preparedTarget.row.takesBuildingSlot,
      isOperational: constructionTurns === 0 && currentBuilding.maintenanceState !== 'suspended-unpaid',
      constructionTurnsRemaining: constructionTurns,
      ownerGosId: preparedTarget.row.ownerGosId,
      allottedGosId: preparedTarget.row.allottedGosId,
      customDefinitionId: preparedTarget.row.customDefinitionId,
    },
    cost: createUpgradeCostSummary(currentSize, preparedTarget.cost),
    notes: preparedTarget.notes,
    constructionTurns,
    effectiveSize: preparedTarget.effectiveSize,
  };
}

export function createBuilding(
  gameId: string,
  input: CreateBuildingInput,
  options: {
    database?: DatabaseExecutor;
    idGenerator?: IdGenerator;
    chargeTreasury?: boolean;
    chargeGosId?: string | null;
  } = {},
) {
  const database = options.database ?? defaultDb;
  return database.transaction((tx) => {
    const requestedHex = loadLandHex(tx, gameId, input.hexId);
    const settlement = loadSettlement(tx, gameId, input.settlementId);
    if (input.settlementId && !settlement) {
      throw new RuleValidationError('Settlement not found', 404, 'settlement_not_found', { settlementId: input.settlementId });
    }

    if (input.hexId && !requestedHex) {
      throw new RuleValidationError('Building must be placed on a land hex', 400, 'building_hex_invalid', {
        hexId: input.hexId,
      });
    }

    if (settlement && requestedHex && requestedHex.territoryId !== settlement.territoryId) {
      throw new RuleValidationError(
        'Settlement hex must match the settlement territory',
        400,
        'building_settlement_hex_mismatch',
        { settlementId: settlement.id, hexId: requestedHex.id, territoryId: settlement.territoryId },
      );
    }

    const buildingType = assertKnownBuildingType(input.type);
    const derivedTerritoryId = settlement?.territoryId ?? requestedHex?.territoryId ?? input.territoryId ?? null;
    if (input.territoryId && input.territoryId !== derivedTerritoryId) {
      throw new RuleValidationError('Building location does not belong to the specified territory', 400, 'building_territory_mismatch');
    }
    const territory = loadTerritory(tx, gameId, derivedTerritoryId);
    if (derivedTerritoryId && !territory) {
      throw new RuleValidationError('Territory not found', 404, 'territory_not_found', { territoryId: derivedTerritoryId, gameId });
    }

    if (requestedHex && territory && requestedHex.territoryId !== territory.id) {
      throw new RuleValidationError(
        'Building hex does not belong to the specified territory',
        400,
        'building_hex_territory_mismatch',
        { hexId: requestedHex.id, territoryId: territory.id },
      );
    }

    const effectiveHexId = settlement?.hexId
      ?? requestedHex?.id
      ?? loadFirstLandHexForTerritory(tx, territory?.id ?? null)?.id
      ?? null;
    const realmId = settlement?.realmId ?? territory?.realmId ?? null;
    const ruleAccess = loadRealmRuleAccess(tx, gameId, realmId);
    const existingBuildings = settlement
      ? tx.select({
        id: buildings.id,
        type: buildings.type,
        takesBuildingSlot: buildings.takesBuildingSlot,
        constructionTurnsRemaining: buildings.constructionTurnsRemaining,
      })
        .from(buildings)
        .where(eq(buildings.settlementId, settlement.id))
        .all()
      : [];

    // When charging a GOS treasury, the resulting building is owned by that GOS.
    const inputForPrep: CreateBuildingInput = options.chargeGosId
      ? { ...input, type: buildingType, territoryId: derivedTerritoryId, ownerGosId: options.chargeGosId }
      : { ...input, type: buildingType, territoryId: derivedTerritoryId };

    const prepared = prepareBuildingCreation(inputForPrep, {
      gameId,
      settlement,
      territory,
      existingBuildings,
      ...ruleAccess,
    }, options.idGenerator);

    if (options.chargeGosId && input.gmOverride) {
      const actualCost = getBuildingCost(buildingType, false, prepared.effectiveSize);
      prepared.cost = {
        base: actualCost,
        surcharge: 0,
        total: actualCost,
        usesTradeAccess: false,
      };
    }

    if (options.chargeGosId) {
      const gos = tx.select({ id: guildsOrdersSocieties.id, treasury: guildsOrdersSocieties.treasury })
        .from(guildsOrdersSocieties)
        .where(eq(guildsOrdersSocieties.id, options.chargeGosId))
        .get();

      if (!gos) {
        throw new RuleValidationError('G.O.S. not found', 404, 'gos_not_found', { gosId: options.chargeGosId });
      }

      if (gos.treasury < prepared.cost.total) {
        throw new RuleValidationError(
          'G.O.S. treasury cannot afford this construction',
          409,
          'insufficient_gos_treasury',
          { gosId: options.chargeGosId, treasury: gos.treasury, buildingCost: prepared.cost.total },
        );
      }

      tx.update(guildsOrdersSocieties)
        .set({ treasury: gos.treasury - prepared.cost.total })
        .where(eq(guildsOrdersSocieties.id, options.chargeGosId))
        .run();
    } else if (options.chargeTreasury) {
      if (!realmId) {
        throw new RuleValidationError(
          'Building placement must belong to a realm before treasury can be charged',
          409,
          'building_realm_required',
        );
      }

      const realm = tx.select({
        id: realms.id,
        treasury: realms.treasury,
      })
        .from(realms)
        .where(and(
          eq(realms.id, realmId),
          eq(realms.gameId, gameId),
        ))
        .get();

      if (!realm) {
        throw new RuleValidationError('Realm not found', 404, 'realm_not_found', { realmId, gameId });
      }

      if (realm.treasury < prepared.cost.total) {
        throw new RuleValidationError(
          'Realm treasury cannot afford this construction',
          409,
          'insufficient_treasury',
          { realmId, treasury: realm.treasury, buildingCost: prepared.cost.total },
        );
      }

      tx.update(realms)
        .set({ treasury: realm.treasury - prepared.cost.total })
        .where(eq(realms.id, realmId))
        .run();
    }

    const row = {
      ...prepared.row,
      hexId: effectiveHexId,
    };

    tx.insert(buildings).values(row).run();
    prepared.row = row;
    return prepared;
  });
}

function loadOwnedBuildingContext(
  database: DatabaseExecutor,
  gameId: string,
  realmId: string,
  settlement: PlacementSettlement | null,
  territoryId: string | null,
  locationDetails: Record<string, unknown>,
): BuildingPreparationContext {
  const territory = loadTerritory(database, gameId, territoryId);
  if (territoryId && !territory) {
    throw new RuleValidationError('Territory not found', 404, 'territory_not_found', { territoryId, gameId });
  }

  const effectiveRealmId = settlement?.realmId ?? territory?.realmId ?? null;
  if (!effectiveRealmId || effectiveRealmId !== realmId) {
    throw new RuleValidationError(
      'Building placement must target a settlement or territory owned by the realm',
      403,
      'building_location_not_owned',
      { realmId, ...locationDetails },
    );
  }

  const ruleAccess = loadRealmRuleAccess(database, gameId, effectiveRealmId);
  const existingBuildings = settlement
    ? database.select({
      id: buildings.id,
      type: buildings.type,
      takesBuildingSlot: buildings.takesBuildingSlot,
      constructionTurnsRemaining: buildings.constructionTurnsRemaining,
    })
      .from(buildings)
      .where(eq(buildings.settlementId, settlement.id))
      .all()
    : [];

  return { gameId, settlement, territory, existingBuildings, ...ruleAccess };
}

export function loadSettlementBuildingPreparer(
  gameId: string,
  realmId: string,
  settlementId: string,
  database: DatabaseExecutor = defaultDb,
) {
  return bindRuleOptionContext(() => {
    const settlement = loadSettlement(database, gameId, settlementId);
    if (!settlement) {
      throw new RuleValidationError('Settlement not found', 404, 'settlement_not_found', { settlementId });
    }
    const { territoryId } = settlement;
    const context = loadOwnedBuildingContext(database, gameId, realmId, settlement, territoryId, { settlementId, territoryId });
    return (input: Pick<CreateBuildingInput, 'type' | 'material'>) => (
      prepareBuildingCreation({ ...input, settlementId, territoryId }, context)
    );
  });
}

function assertBuildingCanUpgrade(building: typeof buildings.$inferSelect) {
  if (building.constructionTurnsRemaining > 0) {
    throw new RuleValidationError(
      'Buildings already under construction cannot be upgraded',
      409,
      'building_upgrade_in_progress',
      { buildingId: building.id },
    );
  }
}

export function loadSettlementBuildingUpgradePreparer(
  gameId: string,
  realmId: string,
  settlementId: string,
  buildingId: string,
  database: DatabaseExecutor = defaultDb,
) {
  return bindRuleOptionContext(() => {
    const building = database.select().from(buildings)
      .where(and(eq(buildings.id, buildingId), eq(buildings.settlementId, settlementId)))
      .get();
    if (!building) {
      throw new RuleValidationError('Building not found', 404, 'building_not_found', { buildingId });
    }
    return loadBuildingUpgradePreparer(database, gameId, realmId, building);
  });
}

function loadBuildingUpgradePreparer(
  database: DatabaseExecutor,
  gameId: string,
  realmId: string,
  building: typeof buildings.$inferSelect,
) {
  const buildingId = building.id;
  assertBuildingCanUpgrade(building);

  const settlement = loadSettlement(database, gameId, building.settlementId);
  if (building.settlementId && !settlement) {
    throw new RuleValidationError('Settlement not found', 404, 'settlement_not_found', { settlementId: building.settlementId });
  }

  const territoryId = settlement?.territoryId ?? building.territoryId ?? null;
  const context = loadOwnedBuildingContext(database, gameId, realmId, settlement, territoryId, { buildingId });
  return (targetType: string) => prepareBuildingUpgradeFromContext({ buildingId, targetType }, context, building);
}

export function prepareRealmBuildingUpgrade(
  gameId: string,
  realmId: string,
  input: UpgradeBuildingInput,
  options: { database?: DatabaseExecutor } = {},
) {
  const database = options.database ?? defaultDb;
  const currentBuilding = database.select().from(buildings)
    .where(eq(buildings.id, input.buildingId))
    .get();

  if (!currentBuilding) {
    throw new RuleValidationError('Building not found', 404, 'building_not_found', { buildingId: input.buildingId });
  }

  const prepare = loadBuildingUpgradePreparer(database, gameId, realmId, currentBuilding);
  return prepare(input.targetType);
}

export function upgradeBuilding(
  gameId: string,
  input: UpgradeBuildingInput,
  options: { database?: DatabaseExecutor; chargeTreasury?: boolean } = {},
) {
  const database = options.database ?? defaultDb;
  return database.transaction((tx) => {
    const currentBuilding = tx.select().from(buildings)
      .where(eq(buildings.id, input.buildingId))
      .get();

    if (!currentBuilding) {
      throw new RuleValidationError('Building not found', 404, 'building_not_found', { buildingId: input.buildingId });
    }

    const settlement = loadSettlement(tx, gameId, currentBuilding.settlementId);
    const territoryId = settlement?.territoryId ?? currentBuilding.territoryId ?? null;
    const territory = loadTerritory(tx, gameId, territoryId);
    const realmId = settlement?.realmId ?? territory?.realmId ?? null;

    if (!realmId) {
      throw new RuleValidationError(
        'Building placement must belong to a realm before treasury can be charged',
        409,
        'building_realm_required',
      );
    }

    const prepared = prepareRealmBuildingUpgrade(gameId, realmId, input, { database: tx });

    if (options.chargeTreasury) {
      const realm = tx.select({
        id: realms.id,
        treasury: realms.treasury,
      })
        .from(realms)
        .where(and(
          eq(realms.id, realmId),
          eq(realms.gameId, gameId),
        ))
        .get();

      if (!realm) {
        throw new RuleValidationError('Realm not found', 404, 'realm_not_found', { realmId, gameId });
      }

      if (realm.treasury < prepared.cost.total) {
        throw new RuleValidationError(
          'Realm treasury cannot afford this construction',
          409,
          'insufficient_treasury',
          { realmId, treasury: realm.treasury, buildingCost: prepared.cost.total },
        );
      }

      tx.update(realms)
        .set({ treasury: realm.treasury - prepared.cost.total })
        .where(eq(realms.id, realmId))
        .run();
    }

    tx.update(buildings)
      .set({
        settlementId: prepared.row.settlementId,
        territoryId: prepared.row.territoryId,
        hexId: prepared.row.hexId,
        locationType: prepared.row.locationType,
        type: prepared.row.type,
        category: prepared.row.category,
        size: prepared.row.size,
        material: prepared.row.material,
        takesBuildingSlot: prepared.row.takesBuildingSlot,
        isOperational: prepared.row.isOperational,
        maintenanceState: prepared.row.maintenanceState,
        constructionTurnsRemaining: prepared.row.constructionTurnsRemaining,
        ownerGosId: prepared.row.ownerGosId,
        allottedGosId: prepared.row.allottedGosId,
        customDefinitionId: prepared.row.customDefinitionId,
      })
      .where(eq(buildings.id, input.buildingId))
      .run();

    return prepared;
  });
}
