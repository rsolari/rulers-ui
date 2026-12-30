// @vitest-environment node
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DB } from '@/db';
import { migrateDatabase } from '@/db/migrate';
import * as schema from '@/db/schema';
import type { CuratedMapDefinition, CuratedMapHexDefinition } from '@/lib/maps/types';
import { importCuratedGameMap, validateCuratedMapDefinition } from '@/server/services/maps';

const { gameMaps, games, mapHexFeatures, mapHexes, territories } = schema;

const definition: CuratedMapDefinition = {
  key: 'test-map',
  name: 'Test Map',
  version: 1,
  territories: [{ key: 'north', name: 'North' }, { key: 'south', name: 'South' }],
  hexes: [
    ...Array.from({ length: 250 }, (_, q): CuratedMapHexDefinition => ({
      q, r: 0, kind: 'land', terrainType: 'flat_farmland', territoryKey: 'north',
      features: [{ type: 'river', name: 'North River', metadata: { riverIndex: 2 } }],
    })),
    { q: 250, r: 0, kind: 'water', waterKind: 'sea', features: [{ type: 'reef' }] },
    { q: 251, r: 0, kind: 'land', terrainType: 'hills', territoryKey: 'south', features: [{ type: 'volcano' }] },
  ],
};

describe('validateCuratedMapDefinition', () => {
  it('rejects invalid land hexes', () => {
    expect(() => validateCuratedMapDefinition({
      ...definition,
      hexes: [{ q: 0, r: 0, kind: 'land', terrainType: 'flat_farmland', territoryKey: 'missing-territory' }],
    })).toThrow(/unknown territory/);
  });
});

describe('importCuratedGameMap', () => {
  let sqlite: Database.Database;
  let database: DB;
  const mapInserts: Array<{ table: string; parameters: number }> = [];

  beforeEach(() => {
    sqlite = new Database(':memory:');
    migrateDatabase(sqlite);
    mapInserts.length = 0;
    database = drizzle(sqlite, {
      schema,
      logger: {
        logQuery(query, params) {
          const insert = /^insert into "(game_maps|map_hexes|map_hex_features)"/.exec(query);
          if (insert) mapInserts.push({ table: insert[1], parameters: params.length });
        },
      },
    });
    database.insert(games).values({ id: 'game-1', name: 'Campaign', gmCode: 'gm-code' }).run();
  });

  afterEach(() => {
    sqlite.close();
  });

  it('batches selected land, water, and attached features under SQLite’s parameter limit', () => {
    const imported = database.transaction((tx) => {
      tx.insert(territories).values({ id: 'territory-1', gameId: 'game-1', name: 'North' }).run();
      return importCuratedGameMap(tx, { gameId: 'game-1', definition, territoryIdsByKey: { north: 'territory-1' } });
    });

    expect(mapInserts.filter(({ table }) => table === 'game_maps')).toHaveLength(1);
    expect(mapInserts.filter(({ table }) => table === 'map_hexes')).toHaveLength(3);
    expect(mapInserts.filter(({ table }) => table === 'map_hex_features')).toHaveLength(2);
    expect(Math.max(...mapInserts.map(({ parameters }) => parameters))).toBeLessThanOrEqual(999);

    const storedHexes = database.select().from(mapHexes).where(eq(mapHexes.gameMapId, imported.gameMapId)).all();
    expect(storedHexes).toHaveLength(251);
    expect(imported.territoryHexIds.get('north')).toEqual(
      Array.from({ length: 250 }, (_, q) => imported.hexIdsByCoordKey.get(`${q}:0`)),
    );
    expect(storedHexes.find(({ q }) => q === 249)).toMatchObject({
      id: imported.hexIdsByCoordKey.get('249:0'), hexKind: 'land', terrainType: 'flat_farmland', territoryId: 'territory-1',
    });
    expect(storedHexes.find(({ q }) => q === 250)).toMatchObject({
      id: imported.hexIdsByCoordKey.get('250:0'), hexKind: 'water', waterKind: 'sea', territoryId: null,
    });
    expect(imported.hexIdsByCoordKey.has('251:0')).toBe(false);

    const storedFeatures = database.select().from(mapHexFeatures).all();
    expect(storedFeatures).toHaveLength(251);
    expect(storedFeatures).toContainEqual(expect.objectContaining({
      hexId: imported.hexIdsByCoordKey.get('249:0'), featureType: 'river', name: 'North River', metadata: '{"riverIndex":2}',
    }));
    expect(storedFeatures).toContainEqual(expect.objectContaining({
      hexId: imported.hexIdsByCoordKey.get('250:0'), featureType: 'reef', name: null, metadata: null,
    }));
  });

  it('rolls back the map and its features with the enclosing setup transaction', () => {
    expect(() => database.transaction((tx) => {
      tx.insert(territories).values({ id: 'territory-1', gameId: 'game-1', name: 'North' }).run();
      importCuratedGameMap(tx, {
        gameId: 'game-1',
        definition: { ...definition, hexes: definition.hexes.slice(0, 2) },
        territoryIdsByKey: { north: 'territory-1' },
      });
      throw new Error('Invalid starting settlement');
    })).toThrow('Invalid starting settlement');

    expect(database.select().from(territories).all()).toEqual([]);
    expect(database.select().from(gameMaps).all()).toEqual([]);
    expect(database.select().from(mapHexes).all()).toEqual([]);
    expect(database.select().from(mapHexFeatures).all()).toEqual([]);
  });
});
