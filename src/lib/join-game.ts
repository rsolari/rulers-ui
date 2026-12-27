import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db, writeTransaction } from '@/db';
import { games, playerSlots } from '@/db/schema';
import { createSession, sessionCookieName, sessionCookieOptions } from '@/lib/auth';
import { canPlayersJoin, recomputeGameInitState } from '@/lib/game-init-state';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const joinSchema = z.strictObject({ code: z.string() });

const WINDOW_MS = 60_000;
const WINDOW_LIMIT = 60;
// Shared process-local budget for both join endpoints, not a per-client or distributed limit.
// Do not trust forwarded headers as client identity; this intentionally uses constant memory.
const processState = globalThis as typeof globalThis & {
  __rulersJoinBudget?: { endsAt: number; attempts: number };
};
const budget = processState.__rulersJoinBudget ??= { endsAt: 0, attempts: 0 };

function invalidInvite() {
  return NextResponse.json({ error: 'Invalid game code' }, { status: 401 });
}

export async function joinGame(request: Request, gameId?: string) {
  const now = Date.now();
  if (now >= budget.endsAt) {
    budget.endsAt = now + WINDOW_MS;
    budget.attempts = 0;
  }
  if (budget.attempts >= WINDOW_LIMIT) {
    return NextResponse.json({ error: 'Too many join attempts' }, {
      status: 429,
      headers: { 'Retry-After': String(Math.ceil((budget.endsAt - now) / 1000)) },
    });
  }
  budget.attempts++;

  try {
    const body = await parseJsonBody(request, joinSchema, 4096);
    const code = body.code.trim().toUpperCase();
    if (!code || code.length > 12) return invalidInvite();

    const gmGame = db.select().from(games).where(eq(games.gmCode, code)).get();
    const slot = db.select().from(playerSlots).where(eq(playerSlots.claimCode, code)).get();
    // Legacy codes were generated in the same namespace. Never grant either role for an ambiguous invite.
    if (gmGame && slot) return invalidInvite();

    if (gmGame) {
      if (gameId !== undefined && gmGame.id !== gameId) return invalidInvite();
      const response = NextResponse.json({
        role: 'gm',
        gameId: gmGame.id,
        realmId: null,
        initState: gmGame.initState,
        gmSetupState: gmGame.gmSetupState,
        playerSetupState: null,
      });
      response.cookies.set(sessionCookieName, createSession({ role: 'gm', gameId: gmGame.id }), sessionCookieOptions);
      return response;
    }

    if (!slot || (gameId !== undefined && slot.gameId !== gameId)) return invalidInvite();
    const game = db.select().from(games).where(eq(games.id, slot.gameId)).get();
    if (!game || (!canPlayersJoin(game.initState) && !(
      slot.setupState !== 'unclaimed' && (game.initState === 'active' || game.initState === 'completed')
    ))) return invalidInvite();

    if (slot.setupState === 'unclaimed') {
      writeTransaction((tx) => {
        tx.update(playerSlots)
          .set({ claimedAt: new Date(), setupState: 'claimed' })
          .where(and(eq(playerSlots.id, slot.id), eq(playerSlots.setupState, 'unclaimed')))
          .run();
      });
    }

    const updatedGame = await recomputeGameInitState(game.id);
    const currentSlot = db.select().from(playerSlots)
      .where(and(eq(playerSlots.id, slot.id), eq(playerSlots.gameId, game.id), eq(playerSlots.claimCode, code)))
      .get();
    if (!updatedGame || !currentSlot) return invalidInvite();
    const response = NextResponse.json({
      role: 'player',
      gameId: updatedGame.id,
      realmId: currentSlot.realmId ?? null,
      initState: updatedGame.initState,
      gmSetupState: updatedGame.gmSetupState,
      playerSetupState: currentSlot.setupState,
      displayName: currentSlot.displayName ?? null,
    });
    response.cookies.set(sessionCookieName, createSession({ role: 'player', gameId: game.id, slotId: slot.id }), sessionCookieOptions);
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
