import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db, writeTransaction } from '@/db';
import { buildings, games, nobles, realms, settlements, territories, troops, siegeUnits } from '@/db/schema';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import {
  AuthError,
  isGameGM,
  requireGM,
  requireGameParticipant,
  requireInitState,
  requireRealmOwner,
} from '@/lib/auth';
import { sanitizeNobleForRole } from '@/lib/dto';
import { getAvailableSettlementHexId, getLandHexById } from '@/server/services/maps';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { assertNobleCanHoldExclusiveOffice } from '@/server/services/nobles';
import { BUILDING_DEFS } from '@/domain/constants';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { entityIdSchema, settlementSizeSchema } from '@/lib/world-input-schemas';
import type { SettlementKind } from '@/domain/types';

const settlementKindSchema = z.enum(['settlement', 'watchtower', 'fort', 'castle']);
const settlementNameSchema = z.string().trim().min(1, 'Settlement name is required');
const createSettlementSchema = z.strictObject({
  territoryId: entityIdSchema,
  realmId: entityIdSchema.nullish(),
  hexId: entityIdSchema.nullish(),
  name: settlementNameSchema,
  kind: settlementKindSchema.default('settlement'),
  size: settlementSizeSchema.default('Village'),
  governingNobleId: entityIdSchema.nullish(),
});
const patchSettlementSchema = z.strictObject({
  settlementId: entityIdSchema,
  realmId: entityIdSchema.nullish(),
  name: settlementNameSchema.optional(),
  kind: settlementKindSchema.optional(),
  size: settlementSizeSchema.optional(),
  governingNobleId: entityIdSchema.nullish(),
});
const deleteSettlementSchema = z.strictObject({
  settlementId: entityIdSchema,
});

type GoverningNobleSummary = {
  id: string;
  name: string;
  gmStatusText: string | null;
};

const STRONGHOLD_BUILDING_TYPE: Record<Exclude<SettlementKind, 'settlement'>, 'Watchtower' | 'Fort' | 'Castle'> = {
  watchtower: 'Watchtower',
  fort: 'Fort',
  castle: 'Castle',
};

async function getGoverningNobleMap(
  settlementList: Array<{ governingNobleId: string | null }>,
  isGm: boolean,
) {
  const governingNobleIds = [...new Set(
    settlementList
      .map((settlement) => settlement.governingNobleId)
      .filter((nobleId): nobleId is string => Boolean(nobleId)),
  )];

  if (governingNobleIds.length === 0) {
    return new Map<string, GoverningNobleSummary>();
  }

  const governingNobles = await db.select({
    id: nobles.id,
    name: nobles.name,
    gmStatusText: nobles.gmStatusText,
  })
    .from(nobles)
    .where(inArray(nobles.id, governingNobleIds));

  return new Map(governingNobles.map((noble) => [noble.id, sanitizeNobleForRole(noble, isGm)]));
}

function attachBuildingsToSettlements(
  settlementList: Array<typeof settlements.$inferSelect>,
  buildingList: Array<typeof buildings.$inferSelect>,
  governingNobleById: Map<string, GoverningNobleSummary>,
) {
  return settlementList.map((settlement) => ({
    ...settlement,
    governingNoble: settlement.governingNobleId
      ? governingNobleById.get(settlement.governingNobleId) ?? null
      : null,
    buildings: buildingList.filter((building) => building.settlementId === settlement.id),
    territoryBuildings: buildingList.filter((building) => (
      !building.settlementId && building.territoryId === settlement.territoryId
    )),
  }));
}

