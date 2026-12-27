import { and, eq, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db as defaultDb, type DB, type DatabaseExecutor } from '@/db';
import { actionComments, fleets, games, gosRealmMemberships, guildsOrdersSocieties, nobles, realms, settlements, territories, turnActions, turnEventAudiences, turnEvents, turnReports } from '@/db/schema';
import { BUILDING_DEFS, MAX_ACTION_WORDS_PER_TURN, SHIP_DEFS, TROOP_DEFS } from '@/domain/constants';
import { parseJson } from '@/lib/json';
import { deriveReportStatus } from '@/server/services/turn-report-financial-actions';
import { financialDraftFields, politicalDraftFields } from '@/lib/turn-action-input';
import { createTurnEventService } from '@/server/services/turn-event-service';
import type { ActionKind, ActionWord, BuildingLocationType, BuildingSize, BuildingType, FortificationMaterial, Season, ShipType, TaxType, TroopType } from '@/domain/types';
import type { ActionCommentCreateDto, CurrentTurnResponseDto, TurnActionCreateDto, TurnActionRecord, TurnActionUpdateDto, TurnEventRecord, TurnHistoryEntry, TurnSubmitResponseDto } from '@/types/turn';
import { ACTION_WORDS } from '@/domain/types';
import { mapEventAudiences, normalizeResolutionRolls, serializeAction, serializeComment, serializeEvent } from '@/server/services/turn-projections';
import { sortTurnsDescending, serializeReport, mapCommentsByAction, loadTurnBundles } from '@/server/services/turn-read-model';
import { getFinancialActionType } from '@/server/services/turn-financial-input';

type TurnActionRow = typeof turnActions.$inferSelect;
type ActionCommentRow = typeof actionComments.$inferSelect;

interface TurnActor {
  role: 'player' | 'gm';
  label: string;
}

import { TurnActionError } from '@/server/services/turn-errors';

function assertValidActionWords(words: unknown): ActionWord[] {
  if (!Array.isArray(words)) {
    throw new TurnActionError('Political actions must use an action word array.', 400, 'invalid_action_words');
  }

  const normalized = Array.from(new Set(words.map((value) => String(value)))) as ActionWord[];
  const validWords = new Set(ACTION_WORDS);

  for (const word of normalized) {
    if (!validWords.has(word)) {
      throw new TurnActionError('Political actions contain an unknown action word.', 400, 'invalid_action_word', {
        word,
      });
    }
  }

  return normalized;
}

function assertValidBuildingType(value: string | null | undefined) {
  if (!value) return null;
  if (!(value in BUILDING_DEFS)) {
    throw new TurnActionError('Unknown building type.', 400, 'invalid_building_type', { buildingType: value });
  }
  return value as BuildingType;
}

function assertValidBuildingLocationType(value: string | null | undefined) {
  if (!value) return null;
  if (value !== 'settlement' && value !== 'territory') {
    throw new TurnActionError('Unknown building location type.', 400, 'invalid_location_type', { locationType: value });
  }
  return value as BuildingLocationType;
}

function assertValidBuildingSize(value: string | null | undefined) {
  if (!value) return null;
  if (!['Tiny', 'Small', 'Medium', 'Large', 'Colossal'].includes(value)) {
    throw new TurnActionError('Unknown building size.', 400, 'invalid_building_size', { buildingSize: value });
  }
  return value as BuildingSize;
}

function assertValidMaterial(value: string | null | undefined) {
  if (!value) return null;
  if (value !== 'Timber' && value !== 'Stone') {
    throw new TurnActionError('Unknown fortification material.', 400, 'invalid_material', { material: value });
  }
  return value as FortificationMaterial;
}

function assertValidTroopType(value: string | null | undefined) {
  if (!value) return null;
  if (!(value in TROOP_DEFS)) {
    throw new TurnActionError('Unknown troop type.', 400, 'invalid_troop_type', { troopType: value });
  }
  return value as TroopType;
}

function assertValidShipType(value: string | null | undefined) {
  if (!value) return null;
  if (!(value in SHIP_DEFS)) {
    throw new TurnActionError('Unknown ship type.', 400, 'invalid_ship_type', { shipType: value });
  }
  return value as ShipType;
}

function assertValidTaxType(value: string | null | undefined) {
  if (!value) return null;
  if (value !== 'Tribute' && value !== 'Levy') {
    throw new TurnActionError('Unknown tax type.', 400, 'invalid_tax_type', { taxType: value });
  }
  return value as TaxType;
}

