// @vitest-environment node
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it, vi } from 'vitest';
import { db } from './index';
import { authSessions, games, realms, settlements, territories } from './schema';
import { migrateDatabase } from './migrate';

it('adds sessions to an existing Phase 1 database without losing its campaigns', () => {
  const baseline = mkdtempSync(join(tmpdir(), 'rulers-baseline-'));
  const sqlite = new Database(':memory:');
  try {
    const directory = join(process.cwd(), 'src/db/migrations');
    mkdirSync(join(baseline, 'meta'));
    cpSync(join(directory, '0000_baseline.sql'), join(baseline, '0000_baseline.sql'));
    const journal = JSON.parse(readFileSync(join(directory, 'meta/_journal.json'), 'utf8'));
    writeFileSync(join(baseline, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }));
    const database = drizzle(sqlite);
    migrate(database, { migrationsFolder: baseline });
    sqlite.prepare('INSERT INTO games (id, name, gm_code, player_code, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('game', 'Existing campaign', 'gm', 'player', 1);

    migrateDatabase(sqlite);

    expect(database.select({ name: games.name }).from(games).get()).toEqual({ name: 'Existing campaign' });
    database.insert(authSessions).values({ role: 'gm', gameId: 'game', tokenDigest: 'digest', expiresAt: new Date(60_000) }).run();
    expect(database.select({ gameId: authSessions.gameId }).from(authSessions).get()).toEqual({ gameId: 'game' });
    expect(sqlite.pragma('foreign_key_check')).toEqual([]);
  } finally {
    sqlite.close();
    rmSync(baseline, { recursive: true, force: true });
  }
});

it('opens a fresh database with enforced references, unique capitals, and immediate writes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rulers-db-'));
  const path = join(dir, 'test.db');
  vi.stubEnv('DATABASE_PATH', path);
  let connection: Database.Database | undefined;
  try {
    connection = db.$client;
    db.insert(games).values({ id: 'game', name: 'Campaign', gmCode: 'gm-code' }).run();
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
