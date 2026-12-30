import { and, eq, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db as defaultDb, type DB, type DatabaseExecutor } from '@/db';
import { armies, buildings, economicEntries, economicSnapshots, games, realms, settlements, ships, siegeUnits, tradeRoutes, troops, turnActions, turnEvents, turnReports, turnResolutions } from '@/db/schema';
import { compareTurns, getNextSeason, SETTLEMENT_DATA } from '@/domain/constants';
import { createTurmoilReviewEventDraft, createWinterUnrestEventDraft, type TurmoilEventDraft } from '@/domain/turmoil-resolver';
import { projectEconomyForRealm, resolveEconomyForRealm, type EconomyLedgerEntry, type EconomyRealmInput, type EconomyResult } from '@/domain/economy';
import { parseJson } from '@/lib/json';
import { resolveTradeNetwork } from '@/domain/trade';
import { deriveReportStatus, resolveAutomatedFinancialAction } from '@/server/services/turn-report-financial-actions';
import { createTurnEventService } from '@/server/services/turn-event-service';
import type { FinancialAction, Season, SettlementSize, WinterUnrestLocationOption } from '@/domain/types';
import { creditGosTurnIncome } from '@/server/services/gos-income';
import { type LoadedEconomyState, loadGameEconomyState, loadProjectionTradeInputs } from '@/server/services/economy-state';

function getRealmOpenTurmoilEvent(eventRows: Array<typeof turnEvents.$inferSelect>, realmId: string) {
  return eventRows.find((event) =>
    event.realmId === realmId
    && event.status === 'open'
    && (event.kind === 'turmoil_review' || event.kind === 'winter_unrest'),
  ) ?? null;
}




const SETTLEMENT_GROWTH_ORDER: SettlementSize[] = ['Village', 'Town', 'City'];

interface EconomyValidationIssue {
  realmId: string | null;
  message: string;
}

interface EconomyTurnValidationResult {
  errors: EconomyValidationIssue[];
}

interface AdvanceGameTurnOptions {
  expectedYear?: number;
  expectedSeason?: Season;
  idempotencyKey?: string | null;
}

interface AdvanceGameTurnResult {
  resolvedYear: number;
  resolvedSeason: Season;
  year: number;
  season: Season;
  realmsResolved: number;
  idempotencyKey: string | null;
  replayed: boolean;
}

