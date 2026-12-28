import { beforeEach, describe, expect, it, vi } from 'vitest';

const authMocks = vi.hoisted(() => ({
  requireGM: vi.fn(),
  requireGameParticipant: vi.fn(),
  isAuthError: vi.fn((error: unknown) => (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    !('code' in error)
  )),
}));

const dbMocks = vi.hoisted(() => {
  const listQueue: unknown[] = [];
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => Promise.resolve(listQueue.shift() ?? [])),
    })),
  }));
  return { select, listQueue };
});

const actionMocks = vi.hoisted(() => ({
  createResourceSite: vi.fn(),
  isRuleValidationError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'code' in error && 'status' in error),
}));

vi.mock('@/lib/auth', () => ({
  ...authMocks,
  AuthError: class extends Error {
    constructor(message: string, readonly status = 403) {
      super(message);
    }
  },
}));
vi.mock('@/server/services/rules-trade', () => actionMocks);
vi.mock('@/server/services/rules-context', () => actionMocks);
vi.mock('@/db', () => ({
  db: {
    select: dbMocks.select,
  },
}));

import { GET, POST } from './route';

describe('GET /api/game/[gameId]/resources', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.listQueue.length = 0;
  });

  it('rejects non-GM requests for another realm', async () => {
    authMocks.requireGameParticipant.mockResolvedValue({
      game: { id: 'game-1' },
      isGm: false,
      realmId: 'realm-1',
    });

    const response = await GET(new Request('http://localhost/api/game/game-1/resources?realmId=realm-2'), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Realm ownership required' });
    expect(dbMocks.select).not.toHaveBeenCalled();
  });

  it('returns scoped resources for a player without explicit realmId', async () => {
    authMocks.requireGameParticipant.mockResolvedValue({
      game: { id: 'game-1' },
      isGm: false,
      realmId: 'realm-1',
    });
    dbMocks.listQueue.push(
      [{ id: 'territory-1', gameId: 'game-1', realmId: 'realm-1' }],
      [{ id: 'resource-1', territoryId: 'territory-1', resourceType: 'Gold', rarity: 'Luxury' }],
    );

    const response = await GET(new Request('http://localhost/api/game/game-1/resources'), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(authMocks.requireGameParticipant).toHaveBeenCalledWith('game-1');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      { id: 'resource-1', territoryId: 'territory-1', resourceType: 'Gold', rarity: 'Luxury' },
    ]);
  });

  it('returns empty list for player without a realm', async () => {
    authMocks.requireGameParticipant.mockResolvedValue({
      game: { id: 'game-1' },
      isGm: false,
      realmId: null,
    });

    const response = await GET(new Request('http://localhost/api/game/game-1/resources'), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([]);
    expect(dbMocks.select).not.toHaveBeenCalled();
  });
});

describe('POST /api/game/[gameId]/resources', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.listQueue.length = 0;
  });

  it('delegates inserts to the shared resource validation service', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    actionMocks.createResourceSite.mockResolvedValue({
      row: {
        id: 'resource-1',
        territoryId: 'territory-1',
        settlementId: 'settlement-1',
        resourceType: 'Gold',
        rarity: 'Luxury',
        industryCapacity: 1,
      },
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/resources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        territoryId: 'territory-1',
        settlementId: 'settlement-1',
        resourceType: 'Gold',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(actionMocks.createResourceSite).toHaveBeenCalledWith('game-1', {
      territoryId: 'territory-1',
      settlementId: 'settlement-1',
      resourceType: 'Gold',
    });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      id: 'resource-1',
      territoryId: 'territory-1',
      settlementId: 'settlement-1',
      resourceType: 'Gold',
      rarity: 'Luxury',
      industryCapacity: 1,
    });
  });

  it('returns consistent rule validation errors', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
    actionMocks.createResourceSite.mockRejectedValue({
      message: 'Resource rarity must match the canonical rarity for the resource type',
      status: 400,
      code: 'resource_rarity_mismatch',
      details: { resourceType: 'Gold' },
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/resources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        territoryId: 'territory-1',
        resourceType: 'Gold',
        rarity: 'Common',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Resource rarity must match the canonical rarity for the resource type',
      code: 'resource_rarity_mismatch',
      details: { resourceType: 'Gold' },
    });
  });
});
