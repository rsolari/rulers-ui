import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DB, Transaction } from '@/db';
import { migrateDatabase } from '@/db/migrate';
import * as schema from '@/db/schema';
import { GET as getSession } from '@/app/api/auth/session/route';
import { GET as getGame } from '@/app/api/game/[gameId]/route';
import { GET as getMap } from '@/app/api/game/[gameId]/map/route';
import { GET as getRealms } from '@/app/api/game/[gameId]/realms/route';
import { POST as createGame } from '@/app/api/game/route';
import { POST as joinScoped } from '@/app/api/game/[gameId]/join/route';
import { POST as joinGlobal } from '@/app/api/game/join-by-code/route';
import { requireGM, requireOwnedRealmAccess, requirePlayerSlot, sessionCookieName } from './auth';

let sqlite: InstanceType<typeof Database>;
let database: DB;
let cookie: string | undefined;
let now = Date.UTC(2026, 0, 1);

vi.mock('@/db', () => ({
  db: new Proxy({} as DB, {
    get(_target, key) {
      const value = Reflect.get(database, key);
      return typeof value === 'function' ? value.bind(database) : value;
    },
  }),
  writeTransaction: (fn: (tx: Transaction) => unknown) => database.transaction(fn, { behavior: 'immediate' }),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => name === sessionCookieName && cookie ? { value: cookie } : undefined }),
}));

function post(body: Record<string, string>) {
  return new Request('http://localhost/api/game', { method: 'POST', body: JSON.stringify(body) });
}

function scoped(gameId: string, code: string) {
  return joinScoped(post({ code }), { params: Promise.resolve({ gameId }) });
}

beforeEach(() => {
  vi.setSystemTime(now += 60_001);
  cookie = undefined;
  sqlite = new Database(':memory:');
  migrateDatabase(sqlite);
  database = drizzle(sqlite, { schema });
  database.insert(schema.games).values([
    { id: 'game', name: 'Game', gmCode: 'GMABCD', initState: 'player_invites_open' },
    { id: 'other-game', name: 'Other game', gmCode: 'GMBCDE' },
  ]).run();
  database.insert(schema.realms).values([
    { id: 'player-realm', gameId: 'game', name: 'Player realm', governmentType: 'Monarch' },
    { id: 'sibling-realm', gameId: 'game', name: 'Sibling realm', governmentType: 'Monarch' },
    { id: 'other-realm', gameId: 'other-game', name: 'Other realm', governmentType: 'Monarch' },
  ]).run();
  database.insert(schema.territories).values({ id: 'territory', gameId: 'game', name: 'Territory' }).run();
  database.insert(schema.playerSlots).values({ id: 'slot', gameId: 'game', territoryId: 'territory', claimCode: 'PLAYAB' }).run();
});

afterEach(() => {
  vi.useRealTimers();
  sqlite.close();
});

