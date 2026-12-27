import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  insertValues: vi.fn(),
  selectGet: vi.fn(),
  selectOrderBy: vi.fn(),
  requireGM: vi.fn(),
  requireGameParticipant: vi.fn(),
  isAuthError: vi.fn((error: unknown) => typeof error === 'object' && error !== null && 'status' in error),
}));

vi.mock('@/db', () => ({
  db: {
    insert: vi.fn(() => ({
      values: mocks.insertValues,
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          get: mocks.selectGet,
          orderBy: mocks.selectOrderBy,
        })),
      })),
    })),
  },
}));

vi.mock('@/lib/auth', () => ({
  AuthError: class extends Error {
    constructor(message: string, readonly status = 403) {
      super(message);
    }
  },
  requireGM: mocks.requireGM,
  requireGameParticipant: mocks.requireGameParticipant,
  isAuthError: mocks.isAuthError,
}));

import { GET, POST } from './route';

describe('GET /api/game/[gameId]/events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.selectOrderBy.mockResolvedValue([]);
  });

  it('rejects non-GM requests targeting another realm', async () => {
    mocks.requireGameParticipant.mockResolvedValue({
      game: { id: 'game-1' },
      isGm: false,
      realmId: 'realm-1',
    });

    const response = await GET(new Request('http://localhost/api/game/game-1/events?realmId=realm-2'), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Realm ownership required' });
    expect(mocks.selectOrderBy).not.toHaveBeenCalled();
  });

  it('returns events for an authorized participant', async () => {
    mocks.requireGameParticipant.mockResolvedValue({
      game: { id: 'game-1' },
      isGm: false,
      realmId: 'realm-1',
    });
    mocks.selectOrderBy.mockResolvedValue([{
      id: 'event-1', realmId: 'realm-1', description: 'Harvest failed',
      payload: '{"gmNotes":"Private notes"}', mechanicalEffect: 'Private calculations',
    }]);

    const response = await GET(new Request('http://localhost/api/game/game-1/events'), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(mocks.requireGameParticipant).toHaveBeenCalledWith('game-1');
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([{
      id: 'event-1', realmId: 'realm-1', description: 'Harvest failed',
    }]);
  });
});

describe('POST /api/game/[gameId]/events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insertValues.mockResolvedValue(undefined);
    mocks.selectGet.mockResolvedValue({ id: 'realm-1' });
  });

  it('returns 404 when realmId does not belong to the game', async () => {
    mocks.requireGM.mockResolvedValue({ id: 'game-1' });
    mocks.selectGet.mockResolvedValue(undefined);

    const response = await POST(new Request('http://localhost/api/game/game-1/events', {
      method: 'POST',
      body: JSON.stringify({
        year: 1,
        season: 'Spring',
        realmId: 'realm-other',
        description: 'Late harvest',
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: 'Realm not found' });
    expect(mocks.insertValues).not.toHaveBeenCalled();
  });

  it('stores structured economic modifiers as canonical JSON', async () => {
    mocks.requireGM.mockResolvedValue({ id: 'game-1' });

    const response = await POST(new Request('http://localhost/api/game/game-1/events', {
      method: 'POST',
      body: JSON.stringify({
        year: 1,
        season: 'Spring',
        realmId: 'realm-1',
        description: 'Late harvest',
        modifiers: [{
          treasuryDelta: -500,
          foodProducedDelta: -2,
          turmoilSources: [{ amount: 2, durationType: 'seasonal', seasonsRemaining: 2 }],
        }],
      }),
    }), {
      params: Promise.resolve({ gameId: 'game-1' }),
    });

    expect(mocks.requireGM).toHaveBeenCalledWith('game-1');
    expect(mocks.insertValues).toHaveBeenCalledWith(expect.objectContaining({
      gameId: 'game-1',
      realmId: 'realm-1',
      description: 'Late harvest',
      mechanicalEffect: expect.any(String),
    }));

    const inserted = mocks.insertValues.mock.calls[0][0];
    expect(JSON.parse(inserted.mechanicalEffect)).toEqual([
      expect.objectContaining({
        source: 'gm-event',
        description: 'Late harvest',
        treasuryDelta: -500,
        foodProducedDelta: -2,
        turmoilSources: [
          expect.objectContaining({
            amount: 2,
            durationType: 'seasonal',
            seasonsRemaining: 2,
          }),
        ],
      }),
    ]);

    expect(response.status).toBe(200);
  });
});
