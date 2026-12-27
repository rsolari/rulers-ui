import { and, eq, or } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db as defaultDb, type DatabaseExecutor } from '@/db';
import { armies, buildings, games, guildsOrdersSocieties, realms, settlements, territories, troops } from '@/db/schema';
import { TROOP_DEFS } from '@/domain/constants';
import { canRecruitTroop, getRecruitmentUpkeep, getRecruitPerSeason, getSettlementTroopCap } from '@/domain/recruitment';
import type { BuildingType, SettlementSize, TroopType } from '@/domain/types';
import { type IdGenerator, type CostSummary, RuleValidationError, loadRealmRuleAccess } from '@/server/services/rules-context';

interface TroopPreparationContext {
  gameId: string;
  realmId: string;
  localBuildings: BuildingType[];
  tradedBuildings: BuildingType[];
  armyId?: string | null;
  garrisonSettlementId?: string | null;
}

export interface PreparedTroopRecruitment {
  row: typeof troops.$inferInsert;
  cost: CostSummary;
}

interface CreateTroopInput {
  realmId?: string | null;
  type: string;
  armyId?: string | null;
  garrisonSettlementId?: string | null;
  recruitmentSettlementId?: string | null;
  instant?: boolean;
  gmOverride?: boolean;
}

function assertKnownTroopType(type: string): TroopType {
  if (!(type in TROOP_DEFS)) {
    throw new RuleValidationError('Unknown troop type', 400, 'unknown_troop_type', { type });
  }

  return type as TroopType;
}

export function prepareTroopRecruitment(
  input: CreateTroopInput,
  context: TroopPreparationContext,
  idGenerator: IdGenerator = uuid,
): PreparedTroopRecruitment {
  const troopType = assertKnownTroopType(input.type);

  if (context.armyId && context.garrisonSettlementId) {
    throw new RuleValidationError(
      'Troops cannot be assigned to both an army and a garrison at creation time',
      400,
      'troop_assignment_conflict',
    );
  }

  const recruitability = input.gmOverride
    ? { canRecruit: true, isTraded: false }
    : canRecruitTroop(troopType, context.localBuildings, context.tradedBuildings);
  if (!recruitability.canRecruit) {
    throw new RuleValidationError(
      `Missing recruitment prerequisite for ${troopType}`,
      409,
      'recruitment_prerequisite_unmet',
      { troopType, requiredBuildings: TROOP_DEFS[troopType].requires },
    );
  }

  const totalCost = input.gmOverride ? 0 : getRecruitmentUpkeep(troopType, recruitability.isTraded);
  const baseCost = input.gmOverride ? 0 : getRecruitmentUpkeep(troopType, false);
  const def = TROOP_DEFS[troopType];

  return {
    row: {
      id: idGenerator(),
      realmId: context.realmId,
      type: troopType,
      class: def.class,
      armourType: def.armourTypes[0],
      condition: 'Healthy',
      armyId: context.armyId ?? null,
      garrisonSettlementId: context.garrisonSettlementId ?? null,
      recruitmentTurnsRemaining: input.instant ? 0 : 1,
    },
    cost: {
      base: baseCost,
      surcharge: totalCost - baseCost,
      total: totalCost,
      usesTradeAccess: recruitability.isTraded,
    },
  };
}

