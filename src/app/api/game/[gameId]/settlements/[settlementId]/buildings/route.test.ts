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
  createBuilding: vi.fn(),
  prepareRealmBuildingCreation: vi.fn(),
  isRuleValidationError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'code' in error && 'status' in error),
}));

const dbMocks = vi.hoisted(() => {
  const get = vi.fn();
  const run = vi.fn();
  const where = vi.fn(() => ({ get }));
  const innerJoin = vi.fn(() => ({ where }));
  const from = vi.fn(() => ({ where, innerJoin }));
  const select = vi.fn(() => ({ from }));
  const deleteWhere = vi.fn(() => ({ run }));
  const deleteFn = vi.fn(() => ({ where: deleteWhere }));
  const getGame = vi.fn();
  const tx = { select: () => ({ from: () => ({ where: () => ({ get: getGame }) }) }) };
  const transaction = (run: (executor: typeof tx) => unknown) => run(tx);

  return {
    db: { select, delete: deleteFn, transaction },
    getGame,
    tx,
    get,
    run,
    where,
    innerJoin,
    from,
    select,
    deleteWhere,
    deleteFn,
  };
});

vi.mock('@/lib/auth', () => authMocks);
vi.mock('@/server/services/rules-buildings', () => actionMocks);
vi.mock('@/server/services/rules-context', () => actionMocks);
vi.mock('@/db', () => ({
  db: dbMocks.db,
}));

import { DELETE, POST } from './route';

describe('POST /api/game/[gameId]/settlements/[settlementId]/buildings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.get.mockReset();
    dbMocks.run.mockReset();
    dbMocks.where.mockReset();
    dbMocks.innerJoin.mockReset();
    dbMocks.from.mockReset();
    dbMocks.select.mockReset();
    dbMocks.deleteWhere.mockReset();
    dbMocks.deleteFn.mockReset();
    dbMocks.get.mockResolvedValue({
      id: 'settlement-1',
      realmId: 'realm-1',
      territoryId: 'territory-1',
    });
    dbMocks.where.mockImplementation(() => ({ get: dbMocks.get }));
    dbMocks.innerJoin.mockImplementation(() => ({ where: dbMocks.where }));
    dbMocks.from.mockImplementation(() => ({ where: dbMocks.where, innerJoin: dbMocks.innerJoin }));
    dbMocks.select.mockImplementation(() => ({ from: dbMocks.from }));
    dbMocks.deleteWhere.mockImplementation(() => ({ run: dbMocks.run }));
    dbMocks.deleteFn.mockImplementation(() => ({ where: dbMocks.deleteWhere }));
    dbMocks.getGame.mockReturnValue({ initState: 'parallel_final_setup' });
  });

  it.each([
    { role: 'player', initState: 'parallel_final_setup' },
    { role: 'gm', initState: 'active' },
  ])('charges treasury for construction by $role during $initState', async ({ role, initState }) => {
    dbMocks.getGame.mockReturnValue({ initState });
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role, realmId: 'realm-1' },
    });
    actionMocks.createBuilding.mockReturnValue({
      row: {
        id: 'building-1',
        type: 'Theatre',
        settlementId: 'settlement-1',
      },
      effectiveSize: 'Medium',
      constructionTurns: 2,
      cost: {
        base: 500,
        surcharge: 0,
        total: 500,
        usesTradeAccess: false,
      },
      notes: [],
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'Theatre' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1' }),
    });

    expect(authMocks.requireOwnedRealmAccess).toHaveBeenCalledWith('game-1', 'realm-1');
    expect(actionMocks.createBuilding).toHaveBeenCalledWith('game-1', {
      type: 'Theatre',
      settlementId: 'settlement-1',
    }, {
      database: dbMocks.tx,
      chargeTreasury: true,
    });
    expect(response.status).toBe(201);
  });

  it.each([
    { initState: 'active', error: 'Use Turn Actions in the Turn Report during active play' },
    { initState: 'completed', error: 'Direct player orders are only available during realm setup' },
  ])('rejects direct player construction during $initState', async ({ initState, error }) => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { role: 'player' },
    });
    dbMocks.getGame.mockReturnValue({ initState });

    const response = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings', {
      method: 'POST',
      body: JSON.stringify({ type: 'Theatre' }),
    }), { params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1' }) });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error });
    expect(actionMocks.createBuilding).not.toHaveBeenCalled();
  });

  it('returns insufficient treasury failures from the shared rules service', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });
    actionMocks.createBuilding.mockImplementation(() => {
      throw Object.assign(new Error('Realm treasury cannot afford this construction'), {
        status: 409,
        code: 'insufficient_treasury',
        details: { realmId: 'realm-1', treasury: 100, buildingCost: 500 },
      });
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'Theatre' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1' }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'Realm treasury cannot afford this construction',
      code: 'insufficient_treasury',
      details: { realmId: 'realm-1', treasury: 100, buildingCost: 500 },
    });
  });

  it('cancels an active construction order for the owning realm', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });
    dbMocks.get
      .mockResolvedValueOnce({
        id: 'settlement-1',
        realmId: 'realm-1',
        territoryId: 'territory-1',
      })
      .mockResolvedValueOnce({
        id: 'building-1',
        constructionTurnsRemaining: 2,
      });

    const response = await DELETE(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buildingId: 'building-1' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1' }),
    });

    expect(authMocks.requireOwnedRealmAccess).toHaveBeenCalledWith('game-1', 'realm-1');
    expect(dbMocks.deleteFn).toHaveBeenCalled();
    expect(dbMocks.run).toHaveBeenCalled();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ deleted: true });
  });

  it('rejects cancellation for completed buildings', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });
    dbMocks.get
      .mockResolvedValueOnce({
        id: 'settlement-1',
        realmId: 'realm-1',
        territoryId: 'territory-1',
      })
      .mockResolvedValueOnce({
        id: 'building-1',
        constructionTurnsRemaining: 0,
      });

    const response = await DELETE(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buildingId: 'building-1' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1' }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'Only active construction orders can be cancelled',
    });
  });

  it('rejects gmOverride or instant from non-GM callers with 403', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });

    const gmOverrideResponse = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'Theatre', gmOverride: true }),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1' }),
    });

    expect(gmOverrideResponse.status).toBe(403);
    expect(actionMocks.createBuilding).not.toHaveBeenCalled();

    const instantResponse = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'Theatre', instant: true }),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1' }),
    });

    expect(instantResponse.status).toBe(403);
    expect(actionMocks.createBuilding).not.toHaveBeenCalled();
  });

  it('returns 404 when settlement does not belong to the game', async () => {
    dbMocks.get.mockResolvedValueOnce(undefined);

    const response = await POST(new Request('http://localhost/api/game/game-1/settlements/other-settlement/buildings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'Theatre' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'other-settlement' }),
    });

    expect(response.status).toBe(404);
    expect(actionMocks.createBuilding).not.toHaveBeenCalled();
  });

  it('returns 400 on malformed JSON body', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1' }),
    });

    expect(response.status).toBe(400);
    expect(actionMocks.createBuilding).not.toHaveBeenCalled();
  });
});