function normalizeDescription(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeNullableString(value: unknown) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeNullableBoolean(value: unknown) {
  return typeof value === 'boolean' ? value : null;
}

function normalizeNullableInteger(value: unknown) {
  if (value === undefined || value === null || value === '') return null;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(numeric) || numeric < 0) {
    throw new TurnActionError('Action values must use non-negative integers.', 400, 'invalid_integer_value');
  }
  return numeric;
}

function normalizeCost(value: unknown) {
  if (value === undefined) return 0;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(numeric) || numeric < 0) {
    throw new TurnActionError('Action cost must be a non-negative integer.', 400, 'invalid_cost');
  }
  return numeric;
}

function getSettlementIdsForRealm(database: DatabaseExecutor, realmId: string) {
  return new Set(
    database
      .select({ id: settlements.id })
      .from(settlements)
      .where(and(
        eq(settlements.realmId, realmId),
        eq(settlements.kind, 'settlement'),
      ))
      .all()
      .map((settlement) => settlement.id),
  );
}

function getTerritoryIdsForRealm(database: DatabaseExecutor, realmId: string) {
  return new Set(
    database
      .select({ id: territories.id })
      .from(territories)
      .where(eq(territories.realmId, realmId))
      .all()
      .map((territory) => territory.id),
  );
}

function assertSettlementOwnership(validSettlementIds: Set<string>, settlementId: string | null | undefined) {
  if (!settlementId) return;
  if (!validSettlementIds.has(settlementId)) {
    throw new TurnActionError(
      'Actions must target settlements owned by the acting realm.',
      400,
      'invalid_settlement_ownership',
      { settlementId },
    );
  }
}

function assertTerritoryOwnership(validTerritoryIds: Set<string>, territoryId: string | null | undefined) {
  if (!territoryId) return;
  if (!validTerritoryIds.has(territoryId)) {
    throw new TurnActionError(
      'Actions must target territories owned by the acting realm.',
      400,
      'invalid_territory_ownership',
      { territoryId },
    );
  }
}

function buildDraftFields(
  kind: ActionKind,
  input: TurnActionCreateDto | TurnActionUpdateDto,
  validSettlementIds: Set<string>,
  validTerritoryIds: Set<string>,
) {
  const description = normalizeDescription(input.description);

  if (kind === 'political') {
    const actionWords = input.actionWords ? assertValidActionWords(input.actionWords) : [];

    return {
      description,
      actionWords: JSON.stringify(actionWords),
      targetRealmId: normalizeNullableString(input.targetRealmId),
      assignedNobleId: normalizeNullableString(input.assignedNobleId),
      triggerCondition: normalizeNullableString(input.triggerCondition),
      financialType: null,
      buildingType: null,
      troopType: null,
      shipType: null,
      fleetId: null,
      settlementId: null,
      territoryId: null,
      material: null,
      wallSize: null,
      ownerGosId: null,
      allottedGosId: null,
      locationType: null,
      buildingSize: null,
      takesBuildingSlot: null,
      constructionTurns: null,
      taxType: null,
      technicalKnowledgeKey: null,
      cost: 0,
    };
  }

  const financialType = getFinancialActionType(input.financialType);
  if (!financialType) {
    throw new TurnActionError('Financial actions require a valid type.', 400, 'invalid_financial_type');
  }

  const buildingType = assertValidBuildingType(input.buildingType);
  const troopType = assertValidTroopType(input.troopType);
  const shipType = assertValidShipType(input.shipType);
  const settlementId = normalizeNullableString(input.settlementId);
  const fleetId = normalizeNullableString(input.fleetId);
  const territoryId = normalizeNullableString(input.territoryId);
  const material = assertValidMaterial(normalizeNullableString(input.material));
  const wallSize = assertValidBuildingSize(normalizeNullableString(input.wallSize));
  const locationType = assertValidBuildingLocationType(normalizeNullableString(input.locationType))
    ?? (territoryId ? 'territory' : 'settlement');
  const buildingSize = assertValidBuildingSize(normalizeNullableString(input.buildingSize));
  const taxType = assertValidTaxType(input.taxType);
  assertSettlementOwnership(validSettlementIds, settlementId);
  assertTerritoryOwnership(validTerritoryIds, territoryId);

  return {
    description,
    actionWords: JSON.stringify([]),
    targetRealmId: null,
    assignedNobleId: null,
    triggerCondition: null,
    financialType,
    buildingType: financialType === 'build' ? buildingType : null,
    troopType: financialType === 'recruit' ? troopType : null,
    shipType: financialType === 'constructShip' ? shipType : null,
    fleetId: financialType === 'constructShip' ? fleetId : null,
    settlementId: financialType === 'build' || financialType === 'recruit' || financialType === 'constructShip' ? settlementId : null,
    territoryId: financialType === 'build' ? territoryId : null,
    material: financialType === 'build' ? material : null,
    wallSize: financialType === 'build' ? wallSize : null,
    ownerGosId: financialType === 'build' ? normalizeNullableString(input.ownerGosId) : null,
    allottedGosId: financialType === 'build' ? normalizeNullableString(input.allottedGosId) : null,
    locationType: financialType === 'build' ? locationType : null,
    buildingSize: financialType === 'build' ? buildingSize : null,
    takesBuildingSlot: financialType === 'build' ? normalizeNullableBoolean(input.takesBuildingSlot) : null,
    constructionTurns: financialType === 'build' ? normalizeNullableInteger(input.constructionTurns) : null,
    taxType: financialType === 'taxChange' ? taxType : null,
    technicalKnowledgeKey: financialType === 'build' || financialType === 'recruit' || financialType === 'constructShip'
      ? normalizeNullableString(input.technicalKnowledgeKey)
      : null,
    cost: normalizeCost(input.cost),
  };
}

