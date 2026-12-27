import type { GameInitState } from '@/domain/types';

export const GAME_STATUS_LABELS: Record<GameInitState, string> = {
  gm_world_setup: 'World setup',
  player_invites_open: 'Player invites open',
  parallel_final_setup: 'Final setup',
  ready_to_start: 'Ready to start',
  active: 'Active',
  completed: 'Completed',
};
