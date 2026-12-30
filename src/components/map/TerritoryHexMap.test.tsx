import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TerritoryHexMap } from '@/components/map/TerritoryHexMap';
import { buildGameTerritoryMapData, type TerritoryMapData } from '@/lib/maps/territory-map';

const territoryMap: TerritoryMapData = {
  territoryId: 'territory-1',
  territoryName: 'Test Territory',
  selectableHexIds: ['0:0'],
  hexes: [
    {
      id: '0:0',
      q: 0,
      r: 0,
      hexKind: 'land',
      waterKind: null,
      terrainType: 'flat_grassland',
      territoryId: 'territory-1',
      features: [],
    },
  ],
};

describe('TerritoryHexMap responsive affordances', () => {
  it('uses responsive full-map heights and touch-sized zoom controls', () => {
    render(<TerritoryHexMap data={territoryMap} variant="full" />);

    expect(screen.getByTestId('territory-map-territory-1').getAttribute('class')).toContain('h-64');
    expect(screen.getByTestId('territory-map-territory-1').getAttribute('class')).toContain('md:h-80');
    expect(screen.getByRole('button', { name: 'Zoom in' }).className).toContain('min-h-11');
    expect(screen.getByRole('button', { name: 'Zoom out' }).className).toContain('min-w-11');
  });

  it('allows callers to provide a context-specific height class', () => {
    render(<TerritoryHexMap data={territoryMap} heightClassName="h-52 w-full" />);

    expect(screen.getByTestId('territory-map-territory-1').getAttribute('class')).toBe('h-52 w-full');
  });
});

it('renders adjacent water even when persisted hex IDs are not coordinate keys', () => {
  const details = { landmarks: [], settlement: null, armies: [], fleets: [] };
  const data = buildGameTerritoryMapData({
    mapName: 'Test Game',
    territories: [{ id: territoryMap.territoryId, name: territoryMap.territoryName, realmId: null }],
    realms: [],
    hexes: [
      { ...territoryMap.hexes[0], ...details, id: 'saved-land' },
      { ...details, id: 'saved-coast', q: 1, r: 0, hexKind: 'water', waterKind: 'sea', terrainType: null, territoryId: null, features: [] },
      { ...details, id: 'saved-ocean', q: 10, r: 0, hexKind: 'water', waterKind: 'sea', terrainType: null, territoryId: null, features: [] },
    ],
  }, territoryMap.territoryId)!;
  const select = vi.fn();

  render(<TerritoryHexMap data={data} onHexSelect={select} />);
  fireEvent.click(screen.getByTestId('territory-hex-saved-coast'));
  expect(select).not.toHaveBeenCalled();
  expect(screen.queryByTestId('territory-hex-saved-ocean')).not.toBeInTheDocument();
  fireEvent.click(screen.getByTestId('territory-hex-saved-land'));
  expect(select).toHaveBeenCalledWith('saved-land');
});
