import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db, writeTransaction } from '@/db';
import { realms, territories, settlements, troops, siegeUnits } from '@/db/schema';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { requireGM, requireGameParticipant } from '@/lib/auth';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const createTerritorySchema = z.strictObject({
  name: z.string().trim().min(1, 'name is required'),
  realmId: z.string().min(1).nullable().optional(),
  description: z.string().nullable().optional(),
});

const patchTerritorySchema = z.strictObject({
  territoryId: z.string().min(1, 'territoryId required'),
  realmId: z.string().min(1).nullable().optional(),
  name: z.string().trim().min(1, 'name must not be empty').optional(),
  description: z.string().nullable().optional(),
  foodCapBase: z.number().int().optional(),
  foodCapBonus: z.number().int().optional(),
  hasRiverAccess: z.boolean().optional(),
  hasSeaAccess: z.boolean().optional(),
});

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGameParticipant(gameId);
    const list = await db.select().from(territories).where(eq(territories.gameId, gameId));
    return NextResponse.json(list);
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
    await requireGM(gameId);
    const body = await parseJsonBody(request, createTerritorySchema);

    const created = writeTransaction((tx) => {
      if (body.realmId && !tx.select({ id: realms.id }).from(realms)
        .where(and(eq(realms.id, body.realmId), eq(realms.gameId, gameId))).get()) {
        return null;
      }

      const id = uuid();
      tx.insert(territories).values({
        id,
        gameId,
        name: body.name,
        realmId: body.realmId ?? null,
        description: body.description ?? null,
      }).run();
      return { id, name: body.name, realmId: body.realmId, description: body.description };
    });

    if (!created) return NextResponse.json({ error: 'Realm not found' }, { status: 404 });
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
    await requireGM(gameId);
    const body = await parseJsonBody(request, patchTerritorySchema);

    const updates: Partial<typeof territories.$inferInsert> = {};
    if (body.realmId !== undefined) updates.realmId = body.realmId;
    if (body.name !== undefined) updates.name = body.name;
    if (body.description !== undefined) updates.description = body.description;
    if (body.foodCapBase !== undefined) updates.foodCapBase = body.foodCapBase;
    if (body.foodCapBonus !== undefined) updates.foodCapBonus = body.foodCapBonus;
    if (body.hasRiverAccess !== undefined) updates.hasRiverAccess = body.hasRiverAccess;
    if (body.hasSeaAccess !== undefined) updates.hasSeaAccess = body.hasSeaAccess;

    const errorMessage = writeTransaction((tx) => {
      const territory = tx.select({ id: territories.id })
        .from(territories)
        .where(and(
          eq(territories.id, body.territoryId),
          eq(territories.gameId, gameId),
        ))
        .get();

      if (!territory) return 'Territory not found';
      if (body.realmId && !tx.select({ id: realms.id }).from(realms)
        .where(and(eq(realms.id, body.realmId), eq(realms.gameId, gameId))).get()) {
        return 'Realm not found';
      }

      if (Object.keys(updates).length > 0) {
        tx.update(territories)
          .set(updates)
          .where(and(
            eq(territories.id, body.territoryId),
            eq(territories.gameId, gameId),
          ))
          .run();
      }

      if (body.realmId !== undefined) {
        const changedSettlements = tx.update(settlements)
          .set({ realmId: body.realmId, isCapital: false, governingNobleId: null })
          .where(and(
            eq(settlements.territoryId, body.territoryId),
            sql`${settlements.realmId} IS NOT ${body.realmId}`,
          ))
          .returning({ id: settlements.id })
          .all();

        const settIds = changedSettlements.map((settlement) => settlement.id);
        if (body.realmId !== null && settIds.length > 0) {
          tx.update(troops)
            .set({ realmId: body.realmId })
            .where(inArray(troops.garrisonSettlementId, settIds))
            .run();
          tx.update(siegeUnits)
            .set({ realmId: body.realmId })
            .where(inArray(siegeUnits.garrisonSettlementId, settIds))
            .run();
        }
        if (settIds.length > 0) recomputeGameInitState(gameId, tx);
      }

      return null;
    });

    if (errorMessage) {
      return NextResponse.json({ error: errorMessage }, { status: 404 });
    }

    return NextResponse.json({ updated: true });
  } catch (error) {
    return handleApiError(error);
  }
}
