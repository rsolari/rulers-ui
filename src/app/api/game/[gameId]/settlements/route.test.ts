import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  writeTransaction: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  requireGameParticipant: vi.fn(),
}));

vi.mock('@/db', () => ({
  db: {
    select: dbMocks.select,
  },
  writeTransaction: dbMocks.writeTransaction,
}));

vi.mock('@/lib/auth', () => {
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
    isGameGM: vi.fn(),
    isAuthError: (error: unknown) => error instanceof AuthError,
    requireGM: vi.fn(),
    requireGameParticipant: authMocks.requireGameParticipant,
    requireInitState: vi.fn(),
    requireRealmOwner: vi.fn(),
  };
});

vi.mock('@/server/services/game-init-state', () => ({
  recomputeGameInitState: vi.fn(),
}));

import { GET } from './route';

function mockSelectWhereOnce(result: unknown) {
  const where = vi.fn().mockResolvedValue(result);
  const from = vi.fn(() => ({ where }));
  dbMocks.select.mockReturnValueOnce({ from });
}

function mockSelectWhereGetOnce(result: unknown) {
  const get = vi.fn().mockResolvedValue(result);
  const where = vi.fn(() => ({ get }));
  const from = vi.fn(() => ({ where }));
  dbMocks.select.mockReturnValueOnce({ from });
}

describe('GET /api/game/[gameId]/settlements', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.requireGameParticipant.mockResolvedValue({
      game: { id: 'game-1' },
      session: { gameId: 'game-1', role: 'gm', realmId: null },
      isGm: true,
      realmId: null,
    });
  });

  it('returns territory buildings alongside settlement-attached buildings for GM', async () => {
    mockSelectWhereGetOnce({
      id: 'territory-1',
      gameId: 'game-1',
      realmId: 'realm-1',
    });
    mockSelectWhereOnce([
      {
        id: 'settlement-1',
        territoryId: 'territory-1',
        realmId: 'realm-1',
        name: 'Capital',
        size: 'Town',
        governingNobleId: null,
      },
    ]);
    mockSelectWhereOnce([
      {
        id: 'building-1',
        settlementId: 'settlement-1',
        territoryId: 'territory-1',
        type: 'Theatre',
      },
      {
        id: 'building-2',
        settlementId: null,
        territoryId: 'territory-1',
        type: 'Watchtower',
      },
    ]);

    const response = await GET(
      new Request('http://localhost/api/game/game-1/settlements?territoryId=territory-1'),
      { params: Promise.resolve({ gameId: 'game-1' }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      {
        id: 'settlement-1',
        territoryId: 'territory-1',
        realmId: 'realm-1',
        name: 'Capital',
        size: 'Town',
        governingNobleId: null,
        governingNoble: null,
        buildings: [
          {
            id: 'building-1',
            settlementId: 'settlement-1',
            territoryId: 'territory-1',
            type: 'Theatre',
          },
        ],
        territoryBuildings: [
          {
            id: 'building-2',
            settlementId: null,
            territoryId: 'territory-1',
            type: 'Watchtower',
          },
        ],
      },
    ]);
  });

  it('hides rival buildings and gmStatusText for non-owning players querying a territory', async () => {
    authMocks.requireGameParticipant.mockResolvedValue({
      game: { id: 'game-1' },
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-2' },
      isGm: false,
      realmId: 'realm-2',
    });

    mockSelectWhereGetOnce({
      id: 'territory-1',
      gameId: 'game-1',
      realmId: 'realm-1',
    });
    mockSelectWhereOnce([
      {
        id: 'settlement-1',
        territoryId: 'territory-1',
        realmId: 'realm-1',
        name: 'Rival Capital',
        size: 'City',
        governingNobleId: 'noble-1',
      },
    ]);
    mockSelectWhereOnce([
      {
        id: 'noble-1',
        name: 'Lord Rival',
        gmStatusText: 'Secretly plotting revolt',
      },
    ]);

    const response = await GET(
      new Request('http://localhost/api/game/game-1/settlements?territoryId=territory-1'),
      { params: Promise.resolve({ gameId: 'game-1' }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      {
        id: 'settlement-1',
        territoryId: 'territory-1',
        realmId: 'realm-1',
        name: 'Rival Capital',
        size: 'City',
        governingNobleId: 'noble-1',
        governingNoble: {
          id: 'noble-1',
          name: 'Lord Rival',
          gmStatusText: null,
        },
        buildings: [],
        territoryBuildings: [],
      },
    ]);
  });

  it('rejects players querying another realm by realmId or listing all settlements', async () => {
    authMocks.requireGameParticipant.mockResolvedValue({
      game: { id: 'game-1' },
      session: { gameId: 'game-1', role: 'player', realmId: 'realm-2' },
      isGm: false,
      realmId: 'realm-2',
    });

    const rivalResponse = await GET(
      new Request('http://localhost/api/game/game-1/settlements?realmId=realm-1'),
      { params: Promise.resolve({ gameId: 'game-1' }) },
    );
    expect(rivalResponse.status).toBe(403);

    const allResponse = await GET(
      new Request('http://localhost/api/game/game-1/settlements'),
      { params: Promise.resolve({ gameId: 'game-1' }) },
    );
    expect(allResponse.status).toBe(403);
  });
});
