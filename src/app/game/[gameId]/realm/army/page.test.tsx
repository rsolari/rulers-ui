import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnchorHTMLAttributes } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ArmyPage from './page';

const useRoleMock = vi.fn();
const useParamsMock = vi.fn();
const useSearchParamsMock = vi.fn();

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

vi.mock('next/navigation', () => ({
  useParams: () => useParamsMock(),
  useSearchParams: () => useSearchParamsMock(),
}));

vi.mock('@/hooks/use-role', () => ({
  useRole: () => useRoleMock(),
}));

type JsonResponseMock = Pick<Response, 'ok' | 'status' | 'json'>;

function jsonResponse(body: unknown, init?: { ok?: boolean; status?: number }): JsonResponseMock {
  return {
    ok: init?.ok ?? true,
    status: init?.status ?? 200,
    json: vi.fn().mockResolvedValue(body),
  };
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  });
});

describe('ArmyPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useParamsMock.mockReturnValue({ gameId: 'game-1' });
    useSearchParamsMock.mockReturnValue({
      get: (key: string) => (key === 'realmId' ? 'realm-managed' : null),
    });
    useRoleMock.mockReturnValue({
      role: 'gm',
      realmId: null,
      territoryId: null,
    });
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        armies: [],
        troops: [
          {
            id: 'troop-1',
            type: 'Spearmen',
            class: 'Infantry',
            armourType: 'Light',
            condition: 'Healthy',
            armyId: null,
            garrisonSettlementId: 'settlement-1',
            recruitmentTurnsRemaining: 0,
          },
        ],
        siegeUnits: [],
        troopRecruitmentOptions: [],
        troopRecruitmentOptionsBySettlement: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        fleets: [],
        ships: [],
        shipConstructionOptions: [],
        shipConstructionOptionsBySettlement: {},
      }))
      .mockResolvedValueOnce(jsonResponse([
        { id: 'settlement-1', name: 'Capital', size: 'Town', territoryId: 'territory-1' },
      ]))
      .mockResolvedValueOnce(jsonResponse([
        {
          id: 'noble-1',
          name: 'General Rowan',
          officeAssignments: [],
          isAlive: true,
          isPrisoner: false,
        },
      ]))
      .mockResolvedValueOnce(jsonResponse({ id: 'army-1' }))
      .mockResolvedValueOnce(jsonResponse({
        armies: [
          {
            id: 'army-1',
            name: 'First Army',
            generalId: 'noble-1',
            general: { id: 'noble-1', name: 'General Rowan' },
            locationTerritoryId: 'territory-1',
            movementTurnsRemaining: 0,
          },
        ],
        troops: [],
        siegeUnits: [],
        troopRecruitmentOptions: [],
        troopRecruitmentOptionsBySettlement: {},
      }))
      .mockResolvedValueOnce(jsonResponse({
        fleets: [],
        ships: [],
        shipConstructionOptions: [],
        shipConstructionOptionsBySettlement: {},
      }))
      .mockResolvedValueOnce(jsonResponse([
        { id: 'settlement-1', name: 'Capital', size: 'Town', territoryId: 'territory-1' },
      ]))
      .mockResolvedValueOnce(jsonResponse([
        {
          id: 'noble-1',
          name: 'General Rowan',
          officeAssignments: [],
          isAlive: true,
          isPrisoner: false,
        },
      ])));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates an army for a GM-managed realm using the realm settlement territory', async () => {
    const user = userEvent.setup();

    render(<ArmyPage />);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(4);
    });

    await user.click(screen.getByRole('button', { name: /new army/i }));
    await user.type(screen.getByLabelText('Army Name'), 'First Army');
    await user.selectOptions(screen.getByLabelText('General'), 'noble-1');
    await user.click(screen.getByLabelText('Select Spearmen troop-1'));
    await user.click(screen.getByText('Create Army', { selector: 'button' }));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(9);
    });

    const postCall = vi.mocked(fetch).mock.calls[4];
    const requestInit = postCall?.[1] as RequestInit | undefined;
    expect(postCall?.[0]).toBe('/api/game/game-1/armies');
    expect(requestInit).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      realmId: 'realm-managed',
      name: 'First Army',
      generalId: 'noble-1',
      troopIds: ['troop-1'],
      locationTerritoryId: 'territory-1',
    });

    await waitFor(() => {
      expect(screen.queryByLabelText('Army Name')).not.toBeInTheDocument();
    });
    expect(screen.getByText('First Army')).toBeInTheDocument();
    expect(screen.getByText(/General:\s*General Rowan/i)).toBeInTheDocument();
  });

  it('queues active players’ recruitment and fleet ship construction for the selected settlement', async () => {
    const user = userEvent.setup();
    useRoleMock.mockReturnValue({ role: 'player', realmId: 'realm-player', initState: 'active' });
    const request = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        troopRecruitmentOptionsBySettlement: {
          capital: [{ type: 'Spearmen', canRecruit: true, usesTradeAccess: false }],
          seaport: [{ type: 'Spearmen', canRecruit: true, usesTradeAccess: true }],
        },
      }))
      .mockResolvedValueOnce(jsonResponse({
        fleets: [{ id: 'fleet-1', name: 'Blue Fleet', waterZoneType: 'ocean' }],
        shipConstructionOptionsBySettlement: {
          seaport: [
            { type: 'Galley', canConstruct: true, usesTradeAccess: false },
            { type: 'Carrack', canConstruct: true, usesTradeAccess: false },
          ],
        },
      }))
      .mockResolvedValueOnce(jsonResponse([
        { id: 'capital', name: 'Capital', size: 'Town', kind: 'settlement' },
        { id: 'seaport', name: 'Seaport', size: 'Town', kind: 'settlement' },
      ]))
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse({ action: { id: 'recruit-draft' } }))
      .mockResolvedValueOnce(jsonResponse({ action: { id: 'ship-draft' } }));
    vi.stubGlobal('fetch', request);
    render(<ArmyPage />);

    await user.click(screen.getByRole('button', { name: 'Queue Recruitment' }));
    await screen.findByRole('option', { name: 'Seaport (Town)' });
    await user.selectOptions(screen.getByLabelText('Recruit From'), 'seaport');
    await user.click(screen.getByRole('button', { name: 'Add to Turn' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Recruitment draft added.');

    await user.click(screen.getByRole('button', { name: 'Naval Forces' }));
    await user.click(screen.getByRole('button', { name: 'Queue Ship Construction for Blue Fleet' }));
    await user.selectOptions(screen.getByLabelText('Construct At'), 'seaport');
    for (const option of screen.getAllByRole('option', { name: /Galley .*incompatible with ocean fleets/ })) {
      expect(option).toBeDisabled();
    }
    await user.selectOptions(screen.getByLabelText('Ship Type'), 'Carrack');
    await user.click(screen.getByRole('button', { name: 'Add to Turn' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Ship construction draft added.');
    expect(screen.getByRole('link', { name: 'Turn Report' })).toHaveAttribute('href', '/game/game-1/realm/report');

    const orders = request.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(orders.map(([url]) => url)).toEqual([
      '/api/game/game-1/turn/actions',
      '/api/game/game-1/turn/actions',
    ]);
    expect(orders.map(([, init]) => JSON.parse(init.body))).toMatchObject([
      { realmId: 'realm-player', kind: 'financial', financialType: 'recruit', troopType: 'Spearmen', settlementId: 'seaport' },
      { realmId: 'realm-player', kind: 'financial', financialType: 'constructShip', shipType: 'Carrack', settlementId: 'seaport', fleetId: 'fleet-1' },
    ]);
  });

  it('creates a fleet for a GM-managed realm using the realm settlement territory', async () => {
    const user = userEvent.setup();

    render(<ArmyPage />);

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(4);
    });

    await user.click(screen.getByRole('button', { name: /naval forces/i }));
    await user.click(screen.getByRole('button', { name: /^new fleet$/i }));
    await user.type(screen.getByLabelText('Fleet Name'), 'Western Fleet');
    await user.click(screen.getByRole('button', { name: /^create$/i }));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(9);
    });

    const postCall = vi.mocked(fetch).mock.calls[4];
    const requestInit = postCall?.[1] as RequestInit | undefined;
    expect(postCall?.[0]).toBe('/api/game/game-1/fleets');
    expect(requestInit).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      realmId: 'realm-managed',
      name: 'Western Fleet',
      locationTerritoryId: 'territory-1',
    });
  });
});
