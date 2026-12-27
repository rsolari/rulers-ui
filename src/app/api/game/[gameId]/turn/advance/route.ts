import { NextResponse } from 'next/server';
import { z } from 'zod';
import { advanceGameTurn, EconomyResolutionError } from '@/server/services/economy-service';
import { AuthError, requireGM } from '@/lib/auth';
import { createRouteHandler } from '@/lib/route-handler';
import { turnSeasonSchema } from '@/lib/turn-action-input';
import { parseOptionalTurnBody } from '../request';

const idempotencyKeySchema = z.string().max(255)
  .refine((key) => key.trim().length > 0 && !/\p{Cc}/u.test(key), 'Invalid idempotency key');
const idempotencyHeaderSchema = idempotencyKeySchema.refine((key) => !key.includes(','), 'Expected one Idempotency-Key header');
const advanceTurnSchema = z.strictObject({
  expectedYear: z.int().optional(),
  expectedSeason: turnSeasonSchema.optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export const POST = createRouteHandler<{ gameId: string }>(async (request, { params: { gameId } }) => {
  await requireGM(gameId);
  const { expectedYear, expectedSeason, idempotencyKey } = await parseOptionalTurnBody(request, advanceTurnSchema);
  const headerKey = idempotencyHeaderSchema.nullable().parse(request.headers.get('Idempotency-Key'));
  if (idempotencyKey && headerKey && idempotencyKey !== headerKey) {
    throw new EconomyResolutionError('Idempotency keys in the body and header must match.', 400, 'idempotency_key_mismatch');
  }
  const result = advanceGameTurn(gameId, { expectedYear, expectedSeason, idempotencyKey: idempotencyKey ?? headerKey });
  if (!result) throw new AuthError('Game not found', 404);
  return NextResponse.json(result);
});
