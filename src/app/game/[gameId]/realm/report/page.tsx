'use client';

import { useParams } from 'next/navigation';
import { PlayerTurnReportPanel } from '@/components/turn-actions/player-turn-report-panel';
import { EmptyState, LoadingState } from '@/components/ui/empty-state';
import { AppPage, AppPageHeader } from '@/components/layout/app-page';
import { useRole } from '@/hooks/use-role';

export default function ReportPage() {
  const params = useParams();
  const gameId = params.gameId as string;
  const { realmId, initState, loading } = useRole();
  const isActive = initState === 'active';

  if (loading) {
    return (
      <AppPage>
        <LoadingState label="Loading turn report..." />
      </AppPage>
    );
  }

  if (!isActive) {
    return (
      <AppPage>
        <EmptyState
          title="Turn Report"
          description="Turn actions become available once the game is active."
        />
      </AppPage>
    );
  }

  if (!realmId) {
    return (
      <AppPage>
        <EmptyState
          title="No realm selected"
          description="Choose a realm to view its turn report."
        />
      </AppPage>
    );
  }

  return (
    <AppPage>
      <AppPageHeader
        title="Turn Report"
        subtitle="Plan your actions for the turn. Submit to lock them in before the GM advances."
      />
      <PlayerTurnReportPanel gameId={gameId} realmId={realmId} />
    </AppPage>
  );
}
