import { beforeEach, describe, expect, it, vi } from 'vitest';

const authMocks = vi.hoisted(() => ({
  requireGM: vi.fn(),
  isAuthError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'status' in error),
}));

vi.mock('@/lib/auth', () => authMocks);
vi.mock('@/lib/maps/definitions/world-v1', () => ({
  WORLD_V1_MAP_DEFINITION: {
    key: 'world-v1',
    name: 'World Map v1',
    version: 1,
    territories: [{ key: 'north', name: 'North' }, { key: 'south', name: 'South' }],
    hexes: [
      { q: 0, r: 0, kind: 'land', terrainType: 'hills', territoryKey: 'north', features: [{ type: 'river', metadata: { riverIndex: 3 } }] },
      { q: 1, r: 0, kind: 'water', waterKind: 'sea' },
      { q: 2, r: 0, kind: 'land', terrainType: 'flat_grassland', territoryKey: 'south' },
    ],
    suggestedStarts: [{ territoryKey: 'north', hex: { q: 0, r: 0 } }],
  },
}));

import { GET } from './route';

describe('GET /api/game/[gameId]/setup/maps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('restricts curated map setup data to the GM', async () => {
    authMocks.requireGM.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));

    const response = await GET(new Request('http://localhost/api/game/game-1/setup/maps'), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(403);
  });

  it('returns one world hex array plus territory placement metadata', async () => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });

    const response = await GET(new Request('http://localhost/api/game/game-1/setup/maps'), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([{
      key: 'world-v1',
      name: 'World Map v1',
      version: 1,
      territoryCount: 2,
      territories: [
        { key: 'north', name: 'North', suggestedStartHexId: '0:0', selectableHexIds: ['0:0'] },
        { key: 'south', name: 'South', suggestedStartHexId: null, selectableHexIds: ['2:0'] },
      ],
      hexes: [
        { id: '0:0', q: 0, r: 0, hexKind: 'land', waterKind: null, terrainType: 'hills', territoryId: 'north', features: [{ featureType: 'river', name: null, riverIndex: 3 }] },
        { id: '1:0', q: 1, r: 0, hexKind: 'water', waterKind: 'sea', terrainType: null, territoryId: null, features: [] },
        { id: '2:0', q: 2, r: 0, hexKind: 'land', waterKind: null, terrainType: 'flat_grassland', territoryId: 'south', features: [] },
      ],
    }]);
  });
});
