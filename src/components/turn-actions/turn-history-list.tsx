'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { TurnActionCard } from '@/components/turn-actions/turn-action-card';
import { TurnEventCard } from '@/components/turn-actions/turn-event-card';
import { REPORT_STATUS_LABELS } from '@/lib/display-names';
import type { TurnHistoryEntry } from '@/types/turn';

interface TurnHistoryListProps {
  history: TurnHistoryEntry[];
  settlementOptions: Array<{ value: string; label: string }>;
  realmOptions?: Array<{ value: string; label: string }>;
  nobleOptions?: Array<{ value: string; label: string }>;
  showRealmName?: boolean;
}

export function TurnHistoryList({ history, settlementOptions, realmOptions = [], nobleOptions = [], showRealmName = false }: TurnHistoryListProps) {
  if (history.length === 0) {
    return (
      <Card>
        <CardContent>
          <p className="pt-4 text-sm text-ink-300">No past turn history yet.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {history.map((entry) => (
        <Card key={entry.report?.id ?? `${entry.realmId}-${entry.realmName}-${entry.report?.year}`}>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle>
                Year {entry.report?.year}, {entry.report?.season}
              </CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                {showRealmName ? <Badge>{entry.realmName}</Badge> : null}
                {entry.report ? <Badge variant="gold">{REPORT_STATUS_LABELS[entry.report.status] ?? entry.report.status}</Badge> : null}
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {entry.events.length > 0 ? (
              <div className="space-y-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">Events</p>
                {entry.events.map((event) => (
                  <TurnEventCard key={event.id} event={event} />
                ))}
              </div>
            ) : null}
            {entry.actions.length > 0 ? (
              <div className="space-y-2">
                {entry.events.length > 0 ? (
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">Actions</p>
                ) : null}
                {entry.actions.map((action) => (
                  <TurnActionCard
                    key={`${action.id}:${action.updatedAt ?? ''}`}
                    action={action}
                    settlementOptions={settlementOptions}
                    realmOptions={realmOptions}
                    nobleOptions={nobleOptions}
                  />
                ))}
              </div>
            ) : null}
            {entry.actions.length === 0 && entry.events.length === 0 ? (
              <p className="text-sm text-ink-300">No actions or events were recorded for this turn.</p>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
