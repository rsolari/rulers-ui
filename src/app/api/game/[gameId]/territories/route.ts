import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db, writeTransaction } from '@/db';
import { territories, settlements, troops, siegeUnits } from '@/db/schema';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { requireGM, requireGameParticipant } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const createTerritorySchema = z.object({
  name: z.string().trim().min(1, 'name is required'),
  realmId: z.string().min(1).nullable().optional(),
  description: z.string().nullable().optional(),
});

const patchTerritorySchema = z.object({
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

    const id = uuid();
    await db.insert(territories).values({
      id,
      gameId,
      name: body.name,
      realmId: body.realmId ?? null,
      description: body.description ?? null,
    });

    return NextResponse.json({ id, ...body });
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

    const updates: Record<string, unknown> = {};
    if (body.realmId !== undefined) updates.realmId = body.realmId;
    if (body.name !== undefined) updates.name = body.name;
    if (body.description !== undefined) updates.description = body.description;
    if (body.foodCapBase !== undefined) updates.foodCapBase = body.foodCapBase;
    if (body.foodCapBonus !== undefined) updates.foodCapBonus = body.foodCapBonus;
    if (body.hasRiverAccess !== undefined) updates.hasRiverAccess = body.hasRiverAccess;
    if (body.hasSeaAccess !== undefined) updates.hasSeaAccess = body.hasSeaAccess;

    const updated = writeTransaction((tx) => {
      const territory = tx.select({ id: territories.id })
        .from(territories)
        .where(and(
          eq(territories.id, body.territoryId),
          eq(territories.gameId, gameId),
        ))
        .get();

      if (!territory) {
        return false;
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
      }

      return true;
    });

    if (!updated) {
      return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
    }

    return NextResponse.json({ updated: true });
  } catch (error) {
    return handleApiError(error);
  }
}
