import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DB } from '@/db';
import { migrateDatabase } from '@/db/migrate';
import * as schema from '@/db/schema';
import { GET, POST } from './route';

const authMocks = vi.hoisted(() => {
  class AuthError extends Error {
    constructor(message: string, readonly status = 403) {
      super(message);
    }
  }

  return {
    AuthError,
    requireGM: vi.fn(),
    requireGameParticipant: vi.fn(),
    isAuthError: (error: unknown) => error instanceof AuthError,
  };
});

vi.mock('@/lib/auth', () => authMocks);

let sqlite: InstanceType<typeof Database>;
let database: DB;
vi.mock('@/db', () => ({
  db: new Proxy({} as DB, {
    get(_target, key) {
      const value = Reflect.get(database, key);
      return typeof value === 'function' ? value.bind(database) : value;
    },
  }),
}));

const eventsUrl = 'http://localhost/api/game/game-1/events';
const context = { params: Promise.resolve({ gameId: 'game-1' }) };

beforeEach(() => {
  vi.resetAllMocks();
  sqlite = new Database(':memory:');
  migrateDatabase(sqlite);
  database = drizzle(sqlite, { schema });
  database.insert(schema.games).values([
    { id: 'game-1', name: 'Game', gmCode: 'GM1' },
    { id: 'game-other', name: 'Other game', gmCode: 'GM2' },
  ]).run();
  database.insert(schema.realms).values([
    { id: 'realm-1', gameId: 'game-1', name: 'Albion', governmentType: 'Monarch' },
    { id: 'realm-2', gameId: 'game-1', name: 'Burgund', governmentType: 'Monarch' },
    { id: 'realm-3', gameId: 'game-1', name: 'Caledon', governmentType: 'Monarch' },
    { id: 'realm-other', gameId: 'game-other', name: 'Other realm', governmentType: 'Monarch' },
  ]).run();
});

afterEach(() => {
  sqlite.close();
});

describe('GET /api/game/[gameId]/events', () => {
  beforeEach(() => {
    authMocks.requireGameParticipant.mockResolvedValue({ isGm: false, realmId: 'realm-1' });
  });

  it('rejects non-GM requests targeting another realm', async () => {
    const response = await GET(new Request(`${eventsUrl}?realmId=realm-2`), context);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: 'Realm ownership required' });
  });

  it('returns only player-visible event fields in the selected turn', async () => {
    const event = { gameId: 'game-1', year: 1, season: 'Spring', kind: 'gm_event', status: 'open' } as const;
    database.insert(schema.turnEvents).values([
      { ...event, id: 'shared', description: 'Shared news', payload: '{"private":true}', mechanicalEffect: 'private', resolvedBy: 'GM' },
      { ...event, id: 'private', description: 'Other realms only' },
      { ...event, id: 'global', description: 'Global news' },
      { ...event, id: 'legacy', realmId: 'realm-1', description: 'Legacy realm event' },
      { ...event, id: 'future', year: 2, description: 'Another year' },
      { ...event, id: 'second-season', season: 'Summer', description: 'Another season' },
      { ...event, id: 'other-game', gameId: 'game-other', description: 'Another game' },
    ]).run();
    database.insert(schema.turnEventAudiences).values([
      { eventId: 'shared', realmId: 'realm-1' },
      { eventId: 'shared', realmId: 'realm-2' },
      { eventId: 'private', realmId: 'realm-2' },
      { eventId: 'private', realmId: 'realm-3' },
    ]).run();

    const response = await GET(new Request(`${eventsUrl}?year=1&season=Spring`), context);

    expect(response.status).toBe(200);
    const events = await response.json();
    expect(events.map(({ id }: { id: string }) => id).sort()).toEqual(['global', 'legacy', 'shared']);
    const shared = events.find(({ id }: { id: string }) => id === 'shared');
    expect(shared.audienceRealmIds).toEqual(expect.arrayContaining(['realm-1', 'realm-2']));
    expect(shared).not.toHaveProperty('payload');
    expect(shared).not.toHaveProperty('mechanicalEffect');
    expect(shared).not.toHaveProperty('resolvedBy');

    const scoped = await GET(new Request(`${eventsUrl}?realmId=realm-1&year=1&season=Spring`), context);
    expect(scoped.status).toBe(200);
    expect((await scoped.json()).map(({ id }: { id: string }) => id).sort()).toEqual(['legacy', 'shared']);

    authMocks.requireGameParticipant.mockResolvedValue({ isGm: false, realmId: null });
    const unassigned = await GET(new Request(`${eventsUrl}?year=1&season=Spring`), context);
    expect(unassigned.status).toBe(200);
    expect((await unassigned.json()).map(({ id }: { id: string }) => id)).toEqual(['global']);
  });
});

describe('POST /api/game/[gameId]/events', () => {
  beforeEach(() => {
    authMocks.requireGM.mockResolvedValue({ id: 'game-1' });
  });

  it.each([
    { realmId: 'realm-other' },
    { audienceRealmIds: ['realm-1', 'realm-other'] },
  ])('rejects event audiences outside the game: %j', async (audience) => {
    const response = await POST(new Request(eventsUrl, {
      method: 'POST',
      body: JSON.stringify({ year: 1, season: 'Spring', description: 'Late harvest', ...audience }),
    }), context);

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: 'Realm not found' });
    expect(database.select().from(schema.turnEvents).all()).toEqual([]);
  });

  it('rejects malformed modifier data without creating an event', async () => {
    const response = await POST(new Request(eventsUrl, {
      method: 'POST',
      body: JSON.stringify({
        year: 1, season: 'Spring', description: 'Late harvest', audienceRealmIds: ['realm-1'],
        modifiers: [{ turmoilSources: { amount: 2 } }],
      }),
    }), context);

    expect(response.status).toBe(400);
    expect(database.select().from(schema.turnEvents).all()).toEqual([]);
  });

  it('stores multiple audiences and canonical economic modifiers', async () => {
    const response = await POST(new Request(eventsUrl, {
      method: 'POST',
      body: JSON.stringify({
        year: 1,
        season: 'Spring',
        audienceRealmIds: ['realm-1', 'realm-2'],
        description: 'Late harvest',
        modifiers: [{
          treasuryDelta: -500,
          foodProducedDelta: -2,
          turmoilSources: [{ amount: 2, durationType: 'seasonal', seasonsRemaining: 2 }],
        }],
      }),
    }), context);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      realmId: null,
      audienceRealmIds: ['realm-1', 'realm-2'],
    });
    expect(database.select({ realmId: schema.turnEventAudiences.realmId }).from(schema.turnEventAudiences).all())
      .toEqual(expect.arrayContaining([{ realmId: 'realm-1' }, { realmId: 'realm-2' }]));
    const inserted = database.select().from(schema.turnEvents).get();
    expect(inserted).toMatchObject({ gameId: 'game-1', realmId: null, description: 'Late harvest' });
    expect(JSON.parse(inserted?.mechanicalEffect ?? 'null')).toEqual([
      expect.objectContaining({
        source: 'gm-event',
        description: 'Late harvest',
        treasuryDelta: -500,
        foodProducedDelta: -2,
        turmoilSources: [
          expect.objectContaining({ amount: 2, durationType: 'seasonal', seasonsRemaining: 2 }),
        ],
      }),
    ]);
  });
});