function assertDraftReferences(
  database: DatabaseExecutor,
  gameId: string,
  realmId: string,
  kind: ActionKind,
  fields: Pick<TurnActionCreateDto, 'targetRealmId' | 'assignedNobleId' | 'fleetId' | 'ownerGosId' | 'allottedGosId'>,
) {
  if (kind === 'political') {
    if (fields.targetRealmId && !database.select({ id: realms.id }).from(realms).where(and(
      eq(realms.id, fields.targetRealmId), eq(realms.gameId, gameId),
    )).get()) {
      throw new TurnActionError('Target realm not found in this game.', 400, 'invalid_target_realm');
    }
    if (fields.assignedNobleId && !database.select({ id: nobles.id }).from(nobles).where(and(
      eq(nobles.id, fields.assignedNobleId), eq(nobles.realmId, realmId),
    )).get()) {
      throw new TurnActionError('Assigned noble must belong to the acting realm.', 400, 'invalid_assigned_noble');
    }
    return;
  }

  if (fields.fleetId && !database.select({ id: fleets.id }).from(fleets).where(and(
    eq(fleets.id, fields.fleetId), eq(fleets.realmId, realmId),
  )).get()) {
    throw new TurnActionError('Fleet must belong to the acting realm.', 400, 'invalid_fleet_ownership');
  }

  if (!fields.ownerGosId && !fields.allottedGosId) return;
  for (const gosId of new Set([fields.ownerGosId, fields.allottedGosId])) {
    if (!gosId) continue;
    const membership = database.select({ id: gosRealmMemberships.gosId }).from(gosRealmMemberships)
      .innerJoin(guildsOrdersSocieties, eq(guildsOrdersSocieties.id, gosRealmMemberships.gosId))
      .innerJoin(realms, eq(realms.id, guildsOrdersSocieties.ownerRealmId))
      .where(and(
        eq(gosRealmMemberships.gosId, gosId), eq(gosRealmMemberships.realmId, realmId), eq(realms.gameId, gameId),
      )).get();
    if (!membership) {
      throw new TurnActionError('Guild, order, or society must be affiliated with the acting realm.', 400, 'invalid_gos_ownership');
    }
  }
}

function assertDraftEditable(action: TurnActionRow, game: typeof games.$inferSelect, realmId: string | undefined) {
  if (action.realmId !== realmId) {
    throw new TurnActionError('Action not found.', 404, 'action_not_found');
  }

  if (action.year !== game.currentYear || action.season !== game.currentSeason) {
    throw new TurnActionError('Only current-turn actions can be edited.', 409, 'stale_turn_action');
  }

  if (action.status !== 'draft') {
    throw new TurnActionError('Only draft actions can be edited.', 409, 'action_not_editable');
  }
}

