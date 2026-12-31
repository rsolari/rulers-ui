export const FINANCIAL_TYPE_LABELS: Record<string, string> = {
  build: 'Build',
  recruit: 'Recruit',
  constructShip: 'Construct Ship',
  taxChange: 'Tax Change',
  spending: 'Spending',
};

export const ACTION_KIND_LABELS: Record<string, string> = {
  political: 'Political',
  financial: 'Financial',
};

export const ACTION_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  pending: 'Pending',
  resolved: 'Resolved',
};

export const ACTION_OUTCOME_LABELS: Record<string, string> = {
  pending: 'Pending',
  success: 'Success',
  failure: 'Failure',
  partial: 'Partial',
  void: 'Void',
  informational: 'Informational',
};

export const REPORT_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  resolved: 'Resolved',
};

export const ENTITY_TYPE_LABELS: Record<string, string> = {
  building: 'Building',
  troop: 'Troop',
  ship: 'Ship',
};

export function humanizeEnum(value: string | null | undefined, fallback = ''): string {
  if (!value) return fallback;

  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

