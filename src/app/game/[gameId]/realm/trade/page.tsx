'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { EmptyState, LoadingState } from '@/components/ui/empty-state';
import { AppPage, AppPageHeader } from '@/components/layout/app-page';
import { useRole } from '@/hooks/use-role';
import { getApiErrorMessage, requestJson } from '@/lib/api-client';
import { TRADE_BONUS_PER_PRODUCT, MERCANTILE_TRADE_BONUS } from '@/domain/constants';
import type { GameTerritoryDto, RealmResponseDto, ResourceSiteDto } from '@/types/api';

interface TradeRoute {
  id: string;
  realm1Id: string;
  realm2Id: string;
  settlement1Id: string;
  settlement2Id: string;
  isActive: boolean;
  productsExported1to2: string;
  productsExported2to1: string;
  protectedProducts: string;
}

interface ProtectedProduct {
  resourceType: string;
  expirySeason: string;
  expiryYear: number;
}

function parseStringList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseProtectedProducts(value: string | null | undefined): ProtectedProduct[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ProtectedProduct => (
      typeof item === 'object'
      && item !== null
      && 'resourceType' in item
      && 'expirySeason' in item
      && 'expiryYear' in item
    ));
  } catch {
    return [];
  }
}

export default function TradePage() {
  const params = useParams();
  const gameId = params.gameId as string;
  const { role, realmId: sessionRealmId } = useRole();
  const searchParams = useSearchParams();
  const gmRealmIdParam = searchParams.get('realmId');
  const isGmManaging = role === 'gm' && Boolean(gmRealmIdParam);
  const realmId = isGmManaging ? gmRealmIdParam : sessionRealmId;
  const [routes, setRoutes] = useState<TradeRoute[]>([]);
  const [allRealms, setAllRealms] = useState<RealmResponseDto[]>([]);
  const [territories, setTerritories] = useState<GameTerritoryDto[]>([]);
  const [resources, setResources] = useState<ResourceSiteDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [routeList, realmList, territoryList, resourceList] = await Promise.all([
        requestJson<TradeRoute[]>(`/api/game/${gameId}/trade-routes`, { cache: 'no-store' }, 'Failed to load trade routes'),
        requestJson<RealmResponseDto[]>(`/api/game/${gameId}/realms`, { cache: 'no-store' }, 'Failed to load realms'),
        requestJson<GameTerritoryDto[]>(`/api/game/${gameId}/territories`, { cache: 'no-store' }, 'Failed to load territories'),
        requestJson<ResourceSiteDto[]>(`/api/game/${gameId}/resources`, { cache: 'no-store' }, 'Failed to load resources'),
      ]);
      setRoutes(routeList);
      setAllRealms(realmList);
      setTerritories(territoryList);
      setResources(resourceList);
    } catch (caughtError) {
      setError(getApiErrorMessage(caughtError, 'Failed to load trade data'));
    } finally {
      setLoading(false);
    }
  }, [gameId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const myRoutes = routes.filter((route) => route.realm1Id === realmId || route.realm2Id === realmId);
  const myRealm = allRealms.find((realm) => realm.id === realmId);
  const hasMercantile = myRealm !== undefined && 'traditions' in myRealm && myRealm.traditions.includes('Mercantile');

  function getRealmName(id: string) {
    return allRealms.find((realm) => realm.id === id)?.name || 'Unknown';
  }

  const myTerritoryIds = territories.filter((territory) => territory.realmId === realmId).map((territory) => territory.id);
  const myResources = resources.filter((resource) => myTerritoryIds.includes(resource.territoryId));

  const resourcesByType = myResources.reduce<Record<string, { count: number; rarity: string; territories: string[] }>>((accumulator, resource) => {
    if (!accumulator[resource.resourceType]) {
      accumulator[resource.resourceType] = { count: 0, rarity: resource.rarity, territories: [] };
    }
    accumulator[resource.resourceType].count++;
    const territoryName = territories.find((territory) => territory.id === resource.territoryId)?.name;
    if (territoryName && !accumulator[resource.resourceType].territories.includes(territoryName)) {
      accumulator[resource.resourceType].territories.push(territoryName);
    }
    return accumulator;
  }, {});

  const commonResources = Object.entries(resourcesByType).filter(([, value]) => value.rarity === 'Common');
  const luxuryResources = Object.entries(resourcesByType).filter(([, value]) => value.rarity === 'Luxury');

  if (!realmId) {
    return (
      <AppPage>
        <EmptyState
          title="No realm selected"
          description="Choose a realm to view its resources and trade routes."
        />
      </AppPage>
    );
  }

  if (loading && !error) {
    return (
      <AppPage>
        <LoadingState label="Loading trade and resources..." />
      </AppPage>
    );
  }

  return (
    <AppPage>
      <AppPageHeader
        title="Trade & Resources"
        subtitle="Resources in your territories and the trade routes that carry them."
      />

      {error ? (
        <Alert className="mb-4" tone="danger">
          {error}{' '}
          <button type="button" className="font-semibold underline" onClick={() => void loadData()}>
            Try again
          </button>
        </Alert>
      ) : null}

      <h2 className="mb-3 font-heading text-xl font-semibold">Resources</h2>
      {myResources.length === 0 ? (
        <Card>
          <CardContent>
            <p className="py-6 text-center text-ink-300">No resource sites in your territories.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="mb-8 grid grid-cols-1 gap-4 md:grid-cols-2">
          {commonResources.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Common Resources</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {commonResources.map(([type, info]) => (
                    <div key={type} className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <Badge>{type}</Badge>
                        {info.count > 1 && <span className="text-sm text-ink-300">×{info.count}</span>}
                      </div>
                      <span className="text-right text-sm text-ink-300">{info.territories.join(', ')}</span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
          {luxuryResources.length > 0 && (
            <Card variant="gold">
              <CardHeader>
                <CardTitle>Luxury Resources</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  {luxuryResources.map(([type, info]) => (
                    <div key={type} className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <Badge variant="gold">{type}</Badge>
                        {info.count > 1 && <span className="text-sm text-ink-300">×{info.count}</span>}
                      </div>
                      <span className="text-right text-sm text-ink-300">{info.territories.join(', ')}</span>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      <h2 className="mb-3 font-heading text-xl font-semibold">Trade Routes</h2>
      <p className="mb-4 text-ink-300">
        Each exported product gives +{(TRADE_BONUS_PER_PRODUCT * 100).toFixed(0)}% wealth bonus.
        {hasMercantile && ` Mercantile tradition: +${(MERCANTILE_TRADE_BONUS * 100).toFixed(0)}% bonus.`}
      </p>

      <div className="space-y-4">
        {myRoutes.map((route) => {
          const isRealm1 = route.realm1Id === realmId;
          const partnerId = isRealm1 ? route.realm2Id : route.realm1Id;
          const exports = parseStringList(isRealm1 ? route.productsExported1to2 : route.productsExported2to1);
          const imports = parseStringList(isRealm1 ? route.productsExported2to1 : route.productsExported1to2);
          const protectedProducts = parseProtectedProducts(route.protectedProducts);

          return (
            <Card key={route.id} variant={route.isActive ? 'gold' : 'default'}>
              <CardHeader>
                <div className="flex items-center justify-between gap-3">
                  <CardTitle>Trade with {getRealmName(partnerId)}</CardTitle>
                  <Badge variant={route.isActive ? 'green' : 'red'}>
                    {route.isActive ? 'Active' : 'Closed'}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-6">
                  <div>
                    <p className="mb-2 font-heading font-semibold">Exports</p>
                    <div className="flex flex-wrap gap-1">
                      {exports.map((product) => (
                        <Badge key={product} variant="gold">{product}</Badge>
                      ))}
                      {exports.length === 0 && <span className="text-sm text-ink-300">None</span>}
                    </div>
                  </div>
                  <div>
                    <p className="mb-2 font-heading font-semibold">Imports</p>
                    <div className="flex flex-wrap gap-1">
                      {imports.map((product) => (
                        <Badge key={product}>{product}</Badge>
                      ))}
                      {imports.length === 0 && <span className="text-sm text-ink-300">None</span>}
                    </div>
                  </div>
                </div>

                {protectedProducts.length > 0 && (
                  <div className="mt-3">
                    <p className="mb-1 font-heading text-sm font-semibold">Protected Products</p>
                    <div className="flex flex-wrap gap-1">
                      {protectedProducts.map((product, index) => (
                        <Badge key={`${product.resourceType}-${index}`} variant="red">
                          {product.resourceType} (until {product.expirySeason} Y{product.expiryYear})
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                <p className="mt-3 text-sm text-ink-300">
                  Trade bonus: +{(exports.length * TRADE_BONUS_PER_PRODUCT * 100).toFixed(0)}%
                  {hasMercantile && ` + ${(MERCANTILE_TRADE_BONUS * 100).toFixed(0)}%`}
                </p>
              </CardContent>
            </Card>
          );
        })}

        {myRoutes.length === 0 && !loading ? (
          <EmptyState
            title="No trade routes yet"
            description="Trade routes set up by the GM will appear here."
          />
        ) : null}
      </div>
    </AppPage>
  );
}
