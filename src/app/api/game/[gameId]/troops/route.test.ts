import { beforeEach, describe, expect, it, vi } from 'vitest';

const authMocks = vi.hoisted(() => {
  class AuthError extends Error {
    status: number;
    constructor(message: string, status = 403) {
      super(message);
      this.name = 'AuthError';
      this.status = status;
    }
  }
  return {
    AuthError,
    requireGM: vi.fn(),
    requireOwnedRealmAccess: vi.fn(),
    isAuthError: vi.fn((error: unknown) => (
      error instanceof AuthError || (
        typeof error === 'object' &&
        error !== null &&
        'status' in error &&
        !('code' in error)
      )
    )),
  };
});

const actionMocks = vi.hoisted(() => ({
  createTroopRecruitment: vi.fn(),
  isRuleValidationError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'code' in error && 'status' in error),
}));

const recomputeGameInitStateMock = vi.hoisted(() => vi.fn());

const dbMocks = vi.hoisted(() => {
  const getGame = vi.fn();
  const tx = { select: () => ({ from: () => ({ where: () => ({ get: getGame }) }) }) };
  return { select: vi.fn(), update: vi.fn(), getGame, tx };
});

vi.mock('@/lib/auth', () => authMocks);
vi.mock('@/server/services/rules-military', () => actionMocks);
vi.mock('@/server/services/rules-context', () => actionMocks);
vi.mock('@/server/services/game-init-state', () => ({
  recomputeGameInitState: recomputeGameInitStateMock,
}));
vi.mock('@/db', () => ({
  db: {
    select: dbMocks.select,
    update: dbMocks.update,
    transaction: (run: (tx: typeof dbMocks.tx) => unknown) => run(dbMocks.tx),
  },
}));

import { PATCH, POST } from './route';

function mockSelectAllOnce(result: unknown) {
  const all = vi.fn().mockResolvedValue(result);
  const where = vi.fn(() => ({ all }));
  const innerJoin = vi.fn(() => ({ where }));
  const from = vi.fn(() => ({ innerJoin, where }));
  dbMocks.select.mockReturnValueOnce({ from });
}

describe('POST /api/game/[gameId]/troops', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.getGame.mockReturnValue({ initState: 'parallel_final_setup' });
  });

  it.each([
    { role: 'player', initState: 'parallel_final_setup' },
    { role: 'gm', initState: 'active' },
  ])('creates troops for $role during $initState', async ({ role, initState }) => {
    dbMocks.getGame.mockReturnValue({ initState });
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realm: { id: 'realm-player' },
      realmId: 'realm-player',
      session: { gameId: 'game-1', role, realmId: 'realm-player' },
    });
    actionMocks.createTroopRecruitment.mockReturnValue({
      row: {
        id: 'troop-1',
        realmId: 'realm-player',
        type: 'Spearmen',
        class: 'Basic',
      },
      cost: {
        base: 250,
        surcharge: 0,
        total: 250,
        usesTradeAccess: false,
      },
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/troops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        type: 'Spearmen',
        recruitmentSettlementId: 'settlement-1',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(authMocks.requireOwnedRealmAccess).toHaveBeenCalledWith('game-1', 'realm-player');
    expect(actionMocks.createTroopRecruitment).toHaveBeenCalledWith('game-1', {
      realmId: 'realm-player',
      type: 'Spearmen',
      recruitmentSettlementId: 'settlement-1',
    }, { database: dbMocks.tx, chargeGosId: null });
    expect(recomputeGameInitStateMock).toHaveBeenCalledWith('game-1', dbMocks.tx);
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      id: 'troop-1',
      realmId: 'realm-player',
      type: 'Spearmen',
      class: 'Basic',
      cost: {
        base: 250,
        surcharge: 0,
        total: 250,
        usesTradeAccess: false,
      },
    });
  });

  it('rejects direct recruitment after a game starts, even with a stale setup session', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-player',
      session: { role: 'player', initState: 'ready_to_start' },
    });
    dbMocks.getGame.mockReturnValue({ initState: 'active' });

    const response = await POST(new Request('http://localhost/api/game/game-1/troops', {
      method: 'POST',
      body: JSON.stringify({ type: 'Spearmen', recruitmentSettlementId: 'settlement-1' }),
    }), { params: Promise.resolve({ gameId: 'game-1' }) });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Use Turn Actions in the Turn Report during active play' });
    expect(actionMocks.createTroopRecruitment).not.toHaveBeenCalled();
    expect(recomputeGameInitStateMock).not.toHaveBeenCalled();
  });

  it('maps shared rule validation errors to stable API error payloads', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realm: { id: 'realm-player' },
      realmId: 'realm-player',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-player' },
    });
    actionMocks.createTroopRecruitment.mockImplementation(() => {
      throw Object.assign(new Error('Missing recruitment prerequisite for Shieldbearers'), {
        status: 409,
        code: 'recruitment_prerequisite_unmet',
        details: { troopType: 'Shieldbearers' },
      });
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/troops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        type: 'Shieldbearers',
        recruitmentSettlementId: 'settlement-1',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'Missing recruitment prerequisite for Shieldbearers',
      code: 'recruitment_prerequisite_unmet',
      details: { troopType: 'Shieldbearers' },
    });
    expect(recomputeGameInitStateMock).not.toHaveBeenCalled();
  });

  it('rejects non-GM callers passing gmOverride or instant with 403', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realm: { id: 'realm-player' },
      realmId: 'realm-player',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-player' },
    });

    const gmOverrideResponse = await POST(new Request('http://localhost/api/game/game-1/troops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        type: 'Spearmen',
        recruitmentSettlementId: 'settlement-1',
        gmOverride: true,
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(gmOverrideResponse.status).toBe(403);
    expect(actionMocks.createTroopRecruitment).not.toHaveBeenCalled();

    const instantResponse = await POST(new Request('http://localhost/api/game/game-1/troops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        type: 'Spearmen',
        recruitmentSettlementId: 'settlement-1',
        instant: true,
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(instantResponse.status).toBe(403);
    expect(actionMocks.createTroopRecruitment).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/game/[gameId]/troops', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not bulk-update troops that are not scoped to the route game', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    mockSelectAllOnce([]);

    const response = await PATCH(new Request('http://localhost/api/game/game-1/troops', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ troopId: 'foreign-troop', condition: 'Healthy' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(404);
    expect(dbMocks.update).not.toHaveBeenCalled();
  });
});