function assertCurrentPoliticalAction(action: TurnActionRow, game: typeof games.$inferSelect) {
  if (action.kind !== 'political') {
    throw new TurnActionError('Only political actions can be executed by the GM.', 409, 'invalid_action_kind');
  }

  if (action.status !== 'pending' && (action.year !== game.currentYear || action.season !== game.currentSeason)) {
    throw new TurnActionError('Only current-turn political actions can be executed.', 409, 'stale_turn_action');
  }

  if (action.status === 'draft') {
    throw new TurnActionError('Political actions must be submitted before GM execution.', 409, 'action_not_submitted');
  }
}

function assertTurnAggregateRules(actions: TurnActionRow[]) {
  const totalActionWords = actions
    .filter((action) => action.kind === 'political')
    .reduce((sum, action) => sum + parseJson<ActionWord[]>(action.actionWords, []).length, 0);

  if (totalActionWords > MAX_ACTION_WORDS_PER_TURN) {
    throw new TurnActionError(
      `A realm may only submit ${MAX_ACTION_WORDS_PER_TURN} total political action words per turn.`,
      400,
      'too_many_action_words',
    );
  }

  const taxChanges = actions.filter(
    (action) => action.kind === 'financial' && action.financialType === 'taxChange',
  ).length;

  if (taxChanges > 1) {
    throw new TurnActionError('A realm may only submit one tax change per turn.', 400, 'too_many_tax_changes');
  }
}

function assertSubmittableAction(
  action: TurnActionRow,
  validSettlementIds: Set<string>,
  validTerritoryIds: Set<string>,
) {
  if (action.kind === 'political') {
    if (parseJson<ActionWord[]>(action.actionWords, []).length === 0) {
      throw new TurnActionError('Political actions require at least one action word before submission.', 400, 'political_action_missing_words');
    }
    if (!action.description.trim()) {
      throw new TurnActionError('Political actions require a description before submission.', 400, 'political_action_missing_description');
    }
    return;
  }

  const financialType = getFinancialActionType(action.financialType);
  if (!financialType) {
    throw new TurnActionError('Financial actions require a valid type before submission.', 400, 'financial_action_missing_type');
  }

  assertSettlementOwnership(validSettlementIds, action.settlementId);
  assertTerritoryOwnership(validTerritoryIds, action.territoryId);

  if (financialType === 'build') {
    if (!assertValidBuildingType(action.buildingType)) {
      throw new TurnActionError('Build actions require a valid building type.', 400, 'build_action_missing_building');
    }
    const locationType = assertValidBuildingLocationType(action.locationType)
      ?? (action.territoryId ? 'territory' : 'settlement');

    if (locationType === 'territory') {
      if (!action.territoryId) {
        throw new TurnActionError('Territory build actions require a territory.', 400, 'build_action_missing_territory');
      }
      return;
    }

    if (!action.settlementId) {
      throw new TurnActionError('Settlement build actions require a settlement.', 400, 'build_action_missing_settlement');
    }
    return;
  }

  if (financialType === 'recruit') {
    if (!assertValidTroopType(action.troopType)) {
      throw new TurnActionError('Recruit actions require a valid troop type.', 400, 'recruit_action_missing_troop');
    }
    if (!action.settlementId) {
      throw new TurnActionError('Recruit actions require a settlement.', 400, 'recruit_action_missing_settlement');
    }
    return;
  }

  if (financialType === 'constructShip') {
    if (!assertValidShipType(action.shipType)) {
      throw new TurnActionError('Ship construction actions require a valid ship type.', 400, 'construct_ship_missing_ship');
    }
    if (!action.settlementId) {
      throw new TurnActionError('Ship construction actions require a settlement.', 400, 'construct_ship_missing_settlement');
    }
    return;
  }

  if (financialType === 'taxChange') {
    if (!assertValidTaxType(action.taxType)) {
      throw new TurnActionError('Tax change actions require Tribute or Levy.', 400, 'tax_change_missing_tax_type');
    }
    return;
  }

  if (!action.description.trim()) {
    throw new TurnActionError('Spending actions require a description before submission.', 400, 'spending_action_missing_description');
  }
}

function syncReportStatus(database: DatabaseExecutor, reportId: string) {
  const actions = database.select().from(turnActions).where(eq(turnActions.turnReportId, reportId)).all();
  const status = deriveReportStatus(actions);
  database.update(turnReports).set({ status }).where(eq(turnReports.id, reportId)).run();
  return status;
}