export function createTroopRecruitment(
  gameId: string,
  input: CreateTroopInput,
  options: {
    database?: DatabaseExecutor;
    idGenerator?: IdGenerator;
    chargeGosId?: string | null;
  } = {},
) {
  const database = options.database ?? defaultDb;
  const realmId = input.realmId ?? null;

  if (!realmId) {
    throw new RuleValidationError('realmId required', 400, 'realm_required');
  }

  return database.transaction((tx) => {
    const game = tx.select({
      id: games.id,
      currentYear: games.currentYear,
      currentSeason: games.currentSeason,
    })
      .from(games)
      .where(eq(games.id, gameId))
      .get();

    if (!game) {
      throw new RuleValidationError('Game not found', 404, 'game_not_found', { gameId });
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

    const recruitmentSettlementId = input.recruitmentSettlementId ?? null;
    if (!recruitmentSettlementId) {
      throw new RuleValidationError(
        'recruitmentSettlementId required',
        400,
        'recruitment_settlement_required',
      );
    }

    const realmSettlements = tx.select({
      id: settlements.id,
      size: settlements.size,
      kind: settlements.kind,
    })
      .from(settlements)
      .innerJoin(territories, eq(settlements.territoryId, territories.id))
      .where(and(eq(settlements.realmId, realmId), eq(territories.gameId, gameId)))
      .all();

    const economicSettlements = realmSettlements.filter((settlement) => settlement.kind === 'settlement');
    const recruitmentSettlement = economicSettlements.find((settlement) => settlement.id === recruitmentSettlementId);
    if (!recruitmentSettlement) {
      throw new RuleValidationError(
        'Recruitment settlement not found for this realm',
        404,
        'recruitment_settlement_not_found',
        { settlementId: recruitmentSettlementId, realmId },
      );
    }

    if (!input.gmOverride) {
      const totalTroopCap = realmSettlements.reduce(
        (sum, settlement) => settlement.kind === 'settlement'
          ? sum + getSettlementTroopCap(settlement.size as SettlementSize)
          : sum,
        0,
      );
      const currentTroopCount = tx.select({ id: troops.id })
        .from(troops)
        .where(eq(troops.realmId, realmId))
        .all()
        .length;

      if (currentTroopCount >= totalTroopCap) {
        throw new RuleValidationError(
          'Realm has reached its troop support cap',
          409,
          'realm_troop_cap_exceeded',
          { realmId, currentTroopCount, totalTroopCap },
        );
      }

      const seasonalRecruitCap = getRecruitPerSeason(recruitmentSettlement.size as SettlementSize);
      const currentSeasonRecruitCount = tx.select({ id: troops.id })
        .from(troops)
        .where(and(
          eq(troops.recruitmentSettlementId, recruitmentSettlement.id),
          eq(troops.recruitmentYear, game.currentYear),
          eq(troops.recruitmentSeason, game.currentSeason),
        ))
        .all()
        .length;

      if (currentSeasonRecruitCount >= seasonalRecruitCap) {
        throw new RuleValidationError(
          'Settlement has reached its recruitment cap for the season',
          409,
          'settlement_recruitment_cap_exceeded',
          {
            settlementId: recruitmentSettlement.id,
            year: game.currentYear,
            season: game.currentSeason,
            currentSeasonRecruitCount,
            seasonalRecruitCap,
          },
        );
      }
    }

    const ruleAccess = loadRealmRuleAccess(tx, gameId, realmId);
    let armyId: string | null = null;
    let garrisonSettlementId: string | null = null;

    if (input.armyId) {
      const army = tx.select({ id: armies.id })
        .from(armies)
        .where(and(
          eq(armies.id, input.armyId),
          eq(armies.realmId, realmId),
        ))
        .get();

      if (!army) {
        throw new RuleValidationError('Army not found for this realm', 404, 'army_not_found', { armyId: input.armyId, realmId });
      }

      armyId = army.id;
    }

    if (input.garrisonSettlementId) {
      const settlement = tx.select({ id: settlements.id, kind: settlements.kind })
        .from(settlements)
        .innerJoin(territories, eq(settlements.territoryId, territories.id))
        .where(and(
          eq(settlements.id, input.garrisonSettlementId),
          eq(settlements.realmId, realmId),
          eq(territories.gameId, gameId),
        ))
        .get();

      if (!settlement) {
        throw new RuleValidationError(
          'Settlement not found for this realm',
          404,
          'garrison_settlement_not_found',
          { settlementId: input.garrisonSettlementId, realmId },
        );
      }

      if (settlement.kind === 'watchtower') {
        throw new RuleValidationError(
          'Watchtowers cannot hold a garrison',
          409,
          'watchtower_cannot_hold_garrison',
          { settlementId: input.garrisonSettlementId, realmId },
        );
      }

      garrisonSettlementId = settlement.id;
    }

    const prepared = prepareTroopRecruitment(input, {
      gameId,
      realmId,
      localBuildings: ruleAccess.localBuildings,
      tradedBuildings: ruleAccess.tradedBuildings,
      armyId,
      garrisonSettlementId,
    }, options.idGenerator);

    if (options.chargeGosId && input.gmOverride) {
      const actualCost = getRecruitmentUpkeep(prepared.row.type as TroopType, false);
      prepared.cost = {
        base: actualCost,
        surcharge: 0,
        total: actualCost,
        usesTradeAccess: false,
      };
    }

    const troopCost = prepared.cost.total;

    let chargingGos: { id: string; treasury: number } | null = null;
    if (options.chargeGosId) {
      const settlementWithOwner = tx.select({
        id: settlements.id,
        ownerGosId: settlements.ownerGosId,
      })
        .from(settlements)
        .where(eq(settlements.id, recruitmentSettlement.id))
        .get();

      const settlementOwnedByGos = settlementWithOwner?.ownerGosId === options.chargeGosId;
      const buildingPresence = !settlementOwnedByGos
        ? tx.select({ id: buildings.id })
          .from(buildings)
          .where(and(
            eq(buildings.settlementId, recruitmentSettlement.id),
            or(
              eq(buildings.ownerGosId, options.chargeGosId),
              eq(buildings.allottedGosId, options.chargeGosId),
            ),
          ))
          .get()
        : null;

      if (!settlementOwnedByGos && !buildingPresence) {
        throw new RuleValidationError(
          'G.O.S. has no presence (owned settlement or building) in the recruitment settlement',
          409,
          'gos_no_settlement_presence',
          { gosId: options.chargeGosId, settlementId: recruitmentSettlement.id },
        );
      }

      chargingGos = tx.select({ id: guildsOrdersSocieties.id, treasury: guildsOrdersSocieties.treasury })
        .from(guildsOrdersSocieties)
        .where(eq(guildsOrdersSocieties.id, options.chargeGosId))
        .get() ?? null;

      if (!chargingGos) {
        throw new RuleValidationError('G.O.S. not found', 404, 'gos_not_found', { gosId: options.chargeGosId });
      }

      if (chargingGos.treasury < troopCost) {
        throw new RuleValidationError(
          'G.O.S. treasury cannot afford this recruitment',
          409,
          'insufficient_gos_treasury',
          { gosId: options.chargeGosId, treasury: chargingGos.treasury, troopCost },
        );
      }
    } else if (realm.treasury < troopCost) {
      throw new RuleValidationError(
        'Realm treasury cannot afford this recruitment',
        409,
        'insufficient_treasury',
        { realmId, treasury: realm.treasury, troopCost },
      );
    }

    const row = {
      ...prepared.row,
      recruitmentSettlementId: recruitmentSettlement.id,
      recruitmentYear: game.currentYear,
      recruitmentSeason: game.currentSeason,
      gosId: chargingGos ? chargingGos.id : null,
    };

    if (chargingGos) {
      tx.update(guildsOrdersSocieties)
        .set({ treasury: chargingGos.treasury - troopCost })
        .where(eq(guildsOrdersSocieties.id, chargingGos.id))
        .run();
    } else {
      tx.update(realms)
        .set({ treasury: realm.treasury - troopCost })
        .where(eq(realms.id, realmId))
        .run();
    }

    tx.insert(troops).values(row).run();

    return {
      ...prepared,
      row,
    };
  });
}

export function prepareRealmTroopRecruitment(
  gameId: string,
  realmId: string,
  input: CreateTroopInput,
  options: { database?: DatabaseExecutor; idGenerator?: IdGenerator } = {},
) {
  const database = options.database ?? defaultDb;
  const recruitmentSettlementId = input.recruitmentSettlementId ?? null;

  if (!recruitmentSettlementId) {
    throw new RuleValidationError(
      'recruitmentSettlementId required',
      400,
      'recruitment_settlement_required',
    );
  }

  const realmSettlements = database.select({
    id: settlements.id,
    size: settlements.size,
    kind: settlements.kind,
  })
    .from(settlements)
    .where(eq(settlements.realmId, realmId))
    .all();

  const recruitmentSettlement = realmSettlements.find((settlement) => (
    settlement.id === recruitmentSettlementId && settlement.kind === 'settlement'
  ));
  if (!recruitmentSettlement) {
    throw new RuleValidationError(
      'Recruitment settlement not found for this realm',
      404,
      'recruitment_settlement_not_found',
      { settlementId: recruitmentSettlementId, realmId },
    );
  }

  const ruleAccess = loadRealmRuleAccess(database, gameId, realmId);
  let armyId: string | null = null;
  let garrisonSettlementId: string | null = null;

  if (input.armyId) {
    const army = database.select({ id: armies.id })
      .from(armies)
      .where(and(
        eq(armies.id, input.armyId),
        eq(armies.realmId, realmId),
      ))
      .get();

    if (!army) {
      throw new RuleValidationError('Army not found for this realm', 404, 'army_not_found', { armyId: input.armyId, realmId });
    }

    armyId = army.id;
  }

  if (input.garrisonSettlementId) {
    const settlement = database.select({ id: settlements.id, kind: settlements.kind })
      .from(settlements)
      .where(and(
        eq(settlements.id, input.garrisonSettlementId),
        eq(settlements.realmId, realmId),
      ))
      .get();

    if (!settlement) {
      throw new RuleValidationError(
        'Settlement not found for this realm',
        404,
        'garrison_settlement_not_found',
        { settlementId: input.garrisonSettlementId, realmId },
      );
    }

    if (settlement.kind === 'watchtower') {
      throw new RuleValidationError(
        'Watchtowers cannot hold a garrison',
        409,
        'watchtower_cannot_hold_garrison',
        { settlementId: input.garrisonSettlementId, realmId },
      );
    }

    garrisonSettlementId = settlement.id;
  }

  return prepareTroopRecruitment(input, {
    gameId,
    realmId,
    localBuildings: ruleAccess.localBuildings,
    tradedBuildings: ruleAccess.tradedBuildings,
    armyId,
    garrisonSettlementId,
  }, options.idGenerator);
}
