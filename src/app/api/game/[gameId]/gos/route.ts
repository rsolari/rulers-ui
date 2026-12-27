import { NextResponse } from 'next/server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { z } from 'zod';
import { db, type DatabaseExecutor } from '@/db';
import { buildings, gosRealmAffiliations, gosRealmMemberships, guildsOrdersSocieties, nobles, realms, settlements, territories } from '@/db/schema';
import { AuthError, requireGameParticipant, requireGM, requireOwnedRealmAccess, requireRealmOwner } from '@/lib/auth';
import { ValidationError } from '@/lib/api-errors';
import { resourceTypeSchema } from '@/lib/world-input-schemas';
import { recomputeGameInitState } from '@/lib/game-init-state';
import { parseJson } from '@/lib/json';
import { assertNobleCanHoldExclusiveOffice } from '@/lib/game-logic/nobles';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const gosTypeSchema = z.enum(['Guild', 'Order', 'Society']);
const realmIdsSchema = z.array(z.string().trim()).transform((ids) => [...new Set(ids.filter(Boolean))]);

const monopolyProductSchema = z.union([resourceTypeSchema, z.literal('Food')]).nullable();

const createGosSchema = z.strictObject({
  realmId: z.string().trim().optional(),
  realmIds: realmIdsSchema.optional(),
  name: z.string().trim().min(1, 'name is required'),
  type: gosTypeSchema,
  focus: z.string().nullable().optional(),
  leaderId: z.string().nullable().optional(),
  treasury: z.number().int().optional(),
  creationSource: z.string().nullable().optional(),
  monopolyProduct: monopolyProductSchema.optional(),
  alcoveNames: z.array(z.string()).nullable().optional(),
  centreNames: z.array(z.string()).nullable().optional(),
  firstBuildingId: z.string().min(1).nullable().optional(),
});

const patchGosSchema = z.strictObject({
  gosId: z.string().trim().min(1, 'gosId required'),
  name: z.string().trim().min(1).optional(),
  type: gosTypeSchema.optional(),
  focus: z.string().nullable().optional(),
  treasury: z.number().int().optional(),
  monopolyProduct: monopolyProductSchema.optional(),
  alcoveNames: z.array(z.string()).nullable().optional(),
  centreNames: z.array(z.string()).nullable().optional(),
  firstBuildingId: z.string().min(1).nullable().optional(),
  realmIds: realmIdsSchema.optional(),
});