function getGame(database: DatabaseExecutor, gameId: string) {
  const game = database.select().from(games).where(eq(games.id, gameId)).get();
  if (!game) {
    throw new TurnActionError('Game not found.', 404, 'game_not_found');
  }
  return game;
}

function ensureCurrentTurnReport(
  database: DatabaseExecutor,
  gameId: string,
  realmId: string,
  currentYear: number,
  currentSeason: Season,
) {
  const existing = database
    .select()
    .from(turnReports)
    .where(and(
      eq(turnReports.gameId, gameId),
      eq(turnReports.realmId, realmId),
      eq(turnReports.year, currentYear),
      eq(turnReports.season, currentSeason),
    ))
    .get();

  if (existing) return existing;

  const report = {
    id: uuid(),
    gameId,
    realmId,
    year: currentYear,
    season: currentSeason,
    status: 'draft' as const,
    gmNotes: null,
  };

  database.insert(turnReports).values(report).run();
  return database.select().from(turnReports).where(eq(turnReports.id, report.id)).get()!;
}

function getActionOrThrow(database: DatabaseExecutor, gameId: string, actionId: string, realmId?: string) {
  const action = database
    .select()
    .from(turnActions)
    .where(and(eq(turnActions.id, actionId), eq(turnActions.gameId, gameId),
      realmId === undefined ? undefined : eq(turnActions.realmId, realmId)))
    .get();

  if (!action) {
    throw new TurnActionError('Action not found.', 404, 'action_not_found');
  }

  return action;
}

