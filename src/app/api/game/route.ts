import { NextResponse } from 'next/server';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { writeTransaction } from '@/db';
import { games } from '@/db/schema';
import { createSession, generateGameCode, sessionCookieName, sessionCookieOptions } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { v4 as uuid } from 'uuid';

const createGameSchema = z.object({
  name: z.string().trim().min(1, 'Game name is required').max(120),
});

export async function POST(request: Request) {
  try {
    const { name } = await parseJsonBody(request, createGameSchema);

    const id = uuid();
    const { gmCode, token } = writeTransaction((tx) => {
      let gmCode: string;
      do {
        gmCode = generateGameCode('gm');
      } while (tx.select({ id: games.id }).from(games).where(eq(games.gmCode, gmCode)).get());
      tx.insert(games).values({ id, name, gmCode }).run();
      return { gmCode, token: createSession({ role: 'gm', gameId: id }, tx) };
    });

    const response = NextResponse.json({
      id,
      name,
      gmCode,
      initState: 'gm_world_setup',
      gmSetupState: 'pending',
    }, { headers: { 'Cache-Control': 'private, no-store' } });
    response.cookies.set(sessionCookieName, token, sessionCookieOptions);

    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
