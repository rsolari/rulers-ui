import { z } from 'zod';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { nobleFamilies, nobles, realms, territories } from '@/db/schema';
import {
  AuthError,
  requireGM,
  requireOwnedRealmAccess,
  resolveSessionFromCookies,
} from '@/lib/auth';

import { findGameHex } from '../../governance/game-hex';
import { idSchema, optionalIdSchema } from '../../governance/schemas';

const nullableText = z.string().trim().nullable().transform((value) => value || null).optional();
const skillSchema = (field: string) => z.number().int().min(0, `${field} must be an integer between 0 and 5`).max(5, `${field} must be an integer between 0 and 5`);
const playerUpdateSchema = z.object({ name: idSchema.optional() });
const gmUpdateSchema = playerUpdateSchema.extend({
  familyId: idSchema.optional(),
  gender: z.enum(['Male', 'Female']).optional(),
  age: z.enum(['Infant', 'Adolescent', 'Adult', 'Elderly']).optional(),
  race: nullableText,
  backstory: nullableText,
  personality: nullableText,
  relationshipWithRuler: nullableText,
  belief: nullableText,
  valuedObject: nullableText,
  valuedPerson: nullableText,
  greatestDesire: nullableText,
  reasonSkill: skillSchema('reasonSkill').optional(),
  cunningSkill: skillSchema('cunningSkill').optional(),
  isAlive: z.boolean().optional(),
  isPrisoner: z.boolean().optional(),
  locationTerritoryId: optionalIdSchema,
  locationHexId: optionalIdSchema,
  gmStatusText: nullableText,
});
const updateBodySchema = z.object({}).catchall(z.unknown());
const gmFields = new Set(Object.keys(gmUpdateSchema.shape));
const playerFields = new Set(Object.keys(playerUpdateSchema.shape));

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ gameId: string; nobleId: string }> },
) {
  try {
    const { gameId, nobleId } = await params;
    const session = await resolveSessionFromCookies();
    if (session.gameId !== gameId || (session.role !== 'gm' && session.role !== 'player')) {
      throw new AuthError('Game membership required', 403);
    }
    const isGmSession = session.role === 'gm';
    const body = await parseJsonBody(request, updateBodySchema);
    const allowedFields = isGmSession ? gmFields : playerFields;
    const disallowedField = Object.keys(body).find((field) => !allowedFields.has(field));

    if (disallowedField) {
      return NextResponse.json({
        error: isGmSession
          ? `Unsupported field: ${disallowedField}`
          : 'Players may only edit a noble name',
      }, { status: 403 });
    }

    if (isGmSession) {
      await requireGM(gameId);
    }

    const noble = await db.select({
      id: nobles.id,
      realmId: nobles.realmId,
    })
      .from(nobles)
      .innerJoin(realms, eq(nobles.realmId, realms.id))
      .where(and(
        eq(nobles.id, nobleId),
        eq(realms.gameId, gameId),
      ))
      .get();

    if (!noble) {
      return NextResponse.json({ error: 'Noble not found' }, { status: 404 });
    }

    if (!isGmSession) {
      await requireOwnedRealmAccess(gameId, noble.realmId);
    }

    const updates: z.infer<typeof gmUpdateSchema> = (isGmSession ? gmUpdateSchema : playerUpdateSchema).parse(body);
    if (updates.familyId) {
      const family = await db.select({ id: nobleFamilies.id }).from(nobleFamilies)
        .where(and(eq(nobleFamilies.id, updates.familyId), eq(nobleFamilies.realmId, noble.realmId)))
        .get();
      if (!family) {
        return NextResponse.json({ error: 'Noble family not found for this realm' }, { status: 404 });
      }
    }

    if (updates.locationTerritoryId && !await db.select({ id: territories.id }).from(territories)
      .where(and(eq(territories.id, updates.locationTerritoryId), eq(territories.gameId, gameId)))
      .get()) {
      return NextResponse.json({ error: 'Location territory not found for this game' }, { status: 404 });
    }
    if (updates.locationHexId && !findGameHex(gameId, updates.locationHexId)) {
      return NextResponse.json({ error: 'Location hex not found for this game' }, { status: 404 });
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'No valid fields provided' }, { status: 400 });
    }

    await db.update(nobles)
      .set(updates)
      .where(eq(nobles.id, nobleId));

    return NextResponse.json({
      nobleId,
      updated: true,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
