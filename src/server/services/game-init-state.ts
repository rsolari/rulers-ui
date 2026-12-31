import { and, eq, inArray } from 'drizzle-orm';
import { db, type DatabaseExecutor, type Transaction } from '@/db';
import {
  armies,
  games,
  gosRealmMemberships,
  nobles,
  playerSlots,
  realms,
  settlements,
  siegeUnits,
  troops,
} from '@/db/schema';
import type { GameInitState, GMSetupState, PlayerSetupState } from '@/domain/types';

const PLAYER_SETUP_REQUIREMENT_LABELS = {
  realmCreated: 'realm created',
  rulerCreated: 'ruler created',
  nobleSetupCompleted: 'noble setup completed',
  guildOrderSocietySetupCompleted: 'guild/order/society setup completed',
  startingArmyPresent: 'starting army present',
  settlementsPlacedNamed: 'settlements placed/named',
  economyInitialized: 'economy initialized',
} as const;

export interface PlayerSetupChecklist {
  realmCreated: boolean;
  rulerCreated: boolean;
  nobleSetupCompleted: boolean;
  guildOrderSocietySetupCompleted: boolean;
  startingArmyPresent: boolean;
  settlementsPlacedNamed: boolean;
  economyInitialized: boolean;
}

export interface PlayerSetupStatus {
  slotId: string;
  displayName: string | null;
  claimCode: string;
  territoryId: string;
  realmId: string | null;
  claimedAt: Date | null;
  setupState: PlayerSetupState;
  checklist: PlayerSetupChecklist;
  missingRequirements: string[];
}

type SettlementSetupRow = {
  id: string;
  name: string | null;
  size: string;
  isCapital?: boolean | null;
};

const PLACEHOLDER_SETTLEMENT_NAME = /^Settlement \d+$/i;

function hasNonEmptyName(value: string | null) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !PLACEHOLDER_SETTLEMENT_NAME.test(trimmed);
}

export function areSettlementsPlacedAndNamed(
  settlementRows: SettlementSetupRow[],
) {
  const hasNamedCityCapital = settlementRows.some((settlement) => (
    settlement.size === 'City'
    && hasNonEmptyName(settlement.name)
    && settlement.isCapital
  ));

  return settlementRows.length > 0
    && hasNamedCityCapital
    && settlementRows.every((settlement) => hasNonEmptyName(settlement.name));
}

function getMissingSetupRequirements(checklist: PlayerSetupChecklist) {
  return Object.entries(PLAYER_SETUP_REQUIREMENT_LABELS)
    .filter(([key]) => !checklist[key as keyof PlayerSetupChecklist])
    .map(([, label]) => label);
}

export function derivePlayerSetupState(args: {
  currentSetupState: PlayerSetupState;
  claimedAt?: Date | null;
  checklist: PlayerSetupChecklist;
}) {
  const { currentSetupState, claimedAt = null, checklist } = args;
  const isClaimed = currentSetupState !== 'unclaimed' || claimedAt !== null || checklist.realmCreated;

  if (!isClaimed) {
    return 'unclaimed';
  }

  if (!checklist.realmCreated) {
    return 'claimed';
  }

  if (!checklist.rulerCreated) {
    return 'realm_created';
  }

  if (getMissingSetupRequirements(checklist).length === 0) {
    return 'ready';
  }

  return 'ruler_created';
}

export function canPlayersJoin(initState: GameInitState) {
  return initState === 'player_invites_open'
    || initState === 'parallel_final_setup'
    || initState === 'ready_to_start';
}

