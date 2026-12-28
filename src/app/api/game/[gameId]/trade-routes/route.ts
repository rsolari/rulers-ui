import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireGM, requireGameParticipant } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { createTradeRoute } from '@/server/services/rules-trade';
import { getTradeRouteOverview } from '@/server/services/economy-service';
import { entityIdSchema } from '@/lib/world-input-schemas';

const createTradeRouteSchema = z.strictObject({
  realm1Id: entityIdSchema,
  realm2Id: entityIdSchema,
  settlement1Id: entityIdSchema,
  settlement2Id: entityIdSchema,
  pathMode: z.enum(['land', 'river', 'sea', 'mixed']).nullish(),
});

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const { isGm, realmId: sessionRealmId } = await requireGameParticipant(gameId);
    const list = getTradeRouteOverview(gameId) ?? [];

    if (!isGm) {
      if (!sessionRealmId) {
        return NextResponse.json([]);
      }
      return NextResponse.json(
        list.filter((route) => route.realm1Id === sessionRealmId || route.realm2Id === sessionRealmId),
      );
    }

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
    const body = await parseJsonBody(request, createTradeRouteSchema);
    const created = await createTradeRoute(gameId, body);

    return NextResponse.json({
      id: created.row.id,
      realm1Id: created.row.realm1Id,
      realm2Id: created.row.realm2Id,
      settlement1Id: created.row.settlement1Id,
      settlement2Id: created.row.settlement2Id,
      pathMode: created.row.pathMode,
      isActive: created.row.isActive,
      productsExported1to2: created.exports.productsExported1to2,
      productsExported2to1: created.exports.productsExported2to1,
      protectedProducts: [],
    }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
