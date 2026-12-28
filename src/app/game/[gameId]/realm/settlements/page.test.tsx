import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import SettlementsPage from './page';

vi.mock('next/navigation', () => ({
  useParams: () => ({ gameId: 'game-1' }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/hooks/use-role', () => ({
  useRole: () => ({ role: 'player', realmId: 'realm-1', initState: 'active' }),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('queues the selected fortification material and reserves upgrades for the GM', async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json([{
      id: 'capital', name: 'Capital', kind: 'settlement', size: 'City',
      buildings: [{ id: 'church-1', type: 'Church', size: 'Medium', category: 'Civic', constructionTurnsRemaining: 0 }],
    }]))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json([{
      type: 'Walls', category: 'Fortification', size: 'Large', canBuild: true, cost: 1500,
      constructionTurns: 3, prerequisites: ['Timber|Stone'], takesBuildingSlot: false,
    }]))
    .mockResolvedValueOnce(Response.json({ action: { id: 'build-draft' } }));
  vi.stubGlobal('fetch', fetchMock);
  render(<SettlementsPage />);

  await user.click(await screen.findByRole('button', { name: 'Queue Building' }));
  await user.selectOptions(await screen.findByLabelText('Material'), 'Stone');
  await user.click(screen.getByRole('button', { name: 'Add to Turn' }));

  expect(await screen.findByRole('status')).toHaveTextContent('Building draft added.');
  expect(screen.getByText(/only the GM can upgrade existing buildings during active play/i)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Upgrade' })).not.toBeInTheDocument();
  const orders = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(orders.map(([url, init]) => [url, JSON.parse(init.body)])).toEqual([
    ['/api/game/game-1/turn/actions', {
      kind: 'financial', financialType: 'build', settlementId: 'capital', buildingType: 'Walls', material: 'Stone', cost: 1500,
    }],
  ]);
});
