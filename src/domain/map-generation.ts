import type { ResourceType, SettlementSize, TroopType, TroopClass, ArmourType } from '@/domain/types';
import { RESOURCE_RARITY } from '@/domain/constants';

// --- Territory Types ---

export type TerritoryType = 'Realm' | 'Neutral';

export const REALM_STARTING_COMMON_TABLE_ROLLS = 3;
export const REALM_STARTING_LUXURY_TABLE_ROLLS = 1;
export const REALM_STARTING_TROOPS = 5;

function rollD10(random: () => number) {
  return Math.floor(random() * 10) + 1;
}

// --- Roll Tables (from rules/08-territories-and-resources.md) ---

// Common Resources (1d10)
// 1-3 Timber, 4-6 Clay, 7-8 Iron(Ore), 9 Stone, 10 Luxury*
function rollCommonResources(random: () => number): ResourceType[] {
  const roll = rollD10(random);
  if (roll <= 3) return ['Timber'];
  if (roll <= 6) return ['Clay'];
  if (roll <= 8) return ['Ore'];
  if (roll === 9) return ['Stone'];
  // 10 -> roll on luxury table
  return rollLuxuryResources(random);
}

// Luxury Resources (1d10)
// 1-2 Silver→Gold, 3-4 Porcelain, 5-6 Lacquer, 7 Jewels, 8 Cotton→Silk, 9 Marble, 10 Expanded*
function rollLuxuryResources(random: () => number): ResourceType[] {
  const roll = rollD10(random);
  if (roll <= 2) return ['Gold'];
  if (roll <= 4) return ['Porcelain'];
  if (roll <= 6) return ['Lacquer'];
  if (roll === 7) return ['Jewels'];
  if (roll === 8) return ['Silk'];
  if (roll === 9) return ['Marble'];
  // 10 -> expanded luxury
  return rollExpandedLuxuryResources(random);
}

// Expanded Luxury (1d10)
// 1 Gold, 2 Spices, 3 Tea, 4 Coffee, 5 Tobacco, 6 Opium, 7 Silk, 8 Salt, 9 Sugar, 10 Roll Twice
function rollExpandedLuxuryResources(random: () => number): ResourceType[] {
  const roll = rollD10(random);
  if (roll === 1) return ['Gold'];
  if (roll === 2) return ['Spices'];
  if (roll === 3) return ['Tea'];
  if (roll === 4) return ['Coffee'];
  if (roll === 5) return ['Tobacco'];
  if (roll === 6) return ['Opium'];
  if (roll === 7) return ['Silk'];
  if (roll === 8) return ['Salt'];
  if (roll === 9) return ['Sugar'];
  // 10 -> roll twice on the expanded table
  return [...rollExpandedLuxuryResources(random), ...rollExpandedLuxuryResources(random)];
}

// --- Settlement Generation (1d10) ---

// 1-2 Nomad Camps (Village), 3-4 Tribal Village (Village),
// 5-6 Bandit Camp (Village), 7 Monastic Enclave (Village),
// 8-9 Trading Post (Town), 10 City State (City)

export interface GeneratedSettlement {
  name: string;
  size: SettlementSize;
  type: string;
}

const SETTLEMENT_ROLL_TABLE: Array<{ type: string; size: SettlementSize; minRoll: number; maxRoll: number }> = [
  { type: 'Nomad Camp', size: 'Village', minRoll: 1, maxRoll: 2 },
  { type: 'Tribal Village', size: 'Village', minRoll: 3, maxRoll: 4 },
  { type: 'Bandit Camp', size: 'Village', minRoll: 5, maxRoll: 6 },
  { type: 'Monastic Enclave', size: 'Village', minRoll: 7, maxRoll: 7 },
  { type: 'Trading Post', size: 'Town', minRoll: 8, maxRoll: 9 },
  { type: 'City State', size: 'City', minRoll: 10, maxRoll: 10 },
];

function rollSettlement(random: () => number): GeneratedSettlement {
  const roll = rollD10(random);
  const entry = SETTLEMENT_ROLL_TABLE.find((e) => roll >= e.minRoll && roll <= e.maxRoll)!;
  return {
    name: entry.type,
    size: entry.size,
    type: entry.type,
  };
}

// --- Resource Site Generation ---

export interface GeneratedResource {
  resourceType: ResourceType;
  rarity: 'Common' | 'Luxury';
  settlement: GeneratedSettlement;
}

/**
 * Generate resources for a territory based on its type.
 *
 * Realm territories: 3 rolls on the common table + 1 roll on the luxury table.
 * Neutral territories: 2 rolls on the common table + 2 rolls on the luxury table.
 *
 * Each resource site gets a settlement (per rules).
 */
export function generateTerritoryResources(type: TerritoryType, random: () => number): GeneratedResource[] {
  const isRealm = type === 'Realm';
  const commonRolls = isRealm ? REALM_STARTING_COMMON_TABLE_ROLLS : 2;
  const luxuryRolls = isRealm ? REALM_STARTING_LUXURY_TABLE_ROLLS : 2;
  const resources: GeneratedResource[] = [];

  for (let i = 0; i < commonRolls + luxuryRolls; i++) {
    const rolledResources = i < commonRolls ? rollCommonResources(random) : rollLuxuryResources(random);
    for (const resourceType of rolledResources) {
      resources.push({
        resourceType,
        rarity: RESOURCE_RARITY[resourceType],
        settlement: isRealm
          ? { name: `Settlement ${resources.length + 1}`, size: 'Village', type: 'Realm Settlement' }
          : rollSettlement(random),
      });
    }
  }

  return resources;
}

export function generateMap(
  territories: readonly { type: TerritoryType }[],
  random: () => number,
): Array<{ territoryIndex: number; resources: GeneratedResource[] }> {
  return territories.map((territory, territoryIndex) => ({
    territoryIndex,
    resources: generateTerritoryResources(territory.type, random),
  }));
}

// --- Realm Starting Troops ---

export interface GeneratedTroop {
  type: TroopType;
  class: TroopClass;
  armourType: ArmourType;
}

export function generateRealmStartingTroops(): GeneratedTroop[] {
  return Array.from(
    { length: REALM_STARTING_TROOPS },
    (): GeneratedTroop => ({ type: 'Spearmen', class: 'Basic', armourType: 'Light' }),
  );
}
