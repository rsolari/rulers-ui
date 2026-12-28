import type { EconomyLedgerEntry, SettlementEconomyBreakdown } from '@/domain/economy';
import type { TaxType, TurmoilSource } from '@/domain/types';

export interface EconomyProjectionDto {
  realm: {
    id: string;
    name: string;
    taxType: string;
    taxTypeApplied: TaxType;
    nextTaxType: TaxType;
  };
  openingTreasury: number;
  projectedTreasury: number;
  totalRevenue: number;
  totalCosts: number;
  netChange: number;
  foodProduced: number;
  foodNeeded: number;
  foodSurplus: number;
  projectedTurmoil: number;
  buildingTurmoilReduction: number;
  turmoilBreakdown: TurmoilSource[];
  openTurmoilEventId?: string | null;
  winterUnrestPending?: boolean;
  warnings: string[];
  settlementBreakdown: SettlementEconomyBreakdown[];
  projectedLedgerEntries: EconomyLedgerEntry[];
}

export interface EconomyOverviewRealmDto {
  realmId: string;
  realmName: string;
  openingTreasury: number;
  projectedRevenue: number;
  projectedCosts: number;
  projectedTreasury: number;
  foodSurplus: number;
  projectedTurmoil: number;
  buildingTurmoilReduction: number;
  turmoilBreakdown: TurmoilSource[];
  openTurmoilEventId?: string | null;
  winterUnrestPending?: boolean;
  warnings: string[];
  warningCount: number;
}
