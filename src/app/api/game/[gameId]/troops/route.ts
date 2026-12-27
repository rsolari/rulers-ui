import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { armies, realms, settlements, territories, troops } from '@/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { AuthError, requireGM, requireOwnedRealmAccess } from '@/lib/auth';
import { runDirectRealmAction } from '@/lib/direct-realm-action';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { createTroopRecruitment } from '@/server/services/rules-military';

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

async function getArmyInGame(gameId: string, armyId: string) {
  return db.select({
    id: armies.id,
    realmId: armies.realmId,
  })
    .from(armies)
    .innerJoin(realms, eq(armies.realmId, realms.id))
    .where(and(
      eq(armies.id, armyId),
      eq(realms.gameId, gameId),
    ))
    .get();
}

async function getTroopsInGame(gameId: string, troopIds: string[]) {
  return db.select({
    id: troops.id,
    realmId: troops.realmId,
  })
    .from(troops)
    .innerJoin(realms, eq(troops.realmId, realms.id))
    .where(and(
      inArray(troops.id, troopIds),
      eq(realms.gameId, gameId),
    ))
    .all();
}

const TROOP_CONDITION_VALUES = [
  'Healthy',
  'Wounded1',
  'Wounded2',
  'Routed1',
  'Routed2',
  'Defeated',
  'Crushed',
] as const;

const nonEmptyString = z.string().trim().min(1);

const createTroopSchema = z.object({
  realmId: nonEmptyString.nullable().optional(),
  type: nonEmptyString,
  armyId: nonEmptyString.nullable().optional(),
  garrisonSettlementId: nonEmptyString.nullable().optional(),
  recruitmentSettlementId: nonEmptyString.nullable().optional(),
  instant: z.boolean().optional(),
  gmOverride: z.boolean().optional(),
  chargeGosId: z.string().trim().nullable().optional(),
});

const patchTroopSchema = z.object({
  troopIds: z.array(nonEmptyString).optional(),
  troopId: nonEmptyString.optional(),
  setAsImmortals: z.boolean().optional(),
  garrisonSettlementId: nonEmptyString.nullable().optional(),
  armyId: nonEmptyString.nullable().optional(),
  realmId: nonEmptyString.optional(),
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
      const settlement = await getGarrisonSettlementInGame(gameId, garrisonSettlementId);
      if (!settlement) {
        return NextResponse.json({ error: 'Garrison settlement not found' }, { status: 404 });
      }

      const list = await db.select().from(troops).where(eq(troops.garrisonSettlementId, garrisonSettlementId));
      return NextResponse.json(list);
    }

    if (realmId) {
      const realm = await getRealmInGame(gameId, realmId);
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
    const { realmId: requestedRealmId, chargeGosId, ...input } = await parseJsonBody(request, createTroopSchema);
    const { realmId, session } = await requireOwnedRealmAccess(gameId, requestedRealmId);
    const created = runDirectRealmAction(gameId, session, 'recruit', (tx, isGm) => {
      if (!isGm && (input.gmOverride !== undefined || input.instant !== undefined)) {
        throw new AuthError('Only the GM may set gmOverride or instant', 403);
      }
      const troop = createTroopRecruitment(gameId, { ...input, realmId }, {
        database: tx,
        chargeGosId: isGm && chargeGosId ? chargeGosId : null,
      });
      recomputeGameInitState(gameId, tx);
      return troop;
    });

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
    const { troopIds: batch, troopId, setAsImmortals, garrisonSettlementId, armyId, realmId: targetRealmId, condition } =
      await parseJsonBody(request, patchTroopSchema);
    const troopIds = [...new Set([...(batch ?? []), ...(troopId ? [troopId] : [])])];
    if (troopIds.length === 0) {
      return NextResponse.json({ error: 'troopIds or troopId required' }, { status: 400 });
    }

    if (setAsImmortals !== undefined && troopIds.length !== 1) {
      return NextResponse.json({ error: 'setAsImmortals requires exactly one troopId' }, { status: 400 });
    }

    const selectedTroops = await getTroopsInGame(gameId, troopIds);
    if (selectedTroops.length !== troopIds.length) {
      return NextResponse.json({ error: 'One or more troops could not be found' }, { status: 404 });
    }

    const updates: Partial<typeof troops.$inferInsert> = {};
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
            : selectedTroops.some((troop) => troop.realmId !== settlement.realmId);
          if (garrisonRealmMismatch) {
            return NextResponse.json({ error: 'Garrison settlement must belong to the troop realm' }, { status: 409 });
          }
        }
      }

      updates.garrisonSettlementId = garrisonSettlementId;
      updates.armyId = null;
    }
    if (armyId !== undefined) {
      if (armyId !== null) {
        const army = await getArmyInGame(gameId, armyId);
        if (!army) {
          return NextResponse.json({ error: 'Army not found' }, { status: 404 });
        }

        if (targetRealmId && targetRealmId !== army.realmId) {
          return NextResponse.json({ error: 'Army must belong to the target realm' }, { status: 409 });
        }

        if (!targetRealmId && selectedTroops.some((troop) => troop.realmId !== army.realmId)) {
          return NextResponse.json({ error: 'Army must belong to the troop realm' }, { status: 409 });
        }
      }

      updates.armyId = armyId;
      updates.garrisonSettlementId = null;
    }
    if (condition !== undefined) updates.condition = condition;

    if (Object.keys(updates).length > 0) {
      await db.update(troops)
        .set(updates)
        .where(inArray(troops.id, troopIds));
    }

    const immortalsTroopId = setAsImmortals === undefined ? undefined : setAsImmortals ? troopIds[0] : null;
    if (immortalsTroopId !== undefined) {
      await db.update(realms)
        .set({ immortalsTroopId })
        .where(and(
          eq(realms.id, selectedTroops[0].realmId),
          eq(realms.gameId, gameId),
        ));
    }

    return NextResponse.json({ updated: troopIds.length, immortalsTroopId });
  } catch (error) {
    return handleApiError(error);
  }
}
