import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DB } from '@/db';
import { migrateDatabase } from '@/db/migrate';
import * as schema from '@/db/schema';
import { createSession, sessionCookieName } from '@/lib/auth';
import { getGameSetupReadiness } from '@/server/services/game-init-state';
import { GET, PATCH, POST } from './route';

const requestCookies = vi.hoisted(() => new Map<string, string>());
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get(name: string) {
      const value = requestCookies.get(name);
      return value === undefined ? undefined : { value };
    },
  }),
}));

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

const gosUrl = 'http://localhost/api/game/game-1/gos';
const context = { params: Promise.resolve({ gameId: 'game-1' }) };

function gosRequest(method: 'POST' | 'PATCH', body: Record<string, unknown>) {
  return new Request(gosUrl, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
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
  database.insert(schema.territories).values([
    { id: 'territory-1', gameId: 'game-1', realmId: 'realm-1', name: 'First territory' },
    { id: 'territory-2', gameId: 'game-1', realmId: 'realm-2', name: 'Second territory' },
  ]).run();
  database.insert(schema.playerSlots).values([
    { id: 'slot-1', gameId: 'game-1', realmId: 'realm-1', territoryId: 'territory-1', claimCode: 'SLOT1' },
    { id: 'slot-2', gameId: 'game-1', realmId: 'realm-2', territoryId: 'territory-2', claimCode: 'SLOT2' },
  ]).run();
  requestCookies.clear();
  requestCookies.set(sessionCookieName, createSession({ role: 'gm', gameId: 'game-1' }));
});

afterEach(() => {
  sqlite.close();
});