export function deriveGameInitState(args: {
  currentInitState: GameInitState;
  gmSetupState: GMSetupState;
  playerSetupStates: PlayerSetupState[];
}) {
  const { currentInitState, gmSetupState, playerSetupStates } = args;

  if (currentInitState === 'active' || currentInitState === 'completed' || currentInitState === 'gm_world_setup') {
    return currentInitState;
  }

  const allPlayersReady = playerSetupStates.every((state) => state === 'ready');
  const hasStartedPlayerWork = playerSetupStates.some((state) => state !== 'unclaimed');
  const gmHasStartedFinalSetup = gmSetupState !== 'pending';

  if (gmSetupState === 'ready' && allPlayersReady) {
    return 'ready_to_start';
  }

  if (hasStartedPlayerWork || gmHasStartedFinalSetup) {
    return 'parallel_final_setup';
  }

  return 'player_invites_open';
}

type SetupSlot = Pick<typeof playerSlots.$inferSelect,
  'id' | 'claimCode' | 'territoryId' | 'realmId' | 'displayName' | 'claimedAt' | 'setupState'>;

function getPlayerSlots(gameId: string, database: DatabaseExecutor) {
  return database.select({
    id: playerSlots.id,
    claimCode: playerSlots.claimCode,
    territoryId: playerSlots.territoryId,
    realmId: playerSlots.realmId,
    displayName: playerSlots.displayName,
    claimedAt: playerSlots.claimedAt,
    setupState: playerSlots.setupState,
  }).from(playerSlots).where(eq(playerSlots.gameId, gameId)).all();
}

function getPlayerSetupStatuses(
  gameId: string,
  database: DatabaseExecutor,
  slots: SetupSlot[],
): PlayerSetupStatus[] {
  if (slots.length === 0) {
    return [];
  }

  const realmIds = slots.flatMap((slot) => slot.realmId ? [slot.realmId] : []);
  const territoryIds = [...new Set(slots.map((slot) => slot.territoryId))];

  const realmRows = realmIds.length > 0
    ? database.select({
      id: realms.id,
      treasury: realms.treasury,
      taxType: realms.taxType,
      rulerNobleId: realms.rulerNobleId,
    }).from(realms).where(and(eq(realms.gameId, gameId), inArray(realms.id, realmIds))).all()
    : [];
  const nobleRows = realmIds.length > 0
    ? database.select({ id: nobles.id, realmId: nobles.realmId })
      .from(nobles).where(inArray(nobles.realmId, realmIds)).all()
    : [];
  const gosRows = realmIds.length > 0
    ? database.select({ realmId: gosRealmMemberships.realmId })
      .from(gosRealmMemberships).where(inArray(gosRealmMemberships.realmId, realmIds)).all()
    : [];
  const armyRows = realmIds.length > 0
    ? database.select({ realmId: armies.realmId })
      .from(armies).where(inArray(armies.realmId, realmIds)).all()
    : [];
  const troopRows = realmIds.length > 0
    ? database.select({ realmId: troops.realmId })
      .from(troops).where(inArray(troops.realmId, realmIds)).all()
    : [];
  const siegeUnitRows = realmIds.length > 0
    ? database.select({ realmId: siegeUnits.realmId })
      .from(siegeUnits).where(inArray(siegeUnits.realmId, realmIds)).all()
    : [];
  const settlementRows = database.select({
    id: settlements.id,
    territoryId: settlements.territoryId,
    realmId: settlements.realmId,
    name: settlements.name,
    size: settlements.size,
    isCapital: settlements.isCapital,
  }).from(settlements).where(inArray(settlements.territoryId, territoryIds)).all();

  const realmById = new Map(realmRows.map((realm) => [realm.id, realm]));
  const rulerRealmIds = new Set(realmRows.filter((realm) => realm.rulerNobleId).map((realm) => realm.id));
  const supportingNobleRealmIds = new Set(
    nobleRows
      .filter((noble) => realmById.get(noble.realmId)?.rulerNobleId !== noble.id)
      .map((noble) => noble.realmId),
  );
  const gosRealmIds = new Set(gosRows.map((gos) => gos.realmId));
  const militaryRealmIds = new Set([
    ...armyRows.map((army) => army.realmId),
    ...troopRows.map((troop) => troop.realmId),
    ...siegeUnitRows.map((unit) => unit.realmId),
  ]);
  const settlementsBySlotKey = new Map<string, typeof settlementRows>();

  for (const settlement of settlementRows) {
    const key = `${settlement.territoryId}:${settlement.realmId ?? ''}`;
    const slotSettlements = settlementsBySlotKey.get(key) ?? [];
    slotSettlements.push(settlement);
    settlementsBySlotKey.set(key, slotSettlements);
  }

  return slots.map((slot) => {
    const slotSettlements = settlementsBySlotKey.get(`${slot.territoryId}:${slot.realmId ?? ''}`) ?? [];
    const realm = slot.realmId ? realmById.get(slot.realmId) : undefined;
    const settlementsPlacedNamed = areSettlementsPlacedAndNamed(slotSettlements);
    const checklist: PlayerSetupChecklist = {
      realmCreated: Boolean(slot.realmId && realm),
      rulerCreated: Boolean(slot.realmId && rulerRealmIds.has(slot.realmId)),
      nobleSetupCompleted: Boolean(slot.realmId && supportingNobleRealmIds.has(slot.realmId)),
      guildOrderSocietySetupCompleted: Boolean(slot.realmId && gosRealmIds.has(slot.realmId)),
      startingArmyPresent: Boolean(slot.realmId && militaryRealmIds.has(slot.realmId)),
      settlementsPlacedNamed,
      economyInitialized: Boolean(
        slot.realmId
        && realm
        && slotSettlements.length > 0
        && typeof realm.taxType === 'string'
        && realm.taxType.trim().length > 0
        && Number.isFinite(realm.treasury)
      ),
    };

    return {
      slotId: slot.id,
      displayName: slot.displayName,
      claimCode: slot.claimCode,
      territoryId: slot.territoryId,
      realmId: slot.realmId,
      claimedAt: slot.claimedAt,
      setupState: derivePlayerSetupState({
        currentSetupState: slot.setupState,
        claimedAt: slot.claimedAt,
        checklist,
      }),
      checklist,
      missingRequirements: getMissingSetupRequirements(checklist),
    };
  });
}

