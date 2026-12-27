import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { games } from '@/db/schema';
import { generateGameCode, sessionCookieOptions } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { v4 as uuid } from 'uuid';

const createGameSchema = z.object({
  name: z.string().trim().min(1, 'Game name is required').max(120),
});

export async function POST(request: Request) {
  try {
    const { name } = await parseJsonBody(request, createGameSchema);

    const id = uuid();
    const gmCode = generateGameCode();
    const playerCode = generateGameCode();

    await db.insert(games).values({
      id,
      name,
      gmCode,
      playerCode,
      initState: 'gm_world_setup',
      gmSetupState: 'pending',
      currentYear: 1,
      currentSeason: 'Spring',
      turnPhase: 'Submission',
    });

    const response = NextResponse.json({
      id,
      name,
      gmCode,
      playerCode,
      initState: 'gm_world_setup',
      gmSetupState: 'pending',
    });
    response.cookies.set('rulers-gm-code', gmCode, sessionCookieOptions);
    response.cookies.set('rulers-game-id', id, sessionCookieOptions);
    response.cookies.delete('rulers-claim-code');

    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
