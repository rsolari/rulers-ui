import type { GameDto } from '@/types/api';
import type { GameInitState, GMSetupState, PlayerSetupState } from '@/domain/types';

export type GameShellRole = 'gm' | 'player' | null;

export interface GameShellSessionDto {
  role: GameShellRole;
  gameId: string | null;
  realmId: string | null;
  initState: GameInitState | null;
  gmSetupState: GMSetupState | null;
  playerSetupState: PlayerSetupState | null;
  displayName: string | null;
  territoryId: string | null;
  claimCode: string | null;
}

export interface GameShellRealmDto {
  id: string;
  name: string;
  color: string | null;
  isNPC: boolean;
}

export interface GameShellSetupDto {
  canStartGame: boolean;
  claimedPlayerCount: number;
  readyPlayerCount: number;
  totalPlayerCount: number;
}

export interface GameShellDto {
  game: GameDto;
  session: GameShellSessionDto;
  activeRealmId: string | null;
  currentRealm: GameShellRealmDto | null;
  realms: GameShellRealmDto[];
  setup: GameShellSetupDto | null;
}
