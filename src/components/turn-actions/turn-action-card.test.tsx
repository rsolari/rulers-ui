import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { gmTurnActionPatchSchema, playerTurnActionPatchSchema } from '@/lib/turn-action-input';
import { TurnActionCard } from './turn-action-card';
import type { TurnActionRecord } from '@/types/turn';

function createAction(overrides: Partial<TurnActionRecord> = {}): TurnActionRecord {
  const base: TurnActionRecord = {
    id: 'action-1',
    turnReportId: 'report-1',
    gameId: 'game-1',
    realmId: 'realm-1',
    year: 1,
    season: 'Spring',
    kind: 'financial',
    status: 'submitted',
    outcome: 'pending',
    sortOrder: 0,
    description: '',
    actionWords: [],
    targetRealmId: null,
    assignedNobleId: null,
    triggerCondition: null,
    financialType: 'taxChange',
    buildingType: null,
    troopType: null,
    shipType: null,
    fleetId: null,
    settlementId: null,
    territoryId: null,
    material: null,
    wallSize: null,
    ownerGosId: null,
    allottedGosId: null,
    locationType: null,
    buildingSize: null,
    takesBuildingSlot: null,
    constructionTurns: null,
    taxType: 'Levy',
    technicalKnowledgeKey: null,
    cost: 0,
    resolutionSummary: null,
    resolutionRolls: [],
    submittedAt: null,
    submittedBy: null,
    executedAt: null,
    executedBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    comments: [],
  };

  return {
    ...base,
    ...overrides,
    resolutionRolls: overrides.resolutionRolls ?? base.resolutionRolls,
  };
}

describe('TurnActionCard', () => {
  it('shows projected revenue, turmoil, and one-year duration for levy tax changes', () => {
    render(
      <TurnActionCard
        action={createAction()}
        settlementOptions={[]}
        taxProjectionContext={{
          currentTaxType: 'Tribute',
          grossSettlementWealth: 10000,
          currentYear: 1,
          currentSeason: 'Spring',
        }}
      />,
    );

    expect(screen.getByText('Revenue +1,500gc / season')).toBeInTheDocument();
    expect(screen.getByText('Turmoil +10')).toBeInTheDocument();
    expect(screen.getByText('Duration 1 year, expires Spring Y2')).toBeInTheDocument();
  });

  it('saves a player edit with a valid draft patch', () => {
    const save = vi.fn<(_payload: unknown) => Promise<void>>(async () => {});
    render(
      <TurnActionCard
        action={createAction({ status: 'draft' })}
        editable
        settlementOptions={[]}
        onSave={save}
      />,
    );

    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Prepare winter reserves' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(playerTurnActionPatchSchema.parse(save.mock.calls[0]?.[0])).toMatchObject({
      description: 'Prepare winter reserves', financialType: 'taxChange', taxType: 'Levy',
    });
  });

  it('saves a GM resolution with the displayed outcome and event details', () => {
    const save = vi.fn<(_payload: unknown) => Promise<void>>(async () => {});
    render(
      <TurnActionCard
        action={createAction({ kind: 'political', financialType: null, taxType: null })}
        settlementOptions={[]}
        gmExecutable
        onSave={save}
      />,
    );

    fireEvent.change(screen.getByLabelText('Workflow Status'), { target: { value: 'resolved' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Event Details' }));
    fireEvent.change(screen.getByLabelText('Event Title'), { target: { value: 'Trade pact' } });
    fireEvent.change(screen.getByLabelText('Event Description'), { target: { value: 'The rulers signed an accord.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Resolution' }));

    expect(gmTurnActionPatchSchema.parse(save.mock.calls[0]?.[0])).toMatchObject({
      status: 'resolved', outcome: 'success', eventTitle: 'Trade pact', eventDescription: 'The rulers signed an accord.',
    });
  });

  it('summarizes ship construction financial actions', () => {
    render(
      <TurnActionCard
        action={createAction({
          financialType: 'constructShip',
          shipType: 'Galley',
          settlementId: 'settlement-1',
          taxType: null,
          cost: 500,
        })}
        settlementOptions={[{ value: 'settlement-1', label: 'Harbor' }]}
      />,
    );

    expect(screen.getByText('Construct Galley at Harbor')).toBeInTheDocument();
  });

  it('renders editable political action words as pressed toggle buttons', () => {
    render(
      <TurnActionCard
        action={createAction({
          kind: 'political',
          actionWords: ['Accuse'],
          financialType: null,
          taxType: null,
        })}
        settlementOptions={[]}
        editable
      />,
    );

    expect(screen.getByRole('button', { name: 'Accuse' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Arrange' })).toHaveAttribute('aria-pressed', 'false');
  });
});
