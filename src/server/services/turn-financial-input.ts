import { TurnActionError } from '@/server/services/turn-errors';
import type { turnActions } from '@/db/schema';
import type { BuildFinancialAction, ConstructShipFinancialAction, FinancialAction, RecruitFinancialAction, TaxChangeFinancialAction } from '@/domain/types';

type TurnActionRow = typeof turnActions.$inferSelect;

export function getFinancialActionType(value: string | null | undefined): FinancialAction['type'] | null {
  if (value === 'build' || value === 'recruit' || value === 'constructShip' || value === 'taxChange' || value === 'spending') {
    return value;
  }
  return null;
}

export function mapTurnActionRowToFinancialAction(action: TurnActionRow): FinancialAction {
  const type = getFinancialActionType(action.financialType);
  if (action.kind !== 'financial' || !type) {
    throw new TurnActionError('Cannot map a non-financial turn action into a financial action.', 500, 'invalid_financial_action_row');
  }

  if (type === 'build') {
    return {
      type,
      buildingType: action.buildingType as BuildFinancialAction['buildingType'],
      settlementId: action.settlementId ?? undefined,
      territoryId: action.territoryId ?? undefined,
      material: (action.material as BuildFinancialAction['material']) ?? undefined,
      wallSize: (action.wallSize as BuildFinancialAction['wallSize']) ?? undefined,
      ownerGosId: action.ownerGosId ?? undefined,
      allottedGosId: action.allottedGosId ?? undefined,
      locationType: (action.locationType as BuildFinancialAction['locationType']) ?? undefined,
      buildingSize: (action.buildingSize as BuildFinancialAction['buildingSize']) ?? undefined,
      takesBuildingSlot: action.takesBuildingSlot ?? undefined,
      constructionTurns: action.constructionTurns ?? undefined,
      technicalKnowledgeKey: action.technicalKnowledgeKey ?? undefined,
      description: action.description || undefined,
      cost: action.cost,
    };
  }

  if (type === 'recruit') {
    return {
      type,
      troopType: action.troopType as RecruitFinancialAction['troopType'],
      settlementId: action.settlementId ?? undefined,
      technicalKnowledgeKey: action.technicalKnowledgeKey ?? undefined,
      description: action.description || undefined,
      cost: action.cost,
    };
  }

  if (type === 'constructShip') {
    return {
      type,
      shipType: action.shipType as ConstructShipFinancialAction['shipType'],
      settlementId: action.settlementId ?? undefined,
      fleetId: action.fleetId ?? undefined,
      technicalKnowledgeKey: action.technicalKnowledgeKey ?? undefined,
      description: action.description || undefined,
      cost: action.cost,
    };
  }

  if (type === 'taxChange') {
    return {
      type,
      taxType: action.taxType as TaxChangeFinancialAction['taxType'],
      description: action.description || undefined,
      cost: action.cost,
    };
  }


  return {
    type,
    description: action.description || undefined,
    cost: action.cost,
  };
}
