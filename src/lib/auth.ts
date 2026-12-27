import { createHash, randomBytes, randomInt } from 'node:crypto';
import { cookies } from 'next/headers';
import { and, eq, gt, lte } from 'drizzle-orm';
import { db, type DatabaseExecutor } from '@/db';
import { authSessions, games, playerSlots, realms } from '@/db/schema';
import type { GameInitState, GMSetupState, PlayerSetupState } from '@/domain/types';

const COOKIE_MAX_AGE = 60 * 60 * 24 * 30;
export const sessionCookieName = 'rulers-session';
export const sessionCookieOptions = {
  path: '/',
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  maxAge: COOKIE_MAX_AGE,
};

interface PublicSession {
  role: 'gm' | 'player' | null;
  gameId: string | null;
  realmId: string | null;
  initState: GameInitState | null;
  gmSetupState: GMSetupState | null;
  playerSetupState: PlayerSetupState | null;
  displayName: string | null;
  territoryId: string | null;
  claimCode: string | null;
}

const NULL_SESSION: PublicSession = {
  role: null,
  gameId: null,
  realmId: null,
  initState: null,
  gmSetupState: null,
  playerSetupState: null,
  displayName: null,
  territoryId: null,
  claimCode: null,
};

export class AuthError extends Error {
  status: number;

  constructor(message: string, status = 403) {
    super(message);
    this.status = status;
  }
}

export function isAuthError(error: unknown): error is AuthError {
  return error instanceof AuthError;
}

// New code kinds have distinct prefixes and are longer than legacy six-character codes.
export function generateGameCode(kind: 'player' | 'gm' = 'player'): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = kind === 'gm' ? 'G' : 'P';
  for (let i = 0; i < 11; i++) {
    code += chars[randomInt(chars.length)];
  }
  return code;
}

type SessionIdentity = { gameId: string } & (
  | { role: 'gm'; slotId?: never }
  | { role: 'player'; slotId: string }
);

function digestToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export function createSession(identity: SessionIdentity, database: DatabaseExecutor = db): string {
  const now = new Date();
  const token = randomBytes(32).toString('base64url');
  database.delete(authSessions).where(lte(authSessions.expiresAt, now)).run();
  database.insert(authSessions).values({
    ...identity,
    tokenDigest: digestToken(token),
    expiresAt: new Date(now.getTime() + COOKIE_MAX_AGE * 1000),
  }).run();
  return token;
}

interface SessionRow {
  role: 'gm' | 'player';
  game: typeof games.$inferSelect;
  slot: typeof playerSlots.$inferSelect | null;
}

async function readSession(gameId?: string): Promise<SessionRow | null> {
  const token = (await cookies()).get(sessionCookieName)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

  const row = db.select({ role: authSessions.role, game: games, slot: playerSlots })
    .from(authSessions)
    .innerJoin(games, eq(games.id, authSessions.gameId))
    .leftJoin(playerSlots, and(eq(playerSlots.id, authSessions.slotId), eq(playerSlots.gameId, authSessions.gameId)))
    .where(and(
      eq(authSessions.tokenDigest, digestToken(token)),
      gt(authSessions.expiresAt, new Date()),
      gameId === undefined ? undefined : eq(authSessions.gameId, gameId),
    ))
    .get();

  return row && (row.role === 'gm' || row.slot) ? row : null;
}

function publicSession(row: SessionRow): PublicSession {
  const { game, slot, role } = row;
  return {
    role,
    gameId: game.id,
    realmId: slot?.realmId ?? null,
    initState: game.initState,
    gmSetupState: game.gmSetupState,
    playerSetupState: slot?.setupState ?? null,
    displayName: slot?.displayName ?? null,
    territoryId: slot?.territoryId ?? null,
    claimCode: slot?.claimCode ?? null,
  };
}

export async function resolveSessionFromCookies(): Promise<PublicSession> {
  const row = await readSession();
  return row ? publicSession(row) : NULL_SESSION;
}

function getRequiredGame(database: DatabaseExecutor, gameId: string) {
  const game = database.select().from(games).where(eq(games.id, gameId)).get();
  if (!game) throw new AuthError('Game not found', 404);
  return game;
}

export async function requireGame(gameId: string) {
  return getRequiredGame(db, gameId);
}

export async function isGameGM(gameId: string): Promise<boolean> {
  return (await readSession(gameId))?.role === 'gm';
}

export async function requireGM(gameId: string) {
  const row = await readSession(gameId);
  if (row?.role === 'gm') return row.game;
  await requireGame(gameId);
  throw new AuthError('GM access required', 403);
}

export async function requirePlayerSlot(gameId: string) {
  const row = await readSession(gameId);
  if (row?.role === 'player' && row.slot) return row.slot;
  await requireGame(gameId);
  throw new AuthError('Player access required', 403);
}

export async function requireInitState(gameId: string, ...allowedStates: GameInitState[]) {
  return requireInitStateIn(db, gameId, ...allowedStates);
}

export function requireInitStateIn(database: DatabaseExecutor, gameId: string, ...allowedStates: GameInitState[]) {
  const game = getRequiredGame(database, gameId);
  if (!allowedStates.includes(game.initState)) {
    throw new AuthError(`Game must be in ${allowedStates.join(' or ')}`, 403);
  }
  return game;
}

function ownedRealm(gameId: string, realmId: string, session: PublicSession) {
  if (session.gameId !== gameId || (session.role !== 'gm' && session.realmId !== realmId)) {
    throw new AuthError('Realm ownership required', 403);
  }
  const realm = db.select().from(realms)
    .where(and(eq(realms.id, realmId), eq(realms.gameId, gameId)))
    .get();
  if (!realm) throw new AuthError('Realm not found', 404);
  return realm;
}

export async function requireRealmOwner(gameId: string, realmId: string) {
  const { session } = await requireGameParticipant(gameId);
  return ownedRealm(gameId, realmId, session);
}

export async function requireOwnedRealmAccess(gameId: string, requestedRealmId?: string | null) {
  const { session } = await requireGameParticipant(gameId);
  const realmId = session.role === 'player' ? session.realmId : requestedRealmId;
  if (!realmId) {
    throw session.role === 'player' ? new AuthError('Realm access required', 403) : new AuthError('realmId required', 400);
  }
  if (requestedRealmId && requestedRealmId !== realmId) {
    throw new AuthError('Realm ownership required', 403);
  }
  return { realm: ownedRealm(gameId, realmId, session), realmId, session };
}

export async function requireGameParticipant(gameId: string) {
  const row = await readSession(gameId);
  if (!row) {
    await requireGame(gameId);
    throw new AuthError('Game membership required', 403);
  }
  const session = publicSession(row);
  return { game: row.game, session, isGm: row.role === 'gm', realmId: session.realmId };
}

export async function requireAuthenticatedSession() {
  const row = await readSession();
  if (!row) throw new AuthError('Authentication required', 401);
  return { ...publicSession(row), gameId: row.game.id, role: row.role };
}
