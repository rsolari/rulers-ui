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

  return {
    db: { select, delete: deleteFn },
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
vi.mock('@/lib/rules-action-service', () => actionMocks);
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
  });

  it('charges treasury for player-owned construction', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });
    actionMocks.createBuilding.mockResolvedValue({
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
      chargeTreasury: true,
    });
    expect(response.status).toBe(201);
  });

  it('returns insufficient treasury failures from the shared rules service', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });
    actionMocks.createBuilding.mockRejectedValue({
      message: 'Realm treasury cannot afford this construction',
      status: 409,
      code: 'insufficient_treasury',
      details: { realmId: 'realm-1', treasury: 100, buildingCost: 500 },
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
