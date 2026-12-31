export interface NobleActivityInput {
  id: string;
  name: string;
  isRuler: boolean;
  isHeir: boolean;
  isActingRuler?: boolean;
  title: string | null;          // office label, e.g. "Gondor Governor"
  isPrisoner: boolean;
  isAlive?: boolean;             // defaults to true if omitted
  gmStatusText: string | null;
}

export type ActivityKind =
  | 'ruler'
  | 'heir'
  | 'acting_ruler'
  | 'office'        // governor / general / GOS leader
  | 'gm_status'     // freeform text set by GM
  | 'prisoner'
  | 'deceased'
  | 'idle';

export interface ActivityLine {
  kind: ActivityKind;
  label: string;
}

export interface NobleActivity {
  /** Primary one-liner for compact display (first meaningful line). */
  summary: string;
  /** All activity lines, ordered by priority. */
  lines: ActivityLine[];
}

export function deriveNobleActivity(noble: NobleActivityInput): NobleActivity {
  const lines: ActivityLine[] = [];
  const addLine = (line: ActivityLine) => {
    if (!lines.some((existing) => existing.label === line.label)) {
      lines.push(line);
    }
  };

  // Life-status gates (highest priority)
  if (noble.isAlive === false) {
    addLine({ kind: 'deceased', label: 'Deceased' });
  }

  if (noble.isPrisoner) {
    addLine({ kind: 'prisoner', label: 'Prisoner' });
  }

  // Realm roles
  if (noble.isRuler) {
    addLine({ kind: 'ruler', label: 'Ruler' });
  }

  if (noble.isHeir) {
    addLine({ kind: 'heir', label: 'Heir' });
  }

  if (noble.isActingRuler) {
    addLine({ kind: 'acting_ruler', label: 'Acting Ruler' });
  }

  // Office (governor / general / GOS leader)
  if (noble.title) {
    addLine({ kind: 'office', label: noble.title });
  }

  // GM freeform status
  if (noble.gmStatusText) {
    addLine({ kind: 'gm_status', label: noble.gmStatusText });
  }

  if (lines.length === 0) {
    lines.push({ kind: 'idle', label: 'At court' });
  }

  const summary = lines.map((l) => l.label).join(' · ');

  return { summary, lines };
}
