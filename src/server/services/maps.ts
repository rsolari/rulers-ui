import 'server-only';
import { and, asc, eq, getTableColumns, isNull } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import type { DatabaseExecutor, Transaction } from '@/db';
import { gameMaps, mapHexFeatures, mapHexes, settlements } from '@/db/schema';
import { getHexCoordKey, HEX_DIRECTIONS } from '@/domain/hex-coordinates';
import type { CuratedSetupMap, CuratedSetupTerritory } from '@/lib/maps/territory-map';
import type { CuratedMapDefinition, CuratedMapFeatureDefinition } from '@/lib/maps/types';

export const DEFAULT_CURATED_MAP_KEY = 'world-v1';

const CURATED_MAP_LOADERS = {
  [DEFAULT_CURATED_MAP_KEY]: () => import('@/lib/maps/definitions/world-v1')
    .then<CuratedMapDefinition>(({ WORLD_V1_MAP_DEFINITION }) => WORLD_V1_MAP_DEFINITION),
};
const curatedMapDefinitions = new Map<string, Promise<CuratedMapDefinition>>();
let curatedSetupMaps: Promise<CuratedSetupMap[]> | undefined;

export function isCuratedMapKey(key: string): key is keyof typeof CURATED_MAP_LOADERS {
  return Object.hasOwn(CURATED_MAP_LOADERS, key);
}

// Stay within SQLite's historical 999-variable limit even on builds that allow more.
const SQLITE_PARAMETER_LIMIT = 999;
const HEX_BATCH_SIZE = Math.floor(SQLITE_PARAMETER_LIMIT / Object.keys(getTableColumns(mapHexes)).length);
const FEATURE_BATCH_SIZE = Math.floor(SQLITE_PARAMETER_LIMIT / Object.keys(getTableColumns(mapHexFeatures)).length);

type MapReadDatabase = Pick<DatabaseExecutor, 'select'>;

export interface ImportedCuratedGameMap {
  gameMapId: string;
  territoryHexIds: Map<string, string[]>;
  hexIdsByCoordKey: Map<string, string>;
}

function getHexIssues(definition: CuratedMapDefinition) {
  const issues: string[] = [];
  const territoryKeys = new Set(definition.territories.map((territory) => territory.key));
  const seenHexes = new Set<string>();
  const landHexKeys = new Set<string>();

  for (const hex of definition.hexes) {
    const hexKey = getHexCoordKey(hex.q, hex.r);

    if (seenHexes.has(hexKey)) {
      issues.push(`Duplicate hex coordinate ${hexKey} in ${definition.key}.`);
      continue;
    }

    seenHexes.add(hexKey);

    if (hex.kind === 'land') {
      landHexKeys.add(hexKey);

      if (!hex.terrainType) {
        issues.push(`Land hex ${hexKey} is missing terrainType.`);
      }

      if (!hex.territoryKey) {
        issues.push(`Land hex ${hexKey} is missing territoryKey.`);
      } else if (!territoryKeys.has(hex.territoryKey)) {
        issues.push(`Land hex ${hexKey} references unknown territory ${hex.territoryKey}.`);
      }

      continue;
    }

    if (!hex.waterKind) {
      issues.push(`Water hex ${hexKey} is missing waterKind.`);
    }
  }

  for (const start of definition.suggestedStarts ?? []) {
    if (!territoryKeys.has(start.territoryKey)) {
      issues.push(`Suggested start references unknown territory ${start.territoryKey}.`);
      continue;
    }

    const startHexKey = getHexCoordKey(start.hex.q, start.hex.r);
    if (!landHexKeys.has(startHexKey)) {
      issues.push(`Suggested start ${startHexKey} does not reference a land hex.`);
    }
  }

  return issues;
}

export function validateCuratedMapDefinition(definition: CuratedMapDefinition) {
  const issues = getHexIssues(definition);

  if (issues.length > 0) {
    throw new Error(issues.join(' '));
  }

  return definition;
}

export async function getCuratedMapDefinition(mapKey = DEFAULT_CURATED_MAP_KEY): Promise<CuratedMapDefinition> {
  if (!isCuratedMapKey(mapKey)) {
    throw new Error(`Unknown curated map key "${mapKey}".`);
  }

  let definition = curatedMapDefinitions.get(mapKey);
  if (!definition) {
    definition = CURATED_MAP_LOADERS[mapKey]().then(validateCuratedMapDefinition);
    curatedMapDefinitions.set(mapKey, definition);
  }
  return definition;
}

