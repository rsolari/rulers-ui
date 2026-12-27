import type { games, realms } from '@/db/schema';
import type { GameDto, RealmResponseDto } from '@/types/api';
import type { Season, TurmoilSource, TurnPhase } from '@/types/game';

type GameRecord = typeof games.$inferSelect;
type RealmRecord = typeof realms.$inferSelect;

export interface RealmOverviewDto {
  projectedTurmoil: number | null;
  buildingTurmoilReduction: number;
  turmoilBreakdown: TurmoilSource[];
  openTurmoilEventId: string | null;
  winterUnrestPending: boolean;
}

export interface ToRealmDtoOptions {
  canViewPrivate: boolean;
  capitalSettlementId?: string | null;
  overview?: RealmOverviewDto | null;
}

export function toPublicGame(game: GameRecord, role: 'gm' | 'player' | null): GameDto {
  return {
    id: game.id,
    name: game.name,
    initState: game.initState,
    gmSetupState: game.gmSetupState,
    currentYear: game.currentYear,
    currentSeason: game.currentSeason as Season,
    turnPhase: game.turnPhase as TurnPhase,
    createdAt: game.createdAt,
    ...(role === 'gm' ? { gmCode: game.gmCode } : {}),
  };
}

export function toRealmDto(realm: RealmRecord, options: ToRealmDtoOptions): RealmResponseDto {
  const capitalSettlementId = options.capitalSettlementId ?? null;

  if (options.canViewPrivate) {
    const overview = options.overview;
    return {
      ...realm,
      capitalSettlementId,
      projectedTurmoil: overview?.projectedTurmoil ?? null,
      buildingTurmoilReduction: overview?.buildingTurmoilReduction ?? 0,
      turmoilBreakdown: overview?.turmoilBreakdown ?? [],
      openTurmoilEventId: overview?.openTurmoilEventId ?? null,
      winterUnrestPending: overview?.winterUnrestPending ?? false,
    };
  }

  return {
    id: realm.id,
    gameId: realm.gameId,
    name: realm.name,
    governmentType: realm.governmentType,
    governanceState: realm.governanceState,
    rulerNobleId: realm.rulerNobleId,
    heirNobleId: realm.heirNobleId,
    actingRulerNobleId: realm.actingRulerNobleId,
    isNPC: realm.isNPC,
    color: realm.color,
    capitalSettlementId,
  };
}

export function sanitizeNobleForRole<T extends { gmStatusText?: string | null }>(
  noble: T,
  isGm: boolean,
): T {
  if (isGm) {
    return noble;
  }

  return {
    ...noble,
    gmStatusText: null,
  };
}