async function getSettlementInGame(gameId: string, settlementId: string) {
  const row = await db.select({ settlement: settlements })
    .from(settlements)
    .innerJoin(territories, eq(settlements.territoryId, territories.id))
    .where(and(
      eq(settlements.id, settlementId),
      eq(territories.gameId, gameId),
    ))
    .get();

  return row?.settlement ?? null;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const { isGm, realmId: sessionRealmId } = await requireGameParticipant(gameId);
    const url = new URL(request.url);
    const realmId = url.searchParams.get('realmId');
    const territoryId = url.searchParams.get('territoryId');

    if (realmId) {
      if (!isGm && realmId !== sessionRealmId) {
        throw new AuthError('Realm ownership required', 403);
      }

      const gameTerritories = await db.select({ id: territories.id })
        .from(territories)
        .where(eq(territories.gameId, gameId));
      const gameTerritoryIds = gameTerritories.map((territory) => territory.id);
      if (gameTerritoryIds.length === 0) {
        return NextResponse.json([]);
      }

      const settList = await db.select().from(settlements).where(and(
        eq(settlements.realmId, realmId),
        inArray(settlements.territoryId, gameTerritoryIds),
      ));
      const governingNobleById = await getGoverningNobleMap(settList, isGm);
      const territoryIds = [...new Set(settList.map((settlement) => settlement.territoryId))];
      const buildingList = territoryIds.length > 0
        ? await db.select().from(buildings).where(isGm
          ? inArray(buildings.territoryId, territoryIds)
          : or(
            inArray(buildings.settlementId, settList.map((settlement) => settlement.id)),
            and(isNull(buildings.settlementId), inArray(buildings.territoryId, db.select({ id: territories.id })
              .from(territories)
              .where(and(eq(territories.gameId, gameId), eq(territories.realmId, realmId))))),
          ))
        : [];

      return NextResponse.json(attachBuildingsToSettlements(settList, buildingList, governingNobleById));
    }

    if (territoryId) {
      const territory = await db.select().from(territories)
        .where(and(
          eq(territories.id, territoryId),
          eq(territories.gameId, gameId),
        ))
        .get();

      if (!territory) {
        return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
      }

      const settList = await db.select().from(settlements).where(eq(settlements.territoryId, territoryId));
      const governingNobleById = await getGoverningNobleMap(settList, isGm);
      const ownedSettlementIds = sessionRealmId
        ? settList.filter((settlement) => settlement.realmId === sessionRealmId).map((settlement) => settlement.id)
        : [];
      const ownTerritory = sessionRealmId !== null && territory.realmId === sessionRealmId;
      const buildingList = settList.length > 0 && (isGm || ownTerritory || ownedSettlementIds.length > 0)
        ? await db.select().from(buildings).where(and(
          eq(buildings.territoryId, territoryId),
          isGm ? undefined : or(
            ownTerritory ? isNull(buildings.settlementId) : undefined,
            ownedSettlementIds.length > 0 ? inArray(buildings.settlementId, ownedSettlementIds) : undefined,
          ),
        ))
        : [];

      return NextResponse.json(attachBuildingsToSettlements(settList, buildingList, governingNobleById));
    }

    if (!isGm) {
      throw new AuthError('GM access required', 403);
    }

    const territoryList = await db.select().from(territories).where(eq(territories.gameId, gameId));
    const territoryIds = territoryList.map((territory) => territory.id);

    if (territoryIds.length === 0) {
      return NextResponse.json([]);
    }

    const settList = await db.select().from(settlements).where(inArray(settlements.territoryId, territoryIds));
    const governingNobleById = await getGoverningNobleMap(settList, isGm);
    const buildingList = territoryIds.length > 0
      ? await db.select().from(buildings).where(inArray(buildings.territoryId, territoryIds))
      : [];

    return NextResponse.json(attachBuildingsToSettlements(settList, buildingList, governingNobleById));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const body = await parseJsonBody(request, createSettlementSchema);

    const territory = await db.select().from(territories)
      .where(and(
        eq(territories.id, body.territoryId),
        eq(territories.gameId, gameId),
      ))
      .get();

    if (!territory) {
      return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
    }

    const game = await db.select().from(games).where(eq(games.id, gameId)).get();
    if (!game) {
      return NextResponse.json({ error: 'Game not found' }, { status: 404 });
    }

    const isGM = await isGameGM(gameId);

    if (!isGM) {
      const playerRealmId = body.realmId;
      if (!playerRealmId) {
        return NextResponse.json({ error: 'realmId required' }, { status: 400 });
      }

      if (body.kind !== 'settlement') {
        return NextResponse.json({ error: 'Only the GM can place forts, castles, and watchtowers' }, { status: 403 });
      }

      await requireInitState(gameId, 'parallel_final_setup', 'ready_to_start');
      await requireRealmOwner(gameId, playerRealmId);

      if (body.size !== 'Town') {
        return NextResponse.json({ error: 'Players can only place a Town' }, { status: 403 });
      }

      if (territory.realmId !== playerRealmId) {
        return NextResponse.json({ error: 'Town must be placed in your territory' }, { status: 403 });
      }

      const existingTown = await db.select().from(settlements)
        .where(and(
          eq(settlements.realmId, playerRealmId),
          eq(settlements.size, 'Town'),
        ))
        .get();

      if (existingTown) {
        return NextResponse.json({ error: 'Realm already has a Town' }, { status: 409 });
      }
    }

    const realmId = body.realmId ?? territory.realmId;
    if (isGM && realmId && !await db.select({ id: realms.id }).from(realms)
      .where(and(eq(realms.id, realmId), eq(realms.gameId, gameId))).get()) {
      return NextResponse.json({ error: 'Realm not found' }, { status: 404 });
    }
    const requestedHexId = body.hexId;

    const requestedHex = requestedHexId
      ? await getLandHexById(db, requestedHexId)
      : null;

    if (body.hexId && !requestedHex) {
      return NextResponse.json({ error: 'Settlement must be placed on a land hex' }, { status: 400 });
    }

    if (requestedHex && requestedHex.territoryId !== territory.id) {
      return NextResponse.json({ error: 'Settlement hex must belong to the selected territory' }, { status: 400 });
    }

    if (requestedHex) {
      const existingLocation = await db.select({ id: settlements.id })
        .from(settlements)
        .where(eq(settlements.hexId, requestedHex.id))
        .get();

      if (existingLocation) {
        return NextResponse.json({ error: 'Hex already has a settlement, fort, castle, or watchtower' }, { status: 409 });
      }
    }

    const hexId = requestedHex?.id ?? await getAvailableSettlementHexId(db, territory.id);
    const { kind, size, name, governingNobleId = null } = body;

    if (kind === 'watchtower' && governingNobleId) {
      return NextResponse.json({ error: 'Watchtowers cannot be assigned a governing noble' }, { status: 400 });
    }

    if (governingNobleId) {
      if (!realmId) {
        return NextResponse.json({ error: 'Settlement has no realm to assign a governor' }, { status: 400 });
      }

      const governingNoble = await db.select().from(nobles)
        .where(and(
          eq(nobles.id, governingNobleId),
          eq(nobles.realmId, realmId),
        ))
        .get();

      if (!governingNoble) {
        return NextResponse.json({ error: 'Governing noble not found for this realm' }, { status: 404 });
      }

      assertNobleCanHoldExclusiveOffice(db, governingNoble, realmId, 'the governorship');
    }

    const id = uuid();
    const created = {
      id,
      territoryId: territory.id,
      hexId,
      realmId,
      name,
      kind,
      size: kind === 'settlement' ? size : 'Village' as const,
      governingNobleId,
    };
    db.transaction((tx) => {
      tx.insert(settlements).values(created).run();
      recomputeGameInitState(gameId, tx);
    });

    return NextResponse.json(created);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const body = await parseJsonBody(request, patchSettlementSchema);
    const { settlementId } = body;

    const settlement = await getSettlementInGame(gameId, settlementId);
    if (!settlement) {
      return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
    }

    const game = await db.select().from(games).where(eq(games.id, gameId)).get();
    if (!game) {
      return NextResponse.json({ error: 'Game not found' }, { status: 404 });
    }

    const isGM = await isGameGM(gameId);

    if (!isGM) {
      // Players can only rename their own settlements during setup
      await requireInitState(gameId, 'parallel_final_setup', 'ready_to_start');

      if (!settlement.realmId) {
        return NextResponse.json({ error: 'Settlement has no realm' }, { status: 403 });
      }

      await requireRealmOwner(gameId, settlement.realmId);

      // Players may only update name
      const playerDisallowed = Object.keys(body).filter(
        (key) => key !== 'settlementId' && key !== 'name',
      );
      if (playerDisallowed.length > 0) {
        return NextResponse.json({ error: 'Players can only rename settlements during setup' }, { status: 403 });
      }
    }

    const updates: Partial<typeof settlements.$inferInsert> = {};
    if (body.name !== undefined) updates.name = body.name;
    if (body.size !== undefined) updates.size = body.size;
    const nextRealmId = body.realmId;
    const changesRealm = nextRealmId !== undefined && nextRealmId !== settlement.realmId;
    if (changesRealm && nextRealmId && !await db.select({ id: realms.id }).from(realms)
      .where(and(eq(realms.id, nextRealmId), eq(realms.gameId, gameId))).get()) {
      return NextResponse.json({ error: 'Realm not found' }, { status: 404 });
    }
    if (changesRealm) {
      updates.realmId = nextRealmId;
      updates.isCapital = false;
      updates.governingNobleId = null;
    }
    if (body.kind !== undefined) {
      const nextKind = body.kind;

      if (
        settlement.kind !== 'settlement'
        && nextKind !== 'settlement'
        && nextKind !== settlement.kind
        && !(settlement.kind === 'fort' && nextKind === 'castle')
      ) {
        return NextResponse.json({ error: 'Only forts can be upgraded to castles' }, { status: 400 });
      }

      if (settlement.kind === 'settlement' && nextKind !== 'settlement') {
        return NextResponse.json({ error: 'Settlements cannot be converted back into forts, castles, or watchtowers' }, { status: 400 });
      }

      updates.kind = nextKind;

      if (nextKind !== 'settlement') {
        updates.size = 'Village';
        if (nextKind === 'watchtower') {
          updates.governingNobleId = null;
        }
      } else if (settlement.kind !== 'settlement') {
        updates.size = body.size ?? 'Village';
      }
    }
    if (body.governingNobleId !== undefined) {
      const { governingNobleId } = body;
      const governingRealmId = nextRealmId === undefined ? settlement.realmId : nextRealmId;
      const effectiveKind = updates.kind ?? settlement.kind;

      if (effectiveKind === 'watchtower' && governingNobleId) {
        return NextResponse.json({ error: 'Watchtowers cannot be assigned a governing noble' }, { status: 400 });
      }

      if (governingNobleId) {
        if (!governingRealmId) {
          return NextResponse.json({ error: 'Settlement has no realm to assign a governor' }, { status: 400 });
        }

        const governingNoble = await db.select().from(nobles)
          .where(and(
            eq(nobles.id, governingNobleId),
            eq(nobles.realmId, governingRealmId),
          ))
          .get();

        if (!governingNoble) {
          return NextResponse.json({ error: 'Governing noble not found for this realm' }, { status: 404 });
        }

        assertNobleCanHoldExclusiveOffice(db, governingNoble, governingRealmId, 'the governorship', {
          settlementId: settlement.id,
        });
      }

      updates.governingNobleId = governingNobleId;
    }

    const convertsStrongholdToSettlement = settlement.kind !== 'settlement' && updates.kind === 'settlement';

    writeTransaction((tx) => {
      if (Object.keys(updates).length > 0) {
        tx.update(settlements)
          .set(updates)
          .where(eq(settlements.id, settlementId))
          .run();
      }

      if (convertsStrongholdToSettlement) {
        const buildingType = STRONGHOLD_BUILDING_TYPE[settlement.kind as Exclude<SettlementKind, 'settlement'>];
        const def = BUILDING_DEFS[buildingType];
        tx.insert(buildings).values({
          id: uuid(),
          settlementId: settlement.id,
          territoryId: settlement.territoryId,
          hexId: settlement.hexId,
          locationType: 'settlement',
          type: buildingType,
          category: def.category,
          size: def.size,
          material: buildingType === 'Castle' ? 'Stone' : 'Timber',
          takesBuildingSlot: true,
          isOperational: true,
          maintenanceState: 'active',
          constructionTurnsRemaining: 0,
          ownerGosId: null,
          allottedGosId: null,
          customDefinitionId: null,
        }).run();
      }

      if (changesRealm && nextRealmId !== null) {
        tx.update(troops)
          .set({ realmId: nextRealmId })
          .where(eq(troops.garrisonSettlementId, settlementId))
          .run();
        tx.update(siegeUnits)
          .set({ realmId: nextRealmId })
          .where(eq(siegeUnits.garrisonSettlementId, settlementId))
          .run();
      }
      recomputeGameInitState(gameId, tx);
    });

    return NextResponse.json({ updated: true });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const { settlementId } = await parseJsonBody(request, deleteSettlementSchema);

    const deleted = writeTransaction((tx) => {
      const settlement = tx.select({ id: settlements.id, territoryId: settlements.territoryId })
        .from(settlements)
        .where(eq(settlements.id, settlementId))
        .get();

      if (!settlement) {
        return false;
      }

      const territory = tx.select({ id: territories.id })
        .from(territories)
        .where(and(
          eq(territories.id, settlement.territoryId),
          eq(territories.gameId, gameId),
        ))
        .get();

      if (!territory) {
        return false;
      }

      tx.delete(buildings).where(eq(buildings.settlementId, settlementId)).run();
      tx.delete(troops).where(eq(troops.garrisonSettlementId, settlementId)).run();
      tx.delete(siegeUnits).where(eq(siegeUnits.garrisonSettlementId, settlementId)).run();
      tx.delete(settlements).where(eq(settlements.id, settlementId)).run();
      recomputeGameInitState(gameId, tx);

      return true;
    });

    if (!deleted) {
      return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
    }

    return NextResponse.json({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
