import { NextResponse } from 'next/server';
import { z } from 'zod';
import { and, eq, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db } from '@/db';
import {
  buildings,
  industries,
  playerSlots,
  realms,
  resourceSites,
  settlements,
  territories,
} from '@/db/schema';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { AuthError, requireInitStateIn, requirePlayerSlot } from '@/lib/auth';
import { isSettlementHexAvailable } from '@/server/services/maps';
import {
  calculateRealmStartingTreasury,
  initializeRealmCapital,
} from '@/server/services/realm-bootstrap';
import type { Season } from '@/domain/types';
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
    const { id: slotId } = await requirePlayerSlot(gameId);
    const body = await parseJsonBody(request, createPlayerRealmSchema);

    return db.transaction((tx) => {
      const game = requireInitStateIn(tx, gameId, 'parallel_final_setup', 'ready_to_start');
      const slot = tx.select({ territoryId: playerSlots.territoryId, realmId: playerSlots.realmId })
        .from(playerSlots)
        .where(and(eq(playerSlots.id, slotId), eq(playerSlots.gameId, gameId)))
        .get();
      if (!slot) throw new AuthError('Player access required', 403);
      if (slot.realmId) {
        return NextResponse.json({ error: 'This slot already has a realm' }, { status: 409 });
      }

      const territory = tx.select().from(territories)
        .where(and(eq(territories.id, slot.territoryId), eq(territories.gameId, gameId)))
        .get();
      if (!territory) {
        return NextResponse.json({ error: 'Assigned territory not found' }, { status: 404 });
      }
      if (territory.realmId) {
        return NextResponse.json({ error: 'Assigned territory already belongs to a realm' }, { status: 409 });
      }

      const realmId = uuid();
      const townId = uuid();
      const settlementHexId = body.hexId;
      if (!isSettlementHexAvailable(tx, territory.id, settlementHexId)) {
        return NextResponse.json({ error: 'Capital must be placed on an unoccupied land hex in your territory' }, { status: 400 });
      }

      const territorySettlements = tx.select().from(settlements)
        .where(eq(settlements.territoryId, territory.id)).all();
      const territoryBuildings = tx.select().from(buildings)
        .where(eq(buildings.territoryId, territory.id)).all();
      const territoryResourceSites = tx.select().from(resourceSites)
        .where(eq(resourceSites.territoryId, territory.id)).all();
      const territoryIndustries = territoryResourceSites.length > 0
        ? tx.select().from(industries)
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
      const existingRealms = tx.select({ id: realms.id }).from(realms).where(eq(realms.gameId, gameId)).all();
      const color = REALM_COLORS[existingRealms.length % REALM_COLORS.length];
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

      tx.update(territories).set({ realmId }).where(eq(territories.id, territory.id)).run();
      tx.update(playerSlots)
        .set({ realmId, claimedAt: new Date(), setupState: 'realm_created' })
        .where(eq(playerSlots.id, slotId))
        .run();
      recomputeGameInitState(gameId, tx);

      return NextResponse.json({
        id: realmId,
        name: body.name,
        governmentType: body.governmentType,
        traditions: body.traditions,
        townId,
      });
    });
  } catch (error) {
    return handleApiError(error);
  }
}
