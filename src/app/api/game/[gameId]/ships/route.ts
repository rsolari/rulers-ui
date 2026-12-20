import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { fleets, realms, settlements, ships, territories } from '@/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { AuthError, requireGM, requireOwnedRealmAccess } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { recomputeGameInitState } from '@/lib/game-init-state';
import { createShipConstruction } from '@/lib/rules-action-service';

const SHIP_CONDITION_VALUES = ['Ready', 'Damaged', 'Routed', 'Sunk'] as const;

const createShipSchema = z.object({
  realmId: z.string().min(1).nullable().optional(),
  type: z.string().min(1),
  settlementId: z.string().min(1).nullable().optional(),
  fleetId: z.string().min(1).nullable().optional(),
  technicalKnowledgeKey: z.string().min(1).nullable().optional(),
  instant: z.boolean().optional(),
  gmOverride: z.boolean().optional(),
});

const patchShipSchema = z.object({
  shipIds: z.array(z.string().min(1)).optional(),
  shipId: z.string().min(1).optional(),
  garrisonSettlementId: z.string().min(1).nullable().optional(),
  fleetId: z.string().min(1).nullable().optional(),
  realmId: z.string().min(1).optional(),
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
      const settlement = await db
        .select({ id: settlements.id })
        .from(settlements)
        .innerJoin(territories, eq(settlements.territoryId, territories.id))
        .where(and(
          eq(settlements.id, garrisonSettlementId),
          eq(territories.gameId, gameId),
        ))
        .get();

      if (!settlement) {
        return NextResponse.json({ error: 'Settlement not found' }, { status: 404 });
      }

      const list = await db.select().from(ships).where(eq(ships.garrisonSettlementId, garrisonSettlementId));
      return NextResponse.json(list);
    }

    if (realmId) {
      const realm = await db
        .select({ id: realms.id })
        .from(realms)
        .where(and(
          eq(realms.id, realmId),
          eq(realms.gameId, gameId),
        ))
        .get();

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
    const body = await parseJsonBody(request, createShipSchema);
    const { realmId, session } = await requireOwnedRealmAccess(gameId, body.realmId);
    const isGm = session.role === 'gm' && session.gameId === gameId;

    if (!isGm && (body.gmOverride !== undefined || body.instant !== undefined)) {
      throw new AuthError('Only the GM may set gmOverride or instant', 403);
    }

    const input: {
      realmId: string;
      type: string;
      settlementId?: string | null;
      fleetId?: string | null;
      technicalKnowledgeKey?: string | null;
      instant?: boolean;
    } = {
      realmId,
      type: body.type,
    };

    if (body.settlementId !== undefined) input.settlementId = body.settlementId;
    if (body.fleetId !== undefined) input.fleetId = body.fleetId;
    if (body.technicalKnowledgeKey !== undefined) input.technicalKnowledgeKey = body.technicalKnowledgeKey;
    if (isGm && body.instant !== undefined) input.instant = body.instant;

    const created = await createShipConstruction(gameId, input);

    await recomputeGameInitState(gameId);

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
    const body = await parseJsonBody(request, patchShipSchema);

    const shipIds = Array.from(new Set(body.shipIds ?? (body.shipId ? [body.shipId] : [])));
    if (shipIds.length === 0) {
      return NextResponse.json({ error: 'shipIds or shipId required' }, { status: 400 });
    }

    const matchingShips = await db
      .select({
        id: ships.id,
      })
      .from(ships)
      .innerJoin(realms, eq(ships.realmId, realms.id))
      .where(and(
        inArray(ships.id, shipIds),
        eq(realms.gameId, gameId),
      ));

    if (matchingShips.length !== shipIds.length) {
      return NextResponse.json({ error: 'Ship not found' }, { status: 404 });
    }

    const updates: Record<string, unknown> = {};
    if (body.garrisonSettlementId !== undefined) {
      if (body.garrisonSettlementId) {
        const settlement = await db
          .select({ id: settlements.id, kind: settlements.kind })
          .from(settlements)
          .innerJoin(territories, eq(settlements.territoryId, territories.id))
          .where(and(
            eq(settlements.id, body.garrisonSettlementId),
            eq(territories.gameId, gameId),
          ))
          .get();

        if (!settlement) {
          return NextResponse.json({ error: 'Garrison settlement not found' }, { status: 404 });
        }

        if (settlement.kind === 'watchtower') {
          return NextResponse.json({ error: 'Watchtowers cannot hold a garrison' }, { status: 409 });
        }
      }

      updates.garrisonSettlementId = body.garrisonSettlementId;
      updates.fleetId = null;
    }
    if (body.fleetId !== undefined) {
      if (body.fleetId) {
        const fleet = await db
          .select({ id: fleets.id })
          .from(fleets)
          .innerJoin(realms, eq(fleets.realmId, realms.id))
          .where(and(
            eq(fleets.id, body.fleetId),
            eq(realms.gameId, gameId),
          ))
          .get();

        if (!fleet) {
          return NextResponse.json({ error: 'Fleet not found' }, { status: 404 });
        }
      }

      updates.fleetId = body.fleetId;
      updates.garrisonSettlementId = null;
    }
    if (body.realmId !== undefined) {
      const targetRealm = await db
        .select({ id: realms.id })
        .from(realms)
        .where(and(
          eq(realms.id, body.realmId),
          eq(realms.gameId, gameId),
        ))
        .get();

      if (!targetRealm) {
        return NextResponse.json({ error: 'Realm not found' }, { status: 404 });
      }

      updates.realmId = body.realmId;
    }
    if (body.condition !== undefined) updates.condition = body.condition;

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
