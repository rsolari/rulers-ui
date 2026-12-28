import type { z } from 'zod';
import type { actionComments, turnActions, turnEvents, turnReports } from '@/db/schema';
import type { ActionKind, ActionWord, Season, TurnActionResolutionRoll } from '@/domain/types';
import type { gmTurnActionPatchSchema, playerTurnActionPatchSchema } from '@/lib/turn-action-input';

export type ActionCommentRecord = Omit<typeof actionComments.$inferSelect, 'createdAt'> & {
  createdAt: string | null;
};

interface TurnActionWireFields {
  actionWords: ActionWord[];
  resolutionRolls: TurnActionResolutionRoll[];
  submittedAt: string | null;
  executedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  comments: ActionCommentRecord[];
}

export type TurnActionRecord = Omit<typeof turnActions.$inferSelect, keyof TurnActionWireFields> & TurnActionWireFields;
export type TurnReportRecord = typeof turnReports.$inferSelect;

export type TurnEventRecord = Omit<typeof turnEvents.$inferSelect, 'rolls' | 'resolvedAt' | 'payload' | 'mechanicalEffect'> & {
  audienceRealmIds: string[];
  rolls: TurnActionResolutionRoll[];
  resolvedAt: string | null;
};

export interface TurnReportBundle {
  realmId: string;
  realmName: string;
  report: TurnReportRecord | null;
  actions: TurnActionRecord[];
  events: TurnEventRecord[];
}

export type TurnHistoryEntry = TurnReportBundle;

export interface CurrentTurnResponseDto {
  game: {
    id: string;
    currentYear: number;
    currentSeason: Season;
  };
  realm?: TurnReportBundle;
  realms?: TurnReportBundle[];
  pendingFinancial?: PendingFinancialAction[];
}

export interface PendingFinancialAction {
  action: TurnActionRecord;
  entityId: string;
  entityType: 'building' | 'troop' | 'ship';
  entityLabel: string;
  targetLabel: string | null;
  turnsRemaining: number;
  originatingTurn: {
    year: number;
    season: Season;
    submittedAt: string | null;
  };
}

export interface ResolutionQueueItem {
  id: string;
  type: 'action' | 'event';
  action: TurnActionRecord | null;
  event: TurnEventRecord | null;
  realmId: string | null;
  realmName: string | null;
  assignedNoble: {
    id: string;
    name: string;
    reasonSkill: number;
    cunningSkill: number;
  } | null;
  audienceRealmIds: string[];
}

type TurnDraftFields = Omit<z.output<typeof playerTurnActionPatchSchema>, 'realmId'>;
type TurnResolutionFields = Omit<z.output<typeof gmTurnActionPatchSchema>, 'realmId'>;

export type TurnActionCreateDto = TurnDraftFields & { kind: ActionKind };
export type TurnActionUpdateDto = TurnDraftFields & TurnResolutionFields;

export interface TurnSubmitResponseDto {
  report: TurnReportRecord;
  actions: TurnActionRecord[];
}

export interface ActionCommentCreateDto {
  body: string;
}

export interface TurnHistoryResponseDto {
  history: TurnHistoryEntry[];
}
