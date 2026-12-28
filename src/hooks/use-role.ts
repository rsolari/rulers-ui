'use client';

import { useEffect, useState, useCallback } from 'react';
import type { GameInitState, GMSetupState, PlayerSetupState } from '@/domain/types';

type GameRole = 'gm' | 'player' | null;

interface RoleState {
  role: GameRole;
  gameId: string | null;
  realmId: string | null;
  initState: GameInitState | null;
  gmSetupState: GMSetupState | null;
  playerSetupState: PlayerSetupState | null;
  displayName: string | null;
  territoryId: string | null;
  claimCode: string | null;
  loading: boolean;
  refresh: () => void;
}

type SessionState = Omit<RoleState, 'refresh'>;

const initialState: SessionState = {
  role: null,
  gameId: null,
  realmId: null,
  initState: null,
  gmSetupState: null,
  playerSetupState: null,
  displayName: null,
  territoryId: null,
  claimCode: null,
  loading: true,
};

export function useRole(): RoleState {
  const [state, setState] = useState<SessionState>(initialState);
  const [refreshCounter, setRefreshCounter] = useState(0);

  const refresh = useCallback(() => {
    setRefreshCounter((count) => count + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function loadSession() {
      try {
        const response = await fetch('/api/auth/session', {
          signal: controller.signal,
          cache: 'no-store',
        });

        if (!response.ok) {
          throw new Error('Failed to fetch session');
        }

        const session = await response.json();
        setState({
          role: session.role ?? null,
          gameId: session.gameId ?? null,
          realmId: session.realmId ?? null,
          initState: session.initState ?? null,
          gmSetupState: session.gmSetupState ?? null,
          playerSetupState: session.playerSetupState ?? null,
          displayName: session.displayName ?? null,
          territoryId: session.territoryId ?? null,
          claimCode: session.claimCode ?? null,
          loading: false,
        });
      } catch {
        if (!controller.signal.aborted) {
          setState({ ...initialState, loading: false });
        }
      }
    }

    loadSession();

    return () => controller.abort();
  }, [refreshCounter]);

  return { ...state, refresh };
}
