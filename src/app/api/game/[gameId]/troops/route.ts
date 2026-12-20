import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { armies, realms, settlements, territories, troops } from '@/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { AuthError, requireGM, requireOwnedRealmAccess } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { recomputeGameInitState } from '@/lib/game-init-state';
import { createTroopRecruitment } from '@/lib/rules-action-service';

const TROOP_CONDITION_VALUES = [
  'Healthy',
  'Wounded1',
  'Wounded2',
  'Routed1',
  'Routed2',
  'Defeated',
  'Crushed',
] as const;

const createTroopSchema = z.object({
  realmId: z.string().min(1).nullable().optional(),
  type: z.string().min(1),
  armyId: z.string().min(1).nullable().optional(),
  garrisonSettlementId: z.string().min(1).nullable().optional(),
  recruitmentSettlementId: z.string().min(1).nullable().optional(),
  instant: z.boolean().optional(),
  gmOverride: z.boolean().optional(),
});

const patchTroopSchema = z.object({
  troopIds: z.array(z.string().min(1)).optional(),
  troopId: z.string().min(1).optional(),
  setAsImmortals: z.boolean().optional(),
  garrisonSettlementId: z.string().min(1).nullable().optional(),
  armyId: z.string().min(1).nullable().optional(),
  realmId: z.string().min(1).optional(),
  condition: z.enum(TROOP_CONDITION_VALUES).optional(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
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

      const list = await db.select().from(troops).where(eq(troops.garrisonSettlementId, garrisonSettlementId));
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

      const list = await db.select().from(troops).where(eq(troops.realmId, realmId));
      return NextResponse.json(list);
    }

    return NextResponse.json({ error: 'realmId or garrisonSettlementId required' }, { status: 400 });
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
    const body = await parseJsonBody(request, createTroopSchema);
    const { realmId, session } = await requireOwnedRealmAccess(gameId, body.realmId);
    const isGm = session.role === 'gm' && session.gameId === gameId;

    if (!isGm && (body.gmOverride !== undefined || body.instant !== undefined)) {
      throw new AuthError('Only the GM may set gmOverride or instant', 403);
    }

    const input: {
      realmId: string;
      type: string;
      armyId?: string | null;
      garrisonSettlementId?: string | null;
      recruitmentSettlementId?: string | null;
      instant?: boolean;
      gmOverride?: boolean;
    } = {
      realmId,
      type: body.type,
    };

    if (body.armyId !== undefined) input.armyId = body.armyId;
    if (body.garrisonSettlementId !== undefined) input.garrisonSettlementId = body.garrisonSettlementId;
    if (body.recruitmentSettlementId !== undefined) input.recruitmentSettlementId = body.recruitmentSettlementId;
    if (isGm && body.instant !== undefined) input.instant = body.instant;
    if (isGm && body.gmOverride !== undefined) input.gmOverride = body.gmOverride;

    const created = await createTroopRecruitment(gameId, input);

    await recomputeGameInitState(gameId);

    return NextResponse.json({
      id: created.row.id,
      realmId: created.row.realmId,
      type: created.row.type,
      class: created.row.class,
      cost: created.cost,
    }, { status: 201 });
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
    await requireGM(gameId);
    const body = await parseJsonBody(request, patchTroopSchema);

    const troopIds = Array.from(new Set(body.troopIds ?? (body.troopId ? [body.troopId] : [])));
    if (troopIds.length === 0) {
      return NextResponse.json({ error: 'troopIds or troopId required' }, { status: 400 });
    }

    const matchingTroops = await db
      .select({
        id: troops.id,
        realmId: troops.realmId,
      })
      .from(troops)
      .innerJoin(realms, eq(troops.realmId, realms.id))
      .where(and(
        inArray(troops.id, troopIds),
        eq(realms.gameId, gameId),
      ));

    if (matchingTroops.length !== troopIds.length) {
      return NextResponse.json({ error: 'Troop not found' }, { status: 404 });
    }

    if (body.setAsImmortals !== undefined) {
      if (troopIds.length !== 1) {
        return NextResponse.json({ error: 'setAsImmortals requires exactly one troopId' }, { status: 400 });
      }

      const troop = matchingTroops[0];

      await db.update(realms)
        .set({ immortalsTroopId: body.setAsImmortals ? troop.id : null })
        .where(eq(realms.id, troop.realmId));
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
      updates.armyId = null;
    }
    if (body.armyId !== undefined) {
      if (body.armyId) {
        const army = await db
          .select({ id: armies.id })
          .from(armies)
          .innerJoin(realms, eq(armies.realmId, realms.id))
          .where(and(
            eq(armies.id, body.armyId),
            eq(realms.gameId, gameId),
          ))
          .get();

        if (!army) {
          return NextResponse.json({ error: 'Army not found' }, { status: 404 });
        }
      }

      updates.armyId = body.armyId;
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
      await db.update(troops)
        .set(updates)
        .where(inArray(troops.id, troopIds));
    }

    return NextResponse.json({
      updated: troopIds.length,
      immortalsTroopId: body.setAsImmortals
        ? troopIds[0]
        : body.setAsImmortals === false
          ? null
          : undefined,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