describe('game sessions', () => {
  it('lists campaign realms and capitals without hydrating the economy or exposing rival treasuries', async () => {
    const joined = await scoped('game', 'PLAYAB');
    cookie = joined.cookies.get(sessionCookieName)?.value;
    database.update(schema.playerSlots).set({ realmId: 'player-realm' }).run();
    database.insert(schema.settlements).values({
      id: 'capital', territoryId: 'territory', realmId: 'player-realm', name: 'Capital', size: 'City', isCapital: true,
    }).run();
    const queries: string[] = [];
    database = drizzle(sqlite, { schema, logger: { logQuery: (sql) => queries.push(sql) } });

    const response = await getRealms(new Request('http://localhost/api/game/game/realms'), {
      params: Promise.resolve({ gameId: 'game' }),
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toHaveLength(2);
    expect(result).toContainEqual(expect.objectContaining({ id: 'player-realm', capitalSettlementId: 'capital', treasury: 0 }));
    const rival = result.find((realm: { id: string }) => realm.id === 'sibling-realm');
    expect(rival).toMatchObject({ capitalSettlementId: null });
    expect(rival).not.toHaveProperty('treasury');
    expect(queries).toHaveLength(2); // Session lookup plus the realm/capital query.
  });

  it('creates a game already signed in with a dedicated, private cookie and a separate GM invite', async () => {
    const response = await createGame(post({ name: 'New campaign' }));
    expect(response.status).toBe(200);
    const created = await response.json();
    expect(created).not.toHaveProperty('playerCode');
    expect(created.gmCode).toMatch(/^G[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{11}$/);
    const setCookie = response.headers.get('set-cookie');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toMatch(/SameSite=lax/i);
    expect(setCookie).not.toContain(created.gmCode);
    const [issued] = response.cookies.getAll();
    expect(response.cookies.getAll()).toHaveLength(1);
    expect(issued.name).toBe(sessionCookieName);
    cookie = issued.value;
    await expect(requireGM(created.id)).resolves.toMatchObject({ name: 'New campaign' });
    const stored = database.select().from(schema.authSessions).get();
    expect(stored?.tokenDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(stored?.tokenDigest).not.toBe(cookie);
  });

  it('redeems a GM invite into a session that expires and cannot authorize a different game', async () => {
    const joined = await joinGlobal(post({ code: ' gmabcd ' }));
    expect(joined.status).toBe(200);
    cookie = joined.cookies.get(sessionCookieName)?.value;
    await expect(requireGM('game')).resolves.toMatchObject({ id: 'game' });
    await expect(requireGM('other-game')).rejects.toMatchObject({ status: 403 });
    await expect(requireOwnedRealmAccess('game', 'other-realm')).rejects.toMatchObject({ status: 404 });
    expect((await getSession()).headers.get('cache-control')).toContain('no-store');
    const session = database.select().from(schema.authSessions).get();
    vi.setSystemTime(session!.expiresAt);
    await expect((await getSession()).json()).resolves.toMatchObject({ role: null, gameId: null });
    await expect(requireGM('game')).rejects.toMatchObject({ status: 403 });
  });

  it('claims an invited slot and resolves later realm assignments without granting GM or sibling access', async () => {
    const joined = await scoped('game', 'PLAYAB');
    expect(joined.status).toBe(200);
    await expect(joined.json()).resolves.toMatchObject({ role: 'player', gameId: 'game', playerSetupState: 'claimed', realmId: null });
    cookie = joined.cookies.get(sessionCookieName)?.value;
    await expect(requirePlayerSlot('game')).resolves.toMatchObject({ id: 'slot', setupState: 'claimed' });
    await expect(requireGM('game')).rejects.toMatchObject({ status: 403 });
    await expect(requirePlayerSlot('other-game')).rejects.toMatchObject({ status: 403 });
    database.update(schema.playerSlots).set({ realmId: 'player-realm' }).run();
    await expect(requireOwnedRealmAccess('game')).resolves.toMatchObject({ realmId: 'player-realm' });
    await expect(requireOwnedRealmAccess('game', 'sibling-realm')).rejects.toMatchObject({ status: 403 });
    await expect((await getSession()).json()).resolves.toMatchObject({ claimCode: 'PLAYAB', role: 'player', realmId: 'player-realm' });
  });

  it('shows players their own forces without revealing rival deployments or GM credentials', async () => {
    const context = { params: Promise.resolve({ gameId: 'game' }) };
    const request = new Request('http://localhost/api/game/game');
    expect((await getGame(request, context)).status).toBe(403);
    const joined = await scoped('game', 'PLAYAB');
    cookie = joined.cookies.get(sessionCookieName)?.value;
    database.update(schema.playerSlots).set({ realmId: 'player-realm' }).run();
    database.insert(schema.gameMaps).values({ id: 'map', gameId: 'game', mapKey: 'test', name: 'Map', version: 1 }).run();
    database.insert(schema.mapHexes).values({ id: 'hex', gameMapId: 'map', q: 0, r: 0, hexKind: 'land', territoryId: 'territory' }).run();
    database.insert(schema.armies).values([
      { id: 'own', name: 'Own Army', realmId: 'player-realm', locationTerritoryId: 'territory', locationHexId: 'hex' },
      { id: 'rival', name: 'Rival Army', realmId: 'sibling-realm', locationTerritoryId: 'territory', locationHexId: 'hex' },
    ]).run();

    const game = await getGame(request, context);
    expect(game.status).toBe(200);
    expect(await game.json()).not.toHaveProperty('gmCode');
    const map = await (await getMap(request, context)).json();
    expect(map.hexes[0].armies).toEqual([{ id: 'own', name: 'Own Army', realmId: 'player-realm' }]);
    const gm = await scoped('game', 'GMABCD');
    cookie = gm.cookies.get(sessionCookieName)?.value;
    const gmMap = await (await getMap(request, context)).json();
    expect(gmMap.hexes[0].armies.map((army: { id: string }) => army.id).sort()).toEqual(['own', 'rival']);
  });

  it('lets a claimed player return during active play', async () => {
    expect((await scoped('game', 'PLAYAB')).status).toBe(200);
    database.update(schema.games).set({ initState: 'active' }).run();
    const response = await scoped('game', 'PLAYAB');
    expect(response.status).toBe(200);
    cookie = response.cookies.get(sessionCookieName)?.value;
    await expect(requirePlayerSlot('game')).resolves.toMatchObject({ id: 'slot' });
  });

  it('rejects invalid, out-of-scope, closed and ambiguous invites uniformly without a session', async () => {
    const requests = [
      await joinGlobal(post({ code: 'UNKNOWN' })),
      await scoped('missing-game', 'GMABCD'),
      await scoped('other-game', 'GMABCD'),
      await joinGlobal(post({ code: '' })),
    ];
    database.update(schema.games).set({ initState: 'active' }).run();
    requests.push(await scoped('game', 'PLAYAB'));
    database.update(schema.playerSlots).set({ claimCode: 'GMABCD' }).run();
    requests.push(await joinGlobal(post({ code: 'GMABCD' })));
    for (const response of requests) {
      expect(response.status).toBe(401);
      expect(response.cookies.getAll()).toEqual([]);
      await expect(response.json()).resolves.toEqual({ error: 'Invalid game code' });
    }
  });

  it('shares the bounded join budget across routes and accepts invites after the window resets', async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const response = attempt % 2 === 0
        ? await scoped('game', 'UNKNOWN')
        : await joinGlobal(post({ code: 'UNKNOWN' }));
      expect(response.status).toBe(401);
    }
    const limited = await scoped('game', 'GMABCD');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(limited.cookies.getAll()).toEqual([]);
    vi.setSystemTime(now + 60_001);
    expect((await joinGlobal(post({ code: 'GMABCD' }))).status).toBe(200);
  });
});
