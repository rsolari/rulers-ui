import { describe, expect, it } from 'vitest';
import { generateRealmStartingTroops, generateTerritoryResources } from '@/domain/map-generation';
import { RESOURCE_RARITY } from '@/domain/constants';

function randomFromRolls(...rolls: number[]) {
  let index = 0;
  return () => {
    const roll = rolls[index++];
    if (roll === undefined) throw new Error('Unexpected extra roll');
    return (roll - 0.5) / 10;
  };
}

describe('generateTerritoryResources', () => {
  it('can generate expanded luxury resources for realm territories with villages on every site', () => {
    const resources = generateTerritoryResources('Realm', randomFromRolls(1, 4, 9, 10, 2));

    expect(resources.map((resource) => resource.resourceType)).toEqual([
      'Timber',
      'Clay',
      'Stone',
      'Spices',
    ]);
    expect(resources.map((resource) => resource.settlement.size)).toEqual([
      'Village',
      'Village',
      'Village',
      'Village',
    ]);
    expect(resources[3]?.rarity).toBe('Luxury');
  });

  it('rolls twice when expanded luxury hits 10', () => {
    const resources = generateTerritoryResources('Realm', randomFromRolls(1, 4, 9, 10, 10, 1, 2));

    expect(resources.map((resource) => resource.resourceType)).toEqual([
      'Timber',
      'Clay',
      'Stone',
      'Gold',
      'Spices',
    ]);
    expect(resources.every((resource) => resource.settlement.size === 'Village')).toBe(true);
  });

  it('cascades a common-table 10 into a luxury resource without rerolling the slot', () => {
    const resources = generateTerritoryResources('Realm', randomFromRolls(10, 2, 1, 4, 6));

    expect(resources.map((resource) => resource.resourceType)).toEqual([
      'Gold',
      'Timber',
      'Clay',
      'Lacquer',
    ]);
    expect(resources.map((resource) => resource.rarity)).toEqual([
      'Luxury',
      'Common',
      'Common',
      'Luxury',
    ]);
  });

  it('maps a zero-valued RNG draw to the lowest valid settlement roll', () => {
    const resources = generateTerritoryResources('Neutral', () => 0);

    expect(resources.map((resource) => resource.settlement.name)).toEqual([
      'Nomad Camp', 'Nomad Camp', 'Nomad Camp', 'Nomad Camp',
    ]);
  });

  it('keeps random settlement sizes for neutral territories', () => {
    const resources = generateTerritoryResources('Neutral', randomFromRolls(1, 8, 4, 10, 2, 7, 5, 6));

    expect(resources.map((resource) => resource.resourceType)).toEqual([
      'Timber',
      'Clay',
      'Gold',
      'Lacquer',
    ]);
    expect(resources.map((resource) => resource.settlement.size)).toEqual([
      'Town',
      'City',
      'Village',
      'Village',
    ]);
  });

  it('can produce extra luxury resources from neutral common-table rolls', () => {
    const resources = generateTerritoryResources('Neutral', randomFromRolls(10, 1, 8, 9, 2, 5, 7, 4, 6));

    expect(resources.map((resource) => resource.resourceType)).toEqual([
      'Gold',
      'Stone',
      'Lacquer',
      'Porcelain',
    ]);
    expect(resources.map((resource) => resource.rarity)).toEqual([
      'Luxury',
      'Common',
      'Luxury',
      'Luxury',
    ]);
  });
});

describe('RESOURCE_RARITY', () => {
  it('marks expanded resources as luxury', () => {
    expect(RESOURCE_RARITY.Spices).toBe('Luxury');
    expect(RESOURCE_RARITY.Tea).toBe('Luxury');
    expect(RESOURCE_RARITY.Coffee).toBe('Luxury');
    expect(RESOURCE_RARITY.Tobacco).toBe('Luxury');
    expect(RESOURCE_RARITY.Opium).toBe('Luxury');
    expect(RESOURCE_RARITY.Salt).toBe('Luxury');
    expect(RESOURCE_RARITY.Sugar).toBe('Luxury');
  });
});

describe('generateRealmStartingTroops', () => {
  it('starts the realm with five basic Spearmen in Light armour', () => {
    const troops = generateRealmStartingTroops();

    expect(troops).toHaveLength(5);
    for (const troop of troops) {
      expect(troop).toEqual({ type: 'Spearmen', class: 'Basic', armourType: 'Light' });
    }
  });
});