export class EconomyResolutionError extends Error {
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

export function isEconomyResolutionError(error: unknown): error is EconomyResolutionError {
  return error instanceof EconomyResolutionError;
}

function validateActionCost(
  realmId: string,
  action: FinancialAction,
  index: number,
  issues: EconomyValidationIssue[],
) {
  if (!Number.isInteger(action.cost) || (action.cost ?? 0) < 0) {
    issues.push({
      realmId,
      message: `Financial action ${index + 1} must use a non-negative integer cost.`,
    });
  }
}


function validateEconomyTurn(state: LoadedEconomyState): EconomyTurnValidationResult {
  const errors: EconomyValidationIssue[] = [];

  for (const event of state.invalidModifierEvents) {
    errors.push({
      realmId: event.realmId,
      message:
        `GM event "${event.description}" (${event.id}) uses an untyped mechanical effect. ` +
        'Economy resolution only accepts explicit typed modifier inputs.',
    });
  }

  for (const realm of state.economyRealms) {
    const actions = realm.report?.financialActions ?? [];
    const taxChangeCount = actions.filter((action) => action.type === 'taxChange').length;

    if (taxChangeCount > 1) {
      errors.push({
        realmId: realm.id,
        message: 'Only one tax change can be submitted in a turn.',
      });
    }

    for (const [index, action] of actions.entries()) {
      validateActionCost(realm.id, action, index, errors);


      if (action.type === 'taxChange') {
        if (action.taxType !== 'Tribute' && action.taxType !== 'Levy') {
          errors.push({
            realmId: realm.id,
            message: `Tax change action ${index + 1} must target Tribute or Levy.`,
          });
        }

        continue;
      }

      if (action.type === 'spending') {
        continue;
      }

      errors.push({
        realmId: realm.id,
        message: `Financial action ${index + 1} uses an unsupported type.`,
      });
    }
  }

  return { errors };
}


function formatProjectionResponse(
  result: EconomyResult,
  realm: EconomyRealmInput,
  openEvent: typeof turnEvents.$inferSelect | null,
) {
  return {
    realm: {
      id: realm.id,
      name: realm.name,
      taxType: realm.taxType,
      taxTypeApplied: result.taxTypeApplied,
      nextTaxType: result.nextTaxType,
    },
    openingTreasury: result.openingTreasury,
    projectedTreasury: result.closingTreasury,
    totalRevenue: result.totalRevenue,
    totalCosts: result.totalCosts,
    netChange: result.netChange,
    foodProduced: result.food.produced,
    foodNeeded: result.food.needed,
    foodSurplus: result.food.surplus,
    projectedTurmoil: result.turmoil.closing,
    buildingTurmoilReduction: result.turmoil.buildingReduction,
    turmoilBreakdown: result.turmoil.sources,
    openTurmoilEventId: openEvent?.id ?? null,
    winterUnrestPending: openEvent?.kind === 'winter_unrest',
    technicalKnowledge: result.technicalKnowledge,
    warnings: result.warnings,
    settlementBreakdown: result.settlementBreakdown,
    projectedLedgerEntries: result.ledgerEntries,
  };
}

function replayStoredTurnResolution(record: typeof turnResolutions.$inferSelect): AdvanceGameTurnResult {
  const { realmsResolved } = parseJson<Pick<AdvanceGameTurnResult, 'realmsResolved'>>(record.result, { realmsResolved: 0 });
  const { season, yearIncrement } = getNextSeason(record.season);
  return {
    resolvedYear: record.year,
    resolvedSeason: record.season,
    year: record.year + yearIncrement,
    season,
    realmsResolved,
    idempotencyKey: record.idempotencyKey,
    replayed: true,
  };
}

function getNextSettlementSize(size: SettlementSize): SettlementSize | null {
  const currentIndex = SETTLEMENT_GROWTH_ORDER.indexOf(size);
  if (currentIndex < 0 || currentIndex === SETTLEMENT_GROWTH_ORDER.length - 1) return null;
  return SETTLEMENT_GROWTH_ORDER[currentIndex + 1];
}

function buildWinterUnrestLocationOptions(realm: EconomyRealmInput): WinterUnrestLocationOption[] {
  return realm.settlements.map((settlement) => ({
    settlementId: settlement.id,
    settlementName: settlement.name,
    territoryId: settlement.territoryId ?? '',
    territoryName: realm.territories?.find((territory) => territory.id === settlement.territoryId)?.name ?? 'Unknown Territory',
  }));
}

function buildNextTurnTurmoilEventDraft(args: {
  gameId: string;
  nextYear: number;
  nextSeason: Season;
  realm: EconomyRealmInput;
  result: EconomyResult;
}): TurmoilEventDraft | null {
  if (args.result.turmoil.closing <= 0) {
    return null;
  }

  if (args.nextSeason === 'Winter') {
    return createWinterUnrestEventDraft({
      id: uuid(),
      gameId: args.gameId,
      year: args.nextYear,
      season: args.nextSeason,
      realmId: args.realm.id,
      realmName: args.realm.name,
      projectedTurmoil: args.result.turmoil.closing,
      turmoilBreakdown: args.result.turmoil.sources,
      locationOptions: buildWinterUnrestLocationOptions(args.realm),
    });
  }

  return createTurmoilReviewEventDraft({
    id: uuid(),
    gameId: args.gameId,
    year: args.nextYear,
    season: args.nextSeason,
    realmId: args.realm.id,
    realmName: args.realm.name,
    projectedTurmoil: args.result.turmoil.closing,
    buildingReduction: args.result.turmoil.buildingReduction,
    turmoilBreakdown: args.result.turmoil.sources,
  });
}

function resolveSettlementGrowth(
  database: DatabaseExecutor,
  settlementStates: Array<{ id: string; size: SettlementSize }>,
) {
  if (settlementStates.length === 0) return;

  const settlementIds = settlementStates.map((settlement) => settlement.id);
  const currentBuildings = database.select({
    settlementId: buildings.settlementId,
    takesBuildingSlot: buildings.takesBuildingSlot,
  }).from(buildings).where(inArray(buildings.settlementId, settlementIds)).all();

  const occupiedSlotsBySettlement = new Map<string, number>();
  for (const building of currentBuildings) {
    if (!building.settlementId || !building.takesBuildingSlot) continue;
    occupiedSlotsBySettlement.set(
      building.settlementId,
      (occupiedSlotsBySettlement.get(building.settlementId) ?? 0) + 1,
    );
  }

  for (const settlement of settlementStates) {
    const nextSize = getNextSettlementSize(settlement.size);
    if (!nextSize) continue;

    const occupiedSlots = occupiedSlotsBySettlement.get(settlement.id) ?? 0;
    const growthThreshold = SETTLEMENT_DATA[settlement.size].buildingSlots - 1;
    if (occupiedSlots < growthThreshold) continue;

    database.update(settlements)
      .set({ size: nextSize })
      .where(eq(settlements.id, settlement.id))
      .run();
  }
}

export function createEconomyService(database: DB = defaultDb) {
  function getEconomyProjection(gameId: string, realmId: string) {
    const state = loadGameEconomyState(database, gameId, undefined, false, realmId);
    if (!state) return null;
    const realm = state.economyRealms[0];
    if (!realm) {
      return {
        game: state.game,
        projection: null,
      };
    }

    const tradeResolution = resolveTradeNetwork(loadProjectionTradeInputs(database, gameId, realm), {
      currentYear: state.game.currentYear,
      currentSeason: state.game.currentSeason as Season,
    });
    const result = projectEconomyForRealm(
      realm,
      state.game.currentYear,
      state.game.currentSeason as Season,
      { tradeState: tradeResolution.realms[realm.id] },
    );

    return {
      game: state.game,
      projection: formatProjectionResponse(result, realm, getRealmOpenTurmoilEvent(state.eventRows, realm.id)),
    };
  }

  function getTradeRouteOverview(gameId: string) {
    const state = loadGameEconomyState(database, gameId);
    if (!state) return null;

    const tradeResolution = resolveTradeNetwork(state.economyRealms, {
      currentYear: state.game.currentYear,
      currentSeason: state.game.currentSeason as Season,
    });

    return state.tradeRouteRows.map((route) => ({
      ...route,
      productsExported1to2: JSON.stringify(tradeResolution.routes[route.id]?.productsExported1to2 ?? []),
      productsExported2to1: JSON.stringify(tradeResolution.routes[route.id]?.productsExported2to1 ?? []),
      protectedProducts: JSON.stringify(tradeResolution.routes[route.id]?.protectedProducts ?? []),
      importSelectionState: JSON.stringify(tradeResolution.routes[route.id]?.importSelectionState ?? []),
    }));
  }

  function getEconomyOverview(gameId: string) {
    const state = loadGameEconomyState(database, gameId);
    if (!state) return null;
    const tradeResolution = resolveTradeNetwork(state.economyRealms, {
      currentYear: state.game.currentYear,
      currentSeason: state.game.currentSeason as Season,
    });

    return {
      game: state.game,
      realms: state.economyRealms.map((realm) => {
        const result = projectEconomyForRealm(
          realm,
          state.game.currentYear,
          state.game.currentSeason as Season,
          { tradeState: tradeResolution.realms[realm.id] },
        );

        return {
          realmId: realm.id,
          realmName: realm.name,
          openingTreasury: result.openingTreasury,
          projectedRevenue: result.totalRevenue,
          projectedCosts: result.totalCosts,
          projectedTreasury: result.closingTreasury,
          foodSurplus: result.food.surplus,
          projectedTurmoil: result.turmoil.closing,
          buildingTurmoilReduction: result.turmoil.buildingReduction,
          turmoilBreakdown: result.turmoil.sources,
          openTurmoilEventId: getRealmOpenTurmoilEvent(state.eventRows, realm.id)?.id ?? null,
          winterUnrestPending: getRealmOpenTurmoilEvent(state.eventRows, realm.id)?.kind === 'winter_unrest',
          warnings: result.warnings,
          warningCount: result.warnings.length,
        };
      }),
    };
  }

  function getEconomyHistory(
    gameId: string,
    realmId: string,
    filters?: { year?: number; season?: Season },
  ) {
    const snapshotConditions = [
      eq(economicSnapshots.gameId, gameId),
      eq(economicSnapshots.realmId, realmId),
    ];

    if (filters?.year !== undefined) {
      snapshotConditions.push(eq(economicSnapshots.year, filters.year));
    }

    if (filters?.season !== undefined) {
      snapshotConditions.push(eq(economicSnapshots.season, filters.season));
    }

    const snapshots = database.select().from(economicSnapshots).where(and(...snapshotConditions)).all();
    snapshots.sort((a, b) => compareTurns(b, a));

    if (snapshots.length === 0) {
      return { snapshots: [] };
    }

    const snapshotIds = snapshots.map((snapshot) => snapshot.id);
    const entries = database.select().from(economicEntries).where(and(
      eq(economicEntries.gameId, gameId),
      eq(economicEntries.realmId, realmId),
      inArray(economicEntries.snapshotId, snapshotIds),
    )).all();
    const entriesBySnapshot = new Map<string, Array<typeof economicEntries.$inferSelect>>();
    for (const entry of entries) {
      const snapshotEntries = entriesBySnapshot.get(entry.snapshotId) ?? [];
      snapshotEntries.push(entry);
      entriesBySnapshot.set(entry.snapshotId, snapshotEntries);
    }

    return {
      snapshots: snapshots.map((snapshot) => ({
        ...snapshot,
        summary: parseJson<Record<string, unknown>>(snapshot.summary, {}),
        entries: (entriesBySnapshot.get(snapshot.id) ?? []).map((entry) => ({
          ...entry,
          metadata: parseJson<Record<string, unknown>>(entry.metadata, {}),
        })),
      })),
    };
  }

  function advanceGameTurn(gameId: string, options: AdvanceGameTurnOptions = {}): AdvanceGameTurnResult | null {
    return database.transaction((tx) => {
      const game = tx.select().from(games).where(eq(games.id, gameId)).get();
      if (!game) return null;
      const { expectedYear, expectedSeason, idempotencyKey } = options;
      if ((expectedYear === undefined) !== (expectedSeason === undefined)
        || (idempotencyKey && expectedYear === undefined)) {
        throw new EconomyResolutionError('Provide both expectedYear and expectedSeason to identify the turn.', 400, 'missing_expected_turn');
      }
      if (idempotencyKey) {
        const previous = tx.select().from(turnResolutions).where(and(
          eq(turnResolutions.gameId, gameId), eq(turnResolutions.idempotencyKey, idempotencyKey),
        )).get();
        if (previous) {
          if (previous.year === expectedYear && previous.season === expectedSeason) {
            return replayStoredTurnResolution(previous);
          }
          throw new EconomyResolutionError('This idempotency key belongs to another turn.', 409, 'idempotency_turn_conflict');
        }
      }
      const { currentYear, currentSeason } = game;
      if (expectedYear !== undefined && expectedSeason !== undefined
        && (expectedYear !== currentYear || expectedSeason !== currentSeason)) {
        const previous = !idempotencyKey && tx.select().from(turnResolutions).where(and(
          eq(turnResolutions.gameId, gameId), eq(turnResolutions.year, expectedYear), eq(turnResolutions.season, expectedSeason),
        )).get();
        if (previous) return replayStoredTurnResolution(previous);
        throw new EconomyResolutionError('The requested turn is no longer current.', 409, 'stale_turn_request', {
          expectedYear, expectedSeason, currentYear, currentSeason,
        });
      }
      if (game.initState !== 'active') {
        throw new EconomyResolutionError('Only active games can advance a turn.', 409, 'game_not_active');
      }
      const state = loadGameEconomyState(tx, gameId, ['submitted'], true)!;
      const unresolvedPolitical = state.actionRows.filter((action) => action.kind === 'political'
        && (action.status === 'submitted' || action.status === 'pending'));
      if (unresolvedPolitical.length > 0) {
        throw new EconomyResolutionError('Resolve submitted political actions before advancing.', 409, 'unresolved_political_actions', {
          actionIds: unresolvedPolitical.map((action) => action.id),
        });
      }

      const validation = validateEconomyTurn(state);
      if (validation.errors.length > 0) {
        throw new EconomyResolutionError(
          'Turn resolution contains invalid economy inputs.',
          400,
          'invalid_economy_inputs',
          {
            errors: validation.errors,
          },
        );
      }

      const chargedOrderEntries = new Map<string, EconomyLedgerEntry[]>();
      const orderRows = state.actionRows.filter((action) => action.kind === 'financial' && action.status === 'submitted')
        .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id));
      for (const action of orderRows) {
        const execution = resolveAutomatedFinancialAction(tx, gameId, action);
        if (!execution) continue;
        const { building, troop, ship, cost } = execution;
        if (building) state.buildingRows.push(building);
        if (troop) state.troopRows.push(troop);
        if (ship) state.shipRows.push(ship);
        if (cost === 0) continue;
        const entries = chargedOrderEntries.get(action.realmId) ?? [];
        entries.push({
          kind: 'cost',
          category: 'report-' + action.financialType,
          label: action.description || building?.type || troop?.type || ship?.type || 'Turn report order',
          amount: cost,
          settlementId: action.settlementId,
          buildingId: building?.id,
          troopId: troop?.id,
          shipId: ship?.id,
          reportId: action.turnReportId,
          metadata: { actionId: action.id },
        });
        chargedOrderEntries.set(action.realmId, entries);
      }

      // Settle against the opening state, folding the rules-backed charges into the ledger exactly once.
      const tradeResolution = resolveTradeNetwork(state.economyRealms, {
        currentYear,
        currentSeason,
      });

      const resolvedRealms = state.economyRealms.map((realm) => {
        const result = resolveEconomyForRealm(
          realm,
          currentYear,
          currentSeason,
          { tradeState: tradeResolution.realms[realm.id], chargedOrderEntries: chargedOrderEntries.get(realm.id) },
        );

        return { realm, result };
      });

      const { season: nextSeason, yearIncrement } = getNextSeason(currentSeason);
      const nextYear = currentYear + yearIncrement;
      const nextTurnEventDrafts: TurmoilEventDraft[] = [];

      for (const { realm, result } of resolvedRealms) {
        const snapshotId = uuid();
        tx.insert(economicSnapshots).values({
          id: snapshotId,
          gameId,
          realmId: realm.id,
          year: currentYear,
          season: currentSeason,
          openingTreasury: result.openingTreasury,
          totalRevenue: result.totalRevenue,
          totalCosts: result.totalCosts,
          netChange: result.netChange,
          closingTreasury: result.closingTreasury,
          taxTypeApplied: result.taxTypeApplied,
          summary: JSON.stringify({
            ...result.summary,
            warnings: result.warnings,
          }),
        }).run();

        for (const entry of result.ledgerEntries) {
          tx.insert(economicEntries).values({
            id: uuid(),
            snapshotId,
            gameId,
            realmId: realm.id,
            year: currentYear,
            season: currentSeason,
            kind: entry.kind,
            category: entry.category,
            label: entry.label,
            amount: entry.amount,
            settlementId: entry.settlementId ?? null,
            buildingId: entry.buildingId ?? null,
            troopId: entry.troopId ?? null,
            shipId: entry.shipId ?? null,
            siegeUnitId: entry.siegeUnitId ?? null,
            tradeRouteId: entry.tradeRouteId ?? null,
            reportId: entry.reportId ?? null,
            metadata: JSON.stringify(entry.metadata ?? {}),
          }).run();
        }

        tx.update(realms)
          .set({
            treasury: result.closingTreasury,
            taxType: result.nextTaxType,
            levyExpiresYear: result.levyExpiresYear,
            levyExpiresSeason: result.levyExpiresSeason,
            foodBalance: result.food.surplus,
            consecutiveFoodShortageSeasons: result.food.consecutiveShortageSeasons,
            consecutiveFoodRecoverySeasons: result.food.consecutiveRecoverySeasons,
            technicalKnowledge: result.technicalKnowledge,
            turmoilSources: result.turmoil.sources,
          })
          .where(eq(realms.id, realm.id))
          .run();

        const nextTurnEventDraft = buildNextTurnTurmoilEventDraft({
          gameId,
          nextYear,
          nextSeason,
          realm,
          result,
        });
        if (nextTurnEventDraft) {
          nextTurnEventDrafts.push(nextTurnEventDraft);
        }

        for (const buildingState of result.buildingStates) {
          tx.update(buildings)
            .set({
              isOperational: buildingState.isOperational,
              maintenanceState: buildingState.maintenanceState,
            })
            .where(eq(buildings.id, buildingState.buildingId))
            .run();
        }

      }

      const reportIds = new Set(state.reportRows.map((report) => report.id));

      for (const eventDraft of nextTurnEventDrafts) {
        tx.insert(turnEvents).values(eventDraft).run();
      }

      for (const building of state.buildingRows) {
        if (building.constructionTurnsRemaining <= 0) continue;
        const nextTurnsRemaining = Math.max(building.constructionTurnsRemaining - 1, 0);
        const completesNow = nextTurnsRemaining === 0 && building.originatingActionId;
        tx.update(buildings)
          .set({
            constructionTurnsRemaining: nextTurnsRemaining,
            isOperational: nextTurnsRemaining === 0 && building.maintenanceState !== 'suspended-unpaid',
          })
          .where(eq(buildings.id, building.id))
          .run();
        if (completesNow) {
          const action = tx.select().from(turnActions).where(eq(turnActions.id, building.originatingActionId!)).get();
          if (action && action.status === 'pending') {
            reportIds.add(action.turnReportId);
            tx.update(turnActions)
              .set({
                status: 'resolved',
                outcome: 'success',
                resolutionSummary: `${building.type} construction complete.`,
                executedAt: new Date(),
                executedBy: 'system',
                updatedAt: new Date(),
              })
              .where(eq(turnActions.id, action.id))
              .run();
            createTurnEventService().createEventInTransaction(tx, {
              gameId,
              year: currentYear,
              season: currentSeason,
              kind: 'construction_complete',
              actionId: action.id,
              causedByRealmId: action.realmId,
              audienceRealmIds: [action.realmId],
              outcome: 'success',
              title: `${building.type} construction complete`,
              description: `${building.type} construction is complete.`,
              autoGenerated: true,
              resolvedBy: 'system',
            });
          }
        }
      }

      for (const troop of state.troopRows) {
        if (troop.recruitmentTurnsRemaining <= 0) continue;
        const nextTurnsRemaining = Math.max(troop.recruitmentTurnsRemaining - 1, 0);
        tx.update(troops)
          .set({ recruitmentTurnsRemaining: nextTurnsRemaining })
          .where(eq(troops.id, troop.id))
          .run();
        if (nextTurnsRemaining === 0 && troop.originatingActionId) {
          const action = tx.select().from(turnActions).where(eq(turnActions.id, troop.originatingActionId)).get();
          if (action && action.status === 'pending') {
            reportIds.add(action.turnReportId);
            tx.update(turnActions)
              .set({
                status: 'resolved',
                outcome: 'success',
                resolutionSummary: `${troop.type} recruitment complete.`,
                executedAt: new Date(),
                executedBy: 'system',
                updatedAt: new Date(),
              })
              .where(eq(turnActions.id, action.id))
              .run();
            createTurnEventService().createEventInTransaction(tx, {
              gameId,
              year: currentYear,
              season: currentSeason,
              kind: 'recruit_complete',
              actionId: action.id,
              causedByRealmId: action.realmId,
              audienceRealmIds: [action.realmId],
              outcome: 'success',
              title: `${troop.type} recruitment complete`,
              description: `${troop.type} are ready for service.`,
              autoGenerated: true,
              resolvedBy: 'system',
            });
          }
        }
      }

      for (const ship of state.shipRows) {
        if (ship.constructionTurnsRemaining <= 0) continue;
        const nextTurnsRemaining = Math.max(ship.constructionTurnsRemaining - 1, 0);
        tx.update(ships)
          .set({ constructionTurnsRemaining: nextTurnsRemaining })
          .where(eq(ships.id, ship.id))
          .run();
        if (nextTurnsRemaining === 0 && ship.originatingActionId) {
          const action = tx.select().from(turnActions).where(eq(turnActions.id, ship.originatingActionId)).get();
          if (action && action.status === 'pending') {
            reportIds.add(action.turnReportId);
            tx.update(turnActions)
              .set({
                status: 'resolved',
                outcome: 'success',
                resolutionSummary: `${ship.type} construction complete.`,
                executedAt: new Date(),
                executedBy: 'system',
                updatedAt: new Date(),
              })
              .where(eq(turnActions.id, action.id))
              .run();
            createTurnEventService().createEventInTransaction(tx, {
              gameId,
              year: currentYear,
              season: currentSeason,
              kind: 'ship_complete',
              actionId: action.id,
              causedByRealmId: action.realmId,
              audienceRealmIds: [action.realmId],
              outcome: 'success',
              title: `${ship.type} construction complete`,
              description: `${ship.type} construction is complete.`,
              autoGenerated: true,
              resolvedBy: 'system',
            });
          }
        }
      }

      for (const army of state.armyRows) {
        if (army.movementTurnsRemaining <= 0) continue;

        const nextTurnsRemaining = Math.max(army.movementTurnsRemaining - 1, 0);
        const arrivesThisTurn = nextTurnsRemaining === 0 && army.destinationTerritoryId;

        tx.update(armies)
          .set({
            movementTurnsRemaining: nextTurnsRemaining,
            locationTerritoryId: arrivesThisTurn ? army.destinationTerritoryId! : army.locationTerritoryId,
            locationHexId: arrivesThisTurn ? army.destinationHexId : army.locationHexId,
            destinationTerritoryId: arrivesThisTurn ? null : army.destinationTerritoryId,
            destinationHexId: arrivesThisTurn ? null : army.destinationHexId,
          })
          .where(eq(armies.id, army.id))
          .run();
      }

      for (const unit of state.siegeUnitRows) {
        if (unit.constructionTurnsRemaining <= 0) continue;
        tx.update(siegeUnits)
          .set({ constructionTurnsRemaining: Math.max(unit.constructionTurnsRemaining - 1, 0) })
          .where(eq(siegeUnits.id, unit.id))
          .run();
      }

      resolveSettlementGrowth(
        tx,
        state.economyRealms.flatMap((realm) =>
          realm.settlements.map((settlement) => ({
            id: settlement.id,
            size: settlement.size,
          }))
        ),
      );

      for (const route of state.tradeRouteRows) {
        const resolvedRoute = tradeResolution.routes[route.id];
        tx.update(tradeRoutes)
          .set({
            productsExported1to2: JSON.stringify(resolvedRoute?.productsExported1to2 ?? []),
            productsExported2to1: JSON.stringify(resolvedRoute?.productsExported2to1 ?? []),
            protectedProducts: JSON.stringify(resolvedRoute?.protectedProducts ?? []),
            importSelectionState: JSON.stringify(resolvedRoute?.importSelectionState ?? []),
          })
          .where(eq(tradeRoutes.id, route.id))
          .run();
      }

      for (const action of state.actionRows) {
        if (action.status === 'draft') {
          tx.update(turnActions).set({
            status: 'resolved',
            outcome: 'void',
            resolutionSummary: 'Unsubmitted draft expired when the turn advanced.',
            executedAt: new Date(),
            executedBy: 'system',
            updatedAt: new Date(),
          }).where(eq(turnActions.id, action.id)).run();
          continue;
        }
        if (action.kind !== 'financial' || action.status !== 'submitted'
          || (action.financialType !== 'taxChange' && action.financialType !== 'spending')) continue;

        tx.update(turnActions)
          .set({
            status: 'resolved',
            outcome: 'success',
            resolutionSummary: action.resolutionSummary ?? 'Resolved automatically during economy turn advancement.',
            executedAt: new Date(),
            executedBy: action.executedBy ?? 'system',
            updatedAt: new Date(),
          })
          .where(eq(turnActions.id, action.id))
          .run();
      }

      for (const reportId of reportIds) {
        const reportActions = tx.select().from(turnActions).where(eq(turnActions.turnReportId, reportId)).all();
        tx.update(turnReports)
          .set({ status: deriveReportStatus(reportActions) })
          .where(eq(turnReports.id, reportId))
          .run();
      }

      creditGosTurnIncome(tx, state.guildIncomeByGos);

      tx.update(games)
        .set({
          currentSeason: nextSeason,
          currentYear: nextYear,
        })
        .where(eq(games.id, gameId))
        .run();

      const result: AdvanceGameTurnResult = {
        resolvedYear: currentYear,
        resolvedSeason: currentSeason,
        year: nextYear,
        season: nextSeason,
        realmsResolved: resolvedRealms.length,
        idempotencyKey: options.idempotencyKey ?? null,
        replayed: false,
      };

      tx.insert(turnResolutions).values({
        id: uuid(),
        gameId,
        year: currentYear,
        season: currentSeason,
        idempotencyKey: options.idempotencyKey ?? null,
        result: JSON.stringify(result),
      }).run();

      return result;
    });
  }

  return {
    getEconomyProjection,
    getTradeRouteOverview,
    getEconomyOverview,
    getEconomyHistory,
    advanceGameTurn,
  };
}

const economyService = createEconomyService();

export const getEconomyProjection = economyService.getEconomyProjection;
export const getTradeRouteOverview = economyService.getTradeRouteOverview;
export const getEconomyOverview = economyService.getEconomyOverview;
export const getEconomyHistory = economyService.getEconomyHistory;
export const advanceGameTurn = economyService.advanceGameTurn;
