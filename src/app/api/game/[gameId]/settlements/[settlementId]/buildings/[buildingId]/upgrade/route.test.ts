import { beforeEach, describe, expect, it, vi } from 'vitest';

const authMocks = vi.hoisted(() => ({
  AuthError: class AuthError extends Error {
    constructor(message: string, public status = 403) { super(message); }
  },
  requireOwnedRealmAccess: vi.fn(),
  isAuthError: vi.fn((error: unknown) => (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    !('code' in error)
  )),
}));

const actionMocks = vi.hoisted(() => ({
  prepareRealmBuildingUpgrade: vi.fn(),
  upgradeBuilding: vi.fn(),
  isRuleValidationError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'code' in error && 'status' in error),
}));

const dbMocks = vi.hoisted(() => {
  const get = vi.fn();
  const where = vi.fn(() => ({ get }));
  const innerJoin = vi.fn(() => ({ where }));
  const from = vi.fn(() => ({ where, innerJoin }));
  const select = vi.fn(() => ({ from }));
  const getGame = vi.fn();
  const tx = { select: () => ({ from: () => ({ where: () => ({ get: getGame }) }) }) };
  const transaction = (run: (executor: typeof tx) => unknown) => run(tx);

  return {
    db: { select, transaction },
    getGame,
    tx,
    get,
    where,
    innerJoin,
    from,
    select,
  };
});

vi.mock('@/lib/auth', () => authMocks);
vi.mock('@/server/services/rules-buildings', () => actionMocks);
vi.mock('@/server/services/rules-context', () => actionMocks);
vi.mock('@/db', () => ({
  db: dbMocks.db,
}));

import { GET, POST } from './route';

describe('settlement building upgrade route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.get.mockReset();
    dbMocks.where.mockReset();
    dbMocks.innerJoin.mockReset();
    dbMocks.from.mockReset();
    dbMocks.select.mockReset();
    dbMocks.where.mockImplementation(() => ({ get: dbMocks.get }));
    dbMocks.innerJoin.mockImplementation(() => ({ where: dbMocks.where }));
    dbMocks.from.mockImplementation(() => ({ where: dbMocks.where, innerJoin: dbMocks.innerJoin }));
    dbMocks.select.mockImplementation(() => ({ from: dbMocks.from }));
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realmId: 'realm-1',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-1' },
    });
  });

  it('returns eligible upgrade options for an existing building', async () => {
    dbMocks.get
      .mockResolvedValueOnce({
        id: 'settlement-1',
        realmId: 'realm-1',
      })
      .mockResolvedValueOnce({
        id: 'building-1',
        type: 'Church',
        size: 'Medium',
      });

    actionMocks.prepareRealmBuildingUpgrade.mockReturnValue({
      effectiveSize: 'Large',
      cost: {
        total: 1500,
        usesTradeAccess: false,
      },
      constructionTurns: 1,
    });

    const response = await GET(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings/building-1/upgrade'), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1', buildingId: 'building-1' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      buildingId: 'building-1',
      currentType: 'Church',
      currentSize: 'Medium',
      options: [{
        targetType: 'Cathedral',
        targetSize: 'Large',
        canUpgrade: true,
        cost: 1500,
        constructionTurns: 1,
      }],
    });
    expect(actionMocks.prepareRealmBuildingUpgrade).toHaveBeenCalledWith('game-1', 'realm-1', {
      buildingId: 'building-1',
      targetType: 'Cathedral',
    });
  });

  it.each([
    { role: 'player', initState: 'parallel_final_setup' },
    { role: 'gm', initState: 'active' },
  ])('charges treasury for upgrades by $role during $initState', async ({ role, initState }) => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({ realmId: 'realm-1', session: { role } });
    dbMocks.getGame.mockReturnValue({ initState });
    dbMocks.get
      .mockResolvedValueOnce({
        id: 'settlement-1',
        realmId: 'realm-1',
      })
      .mockResolvedValueOnce({
        id: 'building-1',
      });

    actionMocks.upgradeBuilding.mockReturnValue({
      row: {
        id: 'building-1',
        type: 'Cathedral',
      },
      previousType: 'Church',
      previousSize: 'Medium',
      effectiveSize: 'Large',
      constructionTurns: 1,
      cost: {
        base: 1500,
        surcharge: 0,
        total: 1500,
        usesTradeAccess: false,
      },
      notes: [],
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings/building-1/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetType: 'Cathedral' }),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1', buildingId: 'building-1' }),
    });

    expect(response.status).toBe(200);
    expect(actionMocks.upgradeBuilding).toHaveBeenCalledWith('game-1', {
      buildingId: 'building-1',
      targetType: 'Cathedral',
    }, {
      database: dbMocks.tx,
      chargeTreasury: true,
    });
  });

  it('rejects upgrades by active players without presenting them as a turn action', async () => {
    dbMocks.getGame.mockReturnValue({ initState: 'active' });
    dbMocks.get
      .mockResolvedValueOnce({ id: 'settlement-1', realmId: 'realm-1' })
      .mockResolvedValueOnce({ id: 'building-1' });

    const response = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings/building-1/upgrade', {
      method: 'POST',
      body: JSON.stringify({ targetType: 'Cathedral' }),
    }), { params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1', buildingId: 'building-1' }) });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Only the GM may upgrade buildings during active play' });
    expect(actionMocks.upgradeBuilding).not.toHaveBeenCalled();
  });

  it('returns 400 when targetType is missing or malformed JSON is sent', async () => {
    dbMocks.get
      .mockResolvedValueOnce({ id: 'settlement-1', realmId: 'realm-1' })
      .mockResolvedValueOnce({ id: 'building-1' });

    const response = await POST(new Request('http://localhost/api/game/game-1/settlements/settlement-1/buildings/building-1/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }), {
      params: Promise.resolve({ gameId: 'game-1', settlementId: 'settlement-1', buildingId: 'building-1' }),
    });

    expect(response.status).toBe(400);
    expect(actionMocks.upgradeBuilding).not.toHaveBeenCalled();
  });
});
