import type Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import path from 'path';

const migrationsFolder = path.resolve(process.cwd(), 'src/db/migrations');

export function migrateDatabase(sqlite: Database.Database): void {
  sqlite.pragma('foreign_keys = ON');
  migrate(drizzle(sqlite), { migrationsFolder });
}
