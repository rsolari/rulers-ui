import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuthenticatedSession } from '@/lib/auth';
import { rollDice, countSuccesses, countFailures } from '@/lib/dice';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const diceRequestSchema = z.object({
  sides: z.number().int().min(2).max(100).default(6),
  count: z.number().int().min(1).max(100).default(1),
});

export async function POST(request: Request) {
  try {
    await requireAuthenticatedSession();
    const { sides, count } = await parseJsonBody(request, diceRequestSchema);

    const rolls = rollDice(sides, count);
    const total = rolls.reduce((a, b) => a + b, 0);
    const successes = sides === 6 ? countSuccesses(rolls) : undefined;
    const failures = sides === 6 ? countFailures(rolls) : undefined;

    return NextResponse.json({ rolls, total, successes, failures });
  } catch (error) {
    return handleApiError(error);
  }
}
