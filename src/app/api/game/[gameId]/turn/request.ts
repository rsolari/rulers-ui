import { z } from 'zod';
import { ValidationError } from '@/lib/api-errors';
import { AuthError, requireRealmOwner, resolveSessionFromCookies } from '@/lib/auth';
import { parseJsonBody } from '@/lib/route-handler';
import { turnSelectorSchema } from '@/lib/turn-action-input';
import { getTurnActorLabel } from '@/lib/turn-actors';
import type { TurnReportRecord } from '@/types/turn';

interface TurnSession {
  role: 'gm' | 'player' | null;
  realmId: string | null;
  displayName: string | null;
}

export const realmQuerySchema = z.strictObject({ realmId: turnSelectorSchema.optional() });

export function parseTurnQuery<T>(request: Request, schema: z.ZodType<T>): T {
  const params = new URL(request.url).searchParams;
  const query = Object.fromEntries(params);
  for (const key of Object.keys(query)) {
    if (params.getAll(key).length > 1) {
      throw new ValidationError(`Duplicate query parameter: ${key}`);
    }
  }
  return schema.parse(query);
}

export function parseOptionalTurnBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> | T {
  return request.body === null ? schema.parse({}) : parseJsonBody(request, schema);
}

export async function requireTurnSession(gameId: string) {
  const session = await resolveSessionFromCookies();
  if (session.gameId !== gameId || !session.role) {
    throw new AuthError('Game access required', 403);
  }
  return session;
}

export async function requireTurnRealm(gameId: string, session: TurnSession, requestedRealmId?: string) {
  if (session.role === 'player') {
    if (!session.realmId) {
      throw new AuthError('Realm access required', 403);
    }
    if (requestedRealmId !== undefined && requestedRealmId !== session.realmId) {
      throw new AuthError('Realm ownership required', 403);
    }
    await requireRealmOwner(gameId, session.realmId);
    return session.realmId;
  }
  if (!requestedRealmId) {
    throw new ValidationError('realmId required');
  }
  await requireRealmOwner(gameId, requestedRealmId);
  return requestedRealmId;
}

export function turnActor(session: TurnSession) {
  const role: 'gm' | 'player' = session.role === 'gm' ? 'gm' : 'player';
  return { role, label: getTurnActorLabel(role, session.displayName) };
}

export function redactTurnReport<T extends { report: TurnReportRecord | null }>(bundle: T): T {
  if (bundle.report?.gmNotes != null) {
    bundle.report.gmNotes = null;
  }
  return bundle;
}