function buildCuratedSetupMap(definition: CuratedMapDefinition): CuratedSetupMap {
  const suggestedStarts = new Map<string, string>();
  for (const start of definition.suggestedStarts ?? []) {
    if (!suggestedStarts.has(start.territoryKey)) {
      suggestedStarts.set(start.territoryKey, getHexCoordKey(start.hex.q, start.hex.r));
    }
  }
  const territories: CuratedSetupTerritory[] = definition.territories.map((territory) => ({
    ...territory,
    suggestedStartHexId: suggestedStarts.get(territory.key) ?? null,
    selectableHexIds: [],
  }));
  const territoriesByKey = new Map(territories.map((territory) => [territory.key, territory]));
  const hexes = definition.hexes.map((hex) => {
    const id = getHexCoordKey(hex.q, hex.r);
    if (hex.kind === 'land') territoriesByKey.get(hex.territoryKey)?.selectableHexIds.push(id);
    return {
      id,
      q: hex.q,
      r: hex.r,
      hexKind: hex.kind,
      waterKind: hex.kind === 'water' ? hex.waterKind : null,
      terrainType: hex.kind === 'land' ? hex.terrainType : null,
      territoryId: hex.kind === 'land' ? hex.territoryKey : null,
      features: hex.features?.map((feature) => ({
        featureType: feature.type,
        name: feature.name ?? null,
        riverIndex: (feature.metadata?.riverIndex as number) ?? null,
      })) ?? [],
    };
  });
  return {
    key: definition.key,
    name: definition.name,
    version: definition.version,
    territoryCount: territories.length,
    territories,
    hexes,
  };
}

export function listCuratedMapDefinitions() {
  return curatedSetupMaps ??= Promise.all(Object.keys(CURATED_MAP_LOADERS).map(async (key) => (
    buildCuratedSetupMap(await getCuratedMapDefinition(key))
  )));
}

// Setup owns the transaction so that a failure after import also rolls back the map.
export function importCuratedGameMap(
  tx: Transaction,
  {
    gameId,
    definition,
    territoryIdsByKey,
  }: {
    gameId: string;
    definition: CuratedMapDefinition;
    territoryIdsByKey: Record<string, string>;
  },
): ImportedCuratedGameMap {
  const gameMapId = uuid();

  tx.insert(gameMaps).values({
    id: gameMapId,
    gameId,
    mapKey: definition.key,
    name: definition.name,
    version: definition.version,
  }).run();

  const territoryHexIds = new Map<string, string[]>();
  const hexIdsByCoordKey = new Map<string, string>();
  const hexBatch: (typeof mapHexes.$inferInsert)[] = [];
  const featureBatch: (typeof mapHexFeatures.$inferInsert)[] = [];
  const pendingFeatures: Array<{ hexId: string; features: CuratedMapFeatureDefinition[] }> = [];

  function flushFeatures() {
    if (featureBatch.length === 0) return;
    tx.insert(mapHexFeatures).values(featureBatch).run();
    featureBatch.length = 0;
  }

  function flushHexes() {
    if (hexBatch.length === 0) return;
    tx.insert(mapHexes).values(hexBatch).run();
    hexBatch.length = 0;

    for (const { hexId, features } of pendingFeatures) {
      for (const feature of features) {
        featureBatch.push({
          id: uuid(),
          hexId,
          featureType: feature.type,
          name: feature.name ?? null,
          metadata: feature.metadata ? JSON.stringify(feature.metadata) : null,
        });
        if (featureBatch.length === FEATURE_BATCH_SIZE) flushFeatures();
      }
    }
    pendingFeatures.length = 0;
  }

  for (const hex of definition.hexes) {
    if (hex.kind === 'land' && !Object.hasOwn(territoryIdsByKey, hex.territoryKey)) continue;
    const territoryId = hex.kind === 'land' ? territoryIdsByKey[hex.territoryKey] : null;

    const hexId = uuid();
    hexBatch.push({
      id: hexId,
      gameMapId,
      q: hex.q,
      r: hex.r,
      hexKind: hex.kind,
      waterKind: hex.kind === 'water' ? hex.waterKind : null,
      terrainType: hex.kind === 'land' ? hex.terrainType : null,
      territoryId,
    });
    hexIdsByCoordKey.set(getHexCoordKey(hex.q, hex.r), hexId);

    if (hex.kind === 'land') {
      const hexIds = territoryHexIds.get(hex.territoryKey);
      if (hexIds) hexIds.push(hexId);
      else territoryHexIds.set(hex.territoryKey, [hexId]);
    }

    if (hex.features?.length) pendingFeatures.push({ hexId, features: hex.features });
    if (hexBatch.length === HEX_BATCH_SIZE) flushHexes();
  }

  flushHexes();
  flushFeatures();
  return { gameMapId, territoryHexIds, hexIdsByCoordKey };
}

