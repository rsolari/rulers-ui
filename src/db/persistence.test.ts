// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { db } from './index';
import { games, realms, settlements, territories } from './schema';
import { migrateDatabase } from './migrate';

it('opens a fresh database with enforced references, unique capitals, and immediate writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rulers-db-'));
  const path = join(dir, 'test.db');
  vi.stubEnv('DATABASE_PATH', path);
  let connection: Database.Database | undefined;
  try {
    connection = db.$client;
    db.insert(games).values({ id: 'game', name: 'Campaign', gmCode: 'gm-code', playerCode: 'player-code' }).run();
    db.insert(realms).values({ id: 'realm', gameId: 'game', name: 'Realm', governmentType: 'Monarch' }).run();
    expect(() => db.insert(territories).values({ id: 'orphan', gameId: 'missing', name: 'Invalid' }).run())
      .toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));
    db.insert(territories).values({ id: 'land', gameId: 'game', realmId: 'realm', name: 'Land' }).run();
    const town = { territoryId: 'land', realmId: 'realm', name: 'Town', size: 'Town' as const };
    db.insert(settlements).values({ ...town, id: 'capital', isCapital: true }).run();
    db.insert(settlements).values({ ...town, id: 'other-town' }).run();
    expect(() => db.update(settlements).set({ isCapital: true }).where(eq(settlements.id, 'other-town')).run())
      .toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }));

    const otherConnection = new Database(path, { timeout: 0 });
    try {
      migrateDatabase(otherConnection);
      expect(otherConnection.prepare('SELECT COUNT(*) AS count FROM settlements').get()).toEqual({ count: 2 });
      db.transaction((tx) => {
        expect(() => otherConnection.prepare('UPDATE realms SET treasury = 99').run())
          .toThrow(expect.objectContaining({ code: 'SQLITE_BUSY' }));
        tx.update(realms).set({ treasury: 5 }).where(eq(realms.id, 'realm')).run();
      });
      expect(otherConnection.prepare('SELECT treasury FROM realms').get()).toEqual({ treasury: 5 });
    } finally {
      otherConnection.close();
    }

    db.delete(games).where(eq(games.id, 'game')).run();
    expect(db.select().from(settlements).all()).toEqual([]);
    expect(connection.pragma('foreign_key_check')).toEqual([]);
  } finally {
    connection?.close();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