export function createTurnActionService(database: DB = defaultDb) {
  const turnEventsService = createTurnEventService(database);

  function getCurrentTurn(gameId: string, realmId?: string): CurrentTurnResponseDto {
    const game = getGame(database, gameId);
    const bundles = loadTurnBundles(database, gameId, game.currentYear, game.currentSeason as Season, realmId);

    if (realmId) {
      const [realmBundle] = bundles;
      return {
        game: {
          id: game.id,
          currentYear: game.currentYear,
          currentSeason: game.currentSeason as Season,
        },
        realm: realmBundle ?? {
          realmId,
          realmName: '',
          report: null,
          actions: [],
          events: [],
        },
        pendingFinancial: realmBundle ? turnEventsService.getPendingFinancialActionsForRealm(realmId) : [],
      };
    }

    return {
      game: {
        id: game.id,
        currentYear: game.currentYear,
        currentSeason: game.currentSeason as Season,
      },
      realms: bundles,
    };
  }

  function listCurrentActions(gameId: string, realmId: string) {
    const current = getCurrentTurn(gameId, realmId);
    if (!current.realm) {
      throw new TurnActionError('Realm not found.', 404, 'realm_not_found');
    }

    return current.realm;
  }

  function createAction(gameId: string, realmId: string, input: TurnActionCreateDto) {
    return database.transaction((tx) => {
      const game = getGame(tx, gameId);
      const report = ensureCurrentTurnReport(tx, gameId, realmId, game.currentYear, game.currentSeason as Season);
      const validSettlementIds = getSettlementIdsForRealm(tx, realmId);
      const validTerritoryIds = getTerritoryIdsForRealm(tx, realmId);
      const fields = buildDraftFields(input.kind, input, validSettlementIds, validTerritoryIds);
      assertDraftReferences(tx, gameId, realmId, input.kind, fields);
      const existingActions = tx.select().from(turnActions).where(eq(turnActions.turnReportId, report.id)).all();
      const sortOrder = existingActions.length === 0
        ? 0
        : Math.max(...existingActions.map((action) => action.sortOrder)) + 1;

      const created: typeof turnActions.$inferInsert = {
        id: uuid(),
        turnReportId: report.id,
        gameId,
        realmId,
        year: game.currentYear,
        season: game.currentSeason as Season,
        kind: input.kind,
        status: 'draft' as const,
        outcome: 'pending' as const,
        sortOrder,
        ...fields,
        resolutionSummary: null,
        resolutionRolls: '[]',
        submittedAt: null,
        submittedBy: null,
        executedAt: null,
        executedBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      tx.insert(turnActions).values(created).run();
      const postActions = [...existingActions, created as TurnActionRow];
      assertTurnAggregateRules(postActions);
      syncReportStatus(tx, report.id);

      const action = tx.select().from(turnActions).where(eq(turnActions.id, created.id)).get()!;
      return serializeAction(action, []);
    });
  }

  function updateAction(gameId: string, actionId: string, realmId: string | undefined, actor: TurnActor, input: TurnActionUpdateDto) {
    return database.transaction((tx) => {
      const game = getGame(tx, gameId);
      const action = getActionOrThrow(tx, gameId, actionId, realmId);

      if (actor.role === 'player') {
        assertDraftEditable(action, game, realmId);
        const kind = action.kind as ActionKind;
        const allowedFields = kind === 'political' ? politicalDraftFields : financialDraftFields;
        if (Object.keys(input).some((key) => !Object.hasOwn(allowedFields, key))) {
          throw new TurnActionError('Draft fields must match the action kind.', 400, 'invalid_draft_update');
        }

        const draft = {
          ...action,
          financialType: getFinancialActionType(action.financialType) ?? undefined,
          actionWords: kind === 'political' ? parseJson<ActionWord[]>(action.actionWords, []) : undefined,
          locationType: input.territoryId !== undefined ? null : action.locationType,
          ...input,
        };
        const validSettlementIds = getSettlementIdsForRealm(tx, action.realmId);
        const validTerritoryIds = getTerritoryIdsForRealm(tx, action.realmId);
        const fields = buildDraftFields(kind, draft, validSettlementIds, validTerritoryIds);
        assertDraftReferences(tx, gameId, action.realmId, kind, fields);

        tx.update(turnActions)
          .set({
            ...fields,
            updatedAt: new Date(),
          })
          .where(eq(turnActions.id, action.id))
          .run();

        const reportActions = tx.select().from(turnActions).where(eq(turnActions.turnReportId, action.turnReportId)).all();
        assertTurnAggregateRules(reportActions);
        syncReportStatus(tx, action.turnReportId);
      } else {
        assertCurrentPoliticalAction(action, game);

        const allowedKeys = new Set([
          'status',
          'outcome',
          'resolutionSummary',
          'resolutionRolls',
          'event',
          'abilityUsed',
          'abilityModifier',
          'nobleId',
          'audienceRealmIds',
          'eventTitle',
          'eventDescription',
          'eventKind',
        ]);
        for (const key of Object.keys(input)) {
          if (!allowedKeys.has(key)) {
            throw new TurnActionError('GM updates may only change execution fields.', 400, 'invalid_gm_action_update');
          }
        }

        const nextStatus = input.status ?? action.status;
        const nextOutcome = input.outcome ?? action.outcome;
        if (nextStatus === 'resolved' && nextOutcome === 'pending') {
          throw new TurnActionError('Resolved political actions require a non-pending outcome.', 400, 'missing_outcome');
        }

        tx.update(turnActions)
          .set({
            status: nextStatus,
            outcome: nextOutcome,
            resolutionSummary: input.resolutionSummary !== undefined
              ? normalizeNullableString(input.resolutionSummary) ?? null
              : action.resolutionSummary,
            resolutionRolls: input.resolutionRolls !== undefined
              ? JSON.stringify(normalizeResolutionRolls(input.resolutionRolls))
              : action.resolutionRolls,
            executedAt: nextStatus === 'resolved' ? new Date() : action.executedAt,
            executedBy: nextStatus === 'resolved' ? actor.label : action.executedBy,
            updatedAt: new Date(),
          })
          .where(eq(turnActions.id, action.id))
          .run();

        if (nextStatus === 'resolved' && action.status !== 'resolved') {
          const audienceRealmIds = input.audienceRealmIds?.length
            ? [...new Set(input.audienceRealmIds)]
            : action.targetRealmId && action.targetRealmId !== action.realmId
              ? [action.realmId, action.targetRealmId]
              : [action.realmId];
          if (tx.select({ id: realms.id }).from(realms).where(and(
            eq(realms.gameId, gameId), inArray(realms.id, audienceRealmIds),
          )).all().length !== audienceRealmIds.length) {
            throw new TurnActionError('Audience realms must belong to this game.', 400, 'invalid_event_audience');
          }
          if (input.nobleId && !tx.select({ id: nobles.id }).from(nobles)
            .innerJoin(realms, eq(realms.id, nobles.realmId))
            .where(and(eq(nobles.id, input.nobleId), eq(realms.gameId, gameId))).get()) {
            throw new TurnActionError('Resolution noble must belong to this game.', 400, 'invalid_resolution_noble');
          }
          turnEventsService.createEventInTransaction(tx, {
            gameId,
            year: game.currentYear,
            season: game.currentSeason as Season,
            kind: input.eventKind ?? 'action_resolution',
            actionId: action.id,
            causedByRealmId: action.realmId,
            audienceRealmIds,
            outcome: nextOutcome,
            rolls: input.resolutionRolls ? normalizeResolutionRolls(input.resolutionRolls) : normalizeResolutionRolls(parseJson(action.resolutionRolls, [])),
            abilityUsed: input.abilityUsed ?? null,
            abilityModifier: input.abilityModifier ?? null,
            nobleId: input.nobleId ?? action.assignedNobleId ?? null,
            title: input.eventTitle ?? input.event?.title ?? 'Action resolved',
            description: input.eventDescription ?? input.event?.description ?? input.resolutionSummary ?? action.resolutionSummary ?? action.description,
            payload: { sourceActionId: action.id },
            resolution: input.resolutionSummary ?? action.resolutionSummary ?? null,
            resolvedBy: actor.label,
          });
        }

        syncReportStatus(tx, action.turnReportId);
      }

      const updated = tx.select().from(turnActions).where(eq(turnActions.id, action.id)).get()!;
      const comments = tx.select().from(actionComments).where(eq(actionComments.actionId, updated.id)).all();
      return serializeAction(updated, comments.map(serializeComment));
    });
  }

  function deleteAction(gameId: string, actionId: string, realmId: string) {
    return database.transaction((tx) => {
      const game = getGame(tx, gameId);
      const action = getActionOrThrow(tx, gameId, actionId, realmId);
      assertDraftEditable(action, game, realmId);

      tx.delete(actionComments).where(eq(actionComments.actionId, action.id)).run();
      tx.delete(turnActions).where(eq(turnActions.id, action.id)).run();
      syncReportStatus(tx, action.turnReportId);
    });
  }

  function listComments(gameId: string, actionId: string, realmId?: string) {
    getActionOrThrow(database, gameId, actionId, realmId);

    return database
      .select()
      .from(actionComments)
      .where(eq(actionComments.actionId, actionId))
      .all()
      .map(serializeComment)
      .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  }

  function createComment(gameId: string, actionId: string, actor: TurnActor, body: ActionCommentCreateDto['body'], realmId?: string) {
    return database.transaction((tx) => {
      const action = getActionOrThrow(tx, gameId, actionId, realmId);

      const trimmedBody = normalizeDescription(body);
      if (!trimmedBody) {
        throw new TurnActionError('Comments may not be empty.', 400, 'empty_comment');
      }

      const created = {
        id: uuid(),
        actionId: action.id,
        authorRole: actor.role,
        authorLabel: actor.label,
        body: trimmedBody,
        createdAt: new Date(),
      };

      tx.insert(actionComments).values(created).run();
      return serializeComment(created as ActionCommentRow);
    });
  }

  function submitTurn(gameId: string, realmId: string, actor: TurnActor): TurnSubmitResponseDto {
    return database.transaction((tx) => {
      const game = getGame(tx, gameId);
      const report = ensureCurrentTurnReport(tx, gameId, realmId, game.currentYear, game.currentSeason as Season);
      const actions = tx.select().from(turnActions).where(eq(turnActions.turnReportId, report.id)).all();
      const validSettlementIds = getSettlementIdsForRealm(tx, realmId);
      const validTerritoryIds = getTerritoryIdsForRealm(tx, realmId);

      assertTurnAggregateRules(actions);
      for (const action of actions) {
        if (action.status === 'resolved' || action.status === 'pending') continue;
        assertSubmittableAction(action, validSettlementIds, validTerritoryIds);
        assertDraftReferences(tx, gameId, realmId, action.kind, action);
      }


      tx.update(turnActions)
        .set({
          status: 'submitted',
          submittedAt: new Date(),
          submittedBy: actor.label,
          updatedAt: new Date(),
        })
        .where(and(
          eq(turnActions.turnReportId, report.id),
          eq(turnActions.status, 'draft'),
        ))
        .run();

      syncReportStatus(tx, report.id);

      const updatedActions = tx.select().from(turnActions).where(eq(turnActions.turnReportId, report.id)).all();
      const actionIds = updatedActions.map((action) => action.id);
      const comments = actionIds.length > 0
        ? tx.select().from(actionComments).where(inArray(actionComments.actionId, actionIds)).all()
        : [];
      const commentsByAction = mapCommentsByAction(comments);
      const updatedReport = tx.select().from(turnReports).where(eq(turnReports.id, report.id)).get()!;

      return {
        report: serializeReport(updatedReport)!,
        actions: updatedActions
          .sort((left, right) => left.sortOrder - right.sortOrder)
          .map((action) => serializeAction(action, commentsByAction.get(action.id) ?? [])),
      };
    });
  }

  function getTurnHistory(gameId: string, realmId?: string) {
    const game = getGame(database, gameId);
    const reportConditions = [eq(turnReports.gameId, gameId)];
    if (realmId) {
      reportConditions.push(eq(turnReports.realmId, realmId));
    }

    const reportRows = database.select().from(turnReports).where(and(...reportConditions)).all()
      .filter((report) => report.year !== game.currentYear || report.season !== game.currentSeason);

    if (reportRows.length === 0) {
      return { history: [] as TurnHistoryEntry[] };
    }

    const reportIds = reportRows.map((report) => report.id);
    const realmIds = Array.from(new Set(reportRows.map((report) => report.realmId)));
    const realmRows = database.select().from(realms).where(and(eq(realms.gameId, gameId), inArray(realms.id, realmIds))).all();
    const actionRows = database.select().from(turnActions).where(and(
      eq(turnActions.gameId, gameId), inArray(turnActions.realmId, realmIds), inArray(turnActions.turnReportId, reportIds),
    )).all();
    const actionIds = actionRows.map((action) => action.id);
    const commentRows = actionIds.length > 0
      ? database.select().from(actionComments).where(inArray(actionComments.actionId, actionIds)).all()
      : [];

    const allEventRows = database.select().from(turnEvents).where(eq(turnEvents.gameId, gameId)).all()
      .filter((event) => event.year !== game.currentYear || event.season !== game.currentSeason);
    const eventIds = allEventRows.map((event) => event.id);
    const audiencesByEvent = eventIds.length > 0
      ? mapEventAudiences(database.select().from(turnEventAudiences).where(inArray(turnEventAudiences.eventId, eventIds)).all())
      : new Map<string, string[]>();

    const realmById = new Map(realmRows.map((realm) => [realm.id, realm]));
    const commentsByAction = mapCommentsByAction(commentRows);
    const actionsByReport = new Map<string, TurnActionRecord[]>();
    for (const action of actionRows) {
      const existing = actionsByReport.get(action.turnReportId) ?? [];
      existing.push(serializeAction(action, commentsByAction.get(action.id) ?? []));
      actionsByReport.set(action.turnReportId, existing);
    }

    const eventsByRealmTurn = new Map<string, TurnEventRecord[]>();
    for (const event of allEventRows) {
      const audienceRealmIds = audiencesByEvent.get(event.id) ?? (event.realmId ? [event.realmId] : []);
      const serialized = serializeEvent(event, audienceRealmIds);
      for (const audienceRealmId of audienceRealmIds) {
        const key = `${audienceRealmId}:${event.year}:${event.season}`;
        const existing = eventsByRealmTurn.get(key) ?? [];
        existing.push(serialized);
        eventsByRealmTurn.set(key, existing);
      }
    }

    const history = reportRows
      .slice()
      .sort((left, right) => sortTurnsDescending(
        { year: left.year, season: left.season as Season },
        { year: right.year, season: right.season as Season },
      ))
      .map((report) => ({
        realmId: report.realmId,
        realmName: realmById.get(report.realmId)?.name ?? 'Unknown Realm',
        report: serializeReport(report),
        actions: (actionsByReport.get(report.id) ?? []).sort((left, right) => left.sortOrder - right.sortOrder),
        events: eventsByRealmTurn.get(`${report.realmId}:${report.year}:${report.season}`) ?? [],
      }));

    return { history };
  }

  return {
    getCurrentTurn,
    listCurrentActions,
    createAction,
    updateAction,
    deleteAction,
    listComments,
    createComment,
    submitTurn,
    getTurnHistory,
  };
}

const turnActionService = createTurnActionService();

export const getCurrentTurn = turnActionService.getCurrentTurn;
export const listCurrentActions = turnActionService.listCurrentActions;
export const createAction = turnActionService.createAction;
export const updateAction = turnActionService.updateAction;
export const deleteAction = turnActionService.deleteAction;
export const listComments = turnActionService.listComments;
export const createComment = turnActionService.createComment;
export const submitTurn = turnActionService.submitTurn;
export const getTurnHistory = turnActionService.getTurnHistory;
