import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { armies, nobles, settlements, siegeUnits, territories, troops } from '@/db/schema';
import { and, eq, exists, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { requireOwnedRealmAccess } from '@/lib/auth';
import { getDefaultArmyHexId } from '@/server/services/maps';
import { sanitizeNobleForRole } from '@/lib/dto';
import { findGameHex } from '../governance/game-hex';
import { idSchema, optionalIdSchema } from '../governance/schemas';
import { TROOP_DEFS } from '@/domain/constants';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { assertNobleCanHoldExclusiveOffice } from '@/server/services/nobles';
import { isRuleValidationError } from '@/server/services/rules-context';
import { prepareRealmTroopRecruitment } from '@/server/services/rules-military';
import type { TroopType } from '@/domain/types';

const TROOP_TYPES = Object.keys(TROOP_DEFS) as TroopType[];

const armySchema = z.object({
  name: z.string({ error: 'Army name is required' }).trim().min(1, 'Army name is required'),
  realmId: optionalIdSchema,
  generalId: optionalIdSchema,
  locationHexId: optionalIdSchema,
  locationTerritoryId: optionalIdSchema,
  destinationTerritoryId: optionalIdSchema,
  destinationHexId: optionalIdSchema,
  troopIds: z.array(idSchema, { error: 'Select at least one existing troop to form an army' })
    .min(1, 'Select at least one existing troop to form an army'),
});

function getTroopRecruitmentOptions(gameId: string, realmId: string, recruitmentSettlementId: string | null) {
  return TROOP_TYPES.map((type) => {
    if (!recruitmentSettlementId) {
      return {
        type,
        canRecruit: false,
        usesTradeAccess: false,
        requiredBuildings: TROOP_DEFS[type].requires,
      };
    }

    try {
      const prepared = prepareRealmTroopRecruitment(gameId, realmId, {
        realmId,
        type,
        recruitmentSettlementId,
      });

      return {
        type,
        canRecruit: true,
        usesTradeAccess: prepared.cost.usesTradeAccess,
        requiredBuildings: TROOP_DEFS[type].requires,
      };
    } catch (error) {
      if (isRuleValidationError(error) && error.code === 'recruitment_prerequisite_unmet') {
        return {
          type,
          canRecruit: false,
          usesTradeAccess: false,
          requiredBuildings: TROOP_DEFS[type].requires,
        };
      }

      throw error;
    }
  });
}

function getTroopRecruitmentOptionsBySettlement(
  gameId: string,
  realmId: string,
  settlementIds: string[],
) {
  return Object.fromEntries(
    settlementIds.map((settlementId) => [
      settlementId,
      getTroopRecruitmentOptions(gameId, realmId, settlementId),
    ]),
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const url = new URL(request.url);
    const requestedRealmId = url.searchParams.get('realmId');
    const { realmId, session } = await requireOwnedRealmAccess(gameId, requestedRealmId);
    const isGm = session.role === 'gm' && session.gameId === gameId;

    const armyList = await db.select().from(armies).where(eq(armies.realmId, realmId)).all();
    const generalIds = [...new Set(
      armyList
        .map((army) => army.generalId)
        .filter((generalId): generalId is string => Boolean(generalId)),
    )];
    const generals = generalIds.length > 0
      ? await db.select({
        id: nobles.id,
        name: nobles.name,
        gmStatusText: nobles.gmStatusText,
      })
        .from(nobles)
        .where(and(inArray(nobles.id, generalIds), eq(nobles.realmId, realmId)))
        .all()
      : [];
    const generalById = new Map(generals.map((general) => [general.id, sanitizeNobleForRole(general, isGm)]));
    const troopList = await db.select().from(troops).where(eq(troops.realmId, realmId)).all();
    const siegeList = await db.select().from(siegeUnits).where(eq(siegeUnits.realmId, realmId)).all();
    const recruitmentSettlements = await db.select({ id: settlements.id })
      .from(settlements)
      .where(and(
        eq(settlements.realmId, realmId),
        eq(settlements.kind, 'settlement'),
        exists(db.select({ id: territories.id }).from(territories)
          .where(and(eq(territories.id, settlements.territoryId), eq(territories.gameId, gameId)))),
      ))
      .all();
    const recruitmentSettlementIds = recruitmentSettlements.map((settlement) => settlement.id);

    return NextResponse.json({
      armies: armyList.map((army) => ({
        ...army,
        general: army.generalId ? generalById.get(army.generalId) ?? null : null,
      })),
      troops: troopList,
      siegeUnits: siegeList,
      troopRecruitmentOptions: getTroopRecruitmentOptions(
        gameId,
        realmId,
        recruitmentSettlementIds[0] ?? null,
      ),
      troopRecruitmentOptionsBySettlement: getTroopRecruitmentOptionsBySettlement(
        gameId,
        realmId,
        recruitmentSettlementIds,
      ),
    });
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
    const body = await parseJsonBody(request, armySchema);
    const { name } = body;
    const troopIds = [...new Set(body.troopIds)];
    const { realmId, session } = await requireOwnedRealmAccess(gameId, body.realmId);
    const isPlayer = session.gameId === gameId && session.role === 'player';
    const locationHex = body.locationHexId ? findGameHex(gameId, body.locationHexId, 'land') : null;
    if (body.locationHexId && !locationHex?.territoryId) {
      return NextResponse.json({ error: 'Army must be placed on a land hex in this game' }, { status: 400 });
    }
    if (locationHex && body.locationTerritoryId && locationHex.territoryId !== body.locationTerritoryId) {
      return NextResponse.json({ error: 'Army hex must belong to the selected territory' }, { status: 400 });
    }
    let locationTerritoryId = locationHex?.territoryId ?? body.locationTerritoryId ?? null;

    const selectedTroops = await db.select({
      id: troops.id,
      armyId: troops.armyId,
      garrisonSettlementId: troops.garrisonSettlementId,
      recruitmentTurnsRemaining: troops.recruitmentTurnsRemaining,
    })
      .from(troops)
      .where(and(inArray(troops.id, troopIds), eq(troops.realmId, realmId)))
      .all();

    if (selectedTroops.length !== troopIds.length) {
      return NextResponse.json({ error: 'One or more selected troops could not be found' }, { status: 404 });
    }

    if (selectedTroops.some((troop) => troop.armyId)) {
      return NextResponse.json({ error: 'Selected troops must be unassigned before forming a new army' }, { status: 409 });
    }

    if (selectedTroops.some((troop) => troop.recruitmentTurnsRemaining > 0)) {
      return NextResponse.json({ error: 'Recruiting troops cannot form a new army yet' }, { status: 409 });
    }

    const sourceSettlementIds = [...new Set(selectedTroops.map((troop) => troop.garrisonSettlementId))];
    if (sourceSettlementIds.length > 1) {
      return NextResponse.json({
        error: 'Selected troops must all come from the same garrison or unassigned pool',
      }, { status: 400 });
    }

    const sourceSettlementId = sourceSettlementIds[0] ?? null;
    if (sourceSettlementId) {
      const sourceSettlement = await db.select({
        id: settlements.id,
        territoryId: settlements.territoryId,
      })
        .from(settlements)
        .where(and(
          eq(settlements.id, sourceSettlementId),
          eq(settlements.realmId, realmId),
          exists(db.select({ id: territories.id }).from(territories)
            .where(and(eq(territories.id, settlements.territoryId), eq(territories.gameId, gameId)))),
        ))
        .get();

      if (!sourceSettlement) {
        return NextResponse.json({ error: 'Source settlement not found for selected troops' }, { status: 404 });
      }

      if (locationTerritoryId && locationTerritoryId !== sourceSettlement.territoryId) {
        return NextResponse.json({
          error: 'Army must be created in the selected garrison territory',
        }, { status: 400 });
      }

      locationTerritoryId = sourceSettlement.territoryId;
    }

    if (!locationTerritoryId) {
      const defaultRealmTerritory = await db.select({
        id: territories.id,
        realmId: territories.realmId,
      })
        .from(territories)
        .where(and(
          eq(territories.realmId, realmId),
          eq(territories.gameId, gameId),
        ))
        .get();

      locationTerritoryId = defaultRealmTerritory?.id ?? null;
    }

    if (!locationTerritoryId) {
      return NextResponse.json({ error: 'Realm has no territory to place an army' }, { status: 400 });
    }

    const locationTerritory = await db.select({
      id: territories.id,
      realmId: territories.realmId,
    })
      .from(territories)
      .where(and(
        eq(territories.id, locationTerritoryId),
        eq(territories.gameId, gameId),
      ))
      .get();

    if (!locationTerritory) {
      return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
    }

    if (isPlayer && locationTerritory.realmId !== realmId) {
      return NextResponse.json({ error: 'Army must be placed in your territory' }, { status: 403 });
    }

    const destinationHex = body.destinationHexId ? findGameHex(gameId, body.destinationHexId, 'land') : null;
    if (body.destinationHexId && !destinationHex?.territoryId) {
      return NextResponse.json({ error: 'Army destination must be a land hex in this game' }, { status: 400 });
    }
    if (destinationHex && body.destinationTerritoryId && destinationHex.territoryId !== body.destinationTerritoryId) {
      return NextResponse.json({ error: 'Destination hex must belong to the selected territory' }, { status: 400 });
    }
    const destinationTerritoryId = destinationHex?.territoryId ?? body.destinationTerritoryId ?? null;
    if (destinationTerritoryId && !await db.select({ id: territories.id }).from(territories)
      .where(and(eq(territories.id, destinationTerritoryId), eq(territories.gameId, gameId)))
      .get()) {
      return NextResponse.json({ error: 'Destination territory not found' }, { status: 404 });
    }

    const locationHexId = locationHex?.id
      ?? await getDefaultArmyHexId(db, locationTerritory.id, realmId);

    const generalId = body.generalId ?? null;

    if (generalId) {
      const general = await db.select().from(nobles)
        .where(and(
          eq(nobles.id, generalId),
          eq(nobles.realmId, realmId),
        ))
        .get();

      if (!general) {
        return NextResponse.json({ error: 'General not found for this realm' }, { status: 404 });
      }

      assertNobleCanHoldExclusiveOffice(db, general, realmId, 'the generalship');
    }

    const id = uuid();
    db.transaction((tx) => {
      tx.insert(armies).values({
        id,
        realmId,
        name,
        generalId,
        locationTerritoryId: locationTerritory.id,
        destinationTerritoryId,
        locationHexId,
        destinationHexId: destinationHex?.id ?? null,
        movementTurnsRemaining: 0,
      }).run();

      tx.update(troops)
        .set({
          armyId: id,
          garrisonSettlementId: null,
        })
        .where(and(inArray(troops.id, troopIds), eq(troops.realmId, realmId)))
        .run();
      recomputeGameInitState(gameId, tx);
    });

    return NextResponse.json({
      id,
      realmId,
      name,
      generalId,
      troopIds,
      locationTerritoryId: locationTerritory.id,
      locationHexId,
      destinationTerritoryId,
      destinationHexId: destinationHex?.id ?? null,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
