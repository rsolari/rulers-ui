import 'server-only';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import path from 'path';
import fs from 'fs';
import * as schema from './schema';
import { migrateDatabase } from './migrate';
import { resolveDatabasePath } from './path';

export type DB = ReturnType<typeof drizzle<typeof schema>>;
export type Transaction = Parameters<Parameters<DB['transaction']>[0]>[0];
export type DatabaseExecutor = DB | Transaction;

const globalForDb = globalThis as typeof globalThis & { __rulersDb?: DB };

function openDatabase(): DB {
  const dbPath = resolveDatabasePath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new Database(dbPath, { timeout: 5000 });
  try {
    sqlite.pragma('journal_mode = WAL');
    migrateDatabase(sqlite);
    const database = drizzle(sqlite, { schema });
    const transaction = database.transaction.bind(database);
    database.transaction = (fn, config = { behavior: 'immediate' }) => transaction(fn, config);
    return database;
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

export const db = new Proxy({} as DB, {
  get(_target, prop) {
    const real = globalForDb.__rulersDb ??= openDatabase();
    const value = Reflect.get(real, prop);
    return typeof value === 'function' ? value.bind(real) : value;
  },
});

export function writeTransaction<T>(fn: (tx: Transaction) => T, database: DatabaseExecutor = db): T {
  return database.transaction(fn, { behavior: 'immediate' });
}
