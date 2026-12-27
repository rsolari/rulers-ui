import { ValidationError } from '@/lib/api-errors';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db } from '@/db';
import {
  buildings,
  games,
  industries,
  playerSlots,
  realms,
  resourceSites,
  settlements,
  territories,
} from '@/db/schema';
import { recomputeGameInitState } from '@/lib/game-init-state';
import { requireInitState, requirePlayerSlot } from '@/lib/auth';
import { isSettlementHexAvailable } from '@/lib/game-logic/maps';
import {
  calculateRealmStartingTreasury,
  initializeRealmCapital,
} from '@/lib/game-logic/realm-bootstrap';
import type { Season } from '@/types/game';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { entityIdSchema, governmentTypeSchema, traditionsSchema } from '@/lib/world-input-schemas';

const createPlayerRealmSchema = z.strictObject({
  name: z.string().trim().min(1, 'Realm name is required'),
  governmentType: governmentTypeSchema,
  traditions: traditionsSchema.default([]),
  townName: z.string().trim().min(1, 'Capital name is required'),
  hexId: entityIdSchema,
});

const REALM_COLORS = [
  '#8b2020', '#2a4a7a', '#5a7a4a', '#8a5a24', '#7a3e6a',
  '#7a6a2a', '#4a667a', '#5f3f2b', '#576636', '#7a4b4b',
  '#3f5f66', '#6a4f2d',
];

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireInitState(gameId, 'parallel_final_setup', 'ready_to_start');
    const slot = await requirePlayerSlot(gameId);

    if (slot.realmId) {
      return NextResponse.json({ error: 'This slot already has a realm' }, { status: 409 });
    }

    const body = await parseJsonBody(request, createPlayerRealmSchema);

    const territory = await db.select().from(territories)
      .where(and(
        eq(territories.id, slot.territoryId),
        eq(territories.gameId, gameId),
      ))
      .get();

    if (!territory) {
      return NextResponse.json({ error: 'Assigned territory not found' }, { status: 404 });
    }

    if (territory.realmId) {
      return NextResponse.json({ error: 'Assigned territory already belongs to a realm' }, { status: 409 });
    }

    const realmId = uuid();
    const townId = uuid();
    const claimedAt = new Date();
    const settlementHexId = body.hexId;
    const isValidSettlementHex = await isSettlementHexAvailable(db, territory.id, settlementHexId);

    if (!isValidSettlementHex) {
      return NextResponse.json({ error: 'Capital must be placed on an unoccupied land hex in your territory' }, { status: 400 });
    }

    const game = await db.select().from(games)
      .where(eq(games.id, gameId))
      .get();

    if (!game) {
      return NextResponse.json({ error: 'Game not found' }, { status: 404 });
    }

    const territorySettlements = await db.select().from(settlements)
      .where(eq(settlements.territoryId, territory.id))
      .all();

    const territoryBuildings = await db.select().from(buildings)
      .where(eq(buildings.territoryId, territory.id))
      .all();

    const territoryResourceSites = await db.select().from(resourceSites)
      .where(eq(resourceSites.territoryId, territory.id))
      .all();

    const territoryIndustries = territoryResourceSites.length > 0
      ? await db.select().from(industries)
        .where(inArray(industries.resourceSiteId, territoryResourceSites.map((resourceSite) => resourceSite.id)))
        .all()
      : [];

    const startingTreasury = calculateRealmStartingTreasury({
      realmId,
      realmName: body.name,
      territory,
      settlements: territorySettlements,
      buildings: territoryBuildings,
      resourceSites: territoryResourceSites,
      industries: territoryIndustries,
      capitalSettlementId: townId,
      capitalName: body.townName,
      currentYear: game.currentYear,
      currentSeason: game.currentSeason as Season,
      traditions: body.traditions,
      taxType: 'Tribute',
    });

    const existingRealms = await db.select().from(realms).where(eq(realms.gameId, gameId)).all();
    const color = REALM_COLORS[existingRealms.length % REALM_COLORS.length];

    await db.transaction((tx) => {
      tx.insert(realms).values({
        id: realmId,
        gameId,
        name: body.name,
        governmentType: body.governmentType,
        governanceState: 'stable',
        rulerNobleId: null,
        heirNobleId: null,
        actingRulerNobleId: null,
        traditions: body.traditions,
        isNPC: false,
        treasury: startingTreasury,
        taxType: 'Tribute',
        color,
      }).run();

      initializeRealmCapital(tx, {
        realmId,
        territoryId: territory.id,
        capitalHexId: settlementHexId,
        capitalName: body.townName,
        capitalSettlementId: townId,
        traditions: body.traditions,
      });

      tx.update(settlements)
        .set({ realmId })
        .where(eq(settlements.territoryId, territory.id))
        .run();

      const territoryUpdate = tx.update(territories)
        .set({ realmId })
        .where(and(eq(territories.id, territory.id), eq(territories.gameId, gameId), isNull(territories.realmId)))
        .run();
      if (territoryUpdate.changes === 0) {
        throw new ValidationError('Assigned territory already belongs to a realm', undefined, 409);
      }

      const slotUpdate = tx.update(playerSlots)
        .set({ realmId, claimedAt, setupState: 'realm_created' })
        .where(and(eq(playerSlots.id, slot.id), eq(playerSlots.gameId, gameId), isNull(playerSlots.realmId)))
        .run();
      if (slotUpdate.changes === 0) {
        throw new ValidationError('This slot already has a realm', undefined, 409);
      }
    }, { behavior: 'immediate' });

    await recomputeGameInitState(gameId);

    return NextResponse.json({
      id: realmId,
      name: body.name,
      governmentType: body.governmentType,
      traditions: body.traditions,
      townId,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
