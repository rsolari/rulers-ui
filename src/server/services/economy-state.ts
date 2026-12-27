import { and, eq, inArray, or } from 'drizzle-orm';
import { type DatabaseExecutor } from '@/db';
import { armies, buildings, games, guildsOrdersSocieties, gosRealmMemberships, industries, gosUnrestStates, nobles, nobleGrievances, realms, resourceSites, settlements, ships, siegeUnits, territories, tradeRoutes, troops, turnActions, turnEventAudiences, turnEvents, turnReports } from '@/db/schema';
import { BUILDING_DEFS } from '@/domain/constants';
import { parseStoredEconomicModifiers } from '@/domain/economic-modifiers';
import { buildRealmTurmoilSources } from '@/domain/turmoil-resolver';
import { getActiveGOSUnrestSources, type GOSUnrestState } from '@/lib/gos-unrest-service';
import { getActiveNobleGrievanceSources, type NobleGrievanceState } from '@/lib/noble-grievance-service';
import { mapTurnActionRowToFinancialAction } from '@/server/services/turn-financial-input';
import { type EconomyRealmInput } from '@/domain/economy';
import { getPaidEstateLevelsForRealm } from '@/server/services/governance';
import { parseJson } from '@/lib/json';
import type { FinancialAction, MonopolyProduct, ProtectedProduct, ResourceType, Season, TaxType, TradeImportSelection, ShipType, TurmoilSource } from '@/domain/types';
import { computeGuildIncomeMap } from '@/server/services/gos-income';
import { mapEventAudiences } from '@/server/services/turn-projections';

export interface InvalidModifierEvent {
  id: string;
  description: string;
  realmId: string | null;
}

export interface LoadedEconomyState {
  game: typeof games.$inferSelect;
  realmRows: Array<typeof realms.$inferSelect>;
  armyRows: Array<typeof armies.$inferSelect>;
  buildingRows: Array<typeof buildings.$inferSelect>;
  troopRows: Array<typeof troops.$inferSelect>;
  shipRows: Array<typeof ships.$inferSelect>;
  siegeUnitRows: Array<typeof siegeUnits.$inferSelect>;
  reportRows: Array<typeof turnReports.$inferSelect>;
  actionRows: Array<typeof turnActions.$inferSelect>;
  eventRows: Array<typeof turnEvents.$inferSelect>;
  tradeRouteRows: Array<typeof tradeRoutes.$inferSelect>;
  economyRealms: EconomyRealmInput[];
  invalidModifierEvents: InvalidModifierEvent[];
  guildIncomeByGos: Map<string, number>;
}

