import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { fleets, realms, settlements, ships, territories } from '@/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { AuthError, requireGM, requireOwnedRealmAccess } from '@/lib/auth';
import { runDirectRealmAction } from '@/lib/direct-realm-action';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { createShipConstruction } from '@/server/services/rules-naval';

async function getRealmInGame(gameId: string, realmId: string) {
  return db.select({ id: realms.id })
    .from(realms)
    .where(and(
      eq(realms.id, realmId),
      eq(realms.gameId, gameId),
    ))
    .get();
}

async function getGarrisonSettlementInGame(gameId: string, settlementId: string) {
  return db.select({
    id: settlements.id,
    kind: settlements.kind,
    realmId: settlements.realmId,
  })
    .from(settlements)
    .innerJoin(territories, eq(settlements.territoryId, territories.id))
    .where(and(
      eq(settlements.id, settlementId),
      eq(territories.gameId, gameId),
    ))
    .get();
}

async function getFleetInGame(gameId: string, fleetId: string) {
  return db.select({
    id: fleets.id,
    realmId: fleets.realmId,
  })
    .from(fleets)
    .innerJoin(realms, eq(fleets.realmId, realms.id))
    .where(and(
      eq(fleets.id, fleetId),
      eq(realms.gameId, gameId),
    ))
    .get();
}

async function getShipsInGame(gameId: string, shipIds: string[]) {
  return db.select({
    id: ships.id,
    realmId: ships.realmId,
  })
    .from(ships)
    .innerJoin(realms, eq(ships.realmId, realms.id))
    .where(and(
      inArray(ships.id, shipIds),
      eq(realms.gameId, gameId),
    ))
    .all();
}

const SHIP_CONDITION_VALUES = ['Ready', 'Damaged', 'Routed', 'Sunk'] as const;
const nonEmptyString = z.string().trim().min(1);

const createShipSchema = z.object({
  realmId: nonEmptyString.nullable().optional(),
  type: nonEmptyString,
  settlementId: nonEmptyString.nullable().optional(),
  fleetId: nonEmptyString.nullable().optional(),
  technicalKnowledgeKey: nonEmptyString.nullable().optional(),
  instant: z.boolean().optional(),
  gmOverride: z.boolean().optional(),
});

const patchShipSchema = z.object({
  shipIds: z.array(nonEmptyString).optional(),
  shipId: nonEmptyString.optional(),
  garrisonSettlementId: nonEmptyString.nullable().optional(),
  fleetId: nonEmptyString.nullable().optional(),
  realmId: nonEmptyString.optional(),
  condition: z.enum(SHIP_CONDITION_VALUES).optional(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const url = new URL(request.url);
    const realmId = url.searchParams.get('realmId');
    const garrisonSettlementId = url.searchParams.get('garrisonSettlementId');

    if (garrisonSettlementId) {
      const settlement = await getGarrisonSettlementInGame(gameId, garrisonSettlementId);
      if (!settlement) {
        return NextResponse.json({ error: 'Garrison settlement not found' }, { status: 404 });
      }

      const list = await db.select().from(ships).where(eq(ships.garrisonSettlementId, garrisonSettlementId));
      return NextResponse.json(list);
    }

    if (realmId) {
      const realm = await getRealmInGame(gameId, realmId);
      if (!realm) {
        return NextResponse.json({ error: 'Realm not found' }, { status: 404 });
      }

      const list = await db.select().from(ships).where(eq(ships.realmId, realmId));
      return NextResponse.json(list);
    }

    return NextResponse.json({ error: 'realmId or garrisonSettlementId required' }, { status: 400 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const { realmId: requestedRealmId, gmOverride, ...input } = await parseJsonBody(request, createShipSchema);
    const { realmId, session } = await requireOwnedRealmAccess(gameId, requestedRealmId);
    const created = runDirectRealmAction(gameId, session, 'constructShip', (tx, isGm) => {
      if (!isGm && (gmOverride !== undefined || input.instant !== undefined)) {
        throw new AuthError('Only the GM may set gmOverride or instant', 403);
      }
      const ship = createShipConstruction(gameId, { ...input, realmId }, { database: tx });
      recomputeGameInitState(gameId, tx);
      return ship;
    });

    return NextResponse.json({
      id: created.row.id,
      realmId: created.row.realmId,
      type: created.row.type,
      class: created.row.class,
      quality: created.row.quality,
      cost: created.cost,
    }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const { shipIds: batch, shipId, garrisonSettlementId, fleetId, realmId: targetRealmId, condition } =
      await parseJsonBody(request, patchShipSchema);
    const shipIds = [...new Set([...(batch ?? []), ...(shipId ? [shipId] : [])])];
    if (shipIds.length === 0) {
      return NextResponse.json({ error: 'shipIds or shipId required' }, { status: 400 });
    }

    const selectedShips = await getShipsInGame(gameId, shipIds);
    if (selectedShips.length !== shipIds.length) {
      return NextResponse.json({ error: 'One or more ships could not be found' }, { status: 404 });
    }

    const updates: Partial<typeof ships.$inferInsert> = {};
    if (targetRealmId) {
      if (!(await getRealmInGame(gameId, targetRealmId))) {
        return NextResponse.json({ error: 'Realm not found' }, { status: 404 });
      }
      updates.realmId = targetRealmId;
    }

    if (garrisonSettlementId !== undefined) {
      if (garrisonSettlementId !== null) {
        const settlement = await getGarrisonSettlementInGame(gameId, garrisonSettlementId);

        if (!settlement) {
          return NextResponse.json({ error: 'Garrison settlement not found' }, { status: 404 });
        }

        if (settlement.kind === 'watchtower') {
          return NextResponse.json({ error: 'Watchtowers cannot hold a garrison' }, { status: 409 });
        }

        if (settlement.realmId) {
          const garrisonRealmMismatch = targetRealmId
            ? settlement.realmId !== targetRealmId
            : selectedShips.some((ship) => ship.realmId !== settlement.realmId);
          if (garrisonRealmMismatch) {
            return NextResponse.json({ error: 'Garrison settlement must belong to the ship realm' }, { status: 409 });
          }
        }
      }

      updates.garrisonSettlementId = garrisonSettlementId;
      updates.fleetId = null;
    }
    if (fleetId !== undefined) {
      if (fleetId !== null) {
        const fleet = await getFleetInGame(gameId, fleetId);
        if (!fleet) {
          return NextResponse.json({ error: 'Fleet not found' }, { status: 404 });
        }

        if (targetRealmId && targetRealmId !== fleet.realmId) {
          return NextResponse.json({ error: 'Fleet must belong to the target realm' }, { status: 409 });
        }

        if (!targetRealmId && selectedShips.some((ship) => ship.realmId !== fleet.realmId)) {
          return NextResponse.json({ error: 'Fleet must belong to the ship realm' }, { status: 409 });
        }
      }

      updates.fleetId = fleetId;
      updates.garrisonSettlementId = null;
    }
    if (condition !== undefined) updates.condition = condition;

    if (Object.keys(updates).length > 0) {
      await db.update(ships)
        .set(updates)
        .where(inArray(ships.id, shipIds));
    }

    return NextResponse.json({ updated: shipIds.length });
  } catch (error) {
    return handleApiError(error);
  }
}
