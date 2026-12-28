import { beforeEach, describe, expect, it, vi } from 'vitest';

const authMocks = vi.hoisted(() => ({
  requireGM: vi.fn(),
  requireOwnedRealmAccess: vi.fn(),
  resolveSessionFromCookies: vi.fn(),
  isAuthError: vi.fn((error: unknown) => (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    !('code' in error)
  )),
}));

const actionMocks = vi.hoisted(() => ({
  createBuilding: vi.fn(),
  isRuleValidationError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'code' in error && 'status' in error),
}));

const dbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}));

vi.mock('@/lib/auth', () => authMocks);
vi.mock('@/server/services/rules-buildings', () => actionMocks);
vi.mock('@/server/services/rules-context', () => actionMocks);
vi.mock('@/db', () => ({
  db: {
    select: dbMocks.select,
    update: dbMocks.update,
    delete: dbMocks.delete,
  },
}));

import { DELETE, GET, PATCH, POST } from './route';

function mockSelectWhereOnce(result: unknown) {
  const where = vi.fn().mockResolvedValue(result);
  const from = vi.fn(() => ({ innerJoin: vi.fn(() => ({ where })), where }));
  dbMocks.select.mockReturnValueOnce({ from });
}

describe('GET /api/game/[gameId]/buildings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('includes standalone territory buildings in the game-wide listing', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    mockSelectWhereOnce([{ id: 'territory-1' }]);
    mockSelectWhereOnce([{ id: 'settlement-1', territoryId: 'territory-1' }]);
    mockSelectWhereOnce([
      { id: 'building-1', settlementId: 'settlement-1', territoryId: 'territory-1', type: 'Theatre' },
      { id: 'building-2', settlementId: null, territoryId: 'territory-1', type: 'Watchtower' },
    ]);

    const response = await GET(
      new Request('http://localhost/api/game/game-1/buildings'),
      { params: Promise.resolve({ gameId: 'game-1' }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      { id: 'building-1', settlementId: 'settlement-1', territoryId: 'territory-1', type: 'Theatre' },
      { id: 'building-2', settlementId: null, territoryId: 'territory-1', type: 'Watchtower' },
    ]);
  });
});

describe('POST /api/game/[gameId]/buildings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('passes the selected G.O.S. to the shared building creation service', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    actionMocks.createBuilding.mockResolvedValue({
      row: {
        id: 'building-1',
        type: 'Fort',
        locationType: 'settlement',
        settlementId: 'settlement-1',
        territoryId: 'territory-1',
        hexId: 'hex-1',
      },
      effectiveSize: 'Medium',
      constructionTurns: 3,
      cost: {
        base: 1500,
        surcharge: 0,
        total: 1500,
        usesTradeAccess: false,
      },
      notes: [],
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/buildings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settlementId: 'settlement-1',
        type: 'Fort',
        chargeGosId: 'gos-1',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(authMocks.requireGM).toHaveBeenCalledWith('game-1');
    expect(actionMocks.createBuilding).toHaveBeenCalledWith('game-1', {
      settlementId: 'settlement-1',
      type: 'Fort',
    }, { chargeGosId: 'gos-1' });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      id: 'building-1',
      type: 'Fort',
      size: 'Medium',
      locationType: 'settlement',
      settlementId: 'settlement-1',
      territoryId: 'territory-1',
      hexId: 'hex-1',
      constructionTurns: 3,
      cost: {
        base: 1500,
        surcharge: 0,
        total: 1500,
        usesTradeAccess: false,
      },
      notes: [],
    });
  });

  it('returns structured rule error responses', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    actionMocks.createBuilding.mockRejectedValue({
      message: 'Settlement has no free building slots',
      status: 409,
      code: 'building_slot_limit_exceeded',
      details: { settlementId: 'settlement-1' },
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/buildings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        settlementId: 'settlement-1',
        type: 'Theatre',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: 'Settlement has no free building slots',
      code: 'building_slot_limit_exceeded',
      details: { settlementId: 'settlement-1' },
    });
  });
});

describe('PATCH /api/game/[gameId]/buildings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockSelectGetOnce(result: unknown) {
    const get = vi.fn().mockResolvedValue(result);
    const where = vi.fn(() => ({ get }));
    const from = vi.fn(() => ({ innerJoin: vi.fn(() => ({ where })), where }));
    dbMocks.select.mockReturnValueOnce({ from });
  }

  it('allows players to assign G.O.S. ownership on buildings in their realm', async () => {
    authMocks.resolveSessionFromCookies.mockResolvedValue({
      gameId: 'game-1',
      role: 'player',
      realmId: 'realm-1',
    });
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });
    mockSelectGetOnce({
      id: 'building-1',
      settlementId: 'settlement-1',
      territoryId: 'territory-1',
    });
    mockSelectGetOnce({ realmId: 'realm-1', gameId: 'game-1' });
    mockSelectGetOnce({ gosId: 'gos-1' });

    const where = vi.fn();
    const set = vi.fn(() => ({ where }));
    dbMocks.update.mockReturnValueOnce({ set });

    const response = await PATCH(new Request('http://localhost/api/game/game-1/buildings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buildingId: 'building-1', ownerGosId: 'gos-1' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(authMocks.requireOwnedRealmAccess).toHaveBeenCalledWith('game-1', 'realm-1');
    expect(set).toHaveBeenCalledWith({ ownerGosId: 'gos-1' });
    expect(where).toHaveBeenCalled();
    expect(response.status).toBe(200);
  });

  it('prevents players from using the ownership path to edit building structure', async () => {
    authMocks.resolveSessionFromCookies.mockResolvedValue({
      gameId: 'game-1',
      role: 'player',
      realmId: 'realm-1',
    });

    const response = await PATCH(new Request('http://localhost/api/game/game-1/buildings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buildingId: 'building-1', type: 'Castle' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: 'Player building edits may only assign G.O.S. ownership or allotment',
    });
  });

  it('rejects GM PATCH for a building belonging to another game with 404', async () => {
    authMocks.resolveSessionFromCookies.mockResolvedValue({
      gameId: 'game-1',
      role: 'gm',
      realmId: null,
    });
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    mockSelectGetOnce({
      id: 'building-other',
      settlementId: 'settlement-other',
      territoryId: null,
    });
    mockSelectGetOnce(undefined);

    const response = await PATCH(new Request('http://localhost/api/game/game-1/buildings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buildingId: 'building-other', isOperational: false }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(404);
    expect(dbMocks.update).not.toHaveBeenCalled();
  });

  it('rejects GM DELETE for a building belonging to another game with 404', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    mockSelectGetOnce({
      id: 'building-other',
      settlementId: null,
      territoryId: 'territory-other',
    });
    mockSelectGetOnce(undefined);

    const response = await DELETE(new Request('http://localhost/api/game/game-1/buildings', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ buildingId: 'building-other' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(404);
    expect(dbMocks.delete).not.toHaveBeenCalled();
  });
});
