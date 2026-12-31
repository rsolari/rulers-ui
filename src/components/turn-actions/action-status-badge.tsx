'use client';

import { Badge } from '@/components/ui/badge';
import { ACTION_KIND_LABELS, ACTION_OUTCOME_LABELS, ACTION_STATUS_LABELS } from '@/lib/display-names';
import type { ActionKind, TurnActionOutcome, TurnActionStatus } from '@/domain/types';

const STATUS_VARIANTS: Record<TurnActionStatus, 'default' | 'gold' | 'green'> = {
  draft: 'default',
  submitted: 'gold',
  pending: 'gold',
  resolved: 'green',
};

const OUTCOME_VARIANTS: Record<TurnActionOutcome, 'default' | 'gold' | 'green' | 'red'> = {
  pending: 'default',
  success: 'green',
  failure: 'red',
  partial: 'gold',
  void: 'default',
  informational: 'default',
};

export function ActionKindBadge({ kind }: { kind: ActionKind }) {
  return <Badge variant={kind === 'political' ? 'gold' : 'default'}>{ACTION_KIND_LABELS[kind] ?? kind}</Badge>;
}

export function ActionStatusBadge({ status }: { status: TurnActionStatus }) {
  return <Badge variant={STATUS_VARIANTS[status]}>{ACTION_STATUS_LABELS[status] ?? status}</Badge>;
}

export function ActionOutcomeBadge({ outcome }: { outcome: TurnActionOutcome }) {
  return <Badge variant={OUTCOME_VARIANTS[outcome]}>{ACTION_OUTCOME_LABELS[outcome] ?? outcome}</Badge>;
}
