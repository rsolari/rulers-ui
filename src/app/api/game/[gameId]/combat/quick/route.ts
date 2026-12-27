import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { NextResponse } from 'next/server';
import { requireGM } from '@/lib/auth';
import { resolveArmyQuickCombat } from '@/server/services/quick-combat-service';

import { idSchema } from '../../governance/schemas';

const quickCombatSchema = z.object({
  attackerArmyId: idSchema,
  defenderArmyId: idSchema.optional(),
  defenderSettlementId: idSchema.optional(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, quickCombatSchema);
    const result = resolveArmyQuickCombat(gameId, body);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