async function getTerritoryLandHexes(database: MapReadDatabase, territoryId: string) {
  return database.select({
    id: mapHexes.id,
    territoryId: mapHexes.territoryId,
    q: mapHexes.q,
    r: mapHexes.r,
  })
    .from(mapHexes)
    .where(and(
      eq(mapHexes.territoryId, territoryId),
      eq(mapHexes.hexKind, 'land'),
    ))
    .orderBy(asc(mapHexes.r), asc(mapHexes.q));
}

export async function getLandHexById(database: MapReadDatabase, hexId: string) {
  return database.select({
    id: mapHexes.id,
    territoryId: mapHexes.territoryId,
    gameMapId: mapHexes.gameMapId,
    q: mapHexes.q,
    r: mapHexes.r,
    terrainType: mapHexes.terrainType,
    hexKind: mapHexes.hexKind,
  })
    .from(mapHexes)
    .where(and(
      eq(mapHexes.id, hexId),
      eq(mapHexes.hexKind, 'land'),
    ))
    .get();
}

export async function getWaterHexById(database: MapReadDatabase, hexId: string) {
  return database.select({
    id: mapHexes.id,
    territoryId: mapHexes.territoryId,
    gameMapId: mapHexes.gameMapId,
    q: mapHexes.q,
    r: mapHexes.r,
    waterKind: mapHexes.waterKind,
    hexKind: mapHexes.hexKind,
  })
    .from(mapHexes)
    .where(and(
      eq(mapHexes.id, hexId),
      eq(mapHexes.hexKind, 'water'),
    ))
    .get();
}

export async function getAvailableSettlementHexId(database: MapReadDatabase, territoryId: string) {
  const [landHexes, occupiedHexes] = await Promise.all([
    getTerritoryLandHexes(database, territoryId),
    database.select({ hexId: settlements.hexId })
      .from(settlements)
      .where(eq(settlements.territoryId, territoryId)),
  ]);

  const occupiedHexIds = new Set(
    occupiedHexes
      .map((settlement) => settlement.hexId)
      .filter((hexId): hexId is string => Boolean(hexId)),
  );

  return landHexes.find((hex) => !occupiedHexIds.has(hex.id))?.id ?? null;
}

export function isSettlementHexAvailable(
  database: MapReadDatabase,
  territoryId: string,
  hexId: string,
) {
  return Boolean(database.select({ id: mapHexes.id })
    .from(mapHexes)
    .leftJoin(settlements, and(eq(settlements.territoryId, territoryId), eq(settlements.hexId, mapHexes.id)))
    .where(and(
      eq(mapHexes.id, hexId),
      eq(mapHexes.territoryId, territoryId),
      eq(mapHexes.hexKind, 'land'),
      isNull(settlements.id),
    ))
    .get());
}

export async function getDefaultArmyHexId(
  database: MapReadDatabase,
  territoryId: string,
  realmId: string,
) {
  const town = await database.select({ hexId: settlements.hexId })
    .from(settlements)
    .where(and(
      eq(settlements.territoryId, territoryId),
      eq(settlements.realmId, realmId),
      eq(settlements.size, 'Town'),
    ))
    .get();

  if (town?.hexId) {
    return town.hexId;
  }

  const firstLandHex = await database.select({ id: mapHexes.id })
    .from(mapHexes)
    .where(and(
      eq(mapHexes.territoryId, territoryId),
      eq(mapHexes.hexKind, 'land'),
    ))
    .orderBy(asc(mapHexes.r), asc(mapHexes.q))
    .get();

  return firstLandHex?.id ?? null;
}

export async function getDefaultFleetHexId(
  database: MapReadDatabase,
  territoryId: string,
) {
  const landHexes = await getTerritoryLandHexes(database, territoryId);
  if (landHexes.length === 0) {
    return null;
  }

  const gameMapId = await database.select({ gameMapId: mapHexes.gameMapId })
    .from(mapHexes)
    .where(eq(mapHexes.id, landHexes[0].id))
    .get();

  if (!gameMapId?.gameMapId) {
    return null;
  }

  const waterHexes = await database.select({
    id: mapHexes.id,
    q: mapHexes.q,
    r: mapHexes.r,
  })
    .from(mapHexes)
    .where(and(
      eq(mapHexes.gameMapId, gameMapId.gameMapId),
      eq(mapHexes.hexKind, 'water'),
    ))
    .all();

  const waterByCoord = new Map(waterHexes.map((hex) => [getHexCoordKey(hex.q, hex.r), hex.id]));

  for (const landHex of landHexes) {
    for (const direction of HEX_DIRECTIONS) {
      const waterHexId = waterByCoord.get(getHexCoordKey(landHex.q + direction.q, landHex.r + direction.r));
      if (waterHexId) {
        return waterHexId;
      }
    }
  }

  return null;
}
