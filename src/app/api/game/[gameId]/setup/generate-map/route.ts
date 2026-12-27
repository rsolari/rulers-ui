import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { generateMap } from '@/domain/map-generation';
import { requireGM } from '@/lib/auth';

const generateMapSchema = z.strictObject({
  territories: z.array(z.strictObject({
    name: z.string(),
    description: z.string(),
    type: z.enum(['Realm', 'Neutral']),
  })).optional(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);

    const { territories = [] } = await parseJsonBody(request, generateMapSchema);
    return NextResponse.json(generateMap(territories, Math.random));
  } catch (error) {
    return handleApiError(error);
  }
}
