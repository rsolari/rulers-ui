import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { CuratedSetupMap, TerritoryMapHexData } from '@/lib/maps/territory-map';
import SetupWizard from './page';

vi.mock('next/navigation', () => ({
  useParams: () => ({ gameId: 'campaign' }),
  useRouter: () => ({ push: vi.fn() }),
}));

const hexes: TerritoryMapHexData[] = Array.from({ length: 17 }, (_, index) => {
  const q = index < 13 ? index - 4 : 0;
  const r = Math.max(0, index - 12);
  const waterKind = r > 0 ? 'lake' : q < 0 ? 'sea' : null;
  return {
    id: `${q}:${r}`, q, r,
    hexKind: waterKind ? 'water' : 'land',
    waterKind,
    terrainType: waterKind ? null : 'flat_farmland',
    territoryId: waterKind ? null : q < 5 ? 'north' : 'south',
    features: [],
  };
});
const world: CuratedSetupMap = {
  key: 'test-map', name: 'Test World', version: 1, territoryCount: 2,
  hexes,
  territories: [
    { key: 'north', name: 'North', suggestedStartHexId: '1:0', selectableHexIds: ['0:0', '1:0', '2:0', '3:0', '4:0'] },
    { key: 'south', name: 'South', suggestedStartHexId: null, selectableHexIds: ['5:0', '6:0', '7:0', '8:0'] },
  ],
};

describe('setup maps', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders the shared world, then crops and allows placement only in the selected territory', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.3);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([world])));
    render(<SetupWizard />);

    const preview = await screen.findByRole('img', { name: 'North territory map' });
    expect(within(preview).getByTestId('territory-hex--4:0')).toBeInTheDocument();
    expect(within(preview).getByTestId('territory-hex-8:0')).toBeInTheDocument();
    const previewViewBox = preview.getAttribute('viewBox');

    fireEvent.click(screen.getByRole('button', { name: 'Generate Map' }));
    const placementMap = await screen.findByRole('application', { name: 'North territory map' });
    const placement = within(placementMap);
    expect(placementMap.getAttribute('viewBox')).not.toBe(previewViewBox);
    expect(placement.queryByTestId('territory-hex--4:0')).not.toBeInTheDocument();
    expect(placement.getByTestId('territory-hex--3:0')).toBeInTheDocument();
    expect(placement.getByTestId('territory-hex-0:4')).toBeInTheDocument();
    expect(placement.getByTestId('territory-hex-8:0')).toBeInTheDocument();
    expect(placementMap.querySelectorAll('path[stroke="#3a2a1e"]')).toHaveLength(22);
    expect(within(placement.getByTestId('territory-hex-1:0')).getByText('Settlement 1')).toBeInTheDocument();

    const neighbor = placement.getByTestId('territory-hex-5:0');
    fireEvent.click(neighbor);
    expect(within(neighbor).queryByText('Settlement 1')).not.toBeInTheDocument();
    const destination = placement.getByTestId('territory-hex-4:0');
    fireEvent.click(destination);
    expect(within(destination).getByText('Settlement 1')).toBeInTheDocument();
    expect(within(placement.getByTestId('territory-hex-1:0')).queryByText('Settlement 1')).not.toBeInTheDocument();
  });
});