describe('GOS realm membership', () => {
  it('lists owner-only and shared GOS without storing the owner as an affiliation', async () => {
    const ownerOnly = await POST(gosRequest('POST', {
      realmId: 'realm-1', name: 'Masons Guild', type: 'Guild',
    }), context);
    expect(ownerOnly.status).toBe(200);
    const { id: ownerOnlyId } = await ownerOnly.json();

    const shared = await POST(gosRequest('POST', {
      realmId: 'realm-1', realmIds: ['realm-2', 'realm-1', ' realm-1 '], name: 'Pilgrim Road Guild', type: 'Guild',
    }), context);
    expect(shared.status).toBe(200);
    const sharedGos = await shared.json();
    expect(sharedGos.realmId).toBe('realm-1');
    expect(database.select().from(schema.gosRealmAffiliations).all()).toEqual([
      { gosId: sharedGos.id, realmId: 'realm-2' },
    ]);

    const ownerList = await GET(new Request(`${gosUrl}?realmId=realm-1`), context);
    expect(ownerList.status).toBe(200);
    expect(await ownerList.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: ownerOnlyId, realmIds: ['realm-1'], isShared: false }),
      expect.objectContaining({ id: sharedGos.id, realmIds: ['realm-1', 'realm-2'], isShared: true }),
    ]));

    const affiliateList = await GET(new Request(`${gosUrl}?realmId=realm-2`), context);
    expect(affiliateList.status).toBe(200);
    await expect(affiliateList.json()).resolves.toEqual([
      expect.objectContaining({
        id: sharedGos.id,
        realmId: 'realm-1',
        realms: [
          { id: 'realm-1', name: 'Albion', isPrimary: true },
          { id: 'realm-2', name: 'Burgund', isPrimary: false },
        ],
        isShared: true,
      }),
    ]);

    const readiness = await getGameSetupReadiness('game-1');
    expect(readiness?.playerStatuses.map((slot) => slot.checklist.guildOrderSocietySetupCompleted)).toEqual([true, true]);
  });

  it('replaces or clears only affiliations even when the owner is omitted', async () => {
    database.insert(schema.guildsOrdersSocieties).values({
      id: 'gos-1', ownerRealmId: 'realm-1', name: 'Masons Guild', type: 'Guild', treasury: 350,
    }).run();
    database.insert(schema.gosRealmAffiliations).values({ gosId: 'gos-1', realmId: 'realm-2' }).run();

    const changed = await PATCH(gosRequest('PATCH', { gosId: 'gos-1', realmIds: ['realm-3'] }), context);
    expect(changed.status).toBe(200);
    const previousAffiliate = await GET(new Request(`${gosUrl}?realmId=realm-2`), context);
    await expect(previousAffiliate.json()).resolves.toEqual([]);
    const newAffiliate = await GET(new Request(`${gosUrl}?realmId=realm-3`), context);
    await expect(newAffiliate.json()).resolves.toEqual([
      expect.objectContaining({ id: 'gos-1', realmId: 'realm-1', realmIds: ['realm-1', 'realm-3'], treasury: 350 }),
    ]);

    const withOwner = await PATCH(gosRequest('PATCH', { gosId: 'gos-1', realmIds: ['realm-1', 'realm-3'] }), context);
    expect(withOwner.status).toBe(200);
    expect(database.select().from(schema.gosRealmAffiliations).all()).toEqual([
      { gosId: 'gos-1', realmId: 'realm-3' },
    ]);

    const cleared = await PATCH(gosRequest('PATCH', { gosId: 'gos-1', realmIds: [] }), context);
    expect(cleared.status).toBe(200);
    const ownerList = await GET(new Request(`${gosUrl}?realmId=realm-1`), context);
    await expect(ownerList.json()).resolves.toEqual([
      expect.objectContaining({ id: 'gos-1', realmId: 'realm-1', realmIds: ['realm-1'], isShared: false }),
    ]);
    const clearedAffiliate = await GET(new Request(`${gosUrl}?realmId=realm-3`), context);
    await expect(clearedAffiliate.json()).resolves.toEqual([]);
  });

  it('shows a shared leader to an affiliated player without GM notes or other-realm access', async () => {
    database.insert(schema.nobleFamilies).values({ id: 'family-1', realmId: 'realm-1', name: 'Merrow' }).run();
    database.insert(schema.nobles).values({
      id: 'noble-1', familyId: 'family-1', realmId: 'realm-1', originRealmId: 'realm-1',
      name: 'Lady Merrow', age: 'Adult', gender: 'Female', gmStatusText: 'Plotting a coup',
    }).run();
    database.insert(schema.guildsOrdersSocieties).values({
      id: 'gos-1', ownerRealmId: 'realm-1', leaderId: 'noble-1', name: 'Order of the Bridge', type: 'Order',
      alcoveNames: '["Dock priests"]',
    }).run();
    database.insert(schema.gosRealmAffiliations).values({ gosId: 'gos-1', realmId: 'realm-2' }).run();

    const allForGm = await GET(new Request(`${gosUrl}?all=true`), context);
    await expect(allForGm.json()).resolves.toEqual([
      expect.objectContaining({ id: 'gos-1', leader: { id: 'noble-1', name: 'Lady Merrow', gmStatusText: 'Plotting a coup' } }),
    ]);

    requestCookies.set(sessionCookieName, createSession({ role: 'player', gameId: 'game-1', slotId: 'slot-2' }));
    const ownRealm = await GET(new Request(`${gosUrl}?realmId=realm-2`), context);
    expect(ownRealm.status).toBe(200);
    await expect(ownRealm.json()).resolves.toEqual([
      expect.objectContaining({
        id: 'gos-1',
        leader: { id: 'noble-1', name: 'Lady Merrow', gmStatusText: null },
        alcoveNames: ['Dock priests'],
        centreNames: [],
      }),
    ]);

    const ownerRealm = await GET(new Request(`${gosUrl}?realmId=realm-1`), context);
    expect(ownerRealm.status).toBe(403);
    await expect(ownerRealm.json()).resolves.toEqual({ error: 'Realm ownership required' });
    const allForPlayer = await GET(new Request(`${gosUrl}?all=true`), context);
    expect(allForPlayer.status).toBe(403);
    await expect(allForPlayer.json()).resolves.toEqual({ error: 'GM access required' });
  });

  it('leaves starting organization finances under GM control', async () => {
    requestCookies.set(sessionCookieName, createSession({ role: 'player', gameId: 'game-1', slotId: 'slot-2' }));
    const identity = { realmId: 'realm-2', name: 'Builders Guild', type: 'Guild' };
    const privileged = await POST(gosRequest('POST', { ...identity, treasury: 100 }), context);
    expect(privileged.status).toBe(403);

    const created = await POST(gosRequest('POST', identity), context);
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({ name: 'Builders Guild', treasury: 0 });
  });

  it('scopes GM queries and affiliation updates to the game of the owning realm', async () => {
    database.insert(schema.guildsOrdersSocieties).values([
      { id: 'gos-1', ownerRealmId: 'realm-1', name: 'Masons Guild', type: 'Guild' },
      { id: 'gos-2', ownerRealmId: 'realm-2', name: 'Merchants Guild', type: 'Guild', monopolyProduct: 'Silk' },
      { id: 'gos-other', ownerRealmId: 'realm-other', name: 'Other Guild', type: 'Guild' },
    ]).run();
    database.insert(schema.gosRealmAffiliations).values({ gosId: 'gos-1', realmId: 'realm-2' }).run();

    const otherOrganization = await PATCH(gosRequest('PATCH', { gosId: 'gos-other', name: 'Renamed' }), context);
    expect(otherOrganization.status).toBe(404);
    await expect(otherOrganization.json()).resolves.toEqual({ error: 'GOS not found' });

    const otherGameRealm = await PATCH(gosRequest('PATCH', { gosId: 'gos-1', realmIds: ['realm-other'] }), context);
    expect(otherGameRealm.status).toBe(400);
    await expect(otherGameRealm.json()).resolves.toEqual({ error: 'One or more realms do not belong to this game' });

    const all = await GET(new Request(`${gosUrl}?all=true`), context);
    expect(all.status).toBe(200);
    const organizations = await all.json();
    expect(organizations).toHaveLength(2);
    expect(organizations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'gos-1', realmIds: ['realm-1', 'realm-2'] }),
      expect.objectContaining({ id: 'gos-2', monopolyProduct: 'Silk' }),
    ]));
  });
});

