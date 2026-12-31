'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { InlineMutationMessage } from '@/components/ui/mutation-feedback';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { Tabs } from '@/components/ui/tabs';
import { AppPage, AppPageHeader } from '@/components/layout/app-page';
import { useRole } from '@/hooks/use-role';
import { getApiErrorMessage, requestJson } from '@/lib/api-client';
import { readErrorMessage } from '@/lib/http';
import { humanizeEnum } from '@/lib/display-names';
import { SHIP_DEFS, TRADED_RESOURCE_SURCHARGE, TROOP_DEFS } from '@/domain/constants';
import { getRecruitmentUpkeep } from '@/domain/recruitment';
import type { ShipType, TroopType, WaterZoneType } from '@/domain/types';

interface ArmyGeneral {
  id: string;
  name: string;
}

interface Army {
  id: string;
  name: string;
  generalId: string | null;
  general: ArmyGeneral | null;
  locationTerritoryId: string;
  movementTurnsRemaining: number;
}

interface FleetAdmiral {
  id: string;
  name: string;
}

interface Fleet {
  id: string;
  name: string;
  admiralId: string | null;
  admiral: FleetAdmiral | null;
  locationTerritoryId: string;
  movementTurnsRemaining: number;
  waterZoneType: WaterZoneType;
}

interface Troop {
  id: string;
  type: string;
  class: string;
  armourType: string;
  condition: string;
  armyId: string | null;
  garrisonSettlementId: string | null;
  recruitmentTurnsRemaining: number;
}

interface Ship {
  id: string;
  type: string;
  class: string;
  quality: string;
  condition: string;
  fleetId: string | null;
  garrisonSettlementId: string | null;
  constructionTurnsRemaining: number;
}

interface SiegeUnit {
  id: string;
  type: string;
  armyId: string | null;
  constructionTurnsRemaining: number;
}

interface SettlementSummary {
  id: string;
  name: string;
  kind: string;
  size: string;
  territoryId: string;
}

interface RealmNoble {
  id: string;
  name: string;
  officeAssignments: string[];
  isAlive?: boolean;
  isPrisoner: boolean;
}

interface TroopRecruitmentOption {
  type: TroopType;
  canRecruit: boolean;
  usesTradeAccess: boolean;
  requiredBuildings: string[];
}

interface ShipConstructionOption {
  type: ShipType;
  canConstruct: boolean;
  usesTradeAccess: boolean;
  requiredBuildings: string[];
}

type TroopRecruitmentOptionsBySettlement = Record<string, TroopRecruitmentOption[]>;
type ShipConstructionOptionsBySettlement = Record<string, ShipConstructionOption[]>;

async function fetchArmyData(gameId: string, realmId: string) {
  const response = await fetch(`/api/game/${gameId}/armies?realmId=${realmId}`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to load armies'));
  }
  const data = await response.json();

  return {
    armies: data.armies || [],
    troops: data.troops || [],
    siegeUnits: data.siegeUnits || [],
    troopRecruitmentOptions: data.troopRecruitmentOptions || [],
    troopRecruitmentOptionsBySettlement: data.troopRecruitmentOptionsBySettlement || {},
  };
}

async function fetchFleetData(gameId: string, realmId: string) {
  const response = await fetch(`/api/game/${gameId}/fleets?realmId=${realmId}`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to load fleets'));
  }
  const data = await response.json();

  return {
    fleets: data.fleets || [],
    ships: data.ships || [],
    shipConstructionOptions: data.shipConstructionOptions || [],
    shipConstructionOptionsBySettlement: data.shipConstructionOptionsBySettlement || {},
  };
}

async function fetchRealmSettlements(gameId: string, realmId: string) {
  const response = await fetch(`/api/game/${gameId}/settlements?realmId=${realmId}`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to load settlements'));
  }
  return response.json() as Promise<SettlementSummary[]>;
}

async function fetchRealmNobles(gameId: string, realmId: string) {
  const response = await fetch(`/api/game/${gameId}/nobles?realmId=${realmId}`);
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Failed to load nobles'));
  }
  return response.json() as Promise<RealmNoble[]>;
}