function requireBuildingInGame(database: DatabaseExecutor, gameId: string, buildingId: string) {
  const building = database.select({ id: buildings.id }).from(buildings)
    .leftJoin(settlements, eq(buildings.settlementId, settlements.id))
    .innerJoin(territories, eq(territories.id, sql`coalesce(${settlements.territoryId}, ${buildings.territoryId})`))
    .where(and(eq(buildings.id, buildingId), eq(territories.gameId, gameId))).get();
  if (!building) throw new ValidationError('First building must belong to this game');
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const url = new URL(request.url);
    const requestedRealmId = url.searchParams.get('realmId');
    const allForGame = url.searchParams.get('all') === 'true';

    if (!requestedRealmId && !allForGame) {
      return NextResponse.json({ error: 'realmId required (or pass all=true for GM global view)' }, { status: 400 });
    }

    let isGm = false;
    let effectiveRealmId: string | null = null;

    if (allForGame) {
      await requireGM(gameId);
      isGm = true;
    } else {
      const access = await requireOwnedRealmAccess(gameId, requestedRealmId);
      effectiveRealmId = access.realmId;
      isGm = access.session.role === 'gm' && access.session.gameId === gameId;
    }

    const gosFields = {
      id: guildsOrdersSocieties.id,
      realmId: guildsOrdersSocieties.ownerRealmId,
      name: guildsOrdersSocieties.name,
      type: guildsOrdersSocieties.type,
      focus: guildsOrdersSocieties.focus,
      leaderId: guildsOrdersSocieties.leaderId,
      treasury: guildsOrdersSocieties.treasury,
      creationSource: guildsOrdersSocieties.creationSource,
      monopolyProduct: guildsOrdersSocieties.monopolyProduct,
      alcoveNames: guildsOrdersSocieties.alcoveNames,
      centreNames: guildsOrdersSocieties.centreNames,
      firstBuildingId: guildsOrdersSocieties.firstBuildingId,
    };

    const list = allForGame
      ? await db.select(gosFields)
        .from(guildsOrdersSocieties)
        .innerJoin(realms, eq(guildsOrdersSocieties.ownerRealmId, realms.id))
        .where(eq(realms.gameId, gameId))
      : await db.select(gosFields)
        .from(guildsOrdersSocieties)
        .innerJoin(gosRealmMemberships, eq(gosRealmMemberships.gosId, guildsOrdersSocieties.id))
        .where(eq(gosRealmMemberships.realmId, effectiveRealmId!));
    const gosIds = list.map((gos) => gos.id);
    const membershipRows = gosIds.length > 0
      ? await db.select({
        gosId: gosRealmMemberships.gosId,
        realmId: gosRealmMemberships.realmId,
        realmName: realms.name,
        isOwner: gosRealmMemberships.isOwner,
      })
        .from(gosRealmMemberships)
        .innerJoin(realms, eq(gosRealmMemberships.realmId, realms.id))
        .where(inArray(gosRealmMemberships.gosId, gosIds))
      : [];
    const leaderIds = [...new Set(
      list
        .map((gos) => gos.leaderId)
        .filter((leaderId): leaderId is string => Boolean(leaderId)),
    )];
    const leaders = leaderIds.length > 0
      ? await db.select({
        id: nobles.id,
        name: nobles.name,
        gmStatusText: nobles.gmStatusText,
      })
        .from(nobles)
        .where(inArray(nobles.id, leaderIds))
      : [];
    const leaderById = new Map(leaders.map((leader) => [
      leader.id,
      {
        id: leader.id,
        name: leader.name,
        gmStatusText: isGm ? leader.gmStatusText : null,
      },
    ]));
    const membershipsByGosId = new Map<string, Array<{ id: string; name: string; isPrimary: boolean }>>();

    for (const membership of membershipRows) {
      const memberships = membershipsByGosId.get(membership.gosId) ?? [];
      memberships.push({
        id: membership.realmId,
        name: membership.realmName,
        isPrimary: membership.isOwner,
      });
      membershipsByGosId.set(membership.gosId, memberships);
    }

    return NextResponse.json(list.map((gos) => {
      const memberships = (membershipsByGosId.get(gos.id) ?? []).sort((left, right) => {
        if (left.isPrimary !== right.isPrimary) {
          return left.isPrimary ? -1 : 1;
        }
        return left.name.localeCompare(right.name);
      });
      return {
        ...gos,
        alcoveNames: parseJson<string[]>(gos.alcoveNames, []),
        centreNames: parseJson<string[]>(gos.centreNames, []),
        leader: gos.leaderId ? leaderById.get(gos.leaderId) ?? null : null,
        realmIds: memberships.map((membership) => membership.id),
        realms: memberships,
        isShared: memberships.length > 1,
      };
    }));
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
    const { isGm } = await requireGameParticipant(gameId);
    const body = await parseJsonBody(request, createGosSchema);
    if (!isGm && (body.treasury !== undefined || body.monopolyProduct !== undefined
      || body.firstBuildingId !== undefined || body.creationSource !== undefined)) {
      throw new AuthError('Only the GM may set organization finances, origin, or first building', 403);
    }
    const requestedOwnerRealmId = body.realmId;
    const realmIds = body.realmIds ?? (requestedOwnerRealmId ? [requestedOwnerRealmId] : []);

    if (realmIds.length === 0) {
      return NextResponse.json({ error: 'At least one realm is required' }, { status: 400 });
    }

    await Promise.all(realmIds.map((realmId) => requireRealmOwner(gameId, realmId)));
    const ownerRealmId = requestedOwnerRealmId && realmIds.includes(requestedOwnerRealmId)
      ? requestedOwnerRealmId
      : realmIds[0];
    const affiliationRealmIds = realmIds.filter((realmId) => realmId !== ownerRealmId);
    const leaderId = typeof body.leaderId === 'string' && body.leaderId.trim()
      ? body.leaderId.trim()
      : null;

    if (body.monopolyProduct && body.type !== 'Guild') {
      return NextResponse.json(
        { error: 'Only Guilds can be assigned a monopoly product' },
        { status: 400 },
      );
    }

    if (leaderId) {
      const leader = await db.select().from(nobles)
        .where(eq(nobles.id, leaderId))
        .get();

      if (!leader || leader.realmId !== ownerRealmId) {
        return NextResponse.json({ error: 'Leader not found for this realm' }, { status: 404 });
      }

      assertNobleCanHoldExclusiveOffice(db, leader, ownerRealmId, 'leadership');
    }

    const id = uuid();
    const treasury = body.treasury ?? 0;

    db.transaction((tx) => {
      if (body.firstBuildingId) requireBuildingInGame(tx, gameId, body.firstBuildingId);
      tx.insert(guildsOrdersSocieties).values({
        id,
        ownerRealmId,
        name: body.name,
        type: body.type,
        focus: body.focus || null,
        leaderId,
        treasury,
        creationSource: body.creationSource || null,
        monopolyProduct: body.monopolyProduct ?? null,
        alcoveNames: Array.isArray(body.alcoveNames) ? JSON.stringify(body.alcoveNames) : null,
        centreNames: Array.isArray(body.centreNames) ? JSON.stringify(body.centreNames) : null,
        firstBuildingId: body.firstBuildingId || null,
      }).run();

      if (affiliationRealmIds.length > 0) {
        tx.insert(gosRealmAffiliations).values(
          affiliationRealmIds.map((realmId) => ({ gosId: id, realmId })),
        ).run();
      }
    });

    await recomputeGameInitState(gameId);

    return NextResponse.json({
      id,
      ...body,
      realmId: ownerRealmId,
      realmIds,
      treasury,
      alcoveNames: Array.isArray(body.alcoveNames) ? body.alcoveNames : [],
      centreNames: Array.isArray(body.centreNames) ? body.centreNames : [],
    });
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
    const body = await parseJsonBody(request, patchGosSchema);

    const gos = await db.select({
      id: guildsOrdersSocieties.id,
      ownerRealmId: guildsOrdersSocieties.ownerRealmId,
      type: guildsOrdersSocieties.type,
      monopolyProduct: guildsOrdersSocieties.monopolyProduct,
    })
      .from(guildsOrdersSocieties)
      .innerJoin(realms, eq(guildsOrdersSocieties.ownerRealmId, realms.id))
      .where(and(eq(guildsOrdersSocieties.id, body.gosId), eq(realms.gameId, gameId)))
      .get();

    if (!gos) {
      return NextResponse.json({ error: 'GOS not found' }, { status: 404 });
    }

    if (body.monopolyProduct && (body.type ?? gos.type) !== 'Guild') {
      return NextResponse.json(
        { error: 'Only Guilds can be assigned a monopoly product' },
        { status: 400 },
      );
    }

    const affiliationRealmIds = body.realmIds?.filter((realmId) => realmId !== gos.ownerRealmId);
    if (affiliationRealmIds?.length) {
      const gameRealms = await db.select({ id: realms.id })
        .from(realms)
        .where(and(eq(realms.gameId, gameId), inArray(realms.id, affiliationRealmIds)));

      if (gameRealms.length !== affiliationRealmIds.length) {
        return NextResponse.json({ error: 'One or more realms do not belong to this game' }, { status: 400 });
      }
    }

    const updates: Partial<typeof guildsOrdersSocieties.$inferInsert> = {};
    if (body.name !== undefined) updates.name = body.name;
    if (body.type !== undefined) updates.type = body.type;
    if (body.focus !== undefined) updates.focus = body.focus || null;
    if (body.treasury !== undefined) updates.treasury = body.treasury;
    if (body.monopolyProduct !== undefined) updates.monopolyProduct = body.monopolyProduct || null;
    // If a Guild is being changed to another type, drop any existing monopoly.
    if (body.type !== undefined && body.type !== 'Guild' && gos.monopolyProduct) {
      updates.monopolyProduct = null;
    }
    if (body.alcoveNames !== undefined) updates.alcoveNames = Array.isArray(body.alcoveNames) ? JSON.stringify(body.alcoveNames) : null;
    if (body.centreNames !== undefined) updates.centreNames = Array.isArray(body.centreNames) ? JSON.stringify(body.centreNames) : null;
    if (body.firstBuildingId !== undefined) updates.firstBuildingId = body.firstBuildingId || null;

    db.transaction((tx) => {
      if (body.firstBuildingId) requireBuildingInGame(tx, gameId, body.firstBuildingId);
      if (Object.keys(updates).length > 0) {
        tx.update(guildsOrdersSocieties)
          .set(updates)
          .where(eq(guildsOrdersSocieties.id, body.gosId))
          .run();
      }

      if (affiliationRealmIds) {
        tx.delete(gosRealmAffiliations).where(eq(gosRealmAffiliations.gosId, gos.id)).run();
        if (affiliationRealmIds.length > 0) {
          tx.insert(gosRealmAffiliations).values(
            affiliationRealmIds.map((realmId) => ({ gosId: gos.id, realmId })),
          ).run();
        }
      }
    });

    if (affiliationRealmIds) await recomputeGameInitState(gameId);

    return NextResponse.json({ updated: true });
  } catch (error) {
    return handleApiError(error);
  }
}
