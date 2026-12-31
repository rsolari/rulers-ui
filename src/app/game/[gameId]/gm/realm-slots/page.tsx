'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { CheckCircle2, ChevronDown, ChevronRight, Circle, Plus } from 'lucide-react';
import type { GameMapData } from '@/components/map/types';
import { TerritoryHexMap, type TerritoryMapPlacement } from '@/components/map/TerritoryHexMap';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { AppPage, AppPageHeader } from '@/components/layout/app-page';
import { useRole } from '@/hooks/use-role';
import { buildGameTerritoryMapData } from '@/lib/maps/territory-map';
import { RESOURCE_RARITY } from '@/domain/constants';
import type { ResourceRarity, ResourceType, SettlementSize } from '@/domain/types';
import type { GameSettlementDto, GameTerritoryDto, PlayerSlotDto, ResourceSiteDto } from '@/types/api';

const RESOURCE_OPTIONS = [
  { value: 'Timber', label: 'Timber (Common)' },
  { value: 'Clay', label: 'Clay (Common)' },
  { value: 'Ore', label: 'Ore (Common)' },
  { value: 'Stone', label: 'Stone (Common)' },
  { value: 'Gold', label: 'Gold (Luxury)' },
  { value: 'Lacquer', label: 'Lacquer (Luxury)' },
  { value: 'Porcelain', label: 'Porcelain (Luxury)' },
  { value: 'Jewels', label: 'Jewels (Luxury)' },
  { value: 'Marble', label: 'Marble (Luxury)' },
  { value: 'Silk', label: 'Silk (Luxury)' },
  { value: 'Spices', label: 'Spices (Luxury)' },
  { value: 'Tea', label: 'Tea (Luxury)' },
  { value: 'Coffee', label: 'Coffee (Luxury)' },
  { value: 'Tobacco', label: 'Tobacco (Luxury)' },
  { value: 'Opium', label: 'Opium (Luxury)' },
  { value: 'Salt', label: 'Salt (Luxury)' },
  { value: 'Sugar', label: 'Sugar (Luxury)' },
];

const SETUP_STATE_LABELS: Record<string, string> = {
  unclaimed: 'Awaiting Player',
  claimed: 'Claimed',
  realm_created: 'Realm Created',
  ruler_created: 'Ruler Created',
  ready: 'Ready',
};

const PROGRESS_LABELS: Record<string, string> = {
  realmCreated: 'Realm created',
  rulerCreated: 'Ruler created',
  nobleSetupCompleted: 'Noble house ready',
  guildOrderSocietySetupCompleted: 'Guild, Order, or Society established',
  startingArmyPresent: 'Starting forces present',
  settlementsPlacedNamed: 'Settlements named',
  economyInitialized: 'Treasury reviewed',
};

interface SettlementDraft {
  name: string;
  hexId: string;
  size: SettlementSize;
  resourceType: ResourceType;
  rarity: ResourceRarity;
}

function getStatusVariant(state: string): 'gold' | 'default' {
  return state === 'ready' || state === 'realm_created' || state === 'ruler_created' ? 'gold' : 'default';
}

