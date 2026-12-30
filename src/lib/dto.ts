import type { games, realms } from '@/db/schema';
import type { GameDto, RealmResponseDto } from '@/types/api';

type GameRecord = typeof games.$inferSelect;
type RealmRecord = typeof realms.$inferSelect;

export interface ToRealmDtoOptions {
  canViewPrivate: boolean;
  capitalSettlementId?: string | null;
}

export function toGameDto(game: GameRecord, isGm: boolean): GameDto {
  return {
    id: game.id,
    name: game.name,
    initState: game.initState,
    gmSetupState: game.gmSetupState,
    currentYear: game.currentYear,
    currentSeason: game.currentSeason,
    createdAt: game.createdAt?.toISOString() ?? null,
    ...(isGm ? { gmCode: game.gmCode } : {}),
  };
}

export function toRealmDto(realm: RealmRecord, options: ToRealmDtoOptions): RealmResponseDto {
  const capitalSettlementId = options.capitalSettlementId ?? null;

  if (options.canViewPrivate) {
    return { ...realm, capitalSettlementId };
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
