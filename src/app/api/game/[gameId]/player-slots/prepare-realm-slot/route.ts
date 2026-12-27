import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { entityIdSchema, resourceRaritySchema, resourceTypeSchema, settlementSizeSchema } from '@/lib/world-input-schemas';
import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { writeTransaction } from '@/db';
import { buildings, playerSlots, resourceSites, settlements, territories } from '@/db/schema';
import { generateGameCode, requireGM, requireInitStateIn } from '@/lib/auth';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { isSettlementHexAvailable } from '@/server/services/maps';
import { getStartingSettlementFortifications } from '@/domain/starting-fortifications';

const prepareRealmSlotSchema = z.strictObject({
  territoryId: entityIdSchema,
  displayName: z.string().optional(),
  settlements: z.array(z.strictObject({
    name: z.string().trim().min(1, 'Settlement name is required'),
    hexId: entityIdSchema,
    size: settlementSizeSchema.default('Village'),
    resource: z.strictObject({
      resourceType: resourceTypeSchema,
      rarity: resourceRaritySchema.default('Common'),
    }).optional(),
  })).default([]),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, prepareRealmSlotSchema);

    return writeTransaction((tx) => {
      requireInitStateIn(tx, gameId, 'player_invites_open', 'parallel_final_setup');
      const territory = tx.select({ name: territories.name, realmId: territories.realmId }).from(territories)
        .where(and(eq(territories.id, body.territoryId), eq(territories.gameId, gameId)))
        .get();
      if (!territory) {
        return NextResponse.json({ error: 'Territory not found' }, { status: 404 });
      }
      if (territory.realmId) {
        return NextResponse.json({ error: 'Territory already belongs to a realm' }, { status: 409 });
      }

      const existingSlot = tx.select({ id: playerSlots.id }).from(playerSlots)
        .where(and(eq(playerSlots.gameId, gameId), eq(playerSlots.territoryId, body.territoryId)))
        .get();
      if (existingSlot) {
        return NextResponse.json({ error: 'This territory already has a player slot' }, { status: 409 });
      }

      const settlementInputs = body.settlements;
      const usedHexIds = new Set<string>();
      for (const settlement of settlementInputs) {
        if (usedHexIds.has(settlement.hexId)) {
          return NextResponse.json({ error: 'Settlements cannot share the same hex' }, { status: 400 });
        }
        if (!isSettlementHexAvailable(tx, body.territoryId, settlement.hexId)) {
          return NextResponse.json(
            { error: `Hex ${settlement.hexId} is not available for settlement ${settlement.name}` },
            { status: 400 },
          );
        }
        usedHexIds.add(settlement.hexId);
      }

      let claimCode = generateGameCode();
      while (tx.select({ id: playerSlots.id }).from(playerSlots).where(eq(playerSlots.claimCode, claimCode)).get()) {
        claimCode = generateGameCode();
      }
      const slotId = uuid();
      // Create player slot
      tx.insert(playerSlots).values({
        id: slotId,
        gameId,
        claimCode,
        territoryId: body.territoryId,
        realmId: null,
        displayName: body.displayName?.trim() || null,
        setupState: 'unclaimed',
        claimedAt: null,
      }).run();

      // Create settlements and their resources
      for (const input of settlementInputs) {
        const settlementId = uuid();
        const { size } = input;

        tx.insert(settlements).values({
          id: settlementId,
          territoryId: body.territoryId,
          hexId: input.hexId,
          realmId: null,
          name: input.name,
          size,
        }).run();

        for (const fortification of getStartingSettlementFortifications(size)) {
          tx.insert(buildings).values({
            id: uuid(),
            settlementId,
            territoryId: body.territoryId,
            hexId: input.hexId,
            locationType: 'settlement',
            type: fortification.type,
            category: fortification.category,
            size: fortification.size,
            material: fortification.material,
            takesBuildingSlot: fortification.takesBuildingSlot,
          }).run();
        }

        if (input.resource) {
          tx.insert(resourceSites).values({
            id: uuid(),
            territoryId: body.territoryId,
            settlementId,
            resourceType: input.resource.resourceType,
            rarity: input.resource.rarity,
          }).run();
        }
      }
      recomputeGameInitState(gameId, tx);

      return NextResponse.json({
        slotId,
        claimCode,
        territoryId: body.territoryId,
        territoryName: territory.name,
        settlementCount: settlementInputs.length,
      }, { status: 201 });
    });
  } catch (error) {
    return handleApiError(error);
  }
}