export default function ArmyPage() {
  const params = useParams();
  const gameId = params.gameId as string;
  const { role, realmId: sessionRealmId, territoryId, initState } = useRole();
  const searchParams = useSearchParams();
  const gmRealmIdParam = searchParams.get('realmId');
  const isGmManaging = role === 'gm' && Boolean(gmRealmIdParam);
  const realmId = isGmManaging ? gmRealmIdParam : sessionRealmId;
  const queueTurnAction = role === 'player' && initState === 'active';
  const canPlaceMilitaryOrders = isGmManaging || queueTurnAction || (role === 'player' && (
    initState === 'parallel_final_setup' || initState === 'ready_to_start'
  ));

  const [armies, setArmies] = useState<Army[]>([]);
  const [allTroops, setTroops] = useState<Troop[]>([]);
  const [allSiege, setSiege] = useState<SiegeUnit[]>([]);
  const [troopRecruitmentOptions, setTroopRecruitmentOptions] = useState<TroopRecruitmentOption[]>([]);
  const [troopRecruitmentOptionsBySettlement, setTroopRecruitmentOptionsBySettlement] = useState<TroopRecruitmentOptionsBySettlement>({});

  const [fleets, setFleets] = useState<Fleet[]>([]);
  const [allShips, setShips] = useState<Ship[]>([]);
  const [shipConstructionOptions, setShipConstructionOptions] = useState<ShipConstructionOption[]>([]);
  const [shipConstructionOptionsBySettlement, setShipConstructionOptionsBySettlement] = useState<ShipConstructionOptionsBySettlement>({});

  const [settlements, setSettlements] = useState<SettlementSummary[]>([]);
  const [nobles, setNobles] = useState<RealmNoble[]>([]);
  const [loadError, setLoadError] = useState('');

  const [createArmyOpen, setCreateArmyOpen] = useState(false);
  const [createFleetOpen, setCreateFleetOpen] = useState(false);
  const [recruitOpen, setRecruitOpen] = useState(false);
  const [constructShipOpen, setConstructShipOpen] = useState<string | null>(null);
  const [newArmyName, setNewArmyName] = useState('');
  const [newArmyGeneralId, setNewArmyGeneralId] = useState('');
  const [newArmySource, setNewArmySource] = useState('');
  const [newArmyTroopIds, setNewArmyTroopIds] = useState<string[]>([]);
  const [createArmyError, setCreateArmyError] = useState('');
  const [isCreatingArmy, setIsCreatingArmy] = useState(false);
  const [newFleetName, setNewFleetName] = useState('');
  const [createFleetError, setCreateFleetError] = useState('');
  const [isCreatingFleet, setIsCreatingFleet] = useState(false);
  const [selectedTroopType, setSelectedTroopType] = useState<TroopType>('Spearmen');
  const [recruitError, setRecruitError] = useState('');
  const [isRecruiting, setIsRecruiting] = useState(false);
  const [selectedShipType, setSelectedShipType] = useState<ShipType>('Galley');
  const [constructShipError, setConstructShipError] = useState('');
  const [isConstructingShip, setIsConstructingShip] = useState(false);
  const [recruitmentSettlementIdOverride, setRecruitmentSettlementIdOverride] = useState('');
  const [constructionSettlementIdOverride, setConstructionSettlementIdOverride] = useState('');
  const [queuedOrder, setQueuedOrder] = useState('');

  async function refreshMilitaryState(currentGameId: string, currentRealmId: string) {
    const [armyData, fleetData, settlementData, nobleData] = await Promise.all([
      fetchArmyData(currentGameId, currentRealmId),
      fetchFleetData(currentGameId, currentRealmId),
      fetchRealmSettlements(currentGameId, currentRealmId),
      fetchRealmNobles(currentGameId, currentRealmId),
    ]);

    setArmies(armyData.armies);
    setTroops(armyData.troops);
    setSiege(armyData.siegeUnits);
    setTroopRecruitmentOptions(armyData.troopRecruitmentOptions);
    setTroopRecruitmentOptionsBySettlement(armyData.troopRecruitmentOptionsBySettlement);
    setFleets(fleetData.fleets);
    setShips(fleetData.ships);
    setShipConstructionOptions(fleetData.shipConstructionOptions);
    setShipConstructionOptionsBySettlement(fleetData.shipConstructionOptionsBySettlement);
    setSettlements(settlementData);
    setNobles(nobleData);
  }

  useEffect(() => {
    if (!realmId) return;

    let cancelled = false;
    setLoadError('');

    refreshMilitaryState(gameId, realmId)
      .catch((error) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : 'Failed to load armed forces');
        }
      });

    return () => {
      cancelled = true;
    };
    // refreshMilitaryState is stable for the selected game and realm.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, realmId]);

  const recruitableSettlements = settlements.filter((settlement) => settlement.kind === 'settlement');
  const selectedRecruitmentSettlementId = recruitableSettlements.some(
    (settlement) => settlement.id === recruitmentSettlementIdOverride,
  )
    ? recruitmentSettlementIdOverride
    : (recruitableSettlements[0]?.id ?? '');
  const defaultArmyTerritoryId = territoryId ?? settlements[0]?.territoryId ?? '';
  const selectedConstructionSettlementId = recruitableSettlements.some(
    (settlement) => settlement.id === constructionSettlementIdOverride,
  )
    ? constructionSettlementIdOverride
    : (recruitableSettlements[0]?.id ?? '');
  const defaultFleetTerritoryId = territoryId ?? settlements[0]?.territoryId ?? '';

  const activeTroopRecruitmentOptions = troopRecruitmentOptionsBySettlement[selectedRecruitmentSettlementId]
    ?? troopRecruitmentOptions;
  const activeShipConstructionOptions = shipConstructionOptionsBySettlement[selectedConstructionSettlementId]
    ?? shipConstructionOptions;
  const constructionFleet = fleets.find((fleet) => fleet.id === constructShipOpen);
  const canJoinConstructionFleet = (type: ShipType) => !constructionFleet
    || SHIP_DEFS[type].supportedZones.includes(constructionFleet.waterZoneType);
  const settlementById = new Map(settlements.map((settlement) => [settlement.id, settlement]));

  useEffect(() => {
    const selectedOption = activeTroopRecruitmentOptions.find((option) => option.type === selectedTroopType);
    if (selectedOption?.canRecruit || activeTroopRecruitmentOptions.length === 0) {
      return;
    }

    const firstRecruitableOption = activeTroopRecruitmentOptions.find((option) => option.canRecruit);
    if (firstRecruitableOption) {
      setSelectedTroopType(firstRecruitableOption.type);
    }
  }, [activeTroopRecruitmentOptions, selectedTroopType]);

  useEffect(() => {
    const selectedOption = activeShipConstructionOptions.find((option) => option.type === selectedShipType);
    if (selectedOption?.canConstruct || activeShipConstructionOptions.length === 0) {
      return;
    }

    const firstConstructibleOption = activeShipConstructionOptions.find((option) => option.canConstruct);
    if (firstConstructibleOption) {
      setSelectedShipType(firstConstructibleOption.type);
    }
  }, [activeShipConstructionOptions, selectedShipType]);

  function closeCreateArmyDialog() {
    setCreateArmyOpen(false);
    setNewArmyName('');
    setNewArmyGeneralId('');
    setNewArmySource('');
    setNewArmyTroopIds([]);
    setCreateArmyError('');
    setIsCreatingArmy(false);
  }

  function openCreateArmyDialog() {
    setCreateArmyError('');
    setNewArmyGeneralId('');
    setNewArmySource(availableArmySources[0]?.value ?? '');
    setNewArmyTroopIds([]);
    setCreateArmyOpen(true);
  }

  async function createArmy() {
    const trimmedName = newArmyName.trim();
    if (!trimmedName) {
      setCreateArmyError('Enter an army name.');
      return;
    }

    if (newArmyTroopIds.length === 0) {
      setCreateArmyError('Select at least one ready troop.');
      return;
    }

    if (!realmId) {
      setCreateArmyError('No realm selected.');
      return;
    }

    setCreateArmyError('');
    setIsCreatingArmy(true);

    try {
      await requestJson<{ id: string }>(
        `/api/game/${gameId}/armies`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            realmId,
            name: trimmedName,
            generalId: newArmyGeneralId || undefined,
            troopIds: newArmyTroopIds,
            locationTerritoryId: selectedArmySource?.territoryId || defaultArmyTerritoryId || undefined,
          }),
        },
        'Failed to create army',
      );
      await refreshMilitaryState(gameId, realmId);
      closeCreateArmyDialog();
    } catch (error) {
      setCreateArmyError(getApiErrorMessage(error, 'Failed to create army'));
    } finally {
      setIsCreatingArmy(false);
    }
  }

  async function createFleet() {
    const trimmedName = newFleetName.trim();
    if (!trimmedName) {
      setCreateFleetError('Enter a fleet name.');
      return;
    }

    if (!realmId) {
      setCreateFleetError('No realm selected.');
      return;
    }

    if (!defaultFleetTerritoryId) {
      setCreateFleetError('No territory is available to place a fleet.');
      return;
    }

    setIsCreatingFleet(true);
    setCreateFleetError('');

    try {
      await requestJson<{ id: string }>(
        `/api/game/${gameId}/fleets`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ realmId, name: trimmedName, locationTerritoryId: defaultFleetTerritoryId }),
        },
        'Failed to create fleet',
      );
      await refreshMilitaryState(gameId, realmId);
      setNewFleetName('');
      setCreateFleetOpen(false);
    } catch (error) {
      setCreateFleetError(getApiErrorMessage(error, 'Failed to create fleet'));
    } finally {
      setIsCreatingFleet(false);
    }
  }

  async function recruitTroop() {
    if (!canPlaceMilitaryOrders) return;
    if (!realmId || !selectedRecruitmentSettlementId) {
      setRecruitError('Choose a settlement before recruiting.');
      return;
    }

    setIsRecruiting(true);
    setRecruitError('');
    setQueuedOrder('');
    const fallback = queueTurnAction ? 'Failed to queue recruitment' : 'Failed to recruit troop';

    try {
      await requestJson(
        `/api/game/${gameId}/${queueTurnAction ? 'turn/actions' : 'troops'}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(queueTurnAction ? {
            realmId,
            kind: 'financial',
            financialType: 'recruit',
            troopType: selectedTroopType,
            settlementId: selectedRecruitmentSettlementId,
            cost: getRecruitmentUpkeep(selectedTroopType, selectedTroopRecruitmentOption?.usesTradeAccess ?? false),
          } : {
            realmId,
            type: selectedTroopType,
            garrisonSettlementId: selectedRecruitmentSettlementId,
            recruitmentSettlementId: selectedRecruitmentSettlementId,
          }),
        },
        fallback,
      );
      if (queueTurnAction) {
        setQueuedOrder('Recruitment draft added.');
      } else {
        await refreshMilitaryState(gameId, realmId);
      }
      setRecruitOpen(false);
    } catch (error) {
      setRecruitError(getApiErrorMessage(error, fallback));
    } finally {
      setIsRecruiting(false);
    }
  }

  async function constructShip() {
    if (!canPlaceMilitaryOrders) return;
    if (!realmId || !selectedConstructionSettlementId) {
      setConstructShipError('Choose a settlement before constructing a ship.');
      return;
    }

    setIsConstructingShip(true);
    setConstructShipError('');
    setQueuedOrder('');
    const fallback = queueTurnAction ? 'Failed to queue ship construction' : 'Failed to construct ship';
    const fleetId = constructionFleet?.id ?? null;

    try {
      await requestJson(
        `/api/game/${gameId}/${queueTurnAction ? 'turn/actions' : 'ships'}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(queueTurnAction ? {
            realmId,
            kind: 'financial',
            financialType: 'constructShip',
            shipType: selectedShipType,
            settlementId: selectedConstructionSettlementId,
            fleetId,
            cost: shipCost,
          } : {
            realmId,
            type: selectedShipType,
            settlementId: selectedConstructionSettlementId,
            fleetId,
          }),
        },
        fallback,
      );
      if (queueTurnAction) {
        setQueuedOrder('Ship construction draft added.');
      } else {
        await refreshMilitaryState(gameId, realmId);
      }
      setConstructShipOpen(null);
    } catch (error) {
      setConstructShipError(getApiErrorMessage(error, fallback));
    } finally {
      setIsConstructingShip(false);
    }
  }

  const troopOptions = Object.entries(TROOP_DEFS).map(([key, def]) => {
    const recruitmentOption = activeTroopRecruitmentOptions.find((option) => option.type === key);
    const requirementLabel = recruitmentOption?.canRecruit
      ? recruitmentOption.usesTradeAccess ? ' via trade' : ''
      : def.requires.length > 0
        ? ` unavailable: requires ${def.requires.join(', ')}`
        : ' unavailable';

    return {
      value: key,
      label: `${humanizeEnum(key)} (${def.class}, ${def.upkeep}/turn)${requirementLabel}`,
      disabled: recruitmentOption ? !recruitmentOption.canRecruit : false,
    };
  });

  const shipOptions = Object.entries(SHIP_DEFS).map(([key, def]) => {
    const constructionOption = activeShipConstructionOptions.find((option) => option.type === key);
    const fleetCompatible = canJoinConstructionFleet(def.type);
    const requirementLabel = !fleetCompatible
      ? ` unavailable: incompatible with ${constructionFleet?.waterZoneType} fleets`
      : constructionOption?.canConstruct
        ? constructionOption.usesTradeAccess ? ' via trade' : ''
        : ` unavailable: requires ${def.requires.join(', ')}`;

    return {
      value: key,
      label: `${humanizeEnum(key)} (${def.class}, ${def.upkeep}/turn)${requirementLabel}`,
      disabled: !constructionOption?.canConstruct || !fleetCompatible,
    };
  });

  const settlementOptions = recruitableSettlements.map((settlement) => ({
    value: settlement.id,
    label: `${settlement.name} (${settlement.size})`,
  }));
  const eligibleGeneralOptions = nobles
    .filter((noble) => noble.officeAssignments.length === 0 && noble.isAlive !== false && !noble.isPrisoner)
    .map((noble) => ({
      value: noble.id,
      label: noble.name,
    }));

  const selectedTroopRecruitmentOption = activeTroopRecruitmentOptions.find(
    (option) => option.type === selectedTroopType,
  );
  const selectedShipConstructionOption = activeShipConstructionOptions.find(
    (option) => option.type === selectedShipType,
  );
  const hasRecruitableTroops = activeTroopRecruitmentOptions.some((option) => option.canRecruit);
  const hasConstructibleShips = shipOptions.some((option) => !option.disabled);
  const shipBaseCost = SHIP_DEFS[selectedShipType].buildCost;
  const shipCost = selectedShipConstructionOption?.usesTradeAccess
    ? Math.floor(shipBaseCost * (1 + TRADED_RESOURCE_SURCHARGE))
    : shipBaseCost;

  const garrisonTroops = allTroops.filter((troop) => !troop.armyId);
  const availableArmyTroops = garrisonTroops.filter((troop) => troop.recruitmentTurnsRemaining === 0);
  const garrisonGroupMap = new Map<string, Troop[]>();
  for (const troop of availableArmyTroops) {
    const key = troop.garrisonSettlementId ?? 'unassigned';
    const list = garrisonGroupMap.get(key) ?? [];
    list.push(troop);
    garrisonGroupMap.set(key, list);
  }
  const availableArmySources = settlements
    .filter((settlement) => settlement.kind !== 'watchtower')
    .map((settlement) => {
      const troops = garrisonGroupMap.get(settlement.id) ?? [];
      if (troops.length === 0) {
        return null;
      }
      const kindLabel = settlement.kind === 'fort' ? 'fort' : settlement.kind === 'castle' ? 'castle' : 'garrison';

      return {
        value: settlement.id,
        label: `${settlement.name} ${kindLabel} (${troops.length} ready)`,
        troops,
        territoryId: settlement.territoryId,
      };
    })
    .filter((group): group is {
      value: string;
      label: string;
      troops: Troop[];
      territoryId: string;
    } => Boolean(group));
  const unassignedArmyTroops = garrisonGroupMap.get('unassigned') ?? [];
  if (unassignedArmyTroops.length > 0) {
    availableArmySources.push({
      value: 'unassigned',
      label: `Unassigned pool (${unassignedArmyTroops.length} ready)`,
      troops: unassignedArmyTroops,
      territoryId: defaultArmyTerritoryId,
    });
  }
  const selectedArmySourceValue = availableArmySources.some((source) => source.value === newArmySource)
    ? newArmySource
    : (availableArmySources[0]?.value ?? '');
  const selectedArmySource = availableArmySources.find((source) => source.value === selectedArmySourceValue) ?? null;
  const selectedArmyTroops = selectedArmySource?.troops ?? [];
  const selectedArmyTroopIdsSet = new Set(newArmyTroopIds);
  const allSelectedArmyTroops = selectedArmyTroops.length > 0
    && selectedArmyTroops.every((troop) => selectedArmyTroopIdsSet.has(troop.id));
  const harborShips = allShips.filter((ship) => !ship.fleetId);

  const landContent = (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">Armies & Troops</h2>
        <Button variant="accent" leftIcon={<Plus className="h-4 w-4" />} onClick={openCreateArmyDialog}>New Army</Button>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Settlement Garrisons &amp; Unassigned</CardTitle>
            {canPlaceMilitaryOrders ? (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => {
                  setRecruitError('');
                  setRecruitOpen(true);
                }}
              >
                {queueTurnAction ? 'Queue Recruitment' : 'Recruit Troops'}
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          <p className="mb-3 text-sm text-ink-300">
            {queueTurnAction ? 'Queue recruitment and submit it with your Turn Report. ' : ''}
            Recruited troops join a settlement garrison. Use New Army to organize ready troops into the field.
          </p>
           <TroopList troops={garrisonTroops} settlementNames={settlementById} />
        </CardContent>
      </Card>

      <div className="space-y-4">
        {armies.map((army) => {
          const armyTroops = allTroops.filter((troop) => troop.armyId === army.id);
          const armySiege = allSiege.filter((siege) => siege.armyId === army.id);

          return (
            <Card key={army.id} variant="gold">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>{army.name}</CardTitle>
                    <p className="mt-1 text-sm text-ink-300">
                      General: {army.general ? army.general.name : <span className="italic">None</span>}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {army.movementTurnsRemaining > 0 && (
                      <Badge variant="gold">Moving ({army.movementTurnsRemaining} turns)</Badge>
                    )}
                    <Badge>{armyTroops.length} troops</Badge>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <TroopList troops={armyTroops} />
                {armySiege.length > 0 ? (
                  <div className="mt-3">
                    <p className="mb-1 font-heading font-semibold">Siege Units</p>
                    {armySiege.map((unit) => (
                      <div key={unit.id} className="flex items-center justify-between py-1">
                        <span>{unit.type}</span>
                        {unit.constructionTurnsRemaining > 0 ? (
                          <Badge variant="gold">{unit.constructionTurnsRemaining} turns to build</Badge>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );

  const navalContent = (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">Fleets & Ships</h2>
        <Button
          variant="accent"
          leftIcon={<Plus className="h-4 w-4" />}
          onClick={() => {
            setCreateFleetError('');
            setCreateFleetOpen(true);
          }}
        >
          New Fleet
        </Button>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>Harbor (Unassigned)</CardTitle>
            {canPlaceMilitaryOrders ? (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Plus className="h-4 w-4" />}
                onClick={() => {
                  setConstructShipError('');
                  setConstructShipOpen('harbor');
                }}
              >
                {queueTurnAction ? 'Queue Ship Construction' : 'Construct Ship'}
              </Button>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          <ShipList ships={harborShips} />
        </CardContent>
      </Card>

      <div className="space-y-4">
        {fleets.map((fleet) => {
          const fleetShips = allShips.filter((ship) => ship.fleetId === fleet.id);

          return (
            <Card key={fleet.id} variant="gold">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle>{fleet.name}</CardTitle>
                    <p className="mt-1 text-sm text-ink-300">
                      Admiral: {fleet.admiral ? fleet.admiral.name : <span className="italic">None</span>}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge>{fleet.waterZoneType}</Badge>
                    {fleet.movementTurnsRemaining > 0 ? (
                      <Badge variant="gold">Moving ({fleet.movementTurnsRemaining} turns)</Badge>
                    ) : null}
                    <Badge>{fleetShips.length} ships</Badge>
                    {canPlaceMilitaryOrders ? (
                      <Button
                        variant="outline"
                        size="sm"
                        leftIcon={<Plus className="h-4 w-4" />}
                        aria-label={`${queueTurnAction ? 'Queue Ship Construction' : 'Construct Ship'} for ${fleet.name}`}
                        onClick={() => {
                          setConstructShipError('');
                          setConstructShipOpen(fleet.id);
                        }}
                      >
                        {queueTurnAction ? 'Queue Ship Construction' : 'Construct Ship'}
                      </Button>
                    ) : null}
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <ShipList ships={fleetShips} />
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );

  if (!realmId) {
    return (
      <AppPage>
        <EmptyState
          title="No realm selected"
          description="Choose a realm to manage its armies and fleets."
        />
      </AppPage>
    );
  }

  return (
    <AppPage>
      <AppPageHeader
        title="Armies & Fleets"
        subtitle="Manage field armies, garrisons, and fleets."
      />
      {loadError ? (
        <Alert className="mb-4" tone="danger">
          {loadError}{' '}
          <button
            type="button"
            className="font-semibold underline"
            onClick={() => {
              setLoadError('');
              refreshMilitaryState(gameId, realmId).catch((error) => {
                setLoadError(error instanceof Error ? error.message : 'Failed to load armed forces');
              });
            }}
          >
            Try again
          </button>
        </Alert>
      ) : null}
      {queuedOrder ? (
        <p className="mb-4 text-sm text-green-700" role="status">
          {queuedOrder} Review and submit it in the <Link className="underline" href={`/game/${gameId}/realm/report`}>Turn Report</Link>.
        </p>
      ) : null}

      <Tabs
        defaultTab="land"
        tabs={[
          { id: 'land', label: 'Land Forces', content: landContent },
          { id: 'naval', label: 'Naval Forces', content: navalContent },
        ]}
      />

      {createArmyOpen ? (
        <Dialog open onClose={closeCreateArmyDialog} size="lg">
          <DialogTitle>Create Army</DialogTitle>
          <DialogDescription>
            Organize ready troops into a field army and assign a general if one is available.
          </DialogDescription>
          <DialogContent className="space-y-4">
            <p className="text-sm text-ink-300">
              Creating an army reorganizes ready troops from one garrison or the unassigned pool. Recruitment stays at the settlement level.
            </p>
            <Input label="Army Name" value={newArmyName} onChange={(event) => setNewArmyName(event.target.value)} />
            <Select
              label="General"
              options={eligibleGeneralOptions}
              placeholder="No general assigned"
              value={newArmyGeneralId}
              onChange={(event) => setNewArmyGeneralId(event.target.value)}
            />
            <Select
              label="Form From"
              options={availableArmySources}
              value={selectedArmySourceValue}
              onChange={(event) => {
                setNewArmySource(event.target.value);
                setNewArmyTroopIds([]);
              }}
              disabled={availableArmySources.length === 0}
            />
            <div className="space-y-4">
              {selectedArmySource ? (
                <div className="max-h-64 space-y-2 overflow-y-auto rounded p-3 medieval-border">
                  <div className="flex items-center justify-between">
                    <p className="font-heading font-semibold">
                      Ready Troops
                    </p>
                    {selectedArmyTroops.length > 0 ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setNewArmyTroopIds(
                            allSelectedArmyTroops ? [] : selectedArmyTroops.map((troop) => troop.id),
                          );
                        }}
                      >
                        {allSelectedArmyTroops ? 'Clear All' : 'Select All'}
                      </Button>
                    ) : null}
                  </div>
                  {selectedArmyTroops.length > 0 ? (
                    selectedArmyTroops.map((troop) => {
                      const sourceLabel = troop.garrisonSettlementId
                        ? `${settlementById.get(troop.garrisonSettlementId)?.name ?? 'Unknown garrison'}`
                        : 'Unassigned pool';

                      return (
                        <label key={troop.id} className="flex items-center justify-between gap-3 rounded px-2 py-2 medieval-border">
                          <div className="flex items-center gap-3">
                            <input
                              type="checkbox"
                              checked={newArmyTroopIds.includes(troop.id)}
                              aria-label={`Select ${troop.type} ${troop.id}`}
                              onChange={(event) => {
                                if (event.target.checked) {
                                  setNewArmyTroopIds((current) => [...current, troop.id]);
                                  return;
                                }

                                setNewArmyTroopIds((current) => current.filter((id) => id !== troop.id));
                              }}
                            />
                            <div>
                              <p className="font-semibold">{troop.type}</p>
                              <p className="text-xs text-ink-300">{sourceLabel}</p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Badge>{troop.class}</Badge>
                            <Badge>{troop.armourType}</Badge>
                          </div>
                        </label>
                      );
                    })
                  ) : (
                    <p className="text-sm text-ink-300">No ready troops available in this source.</p>
                  )}
                </div>
              ) : (
                <p className="text-sm text-ink-300">
                  {garrisonTroops.length === 0
                    ? 'No troops are currently available outside armies.'
                    : 'Only ready troops can be organized into a new army.'}
                </p>
              )}
              {createArmyError ? (
                <InlineMutationMessage
                  status="error"
                  message={createArmyError}
                  onRetry={() => void createArmy()}
                />
              ) : null}
            </div>
          </DialogContent>
          <DialogFooter>
            <Button variant="ghost" onClick={closeCreateArmyDialog}>Cancel</Button>
            <Button
              variant="accent"
              onClick={() => void createArmy()}
              disabled={!newArmyName.trim() || !realmId || newArmyTroopIds.length === 0 || isCreatingArmy}
            >
              {isCreatingArmy ? 'Creating...' : 'Create Army'}
            </Button>
          </DialogFooter>
        </Dialog>
      ) : null}

      {createFleetOpen ? (
        <Dialog open onClose={() => setCreateFleetOpen(false)}>
          <DialogTitle>Create Fleet</DialogTitle>
          <DialogContent aria-busy={isCreatingFleet}>
            <Input label="Fleet Name" value={newFleetName} onChange={(event) => setNewFleetName(event.target.value)} />
            {createFleetError ? (
              <div className="mt-3">
                <InlineMutationMessage
                  status="error"
                  message={createFleetError}
                  onRetry={() => void createFleet()}
                />
              </div>
            ) : null}
          </DialogContent>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCreateFleetOpen(false)} disabled={isCreatingFleet}>Cancel</Button>
            <Button variant="accent" onClick={() => void createFleet()} disabled={!newFleetName.trim() || !realmId || !defaultFleetTerritoryId || isCreatingFleet}>
              {isCreatingFleet ? 'Creating...' : 'Create'}
            </Button>
          </DialogFooter>
        </Dialog>
      ) : null}

      {canPlaceMilitaryOrders && recruitOpen ? (
        <Dialog open onClose={() => setRecruitOpen(false)} size="lg">
          <DialogTitle>{queueTurnAction ? 'Queue Recruitment' : 'Recruit Troop'}</DialogTitle>
          <DialogDescription>
            {queueTurnAction
              ? 'Choose a settlement and troop type. Submit the draft from your Turn Report.'
              : 'Choose a settlement and troop type for the garrison.'}
          </DialogDescription>
          <DialogContent aria-busy={isRecruiting}>
            <Select
              label="Recruit From"
              options={settlementOptions}
              value={selectedRecruitmentSettlementId}
              onChange={(event) => setRecruitmentSettlementIdOverride(event.target.value)}
            />
            <Select
              label="Troop Type"
              options={troopOptions}
              value={selectedTroopType}
              onChange={(event) => setSelectedTroopType(event.target.value as TroopType)}
            />
            {settlementOptions.length === 0 ? (
              <p className="mt-3 text-sm text-ink-300">A settlement is required to recruit troops.</p>
            ) : null}
            {settlementOptions.length > 0 && !hasRecruitableTroops ? (
              <p className="mt-3 text-sm text-ink-300">
                No troops are currently recruitable with this realm&apos;s available buildings.
              </p>
            ) : null}
            <p className="mt-3 text-sm text-ink-300">
              Recruited troops enter the selected settlement&apos;s garrison first. Use Create Army to organize ready troops afterward.
            </p>
            {TROOP_DEFS[selectedTroopType] ? (
              <div className="mt-3 space-y-1 rounded p-3 text-sm medieval-border">
                <p><strong>Class:</strong> {TROOP_DEFS[selectedTroopType].class}</p>
                <p><strong>Armour:</strong> {TROOP_DEFS[selectedTroopType].armourTypes.join(', ')}</p>
                <p><strong>Upkeep:</strong> {TROOP_DEFS[selectedTroopType].upkeep.toLocaleString()}gc /turn</p>
                <p><strong>Bonus:</strong> {TROOP_DEFS[selectedTroopType].bonus}</p>
                {TROOP_DEFS[selectedTroopType].requires.length > 0 ? (
                  <p><strong>Requires:</strong> {TROOP_DEFS[selectedTroopType].requires.join(', ')}</p>
                ) : null}
                {selectedTroopRecruitmentOption && !selectedTroopRecruitmentOption.canRecruit ? (
                  <p className="text-red-700"><strong>Status:</strong> Unavailable for this realm.</p>
                ) : null}
                {selectedTroopRecruitmentOption?.usesTradeAccess ? (
                  <p><strong>Source:</strong> Available via traded building access.</p>
                ) : null}
              </div>
            ) : null}
            {recruitError ? (
              <div className="mt-3">
                <InlineMutationMessage
                  status="error"
                  message={recruitError}
                  onRetry={() => void recruitTroop()}
                />
              </div>
            ) : null}
          </DialogContent>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRecruitOpen(false)} disabled={isRecruiting}>Cancel</Button>
            <Button
              variant="accent"
              onClick={() => void recruitTroop()}
              disabled={!selectedRecruitmentSettlementId || !selectedTroopRecruitmentOption?.canRecruit || isRecruiting}
            >
              {queueTurnAction ? (isRecruiting ? 'Queuing...' : 'Add to Turn') : (isRecruiting ? 'Recruiting...' : 'Recruit')}
            </Button>
          </DialogFooter>
        </Dialog>
      ) : null}

      {canPlaceMilitaryOrders && constructShipOpen ? (
        <Dialog open onClose={() => setConstructShipOpen(null)} size="lg">
          <DialogTitle>{queueTurnAction ? 'Queue Ship Construction' : 'Construct Ship'}</DialogTitle>
          <DialogDescription>
            {constructionFleet ? `Destination fleet: ${constructionFleet.name}. ` : 'Destination: unassigned harbor. '}
            {queueTurnAction ? 'Submit the draft from your Turn Report.' : 'Choose where to construct the ship.'}
          </DialogDescription>
          <DialogContent aria-busy={isConstructingShip}>
            <Select
              label="Construct At"
              options={settlementOptions}
              value={selectedConstructionSettlementId}
              onChange={(event) => setConstructionSettlementIdOverride(event.target.value)}
            />
            <Select
              label="Ship Type"
              options={shipOptions}
              value={selectedShipType}
              onChange={(event) => setSelectedShipType(event.target.value as ShipType)}
            />
            {settlementOptions.length === 0 ? (
              <p className="mt-3 text-sm text-ink-300">A settlement is required to construct ships.</p>
            ) : null}
            {settlementOptions.length > 0 && !hasConstructibleShips ? (
              <p className="mt-3 text-sm text-ink-300">
                No compatible ships can currently be built at this settlement.
              </p>
            ) : null}
            {SHIP_DEFS[selectedShipType] ? (
              <div className="mt-3 space-y-1 rounded p-3 text-sm medieval-border">
                <p><strong>Class:</strong> {SHIP_DEFS[selectedShipType].class}</p>
                <p><strong>Quality:</strong> {SHIP_DEFS[selectedShipType].quality}</p>
                <p><strong>{queueTurnAction ? 'Estimated Build Cost:' : 'Build Cost:'}</strong> {shipCost.toLocaleString()}gc</p>
                <p><strong>Upkeep:</strong> {SHIP_DEFS[selectedShipType].upkeep.toLocaleString()}gc /turn</p>
                <p><strong>Build Time:</strong> {SHIP_DEFS[selectedShipType].buildTime} {SHIP_DEFS[selectedShipType].buildTime === 1 ? 'turn' : 'turns'}</p>
                <p><strong>Zones:</strong> {SHIP_DEFS[selectedShipType].supportedZones.join(', ')}</p>
                <p><strong>Bonus:</strong> {SHIP_DEFS[selectedShipType].bonus}</p>
                <p><strong>Requires:</strong> {SHIP_DEFS[selectedShipType].requires.join(', ')}</p>
                {!canJoinConstructionFleet(selectedShipType) ? (
                  <p className="text-red-700"><strong>Status:</strong> Incompatible with this fleet&apos;s water zone.</p>
                ) : selectedShipConstructionOption && !selectedShipConstructionOption.canConstruct ? (
                  <p className="text-red-700"><strong>Status:</strong> Unavailable at this settlement.</p>
                ) : null}
                {selectedShipConstructionOption?.usesTradeAccess ? (
                  <p><strong>Source:</strong> Available via traded building access.</p>
                ) : null}
              </div>
            ) : null}
            {constructShipError ? (
              <div className="mt-3">
                <InlineMutationMessage
                  status="error"
                  message={constructShipError}
                  onRetry={() => void constructShip()}
                />
              </div>
            ) : null}
          </DialogContent>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConstructShipOpen(null)} disabled={isConstructingShip}>Cancel</Button>
            <Button
              variant="accent"
              onClick={() => void constructShip()}
              disabled={!selectedConstructionSettlementId || !selectedShipConstructionOption?.canConstruct || !canJoinConstructionFleet(selectedShipType) || isConstructingShip}
            >
              {queueTurnAction ? (isConstructingShip ? 'Queuing...' : 'Add to Turn') : (isConstructingShip ? 'Constructing...' : 'Construct')}
            </Button>
          </DialogFooter>
        </Dialog>
      ) : null}
    </AppPage>
  );
}

function TroopRows({ troops }: { troops: Troop[] }) {
  const grouped = troops.reduce<Record<string, Troop[]>>((accumulator, troop) => {
    accumulator[troop.type] = accumulator[troop.type] || [];
    accumulator[troop.type].push(troop);
    return accumulator;
  }, {});

  return (
    <div className="space-y-1">
      {Object.entries(grouped).map(([type, list]) => (
        <div key={type} className="flex items-center justify-between rounded px-2 py-1 medieval-border">
          <div className="flex items-center gap-2">
            <span className="font-semibold">{humanizeEnum(type)}</span>
            <Badge>{list[0].class}</Badge>
            <Badge>{list[0].armourType}</Badge>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-lg font-bold">x{list.length}</span>
            {list.some((troop) => troop.condition !== 'Healthy') ? (
              <Badge variant="red">{list.filter((troop) => troop.condition !== 'Healthy').length} damaged</Badge>
            ) : null}
            {list.some((troop) => troop.recruitmentTurnsRemaining > 0) ? (
              <Badge variant="gold">{list.filter((troop) => troop.recruitmentTurnsRemaining > 0).length} recruiting</Badge>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

function TroopList({
  troops,
  settlementNames,
}: {
  troops: Troop[];
  settlementNames?: Map<string, SettlementSummary>;
}) {
  if (troops.length === 0) {
    return <p className="text-sm text-ink-300">No troops.</p>;
  }

  if (!settlementNames) {
    return <TroopRows troops={troops} />;
  }

  const groupedByLocation = new Map<string, Troop[]>();
  for (const troop of troops) {
    const key = troop.garrisonSettlementId ?? 'unassigned';
    const list = groupedByLocation.get(key) ?? [];
    list.push(troop);
    groupedByLocation.set(key, list);
  }

  return (
    <div className="space-y-3">
      {Array.from(groupedByLocation.entries()).map(([locationId, group]) => (
        <div key={locationId}>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">
            {locationId === 'unassigned'
              ? 'Unassigned'
              : `${settlementNames.get(locationId)?.name ?? 'Unknown settlement'} garrison`}
          </p>
          <TroopRows troops={group} />
        </div>
      ))}
    </div>
  );
}

function ShipList({ ships }: { ships: Ship[] }) {
  if (ships.length === 0) {
    return <p className="text-sm text-ink-300">No ships.</p>;
  }

  const grouped = ships.reduce<Record<string, Ship[]>>((accumulator, ship) => {
    accumulator[ship.type] = accumulator[ship.type] || [];
    accumulator[ship.type].push(ship);
    return accumulator;
  }, {});

  return (
    <div className="space-y-1">
      {Object.entries(grouped).map(([type, list]) => (
        <div key={type} className="flex items-center justify-between rounded px-2 py-1 medieval-border">
          <div className="flex items-center gap-2">
            <span className="font-semibold">{humanizeEnum(type)}</span>
            <Badge>{list[0].class}</Badge>
            <Badge>{list[0].quality}</Badge>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-lg font-bold">x{list.length}</span>
            {list.some((ship) => ship.condition !== 'Ready') ? (
              <Badge variant="red">{list.filter((ship) => ship.condition !== 'Ready').length} damaged</Badge>
            ) : null}
            {list.some((ship) => ship.constructionTurnsRemaining > 0) ? (
              <Badge variant="gold">{list.filter((ship) => ship.constructionTurnsRemaining > 0).length} building</Badge>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}
