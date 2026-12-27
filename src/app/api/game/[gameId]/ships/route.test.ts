import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => {
  const getGame = vi.fn();
  const tx = { select: () => ({ from: () => ({ where: () => ({ get: getGame }) }) }) };
  return {
    db: { select: vi.fn(), update: vi.fn(), transaction: (run: (executor: typeof tx) => unknown) => run(tx) },
    getGame,
    tx,
  };
});

vi.mock('@/db', () => ({
  db: dbMocks.db,
}));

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
    requireOwnedRealmAccess: vi.fn(),
    requireGM: vi.fn(),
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

vi.mock('@/lib/auth', () => authMocks);

const ruleActionMocks = vi.hoisted(() => ({
  createShipConstruction: vi.fn(),
  isRuleValidationError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'code' in error && 'status' in error),
}));

vi.mock('@/server/services/rules-naval', () => ruleActionMocks);
vi.mock('@/server/services/rules-context', () => ruleActionMocks);

const recomputeGameInitStateMock = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/game-init-state', () => ({
  recomputeGameInitState: recomputeGameInitStateMock,
}));

import { PATCH, POST } from './route';

function mockSelectAllOnce(result: unknown) {
  const all = vi.fn().mockResolvedValue(result);
  const where = vi.fn(() => ({ all }));
  const innerJoin = vi.fn(() => ({ where }));
  const from = vi.fn(() => ({ innerJoin, where }));
  dbMocks.db.select.mockReturnValueOnce({ from });
}

describe('/api/game/[gameId]/ships', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.requireOwnedRealmAccess.mockReset();
    authMocks.requireGM.mockReset();
    ruleActionMocks.createShipConstruction.mockReset();
    recomputeGameInitStateMock.mockReset();
    dbMocks.getGame.mockReturnValue({ initState: 'ready_to_start' });
  });

  it.each([
    { role: 'player', initState: 'ready_to_start' },
    { role: 'gm', initState: 'active' },
  ])('starts ship construction for $role during $initState', async ({ role, initState }) => {
    dbMocks.getGame.mockReturnValue({ initState });
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-player',
      session: { gameId: 'game-1', role, realmId: 'realm-player' },
    });
    ruleActionMocks.createShipConstruction.mockReturnValue({
      row: {
        id: 'ship-1',
        realmId: 'realm-player',
        type: 'Galley',
        class: 'Light',
        quality: 'Basic',
      },
      cost: {
        base: 250,
        surcharge: 0,
        total: 250,
        usesTradeAccess: false,
      },
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/ships', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        type: 'Galley',
        settlementId: 'settlement-1',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      id: 'ship-1',
      realmId: 'realm-player',
      type: 'Galley',
      class: 'Light',
      quality: 'Basic',
      cost: {
        base: 250,
        surcharge: 0,
        total: 250,
        usesTradeAccess: false,
      },
    });
    expect(ruleActionMocks.createShipConstruction).toHaveBeenCalledWith('game-1', {
      realmId: 'realm-player',
      type: 'Galley',
      settlementId: 'settlement-1',
    }, { database: dbMocks.tx });
    expect(recomputeGameInitStateMock).toHaveBeenCalledWith('game-1', dbMocks.tx);
  });

  it('rejects direct ship construction by active players', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-player',
      session: { role: 'player' },
    });
    dbMocks.getGame.mockReturnValue({ initState: 'active' });

    const response = await POST(new Request('http://localhost/api/game/game-1/ships', {
      method: 'POST',
      body: JSON.stringify({ type: 'Galley', settlementId: 'settlement-1' }),
    }), { params: Promise.resolve({ gameId: 'game-1' }) });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Use Turn Actions in the Turn Report during active play' });
    expect(ruleActionMocks.createShipConstruction).not.toHaveBeenCalled();
    expect(recomputeGameInitStateMock).not.toHaveBeenCalled();
  });

  it('surfaces rule validation failures as API errors', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-player',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-player' },
    });
    ruleActionMocks.createShipConstruction.mockImplementation(() => {
      throw Object.assign(new Error('Missing prerequisite for Galleon: Dockyard'), {
        status: 409,
        code: 'ship_prerequisite_unmet',
        details: { shipType: 'Galleon', missingPrerequisite: 'Dockyard' },
      });
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/ships', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        type: 'Galleon',
        settlementId: 'settlement-1',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'Missing prerequisite for Galleon: Dockyard',
      code: 'ship_prerequisite_unmet',
      details: { shipType: 'Galleon', missingPrerequisite: 'Dockyard' },
    });
    expect(recomputeGameInitStateMock).not.toHaveBeenCalled();
  });

  it('rejects non-GM callers passing gmOverride or instant with 403', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-player',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-player' },
    });

    const gmOverrideResponse = await POST(new Request('http://localhost/api/game/game-1/ships', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        type: 'Galley',
        settlementId: 'settlement-1',
        gmOverride: true,
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(gmOverrideResponse.status).toBe(403);
    expect(ruleActionMocks.createShipConstruction).not.toHaveBeenCalled();

    const instantResponse = await POST(new Request('http://localhost/api/game/game-1/ships', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        type: 'Galley',
        settlementId: 'settlement-1',
        instant: true,
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(instantResponse.status).toBe(403);
    expect(ruleActionMocks.createShipConstruction).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/game/[gameId]/ships', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not bulk-update ships that are not scoped to the route game', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    mockSelectAllOnce([]);

    const response = await PATCH(new Request('http://localhost/api/game/game-1/ships', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shipId: 'foreign-ship', condition: 'Ready' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(404);
    expect(dbMocks.db.update).not.toHaveBeenCalled();
  });
});
