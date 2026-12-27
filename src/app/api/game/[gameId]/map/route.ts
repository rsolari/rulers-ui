import { NextResponse } from 'next/server';
import { eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import {
  armies,
  fleets,
  gameMaps,
  mapHexFeatures,
  mapHexes,
  mapLandmarks,
  realms,
  settlements,
  territories,
} from '@/db/schema';
import { requireGameParticipant } from '@/lib/auth';
import { parseJson } from '@/lib/json';
import { handleApiError } from '@/lib/route-handler';

const REALM_COLORS = [
  '#8b2020', '#2a4a7a', '#5a7a4a', '#8a5a24', '#7a3e6a',
  '#7a6a2a', '#4a667a', '#5f3f2b', '#576636', '#7a4b4b',
  '#3f5f66', '#6a4f2d',
];

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const { isGm, realmId } = await requireGameParticipant(gameId);
    const gameMap = await db.select().from(gameMaps).where(eq(gameMaps.gameId, gameId)).get();

    if (!gameMap) {
      return NextResponse.json({
        mapName: null,
        realms: [],
        territories: [],
        hexes: [],
      });
    }

    const [hexes, territoryList, realmList, landmarks] = await Promise.all([
      db.select().from(mapHexes).where(eq(mapHexes.gameMapId, gameMap.id)),
      db.select().from(territories).where(eq(territories.gameId, gameId)),
      db.select().from(realms).where(eq(realms.gameId, gameId)),
      db.select().from(mapLandmarks).where(eq(mapLandmarks.gameId, gameId)),
    ]);

    const hexIds = hexes.map((hex) => hex.id);
    const territoryIds = territoryList.map((territory) => territory.id);
    const visibleMilitaryRealmIds = isGm
      ? realmList.map((realm) => realm.id)
      : realmId && realmList.some((realm) => realm.id === realmId) ? [realmId] : [];

    const [features, settlementList, armyList, fleetList] = await Promise.all([
      hexIds.length > 0
        ? await db.select().from(mapHexFeatures).where(inArray(mapHexFeatures.hexId, hexIds))
        : [],
      territoryIds.length > 0
        ? await db.select().from(settlements).where(inArray(settlements.territoryId, territoryIds))
        : [],
      visibleMilitaryRealmIds.length > 0
        ? await db.select().from(armies).where(inArray(armies.realmId, visibleMilitaryRealmIds))
        : [],
      visibleMilitaryRealmIds.length > 0
        ? await db.select().from(fleets).where(inArray(fleets.realmId, visibleMilitaryRealmIds))
        : [],
    ]);

    const featuresByHexId = new Map<string, typeof features>();
    const landmarksByHexId = new Map<string, typeof landmarks>();
    const settlementByHexId = new Map<string, typeof settlementList[number]>();
    const armiesByHexId = new Map<string, Array<typeof armyList[number]>>();
    const fleetsByHexId = new Map<string, Array<typeof fleetList[number]>>();

    for (const feature of features) {
      const list = featuresByHexId.get(feature.hexId) ?? [];
      list.push(feature);
      featuresByHexId.set(feature.hexId, list);
    }

    for (const landmark of landmarks) {
      const list = landmarksByHexId.get(landmark.hexId) ?? [];
      list.push(landmark);
      landmarksByHexId.set(landmark.hexId, list);
    }

    for (const settlement of settlementList) {
      if (settlement.hexId) {
        settlementByHexId.set(settlement.hexId, settlement);
      }
    }

    for (const army of armyList) {
      if (!army.locationHexId) {
        continue;
      }

      const list = armiesByHexId.get(army.locationHexId) ?? [];
      list.push(army);
      armiesByHexId.set(army.locationHexId, list);
    }

    for (const fleet of fleetList) {
      if (!fleet.locationHexId) {
        continue;
      }

      const list = fleetsByHexId.get(fleet.locationHexId) ?? [];
      list.push(fleet);
      fleetsByHexId.set(fleet.locationHexId, list);
    }

    return NextResponse.json({
      mapName: gameMap.name,
      realms: realmList.map((realm, index) => ({
        id: realm.id,
        name: realm.name,
        color: realm.color ?? REALM_COLORS[index % REALM_COLORS.length],
      })),
      territories: territoryList.map((territory) => ({
        id: territory.id,
        name: territory.name,
        realmId: territory.realmId,
      })),
      hexes: hexes.map((hex) => {
        const settlement = settlementByHexId.get(hex.id);
        return {
          id: hex.id,
          q: hex.q,
          r: hex.r,
          hexKind: hex.hexKind,
          waterKind: hex.waterKind ?? null,
          terrainType: hex.terrainType ?? null,
          territoryId: hex.territoryId,
          features: (featuresByHexId.get(hex.id) ?? []).map((feature) => {
            const metadata = parseJson<Record<string, unknown> | null>(feature.metadata, null);
            return {
              featureType: feature.featureType,
              name: feature.name ?? null,
              riverIndex: (metadata?.riverIndex as number) ?? null,
            };
          }),
          landmarks: (landmarksByHexId.get(hex.id) ?? []).map((landmark) => ({
            name: landmark.name,
            kind: landmark.kind,
            description: landmark.description ?? null,
          })),
          settlement: settlement ? {
            name: settlement.name,
            kind: settlement.kind,
            size: settlement.size,
            realmId: settlement.realmId ?? null,
          } : null,
          armies: (armiesByHexId.get(hex.id) ?? []).map((army) => ({
            id: army.id,
            name: army.name,
            realmId: army.realmId,
          })),
          fleets: (fleetsByHexId.get(hex.id) ?? []).map((fleet) => ({
            id: fleet.id,
            name: fleet.name,
            realmId: fleet.realmId,
          })),
        };
      }),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