describe('GOS monopoly products', () => {
  it('rejects a monopoly on a non-Guild at creation or update', async () => {
    const creation = await POST(gosRequest('POST', {
      realmId: 'realm-1', name: 'Order of Cogs', type: 'Order', monopolyProduct: 'Ore',
    }), context);
    expect(creation.status).toBe(400);
    const error = { error: 'Only Guilds can be assigned a monopoly product' };
    await expect(creation.json()).resolves.toEqual(error);
    expect(database.select().from(schema.guildsOrdersSocieties).all()).toEqual([]);

    database.insert(schema.guildsOrdersSocieties).values({
      id: 'gos-1', ownerRealmId: 'realm-1', name: 'Order of Cogs', type: 'Order',
    }).run();
    const update = await PATCH(gosRequest('PATCH', { gosId: 'gos-1', monopolyProduct: 'Ore' }), context);
    expect(update.status).toBe(400);
    await expect(update.json()).resolves.toEqual(error);
    expect(database.select().from(schema.guildsOrdersSocieties).get()?.monopolyProduct).toBeNull();
  });

  it('clears an existing monopoly when changing a Guild to another type', async () => {
    database.insert(schema.guildsOrdersSocieties).values({
      id: 'gos-1', ownerRealmId: 'realm-1', name: 'Mercers Guild', type: 'Guild', monopolyProduct: 'Silk',
    }).run();

    const response = await PATCH(gosRequest('PATCH', { gosId: 'gos-1', type: 'Order' }), context);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ updated: true });
    expect(database.select().from(schema.guildsOrdersSocieties).get()).toMatchObject({
      type: 'Order', monopolyProduct: null,
    });
  });
});