export function loadGameEconomyState(
  database: DatabaseExecutor,
  gameId: string,
  financialActionStatuses: Array<typeof turnActions.$inferSelect['status']> = ['draft', 'submitted', 'pending', 'resolved'],
  onlyEconomyActions = false,
): LoadedEconomyState | null {
  const game = database.select().from(games).where(eq(games.id, gameId)).get();
  if (!game) return null;
  const currentSeason = game.currentSeason as Season;

  const realmRows = database.select().from(realms).where(eq(realms.gameId, gameId)).all();
  const territoryRows = database.select().from(territories).where(eq(territories.gameId, gameId)).all();
  const territoryIds = territoryRows.map((territory) => territory.id);
  const realmIds = realmRows.map((realm) => realm.id);

  const settlementRows = territoryIds.length > 0
    ? database.select().from(settlements).where(inArray(settlements.territoryId, territoryIds)).all()
    : [];
  const settlementIds = settlementRows.map((settlement) => settlement.id);

  const buildingRows = settlementIds.length > 0 || territoryIds.length > 0
    ? database.select().from(buildings).where(
      settlementIds.length > 0 && territoryIds.length > 0
        ? or(
          inArray(buildings.settlementId, settlementIds),
          inArray(buildings.territoryId, territoryIds),
        )
        : settlementIds.length > 0
          ? inArray(buildings.settlementId, settlementIds)
          : inArray(buildings.territoryId, territoryIds),
    ).all()
    : [];

  const resourceSiteRows = territoryIds.length > 0
    ? database.select().from(resourceSites).where(inArray(resourceSites.territoryId, territoryIds)).all()
    : [];
  const resourceSiteIds = resourceSiteRows.map((resourceSite) => resourceSite.id);

  const industryRows = resourceSiteIds.length > 0
    ? database.select().from(industries).where(inArray(industries.resourceSiteId, resourceSiteIds)).all()
    : [];

  const troopRows = realmIds.length > 0
    ? database.select().from(troops).where(inArray(troops.realmId, realmIds)).all()
    : [];

  const armyRows = realmIds.length > 0
    ? database.select().from(armies).where(inArray(armies.realmId, realmIds)).all()
    : [];

  const shipRows = realmIds.length > 0
    ? database.select().from(ships).where(inArray(ships.realmId, realmIds)).all()
    : [];

  const siegeUnitRows = realmIds.length > 0
    ? database.select().from(siegeUnits).where(inArray(siegeUnits.realmId, realmIds)).all()
    : [];

  const nobleRows = realmIds.length > 0
    ? database.select().from(nobles).where(inArray(nobles.realmId, realmIds)).all()
    : [];

  const gosRows = realmIds.length > 0
    ? database.select({
      realmId: gosRealmMemberships.realmId,
      gos: guildsOrdersSocieties,
    })
      .from(gosRealmMemberships)
      .innerJoin(guildsOrdersSocieties, eq(gosRealmMemberships.gosId, guildsOrdersSocieties.id))
      .where(inArray(gosRealmMemberships.realmId, realmIds))
      .all()
    : [];
  const nobleGrievanceRows = realmIds.length > 0
    ? database.select().from(nobleGrievances).where(inArray(nobleGrievances.realmId, realmIds)).all()
    : [];
  const gosUnrestRows = realmIds.length > 0
    ? database.select().from(gosUnrestStates).where(inArray(gosUnrestStates.realmId, realmIds)).all()
    : [];

  const tradeRouteRows = database.select().from(tradeRoutes).where(eq(tradeRoutes.gameId, gameId)).all();

  const reportRows = database.select().from(turnReports).where(and(
    eq(turnReports.gameId, gameId),
    eq(turnReports.year, game.currentYear),
    eq(turnReports.season, currentSeason),
  )).all();
  const actionRows = database.select().from(turnActions).where(and(
    eq(turnActions.gameId, gameId),
    eq(turnActions.year, game.currentYear),
    eq(turnActions.season, currentSeason),
  )).all();
  const eventRows = database.select().from(turnEvents).where(and(
    eq(turnEvents.gameId, gameId),
    eq(turnEvents.year, game.currentYear),
    eq(turnEvents.season, currentSeason),
  )).all();
  const eventIds = eventRows.map((event) => event.id);
  const audiencesByEvent = eventIds.length > 0
    ? mapEventAudiences(database.select().from(turnEventAudiences).where(inArray(turnEventAudiences.eventId, eventIds)).all())
    : new Map<string, string[]>();

  const buildingsBySettlement = new Map<string, Array<typeof buildings.$inferSelect>>();
  const standaloneBuildingsByRealm = new Map<string, Array<typeof buildings.$inferSelect>>();
  const territoryById = new Map(territoryRows.map((territory) => [territory.id, territory]));
  for (const building of buildingRows) {
    if (building.settlementId) {
      const settlementBuildings = buildingsBySettlement.get(building.settlementId) ?? [];
      settlementBuildings.push(building);
      buildingsBySettlement.set(building.settlementId, settlementBuildings);
      continue;
    }

    if (!building.territoryId) continue;
    const territory = territoryById.get(building.territoryId);
    if (!territory?.realmId) continue;
    const realmBuildings = standaloneBuildingsByRealm.get(territory.realmId) ?? [];
    realmBuildings.push(building);
    standaloneBuildingsByRealm.set(territory.realmId, realmBuildings);
  }

  const industriesByResourceSite = new Map<string, typeof industries.$inferSelect>();
  for (const industry of industryRows) {
    if (!industriesByResourceSite.has(industry.resourceSiteId)) {
      industriesByResourceSite.set(industry.resourceSiteId, industry);
    }
  }

  const resourceSitesBySettlement = new Map<string, Array<typeof resourceSites.$inferSelect>>();
  for (const resourceSite of resourceSiteRows) {
    if (!resourceSite.settlementId) continue;
    const settlementResources = resourceSitesBySettlement.get(resourceSite.settlementId) ?? [];
    settlementResources.push(resourceSite);
    resourceSitesBySettlement.set(resourceSite.settlementId, settlementResources);
  }

  const settlementsByRealm = new Map<string, Array<typeof settlements.$inferSelect>>();
  const strongholdsByRealm = new Map<string, Array<typeof settlements.$inferSelect>>();
  for (const settlement of settlementRows) {
    if (!settlement.realmId) continue;
    if (settlement.kind !== 'settlement') {
      const realmStrongholds = strongholdsByRealm.get(settlement.realmId) ?? [];
      realmStrongholds.push(settlement);
      strongholdsByRealm.set(settlement.realmId, realmStrongholds);
      continue;
    }

    const realmSettlements = settlementsByRealm.get(settlement.realmId) ?? [];
    realmSettlements.push(settlement);
    settlementsByRealm.set(settlement.realmId, realmSettlements);
  }

  const troopsByRealm = new Map<string, Array<typeof troops.$inferSelect>>();
  for (const troop of troopRows) {
    const realmTroops = troopsByRealm.get(troop.realmId) ?? [];
    realmTroops.push(troop);
    troopsByRealm.set(troop.realmId, realmTroops);
  }

  const shipsByRealm = new Map<string, Array<typeof ships.$inferSelect>>();
  for (const ship of shipRows) {
    const realmShips = shipsByRealm.get(ship.realmId) ?? [];
    realmShips.push(ship);
    shipsByRealm.set(ship.realmId, realmShips);
  }

  const siegeUnitsByRealm = new Map<string, Array<typeof siegeUnits.$inferSelect>>();
  for (const unit of siegeUnitRows) {
    const realmUnits = siegeUnitsByRealm.get(unit.realmId) ?? [];
    realmUnits.push(unit);
    siegeUnitsByRealm.set(unit.realmId, realmUnits);
  }

  const noblesByRealm = new Map<string, Array<typeof nobles.$inferSelect>>();
  for (const noble of nobleRows) {
    const realmNobles = noblesByRealm.get(noble.realmId) ?? [];
    realmNobles.push(noble);
    noblesByRealm.set(noble.realmId, realmNobles);
  }

  const gosByRealm = new Map<string, Array<typeof guildsOrdersSocieties.$inferSelect>>();
  for (const gos of gosRows) {
    const realmGos = gosByRealm.get(gos.realmId) ?? [];
    realmGos.push(gos.gos);
    gosByRealm.set(gos.realmId, realmGos);
  }

  const reportsByRealm = new Map<string, typeof turnReports.$inferSelect>();
  for (const report of reportRows) {
    reportsByRealm.set(report.realmId, report);
  }

  const financialActionsByRealm = new Map<string, FinancialAction[]>();
  for (const action of actionRows) {
    if (action.kind !== 'financial') continue;
    if (!financialActionStatuses.includes(action.status)) continue;
    if (onlyEconomyActions && action.financialType !== 'taxChange' && action.financialType !== 'spending') continue;
    if (action.outcome === 'void' || action.outcome === 'failure') continue;
    if (
      (action.status === 'pending' || action.status === 'resolved')
      && (
        action.financialType === 'build'
        || action.financialType === 'recruit'
        || action.financialType === 'constructShip'
      )
    ) {
      continue;
    }

    const existing = financialActionsByRealm.get(action.realmId) ?? [];
    existing.push(mapTurnActionRowToFinancialAction(action));
    financialActionsByRealm.set(action.realmId, existing);
  }

  const modifiersByRealm = new Map<string, ReturnType<typeof parseStoredEconomicModifiers>>();
  const nobleSourcesByRealm = new Map<string, TurmoilSource[]>();
  const gosSourcesByRealm = new Map<string, TurmoilSource[]>();
  const invalidModifierEvents: InvalidModifierEvent[] = [];
  const globalModifiers = eventRows
    .filter((event) =>
      !event.realmId
      && (audiencesByEvent.get(event.id)?.length ?? 0) === 0
      && event.kind === 'gm_event'
      && event.status !== 'dismissed'
    )
    .flatMap((event) => {
      const rawEffect = event.mechanicalEffect?.trim();
      const modifiers = parseStoredEconomicModifiers(rawEffect, {
        description: event.description,
        idPrefix: event.id,
        originYear: event.year,
        originSeason: event.season as Season,
        linkedEntityType: 'event',
        linkedEntityId: event.id,
        autoGenerated: event.autoGenerated,
      });

      if (rawEffect && modifiers.length === 0) {
        invalidModifierEvents.push({
          id: event.id,
          description: event.description,
          realmId: null,
        });
      }

      return modifiers;
    });

  for (const realm of realmRows) {
    const grievanceSources = getActiveNobleGrievanceSources(
      nobleGrievanceRows
        .filter((row) => row.realmId === realm.id)
        .map((row) => ({
          id: row.id,
          realmId: row.realmId,
          nobleId: row.nobleId,
          kind: row.kind,
          severity: row.severity,
          sourceSettlementId: row.sourceSettlementId,
          sourceTitle: row.sourceTitle,
          notes: row.notes,
          startedYear: row.startedYear,
          startedSeason: row.startedSeason as Season,
          expiresYear: row.expiresYear,
          expiresSeason: row.expiresSeason as Season | null,
          resolvedAt: row.resolvedAt,
        }) satisfies NobleGrievanceState),
      game.currentYear,
      currentSeason,
    );
    const gosUnrestSources = getActiveGOSUnrestSources(
      gosUnrestRows
        .filter((row) => row.realmId === realm.id)
        .map((row) => ({
          id: row.id,
          realmId: row.realmId,
          gosId: row.gosId,
          kind: row.kind,
          severity: row.severity,
          notes: row.notes,
          startedYear: row.startedYear,
          startedSeason: row.startedSeason as Season,
          expiresYear: row.expiresYear,
          expiresSeason: row.expiresSeason as Season | null,
          resolvedAt: row.resolvedAt,
        }) satisfies GOSUnrestState),
      game.currentYear,
      currentSeason,
    );
    nobleSourcesByRealm.set(realm.id, grievanceSources);
    gosSourcesByRealm.set(realm.id, gosUnrestSources);
    const realmModifiers = eventRows
      .filter((event) => (
        event.kind === 'gm_event'
        && event.status !== 'dismissed'
        && (
          event.realmId === realm.id
          || (audiencesByEvent.get(event.id) ?? []).includes(realm.id)
        )
      ))
      .flatMap((event) => {
        const rawEffect = event.mechanicalEffect?.trim();
        const modifiers = parseStoredEconomicModifiers(rawEffect, {
          description: event.description,
          idPrefix: event.id,
          originYear: event.year,
          originSeason: event.season as Season,
          linkedEntityType: 'event',
          linkedEntityId: event.id,
          autoGenerated: event.autoGenerated,
        });

        if (rawEffect && modifiers.length === 0) {
          invalidModifierEvents.push({
            id: event.id,
            description: event.description,
            realmId: realm.id,
          });
        }

        return modifiers;
      });

    modifiersByRealm.set(realm.id, [...globalModifiers, ...realmModifiers]);
  }

  const guildIncomeByGos = computeGuildIncomeMap(database, gameId);

  const economyRealms: EconomyRealmInput[] = realmRows.map((realm) => {
    const realmSettlements = settlementsByRealm.get(realm.id) ?? [];
    const paidEstateByNobleId = getPaidEstateLevelsForRealm({
      realmRulerNobleId: realm.rulerNobleId,
      settlements: realmSettlements,
    });

    return {
      id: realm.id,
      name: realm.name,
      treasury: realm.treasury,
      taxType: realm.taxType as TaxType,
      levyExpiresYear: realm.levyExpiresYear,
      levyExpiresSeason: realm.levyExpiresSeason as Season | null,
      foodBalance: realm.foodBalance,
      consecutiveFoodShortageSeasons: realm.consecutiveFoodShortageSeasons,
      consecutiveFoodRecoverySeasons: realm.consecutiveFoodRecoverySeasons,
      technicalKnowledge: realm.technicalKnowledge,
      turmoilSources: buildRealmTurmoilSources({
        storedSources: realm.turmoilSources,
        nobleSources: nobleSourcesByRealm.get(realm.id),
        gosSources: gosSourcesByRealm.get(realm.id),
      }),
      traditions: realm.traditions,
      territories: territoryRows
        .filter((territory) => territory.realmId === realm.id)
        .map((territory) => ({
          id: territory.id,
          name: territory.name,
          foodCapBase: territory.foodCapBase,
          foodCapBonus: territory.foodCapBonus,
        })),
      settlements: realmSettlements.map((settlement) => ({
        id: settlement.id,
        name: settlement.name,
        kind: settlement.kind,
        size: settlement.size as EconomyRealmInput['settlements'][number]['size'],
        territoryId: settlement.territoryId,
        buildings: (buildingsBySettlement.get(settlement.id) ?? []).map((building) => ({
          id: building.id,
          type: building.type,
          size: building.size as EconomyRealmInput['settlements'][number]['buildings'][number]['size'],
          constructionTurnsRemaining: building.constructionTurnsRemaining,
          takesBuildingSlot: building.takesBuildingSlot,
          isOperational: building.isOperational,
          maintenanceState: building.maintenanceState,
          ownerGosId: building.ownerGosId,
          allottedGosId: building.allottedGosId,
          material: building.material,
        })),
        resourceSites: (resourceSitesBySettlement.get(settlement.id) ?? []).map((resourceSite) => {
          const industry = industriesByResourceSite.get(resourceSite.id);

          return {
            id: resourceSite.id,
            resourceType: resourceSite.resourceType,
            rarity: resourceSite.rarity,
            industry: industry
              ? {
                id: industry.id,
                outputProduct: industry.outputProduct,
                quality: industry.quality as 'Basic' | 'HighQuality',
                ingredients: parseJson<ResourceType[]>(industry.ingredients, []),
              }
              : null,
          };
        }),
      })),
      standaloneBuildings: [
        ...(standaloneBuildingsByRealm.get(realm.id) ?? []).map((building) => ({
          id: building.id,
          type: building.type,
          size: building.size as EconomyRealmInput['standaloneBuildings'][number]['size'],
          constructionTurnsRemaining: building.constructionTurnsRemaining,
          territoryId: building.territoryId!,
          territoryName: territoryById.get(building.territoryId!)?.name ?? 'Unknown Territory',
          ownerGosId: building.ownerGosId,
          allottedGosId: building.allottedGosId,
          material: building.material,
        })),
        ...(strongholdsByRealm.get(realm.id) ?? []).map((stronghold) => {
          const type: 'Fort' | 'Castle' | 'Watchtower' = stronghold.kind === 'watchtower'
            ? 'Watchtower'
            : stronghold.kind === 'castle'
              ? 'Castle'
              : 'Fort';
          const definition = BUILDING_DEFS[type];

          return {
            id: `stronghold:${stronghold.id}`,
            type,
            size: definition.size,
            constructionTurnsRemaining: 0,
            territoryId: stronghold.territoryId,
            territoryName: territoryById.get(stronghold.territoryId)?.name ?? 'Unknown Territory',
            ownerGosId: null,
            allottedGosId: null,
            material: type === 'Castle' ? 'Stone' as const : 'Timber' as const,
          };
        }),
      ],
    troops: (troopsByRealm.get(realm.id) ?? []).map((troop) => ({
      id: troop.id,
      type: troop.type as EconomyRealmInput['troops'][number]['type'],
      recruitmentTurnsRemaining: troop.recruitmentTurnsRemaining,
      })),
      ships: (shipsByRealm.get(realm.id) ?? []).map((ship) => ({
      id: ship.id,
      type: ship.type as ShipType,
      constructionTurnsRemaining: ship.constructionTurnsRemaining,
      })),
      siegeUnits: (siegeUnitsByRealm.get(realm.id) ?? []).map((unit) => ({
      id: unit.id,
      type: unit.type as EconomyRealmInput['siegeUnits'][number]['type'],
      constructionTurnsRemaining: unit.constructionTurnsRemaining,
      })),
    nobles: (noblesByRealm.get(realm.id) ?? []).map((noble) => ({
      id: noble.id,
      name: noble.name,
      estateLevel: paidEstateByNobleId.get(noble.id) ?? null,
      isPrisoner: noble.isPrisoner,
    })),
      tradeRoutes: tradeRouteRows
      .filter((route) => route.realm1Id === realm.id || route.realm2Id === realm.id)
      .map((route) => ({
        id: route.id,
        isActive: route.isActive,
        realm1Id: route.realm1Id,
        realm2Id: route.realm2Id,
        settlement1Id: route.settlement1Id,
        settlement2Id: route.settlement2Id,
        productsExported1to2: parseJson<ResourceType[]>(route.productsExported1to2, []),
        productsExported2to1: parseJson<ResourceType[]>(route.productsExported2to1, []),
        protectedProducts: parseJson<ProtectedProduct[]>(route.protectedProducts, []),
        importSelectionState: parseJson<TradeImportSelection[]>(route.importSelectionState, []),
      })),
    guildsOrdersSocieties: (gosByRealm.get(realm.id) ?? []).map((gos) => ({
      id: gos.id,
      name: gos.name,
      type: gos.type as EconomyRealmInput['guildsOrdersSocieties'][number]['type'],
      treasury: gos.treasury,
      creationSource: gos.creationSource,
      monopolyProduct: gos.monopolyProduct as MonopolyProduct | null,
      alcoveNames: parseJson<string[]>(gos.alcoveNames, []),
      centreNames: parseJson<string[]>(gos.centreNames, []),
      firstBuildingId: gos.firstBuildingId,
      // Attribute per-GOS income to its owning realm only, even for shared organizations.
      income: gos.ownerRealmId === realm.id ? (guildIncomeByGos.get(gos.id) ?? 0) : 0,
    })),
    seasonalModifiers: modifiersByRealm.get(realm.id) ?? [],
    report: reportsByRealm.has(realm.id)
      ? {
        id: reportsByRealm.get(realm.id)!.id,
        financialActions: financialActionsByRealm.get(realm.id) ?? [],
      }
      : null,
    };
  });

  return {
    game,
    realmRows,
    armyRows,
    buildingRows,
    troopRows,
    shipRows,
    siegeUnitRows,
    reportRows,
    actionRows,
    tradeRouteRows,
    eventRows,
    economyRealms,
    invalidModifierEvents,
    guildIncomeByGos,
  };
}
