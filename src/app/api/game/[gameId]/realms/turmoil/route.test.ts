import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { expect, it, vi } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import * as schema from '@/db/schema';
import { POST as transferSettlement } from '@/app/api/game/[gameId]/settlements/[settlementId]/transfer/route';
import { PATCH as updateTerritory } from '@/app/api/game/[gameId]/territories/route';
import { DELETE, POST } from './route';

const database = vi.hoisted(() => ({ current: null as BetterSQLite3Database<typeof schema> | null }));

vi.mock('@/db', () => ({
  get db() { return database.current; },
  writeTransaction: (callback: Parameters<NonNullable<typeof database.current>['transaction']>[0]) => (
    database.current!.transaction(callback, { behavior: 'immediate' })
  ),
}));
vi.mock('@/lib/auth', () => ({ requireGM: vi.fn() }));

function request(method: string, data: Record<string, unknown>) {
  return new Request('http://localhost', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

it('preserves independent turmoil sources and clears capital status only on ownership change', async () => {
  const sqlite = new Database(':memory:');
  try {
    migrateDatabase(sqlite);
    const db = drizzle(sqlite, { schema });
    database.current = db;
    db.insert(schema.games).values({ id: 'game', name: 'Game', gmCode: 'gm', playerCode: 'player' }).run();
    db.insert(schema.realms).values([
      { id: 'origin', gameId: 'game', name: 'Origin', governmentType: 'Monarch' },
      { id: 'target', gameId: 'game', name: 'Target', governmentType: 'Monarch' },
    ]).run();
    db.insert(schema.territories).values([
      { id: 'territory', gameId: 'game', realmId: 'origin', name: 'Territory' },
      { id: 'target-territory', gameId: 'game', realmId: 'target', name: 'Target Territory' },
    ]).run();
    db.insert(schema.settlements).values([
      { id: 'settlement', territoryId: 'territory', realmId: 'origin', name: 'Town', size: 'Village', isCapital: true },
      { id: 'target-capital', territoryId: 'target-territory', realmId: 'target', name: 'Capital', size: 'City', isCapital: true },
    ]).run();

    const params = { params: Promise.resolve({ gameId: 'game', settlementId: 'settlement' }) };
    const added = await POST(request('POST', { realmId: 'origin', amount: 3 }), params);
    expect(added.status).toBe(200);
    const { source, turmoilSources } = await added.json();
    expect(source).toMatchObject({ amount: 3 });
    expect(turmoilSources).toEqual([source]);

    const transferred = await transferSettlement(request('POST', { targetRealmId: 'target' }), params);
    expect(transferred.status).toBe(200);
    const transferredTown = db.select().from(schema.settlements).where(eq(schema.settlements.id, 'settlement')).get();
    expect(transferredTown).toMatchObject({ realmId: 'target', isCapital: false });
    const targetCapital = db.select().from(schema.settlements).where(eq(schema.settlements.id, 'target-capital')).get();
    expect(targetCapital).toMatchObject({ realmId: 'target', isCapital: true });
    const originTerritory = db.select().from(schema.territories).where(eq(schema.territories.id, 'territory')).get();
    expect(originTerritory?.realmId).toBe('origin');
    const transferSource = expect.objectContaining({ amount: 1, linkedEntityId: 'settlement' });
    const readSources = (id: string) => db.select().from(schema.realms).where(eq(schema.realms.id, id)).get()?.turmoilSources;
    expect(readSources('origin')).toEqual([source, transferSource]);
    expect(readSources('target')).toEqual([transferSource]);

    const removed = await DELETE(request('DELETE', { realmId: 'origin', sourceId: source.id }), params);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ removed: source.id, turmoilSources: [transferSource] });
    expect(readSources('origin')).toEqual([transferSource]);

    const unchanged = await updateTerritory(request('PATCH', { territoryId: 'target-territory', realmId: 'target' }), params);
    expect(unchanged.status).toBe(200);
    expect(db.select().from(schema.settlements).where(eq(schema.settlements.id, 'target-capital')).get()?.isCapital).toBe(true);

    const unassigned = await updateTerritory(request('PATCH', { territoryId: 'target-territory', realmId: null }), params);
    expect(unassigned.status).toBe(200);
    expect(db.select().from(schema.settlements).where(eq(schema.settlements.id, 'target-capital')).get())
      .toMatchObject({ realmId: null, isCapital: false });
  } finally {
    database.current = null;
    sqlite.close();
  }
});
