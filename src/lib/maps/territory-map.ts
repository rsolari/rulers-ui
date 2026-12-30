import { getHexCoordKey, HEX_DIRECTIONS } from '@/domain/hex-coordinates';
import type {
  CuratedMapTerritoryDefinition,
  GameMapData,
  MapHexData,
} from '@/lib/maps/types';

export type TerritoryMapHexData = Pick<
  MapHexData,
  'id' | 'q' | 'r' | 'hexKind' | 'waterKind' | 'terrainType' | 'territoryId' | 'features'
>;

export interface TerritoryMapData {
  territoryId: string;
  territoryName: string;
  selectableHexIds: string[];
  hexes: TerritoryMapHexData[];
}

export interface CuratedSetupTerritory extends CuratedMapTerritoryDefinition {
  suggestedStartHexId: string | null;
  selectableHexIds: string[];
}

export interface CuratedSetupMap {
  key: string;
  name: string;
  version: number;
  territoryCount: number;
  territories: CuratedSetupTerritory[];
  hexes: TerritoryMapHexData[];
}

const hexesByCoordCache = new WeakMap<TerritoryMapHexData[], Map<string, TerritoryMapHexData>>();

export function getTerritoryMapContext(hexes: TerritoryMapHexData[], territoryId: string) {
  let hexesByCoord = hexesByCoordCache.get(hexes);
  if (!hexesByCoord) {
    hexesByCoord = new Map();
    for (const hex of hexes) {
      hexesByCoord.set(getHexCoordKey(hex.q, hex.r), hex);
    }
    hexesByCoordCache.set(hexes, hexesByCoord);
  }

  const visibleTerritoryIds = new Set([territoryId]);
  const waterIds = new Set<string>();
  // Flood-fill connected water with a three-hex sea limit and no lake limit.
  const seaDepthLimit = 3;
  const queue: Array<{ hex: TerritoryMapHexData; depth: number; waterKind: TerritoryMapHexData['waterKind'] }> = [];

  for (const hex of hexes) {
    if (hex.territoryId !== territoryId) continue;

    for (const direction of HEX_DIRECTIONS) {
      const neighbor = hexesByCoord.get(getHexCoordKey(hex.q + direction.q, hex.r + direction.r));
      if (neighbor?.territoryId) {
        visibleTerritoryIds.add(neighbor.territoryId);
      }
      if (neighbor?.hexKind === 'water' && !waterIds.has(neighbor.id)) {
        waterIds.add(neighbor.id);
        queue.push({ hex: neighbor, depth: 1, waterKind: neighbor.waterKind });
      }
    }
  }

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const { hex, depth, waterKind } = queue[cursor];
    if (waterKind === 'sea' && depth >= seaDepthLimit) continue;

    for (const direction of HEX_DIRECTIONS) {
      const neighbor = hexesByCoord.get(getHexCoordKey(hex.q + direction.q, hex.r + direction.r));
      if (neighbor?.hexKind === 'water' && !waterIds.has(neighbor.id)) {
        waterIds.add(neighbor.id);
        queue.push({ hex: neighbor, depth: depth + 1, waterKind: neighbor.waterKind ?? waterKind });
      }
    }
  }

  return { visibleTerritoryIds, waterIds };
}

const gameMapIndexes = new WeakMap<GameMapData['hexes'], {
  hexes: TerritoryMapHexData[];
  hexIdsByTerritory: Map<string, string[]>;
}>();

export function buildGameTerritoryMapData(
  gameMap: GameMapData,
  territoryId: string,
): TerritoryMapData | null {
  const territory = gameMap.territories.find((entry) => entry.id === territoryId);
  if (!territory) return null;

  let index = gameMapIndexes.get(gameMap.hexes);
  if (!index) {
    const hexes = gameMap.hexes.toSorted((left, right) => left.r - right.r || left.q - right.q);
    const hexIdsByTerritory = new Map<string, string[]>();
    for (const hex of hexes) {
      if (hex.hexKind !== 'land' || !hex.territoryId) continue;
      const hexIds = hexIdsByTerritory.get(hex.territoryId);
      if (hexIds) hexIds.push(hex.id);
      else hexIdsByTerritory.set(hex.territoryId, [hex.id]);
    }
    index = { hexes, hexIdsByTerritory };
    gameMapIndexes.set(gameMap.hexes, index);
  }

  return {
    territoryId,
    territoryName: territory.name,
    selectableHexIds: index.hexIdsByTerritory.get(territoryId) ?? [],
    hexes: index.hexes,
  };
}

export function getPreferredTerritoryHexIds({ selectableHexIds, suggestedStartHexId }: CuratedSetupTerritory) {
  if (!suggestedStartHexId || !selectableHexIds.includes(suggestedStartHexId)) {
    return selectableHexIds;
  }

  return [suggestedStartHexId, ...selectableHexIds.filter((hexId) => hexId !== suggestedStartHexId)];
}
