'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { InlineMutationMessage } from '@/components/ui/mutation-feedback';
import { getApiErrorMessage, requestJson } from '@/lib/api-client';
import { humanizeEnum } from '@/lib/display-names';

interface TradeRouteRecord {
  id: string;
  realm1Id: string;
  realm2Id: string;
  settlement1Id: string;
  settlement2Id: string;
  isActive: boolean;
  pathMode: string | null;
  productsExported1to2: string;
  productsExported2to1: string;
}

interface TradePanelRealm {
  id: string;
  name: string;
}

interface TradePanelSettlement {
  id: string;
  name: string;
  realmId: string | null;
  kind: string;
}

interface GmTradeRoutesPanelProps {
  gameId: string;
  realms: TradePanelRealm[];
  settlements: TradePanelSettlement[];
}

function parseProductList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function GmTradeRoutesPanel({ gameId, realms, settlements }: GmTradeRoutesPanelProps) {
  const [routes, setRoutes] = useState<TradeRouteRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [realm1Id, setRealm1Id] = useState('');
  const [realm2Id, setRealm2Id] = useState('');
  const [settlement1Id, setSettlement1Id] = useState('');
  const [settlement2Id, setSettlement2Id] = useState('');
  const [pathMode, setPathMode] = useState('land');

  const realmOptions = useMemo(() => realms.map((realm) => ({ value: realm.id, label: realm.name })), [realms]);
  const settlementsForRealm = useCallback((realmId: string) => (
    settlements
      .filter((settlement) => settlement.realmId === realmId && settlement.kind === 'settlement')
      .map((settlement) => ({ value: settlement.id, label: settlement.name }))
  ), [settlements]);
  const settlement1Options = useMemo(() => settlementsForRealm(realm1Id), [realm1Id, settlementsForRealm]);
  const settlement2Options = useMemo(() => settlementsForRealm(realm2Id), [realm2Id, settlementsForRealm]);

  const loadRoutes = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setRoutes(await requestJson<TradeRouteRecord[]>(
        `/api/game/${gameId}/trade-routes`,
        { cache: 'no-store' },
        'Failed to load trade routes',
      ));
    } catch (caughtError) {
      setError(getApiErrorMessage(caughtError, 'Failed to load trade routes'));
    } finally {
      setLoading(false);
    }
  }, [gameId]);

  useEffect(() => {
    void loadRoutes();
  }, [loadRoutes]);

  useEffect(() => {
    if (!realm1Id && realms[0]) setRealm1Id(realms[0].id);
  }, [realm1Id, realms]);

  useEffect(() => {
    if (realm1Id && realm2Id === realm1Id) setRealm2Id('');
  }, [realm1Id, realm2Id]);

  useEffect(() => {
    setSettlement1Id((current) => (
      settlement1Options.some((option) => option.value === current) ? current : (settlement1Options[0]?.value ?? '')
    ));
    setSettlement2Id((current) => (
      settlement2Options.some((option) => option.value === current) ? current : (settlement2Options[0]?.value ?? '')
    ));
  }, [settlement1Options, settlement2Options]);

  const canCreate = Boolean(realm1Id && realm2Id && realm1Id !== realm2Id && settlement1Id && settlement2Id && !saving);

  async function createRoute() {
    if (!canCreate) return;
    setSaving(true);
    setError('');
    try {
      await requestJson(
        `/api/game/${gameId}/trade-routes`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            realm1Id,
            realm2Id,
            settlement1Id,
            settlement2Id,
            pathMode,
          }),
        },
        'Failed to create trade route',
      );
      await loadRoutes();
    } catch (caughtError) {
      setError(getApiErrorMessage(caughtError, 'Failed to create trade route'));
    } finally {
      setSaving(false);
    }
  }

  function realmName(realmId: string) {
    return realms.find((realm) => realm.id === realmId)?.name ?? 'Unknown realm';
  }

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Trade Routes</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-4">
          <p className="text-sm text-ink-300">
            Connect settlements in two realms. Products each side can export are added to the route.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <Select
              label="Realm A"
              options={realmOptions}
              placeholder="Select realm..."
              value={realm1Id}
              onChange={(event) => setRealm1Id(event.target.value)}
            />
            <Select
              label="Realm B"
              options={realmOptions.filter((option) => option.value !== realm1Id)}
              placeholder="Select realm..."
              value={realm2Id}
              onChange={(event) => setRealm2Id(event.target.value)}
            />
            <Select
              label="Settlement A"
              options={settlement1Options}
              placeholder="Select settlement..."
              value={settlement1Id}
              onChange={(event) => setSettlement1Id(event.target.value)}
              disabled={!realm1Id}
            />
            <Select
              label="Settlement B"
              options={settlement2Options}
              placeholder="Select settlement..."
              value={settlement2Id}
              onChange={(event) => setSettlement2Id(event.target.value)}
              disabled={!realm2Id}
            />
            <Select
              label="Route Type"
              options={[
                { value: 'land', label: 'Land' },
                { value: 'river', label: 'River' },
                { value: 'sea', label: 'Sea' },
                { value: 'mixed', label: 'Mixed' },
              ]}
              value={pathMode}
              onChange={(event) => setPathMode(event.target.value)}
            />
          </div>
          <p className="text-xs text-ink-300">
            River, sea, and mixed routes require operational ports or dockyards at both settlements.
          </p>
          {error ? <InlineMutationMessage status="error" message={error} onRetry={() => void loadRoutes()} /> : null}
          <Button variant="accent" onClick={() => void createRoute()} disabled={!canCreate}>
            {saving ? 'Creating...' : 'Create Trade Route'}
          </Button>
        </div>

        <div className="space-y-2">
          {loading ? (
            <p className="text-sm text-ink-300">Loading trade routes...</p>
          ) : routes.length === 0 ? (
            <p className="text-sm text-ink-300">No trade routes yet.</p>
          ) : (
            routes.map((route) => {
              const exports1to2 = parseProductList(route.productsExported1to2);
              const exports2to1 = parseProductList(route.productsExported2to1);
              return (
                <div key={route.id} className="grid gap-2 rounded medieval-border p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                  <div className="min-w-0">
                    <p className="break-words font-heading font-semibold">
                      {realmName(route.realm1Id)} ↔ {realmName(route.realm2Id)}
                    </p>
                    <p className="text-ink-300">
                      {exports1to2.length > 0 ? exports1to2.join(', ') : 'No exports'} / {exports2to1.length > 0 ? exports2to1.join(', ') : 'No exports'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    <Badge>{humanizeEnum(route.pathMode, 'Land')}</Badge>
                    <Badge variant={route.isActive ? 'green' : 'red'}>{route.isActive ? 'Active' : 'Closed'}</Badge>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </CardContent>
    </Card>
  );
}