export default function RealmSlotsPage() {
  const params = useParams();
  const router = useRouter();
  const gameId = params.gameId as string;
  const { role, loading } = useRole();

  const [slots, setSlots] = useState<PlayerSlotDto[]>([]);
  const [allTerritories, setAllTerritories] = useState<GameTerritoryDto[]>([]);
  const [allSettlements, setAllSettlements] = useState<GameSettlementDto[]>([]);
  const [allResources, setAllResources] = useState<ResourceSiteDto[]>([]);
  const [mapData, setMapData] = useState<GameMapData | null>(null);
  const [dataLoading, setDataLoading] = useState(true);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [expandedSlotId, setExpandedSlotId] = useState<string | null>(null);

  const [showNewSlotForm, setShowNewSlotForm] = useState(false);
  const [newSlotTerritoryId, setNewSlotTerritoryId] = useState('');
  const [newSlotDisplayName, setNewSlotDisplayName] = useState('');
  const [newSlotSettlements, setNewSlotSettlements] = useState<SettlementDraft[]>([]);
  const [newSlotActiveSettlement, setNewSlotActiveSettlement] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Territories not yet assigned to a player slot
  const unassignedTerritories = useMemo(() => {
    const assignedTerritoryIds = new Set(slots.map((slot) => slot.territoryId));
    return allTerritories.filter(
      (territory) => !assignedTerritoryIds.has(territory.id) && !territory.realmId
    );
  }, [allTerritories, slots]);

  const newSlotTerritoryMap = useMemo(
    () => newSlotTerritoryId && mapData ? buildGameTerritoryMapData(mapData, newSlotTerritoryId) : null,
    [mapData, newSlotTerritoryId]
  );

  const newSlotOccupiedHexIds = useMemo(() => {
    const hexIds = new Set(
      allSettlements
        .filter((s) => s.territoryId === newSlotTerritoryId && s.hexId)
        .map((s) => s.hexId as string)
    );
    for (const draft of newSlotSettlements) {
      if (draft.hexId) hexIds.add(draft.hexId);
    }
    return hexIds;
  }, [allSettlements, newSlotTerritoryId, newSlotSettlements]);

  const newSlotSelectableHexIds = useMemo(
    () => newSlotTerritoryMap?.selectableHexIds.filter((hexId) => !newSlotOccupiedHexIds.has(hexId)) ?? [],
    [newSlotTerritoryMap, newSlotOccupiedHexIds]
  );

  const newSlotPlacements = useMemo<TerritoryMapPlacement[]>(() => {
    const existing = allSettlements
      .filter((s) => s.territoryId === newSlotTerritoryId && s.hexId)
      .map((s) => ({ id: s.id, name: s.name, size: s.size, kind: s.kind, hexId: s.hexId }));

    const drafts = newSlotSettlements
      .filter((d) => d.hexId)
      .map((d, i) => ({ id: `draft-${i}`, name: d.name || 'New Settlement', size: d.size, hexId: d.hexId }));

    return [...existing, ...drafts];
  }, [allSettlements, newSlotTerritoryId, newSlotSettlements]);

  const loadData = useCallback(async () => {
    setDataLoading(true);
    setError('');
    try {
      const [slotsRes, territoriesRes, settlementsRes, resourcesRes, mapRes] = await Promise.all([
        fetch(`/api/game/${gameId}/player-slots`),
        fetch(`/api/game/${gameId}/territories`),
        fetch(`/api/game/${gameId}/settlements`),
        fetch(`/api/game/${gameId}/resources`),
        fetch(`/api/game/${gameId}/map`),
      ]);

      if (!slotsRes.ok || !territoriesRes.ok || !settlementsRes.ok || !resourcesRes.ok) {
        throw new Error('Failed to load realm slots.');
      }

      setSlots(await slotsRes.json());
      setAllTerritories(await territoriesRes.json());
      setAllSettlements(await settlementsRes.json());
      setAllResources(await resourcesRes.json());
      if (mapRes.ok) setMapData(await mapRes.json());
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Failed to load realm slots.');
    } finally {
      setDataLoading(false);
    }
  }, [gameId]);

  useEffect(() => {
    if (loading) return;
    if (role !== 'gm') {
      router.replace(`/game/${gameId}`);
      return;
    }
    void loadData();
  }, [role, loading, gameId, router, loadData]);

  function copyClaimCode(code: string) {
    void navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2000);
  }

  function resetNewSlotForm() {
    setShowNewSlotForm(false);
    setNewSlotTerritoryId('');
    setNewSlotDisplayName('');
    setNewSlotSettlements([]);
    setNewSlotActiveSettlement(0);
    setError('');
  }

  function addSettlementDraft() {
    setNewSlotSettlements((current) => [
      ...current,
      { name: '', hexId: '', size: 'Village', resourceType: 'Timber' as ResourceType, rarity: 'Common' as ResourceRarity },
    ]);
    setNewSlotActiveSettlement(newSlotSettlements.length);
  }

  function updateSettlementDraft(index: number, update: Partial<SettlementDraft>) {
    setNewSlotSettlements((current) => current.map((draft, i) => {
      if (i !== index) return draft;
      const next = { ...draft, ...update };
      if (update.resourceType) {
        next.rarity = RESOURCE_RARITY[update.resourceType] as ResourceRarity;
      }
      return next;
    }));
  }

  function removeSettlementDraft(index: number) {
    setNewSlotSettlements((current) => current.filter((_, i) => i !== index));
    setNewSlotActiveSettlement((current) => Math.max(0, current === index ? 0 : current > index ? current - 1 : current));
  }

  function handleNewSlotHexSelect(hexId: string) {
    const activeIndex = newSlotActiveSettlement;
    const draft = newSlotSettlements[activeIndex];
    if (!draft) return;
    updateSettlementDraft(activeIndex, { hexId });

    // Auto-advance to next unplaced settlement
    const nextUnplaced = newSlotSettlements.findIndex((d, i) => i > activeIndex && !d.hexId);
    if (nextUnplaced >= 0) {
      setNewSlotActiveSettlement(nextUnplaced);
    }
  }

  async function handlePrepareSlot() {
    setSaving(true);
    setError('');

    try {
      const response = await fetch(`/api/game/${gameId}/player-slots/prepare-realm-slot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          territoryId: newSlotTerritoryId,
          displayName: newSlotDisplayName || undefined,
          settlements: newSlotSettlements.map((draft) => ({
            name: draft.name,
            hexId: draft.hexId,
            size: draft.size,
            resource: {
              resourceType: draft.resourceType,
              rarity: draft.rarity,
            },
          })),
        }),
      });

      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to prepare realm slot');

      resetNewSlotForm();
      await loadData();
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Failed to prepare realm slot');
    } finally {
      setSaving(false);
    }
  }

  if (loading || dataLoading) {
    return (
      <main className="min-h-screen flex items-center justify-center">
        <p className="font-heading text-lg text-ink-300">Loading realm slots...</p>
      </main>
    );
  }

  return (
    <AppPage>
      <AppPageHeader
        title="Realm Slots"
        subtitle="Prepare territories for players. Each slot includes a territory, settlements, and a claim code."
      />

      {error ? <p className="mb-4 text-red-500">{error}</p> : null}

      <div className="space-y-6">
        {slots.map((slot) => {
          const territory = allTerritories.find((t) => t.id === slot.territoryId);
          const slotSettlements = allSettlements.filter((s) => s.territoryId === slot.territoryId);
          const slotResources = allResources.filter((r) => r.territoryId === slot.territoryId);
          const territoryMap = mapData && slot.territoryId
            ? buildGameTerritoryMapData(mapData, slot.territoryId)
            : null;
          const placements: TerritoryMapPlacement[] = slotSettlements
            .filter((s) => s.hexId)
            .map((s) => ({ id: s.id, name: s.name, size: s.size, kind: s.kind, hexId: s.hexId }));
          const isExpanded = expandedSlotId === slot.id;
          const canShowProgress = slot.setupState !== 'unclaimed' && Boolean(slot.checklist);

          return (
            <Card key={slot.id} variant="gold">
              <CardHeader>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <CardTitle className="min-w-0 break-words">{territory?.name ?? 'Unknown Territory'}</CardTitle>
                    <Badge variant={getStatusVariant(slot.setupState)}>
                      {SETUP_STATE_LABELS[slot.setupState] || slot.setupState}
                    </Badge>
                    {slot.displayName ? (
                      <span className="text-sm text-ink-400">for {slot.displayName}</span>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">
                    <span className="break-all font-mono text-lg tracking-widest text-ink-500">{slot.claimCode}</span>
                    <Button
                      className="w-full sm:w-auto"
                      variant="outline"
                      size="sm"
                      onClick={() => copyClaimCode(slot.claimCode)}
                    >
                      {copiedCode === slot.claimCode ? 'Copied' : 'Copy'}
                    </Button>
                    <Button
                      className="w-full sm:w-auto"
                      variant="ghost"
                      size="sm"
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedSlotId(isExpanded ? null : slot.id)}
                    >
                      {isExpanded ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                      {isExpanded ? 'Hide Details' : 'View Details'}
                    </Button>
                  </div>
                </div>
              </CardHeader>

              {isExpanded ? (
              <CardContent>
                <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                  <div className="min-w-0">
                    {territoryMap ? (
                      <TerritoryHexMap data={territoryMap} placements={placements} />
                    ) : null}
                  </div>

                  <div className="space-y-4">
                    <div>
                      <p className="mb-2 font-heading font-semibold text-sm">Settlements ({slotSettlements.length})</p>
                      <div className="space-y-1.5">
                        {slotSettlements.map((settlement) => (
                          <div key={settlement.id} className="grid gap-1 rounded medieval-border px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                            <span className="min-w-0 break-words text-sm">{settlement.name}</span>
                            <Badge>{settlement.size}</Badge>
                          </div>
                        ))}
                        {slotSettlements.length === 0 ? (
                          <p className="text-sm text-ink-300">No settlements placed yet.</p>
                        ) : null}
                      </div>
                    </div>

                    <div>
                      <p className="mb-2 font-heading font-semibold text-sm">Resources ({slotResources.length})</p>
                      <div className="flex flex-wrap gap-2">
                        {slotResources.map((resource) => (
                          <Badge key={resource.id} variant={resource.rarity === 'Luxury' ? 'gold' : 'default'}>
                            {resource.resourceType}
                          </Badge>
                        ))}
                        {slotResources.length === 0 ? (
                          <p className="text-sm text-ink-300">No resources configured.</p>
                        ) : null}
                      </div>
                    </div>

                    {canShowProgress && slot.checklist ? (
                      <div>
                        <p className="mb-2 font-heading font-semibold text-sm">Player Progress</p>
                        <div className="space-y-1">
                          {Object.entries(slot.checklist).map(([key, done]) => (
                            <div key={key} className="flex items-center gap-2 text-sm">
                              {done ? (
                                <CheckCircle2 className="h-4 w-4 shrink-0 text-green-700" aria-hidden="true" />
                              ) : (
                                <Circle className="h-4 w-4 shrink-0 text-ink-300" aria-hidden="true" />
                              )}
                              <span className={done ? 'text-ink-500' : 'text-ink-300'}>
                                {PROGRESS_LABELS[key] ?? key}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </CardContent>
              ) : null}
            </Card>
          );
        })}

        {slots.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center">
              <p className="text-ink-300">No realm slots created yet. Prepare a slot to get started.</p>
            </CardContent>
          </Card>
        ) : null}
      </div>

      {!showNewSlotForm ? (
        <div className="mt-8">
          <Button
            className="w-full sm:w-auto"
            variant="accent"
            onClick={() => setShowNewSlotForm(true)}
            disabled={unassignedTerritories.length === 0}
          >
            Prepare New Realm Slot
          </Button>
          {unassignedTerritories.length === 0 ? (
            <p className="mt-2 text-sm text-ink-300">All realm territories are assigned to player slots.</p>
          ) : null}
        </div>
      ) : (
        <Card className="mt-8" variant="gold">
          <CardHeader>
            <div className="grid gap-3 sm:flex sm:items-center sm:justify-between">
              <CardTitle>Prepare New Realm Slot</CardTitle>
              <Button className="w-full sm:w-auto" variant="ghost" size="sm" onClick={resetNewSlotForm}>Cancel</Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-6">
            <p className="text-sm text-ink-300">
              Pick a territory, place settlements with resources, and a claim code will be generated for the player.
            </p>

            <div className="grid gap-4 sm:grid-cols-2">
              <Select
                label="Territory"
                options={[
                  { value: '', label: 'Select a territory...' },
                  ...unassignedTerritories.map((t) => ({ value: t.id, label: t.name })),
                ]}
                value={newSlotTerritoryId}
                onChange={(event) => {
                  setNewSlotTerritoryId(event.target.value);
                  setNewSlotSettlements([]);
                  setNewSlotActiveSettlement(0);
                }}
              />
              <Input
                label="Player Label (optional)"
                placeholder="e.g. Alice"
                value={newSlotDisplayName}
                onChange={(event) => setNewSlotDisplayName(event.target.value)}
              />
            </div>

            {newSlotTerritoryId ? (
              <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="min-w-0 space-y-2">
                  {newSlotTerritoryMap ? (
                    <TerritoryHexMap
                      data={newSlotTerritoryMap}
                      placements={newSlotPlacements}
                      selectedPlacementId={newSlotSettlements[newSlotActiveSettlement]?.hexId ? `draft-${newSlotActiveSettlement}` : null}
                      selectableHexIds={newSlotSelectableHexIds}
                      onHexSelect={handleNewSlotHexSelect}
                      variant="full"
                    />
                  ) : null}
                  <p className="text-xs text-ink-300">
                    Click a land hex to place the selected settlement.
                  </p>
                </div>

                <div className="space-y-3">
                  {newSlotSettlements.map((draft, index) => {
                    const isActive = newSlotActiveSettlement === index;

                    return (
                      <div
                        key={index}
                        className={`rounded-xl border px-4 py-4 ${
                          isActive ? 'border-accent bg-gold-500/8' : 'border-ink-200/70 bg-parchment-50/60'
                        }`}
                      >
                        <div className="mb-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="min-w-0 break-words font-heading text-sm font-semibold">
                              {draft.name || `Settlement ${index + 1}`}
                            </span>
                            <span className="text-sm text-ink-400">
                              {draft.hexId ? `Placed` : 'Unplaced'}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:flex">
                            <Button
                              variant={isActive ? 'accent' : 'outline'}
                              size="sm"
                              className="w-full sm:w-auto"
                              onClick={() => setNewSlotActiveSettlement(index)}
                            >
                              {isActive ? 'Placing' : 'Place'}
                            </Button>
                            <Button className="w-full sm:w-auto" variant="ghost" size="sm" onClick={() => removeSettlementDraft(index)}>
                              Remove
                            </Button>
                          </div>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-2">
                          <Input
                            label="Settlement Name"
                            value={draft.name}
                            onChange={(event) => updateSettlementDraft(index, { name: event.target.value })}
                          />
                          <Select
                            label="Resource"
                            options={RESOURCE_OPTIONS}
                            value={draft.resourceType}
                            onChange={(event) => updateSettlementDraft(index, { resourceType: event.target.value as ResourceType })}
                          />
                        </div>
                      </div>
                    );
                  })}

                  <Button className="w-full sm:w-auto" variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={addSettlementDraft}>
                    Add Settlement
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="grid sm:flex sm:justify-end">
              <Button
                className="w-full sm:w-auto"
                variant="accent"
                onClick={() => void handlePrepareSlot()}
                disabled={
                  saving
                  || !newSlotTerritoryId
                  || newSlotSettlements.length === 0
                  || newSlotSettlements.some((d) => !d.name.trim() || !d.hexId)
                }
              >
                {saving ? 'Creating...' : 'Create Realm Slot'}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </AppPage>
  );
}