export function getGameSetupReadiness(gameId: string, database: DatabaseExecutor = db) {
  const game = database.select().from(games).where(eq(games.id, gameId)).get();
  if (!game) {
    return null;
  }

  const setupStatuses = getPlayerSetupStatuses(gameId, database, getPlayerSlots(gameId, database));
  const blockers = setupStatuses.filter((status) => status.setupState !== 'ready');

  return {
    game,
    gmReady: game.gmSetupState === 'ready',
    playerStatuses: setupStatuses,
    blockers,
    canStart: game.gmSetupState === 'ready' && blockers.length === 0,
  };
}

export function recomputeGameInitState(gameId: string, tx: Transaction) {
  const game = tx.select().from(games).where(eq(games.id, gameId)).get();
  if (!game) {
    return null;
  }

  if (game.initState === 'gm_world_setup' || game.initState === 'active' || game.initState === 'completed') {
    return game;
  }

  const slots = getPlayerSlots(gameId, tx);
  const setupStatuses = getPlayerSetupStatuses(gameId, tx, slots);
  for (const [index, status] of setupStatuses.entries()) {
    if (slots[index].setupState !== status.setupState) {
      tx.update(playerSlots)
        .set({ setupState: status.setupState })
        .where(eq(playerSlots.id, status.slotId))
        .run();
    }
  }

  const nextInitState = deriveGameInitState({
    currentInitState: game.initState,
    gmSetupState: game.gmSetupState,
    playerSetupStates: setupStatuses.map((status) => status.setupState),
  });

  if (nextInitState === game.initState) {
    return game;
  }

  return tx.update(games)
    .set({ initState: nextInitState })
    .where(eq(games.id, gameId))
    .returning()
    .get();
}

export function setGMSetupState(gameId: string, nextState: GMSetupState, tx: Transaction) {
  tx.update(games)
    .set({ gmSetupState: nextState })
    .where(eq(games.id, gameId))
    .run();

  return recomputeGameInitState(gameId, tx);
}
