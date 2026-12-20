import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nobleFamilies } from '@/db/schema';

const dbMocks = vi.hoisted(() => {
  const whereResults: unknown[] = [];
  const getResults: unknown[] = [];
  const where = vi.fn(() => ({
    get: vi.fn(() => {
      const result = getResults.shift();
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
    }),
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
      const result = whereResults.shift();
      return (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)).then(resolve, reject);
    },
  }));
  const from = vi.fn(() => ({ where }));
  const select = vi.fn(() => ({ from }));
  const insertValues = vi.fn();
  const insert = vi.fn(() => ({ values: insertValues }));

  return {
    db: {
      select,
      insert,
    },
    whereResults,
    getResults,
    insertValues,
    insert,
  };
});

vi.mock('@/db', () => ({
  db: dbMocks.db,
}));

const uuidMock = vi.hoisted(() => vi.fn());
vi.mock('uuid', () => ({ v4: uuidMock }));

const authMocks = vi.hoisted(() => ({
  requireOwnedRealmAccess: vi.fn(),
  isAuthError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'status' in error),
}));

vi.mock('@/lib/auth', () => authMocks);

import { GET, POST } from './route';

describe('GET /api/game/[gameId]/noble-families', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.whereResults.length = 0;
    dbMocks.getResults.length = 0;
    authMocks.requireOwnedRealmAccess.mockReset();
  });

  it('returns noble families for an authorized realm owner', async () => {
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realm: { id: 'realm-player' },
      realmId: 'realm-player',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-player' },
    });
    dbMocks.whereResults.push([
      { id: 'family-1', realmId: 'realm-player', name: 'Vale' },
      { id: 'family-2', realmId: 'realm-player', name: 'Ash' },
    ]);
    dbMocks.getResults.push(
      { rulerNobleId: 'noble-1' },
      { familyId: 'family-1' },
    );

    const response = await GET(
      new Request('http://localhost/api/game/game-1/noble-families?realmId=realm-player'),
      { params: Promise.resolve({ gameId: 'game-1' }) },
    );

    expect(authMocks.requireOwnedRealmAccess).toHaveBeenCalledWith('game-1', 'realm-player');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      { id: 'family-1', realmId: 'realm-player', name: 'Vale', isRulingFamily: true },
      { id: 'family-2', realmId: 'realm-player', name: 'Ash', isRulingFamily: false },
    ]);
  });

  it('returns 403 when trying to read another realm noble families', async () => {
    authMocks.requireOwnedRealmAccess.mockRejectedValue(
      Object.assign(new Error('Realm ownership required'), { status: 403 }),
    );

    const response = await GET(
      new Request('http://localhost/api/game/game-1/noble-families?realmId=realm-other'),
      { params: Promise.resolve({ gameId: 'game-1' }) },
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Realm ownership required' });
  });
});

describe('POST /api/game/[gameId]/noble-families', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.insertValues.mockReset();
    uuidMock.mockReset();
    authMocks.requireOwnedRealmAccess.mockReset();
  });

  it('allows a player to create a noble family for their own realm', async () => {
    uuidMock.mockReturnValue('family-1');
    authMocks.requireOwnedRealmAccess.mockResolvedValue({
      realm: { id: 'realm-player' },
      realmId: 'realm-player',
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-player' },
    });

    const response = await POST(new Request('http://localhost/api/game/game-1/noble-families', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-player',
        name: 'Vale',
        isRulingFamily: true,
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      id: 'family-1',
      realmId: 'realm-player',
      name: 'Vale',
      isRulingFamily: true,
    });
    expect(authMocks.requireOwnedRealmAccess).toHaveBeenCalledWith('game-1', 'realm-player');
    expect(dbMocks.insert).toHaveBeenCalledWith(nobleFamilies);
    expect(dbMocks.insertValues).toHaveBeenCalledWith({
      id: 'family-1',
      realmId: 'realm-player',
      name: 'Vale',
    });
  });

  it('rejects a player trying to create a noble family for another realm', async () => {
    authMocks.requireOwnedRealmAccess.mockRejectedValue(
      Object.assign(new Error('Realm ownership required'), { status: 403 })
    );

    const response = await POST(new Request('http://localhost/api/game/game-1/noble-families', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        realmId: 'realm-other',
        name: 'Vale',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Realm ownership required' });
    expect(dbMocks.insertValues).not.toHaveBeenCalled();
  });
});
