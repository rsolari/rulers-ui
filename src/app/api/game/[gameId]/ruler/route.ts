import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { z } from 'zod';
import { db } from '@/db';
import { nobleFamilies, nobles, realms } from '@/db/schema';
import {
  requireInitStateIn,
  requireOwnedRealmAccess,
  requireRealmOwner,
  resolveSessionFromCookies,
} from '@/lib/auth';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { appointRuler } from '@/server/services/governance';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const createRulerSchema = z.object({
  realmId: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1, 'name, gender, age, and personality are required'),
  gender: z.enum(['Male', 'Female']),
  age: z.enum(['Infant', 'Adolescent', 'Adult', 'Elderly']),
  personality: z.string().trim().min(1, 'name, gender, age, and personality are required'),
  familyId: z.string().nullable().optional(),
  newFamilyName: z.string().nullable().optional(),
  race: z.string().nullable().optional(),
  backstory: z.string().nullable().optional(),
  belief: z.string().nullable().optional(),
  valuedObject: z.string().nullable().optional(),
  valuedPerson: z.string().nullable().optional(),
  greatestDesire: z.string().nullable().optional(),
  reasonSkill: z.number().int().optional(),
  cunningSkill: z.number().int().optional(),
});

async function getRulerByRealmId(gameId: string, realmId: string) {
  return db.select({
    id: nobles.id,
    familyId: nobles.familyId,
    realmId: nobles.realmId,
    name: nobles.name,
    gender: nobles.gender,
    age: nobles.age,
    race: nobles.race,
    backstory: nobles.backstory,
    personality: nobles.personality,
    relationshipWithRuler: nobles.relationshipWithRuler,
    belief: nobles.belief,
    valuedObject: nobles.valuedObject,
    valuedPerson: nobles.valuedPerson,
    greatestDesire: nobles.greatestDesire,
    familyName: nobleFamilies.name,
    governanceState: realms.governanceState,
  })
    .from(nobles)
    .innerJoin(nobleFamilies, eq(nobles.familyId, nobleFamilies.id))
    .innerJoin(realms, eq(realms.rulerNobleId, nobles.id))
    .where(and(eq(realms.id, realmId), eq(realms.gameId, gameId)))
    .get();
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const url = new URL(request.url);
    const requestedRealmId = url.searchParams.get('realmId');

    if (!requestedRealmId) {
      return NextResponse.json({ error: 'realmId required' }, { status: 400 });
    }

    const { realmId } = await requireOwnedRealmAccess(gameId, requestedRealmId);
    const ruler = await getRulerByRealmId(gameId, realmId);
    return NextResponse.json(ruler ?? null);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const body = await parseJsonBody(request, createRulerSchema);

    const trimmedFamilyId = typeof body.familyId === 'string' ? body.familyId.trim() : '';
    const trimmedNewFamilyName = typeof body.newFamilyName === 'string' ? body.newFamilyName.trim() : '';
    const hasExistingFamily = trimmedFamilyId.length > 0;
    const hasNewFamily = trimmedNewFamilyName.length > 0;

    if (hasExistingFamily === hasNewFamily) {
      return NextResponse.json(
        { error: 'Provide exactly one of familyId or newFamilyName' },
        { status: 400 },
      );
    }

    const session = await resolveSessionFromCookies();
    const effectiveRealmId = session.gameId === gameId && session.role === 'player'
      ? session.realmId
      : body.realmId;

    if (!effectiveRealmId) {
      return NextResponse.json({ error: 'realmId required' }, { status: 400 });
    }

    await requireRealmOwner(gameId, effectiveRealmId);

    const created = db.transaction((tx) => {
      requireInitStateIn(tx, gameId, 'parallel_final_setup', 'ready_to_start');
      const existingRuler = tx.select({ rulerNobleId: realms.rulerNobleId })
        .from(realms)
        .where(and(eq(realms.id, effectiveRealmId), eq(realms.gameId, gameId)))
        .get();

      if (existingRuler?.rulerNobleId) {
        return { error: 'Realm already has a ruler', status: 409 as const };
      }

      let familyId: string | undefined = hasExistingFamily ? trimmedFamilyId : undefined;
      let familyName = '';

      if (hasNewFamily) {
        familyId = uuid();
        familyName = trimmedNewFamilyName;

        tx.insert(nobleFamilies).values({
          id: familyId,
          realmId: effectiveRealmId,
          name: familyName,
        }).run();
      } else if (familyId) {
        const family = tx.select({
          id: nobleFamilies.id,
          name: nobleFamilies.name,
        })
          .from(nobleFamilies)
          .where(and(eq(nobleFamilies.id, familyId), eq(nobleFamilies.realmId, effectiveRealmId)))
          .get();

        if (!family) {
          return { error: 'Noble family not found for this realm', status: 404 as const };
        }

        familyName = family.name;
      }

      const rulerId = uuid();
      tx.insert(nobles).values({
        id: rulerId,
        familyId: familyId!,
        realmId: effectiveRealmId,
        originRealmId: effectiveRealmId,
        displacedFromRealmId: null,
        name: body.name,
        gender: body.gender,
        age: body.age,
        race: body.race ?? null,
        backstory: body.backstory ?? null,
        personality: body.personality,
        relationshipWithRuler: null,
        belief: body.belief ?? null,
        valuedObject: body.valuedObject ?? null,
        valuedPerson: body.valuedPerson ?? null,
        greatestDesire: body.greatestDesire ?? null,
        reasonSkill: body.reasonSkill ?? 0,
        cunningSkill: body.cunningSkill ?? 0,
        isAlive: true,
        deathYear: null,
        deathSeason: null,
        deathCause: null,
        isPrisoner: false,
        captorRealmId: null,
        capturedYear: null,
        capturedSeason: null,
        releasedYear: null,
        releasedSeason: null,
        locationTerritoryId: null,
        locationHexId: null,
      }).run();

      appointRuler(tx, {
        gameId,
        realmId: effectiveRealmId,
        nobleId: rulerId,
        year: 1,
        season: 'Spring',
        description: `${body.name} was appointed as ruler.`,
      });
      recomputeGameInitState(gameId, tx);

      return {
        status: 201 as const,
        realmId: effectiveRealmId,
        rulerNobleId: rulerId,
        governanceState: 'stable' as const,
        noble: {
          id: rulerId,
          familyId: familyId!,
          realmId: effectiveRealmId,
          name: body.name,
          gender: body.gender,
          age: body.age,
          race: body.race ?? null,
          backstory: body.backstory ?? null,
          personality: body.personality,
          relationshipWithRuler: null,
          belief: body.belief ?? null,
          valuedObject: body.valuedObject ?? null,
          valuedPerson: body.valuedPerson ?? null,
          greatestDesire: body.greatestDesire ?? null,
          familyName,
        },
      };
    });

    if ('error' in created) {
      return NextResponse.json({ error: created.error }, { status: created.status });
    }

    return NextResponse.json(created, { status: created.status });
  } catch (error) {
    return handleApiError(error);
  }
}
