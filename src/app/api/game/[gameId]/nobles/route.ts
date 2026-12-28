import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { z } from 'zod';
import { db } from '@/db';
import { armies, fleets, gosRealmMemberships, guildsOrdersSocieties, nobleFamilies, nobles, realms, settlements, territories } from '@/db/schema';
import { recomputeGameInitState } from '@/server/services/game-init-state';
import { ESTATE_COSTS } from '@/domain/constants';
import { getDisplayEstateLevelsForRealm, getPaidEstateLevelsForRealm } from '@/server/services/governance';
import {
  generateNobleAge,
  generateNobleGender,
  generateNoblePersonality,
  generateNobleSkill,
} from '@/lib/tables';
import { requireOwnedRealmAccess } from '@/lib/auth';
import { sanitizeNobleForRole } from '@/lib/dto';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const createNobleSchema = z.object({
  realmId: z.string().trim().min(1).optional(),
  familyId: z.string().trim().min(1, 'familyId is required'),
  name: z.string().trim().min(1, 'name is required'),
  gender: z.enum(['Male', 'Female']).optional(),
  age: z.enum(['Infant', 'Adolescent', 'Adult', 'Elderly']).optional(),
  race: z.string().nullable().optional(),
  backstory: z.string().nullable().optional(),
  personality: z.string().nullable().optional(),
  relationshipWithRuler: z.string().nullable().optional(),
  belief: z.string().nullable().optional(),
  valuedObject: z.string().nullable().optional(),
  valuedPerson: z.string().nullable().optional(),
  greatestDesire: z.string().nullable().optional(),
  reasonSkill: z.number().int().optional(),
  cunningSkill: z.number().int().optional(),
});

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

    const { realmId, session } = await requireOwnedRealmAccess(gameId, requestedRealmId);
    const isGm = session.role === 'gm' && session.gameId === gameId;

    const [realm, nobleList, settlementList, armyList, fleetList, gosList] = await Promise.all([
      db.select({
        rulerNobleId: realms.rulerNobleId,
        heirNobleId: realms.heirNobleId,
        actingRulerNobleId: realms.actingRulerNobleId,
      }).from(realms).where(and(eq(realms.id, realmId), eq(realms.gameId, gameId))).get(),
      db.select().from(nobles).where(eq(nobles.realmId, realmId)),
      db.select({
        id: settlements.id,
        name: settlements.name,
        kind: settlements.kind,
        size: settlements.size,
        governingNobleId: settlements.governingNobleId,
      }).from(settlements)
        .innerJoin(territories, eq(territories.id, settlements.territoryId))
        .where(and(eq(settlements.realmId, realmId), eq(territories.gameId, gameId))),
      db.select({
        id: armies.id,
        name: armies.name,
        generalId: armies.generalId,
      }).from(armies).where(eq(armies.realmId, realmId)),
      db.select({
        id: fleets.id,
        name: fleets.name,
        admiralId: fleets.admiralId,
      }).from(fleets).where(eq(fleets.realmId, realmId)),
      db.select({
        id: guildsOrdersSocieties.id,
        name: guildsOrdersSocieties.name,
        leaderId: guildsOrdersSocieties.leaderId,
      })
        .from(guildsOrdersSocieties)
        .innerJoin(gosRealmMemberships, eq(gosRealmMemberships.gosId, guildsOrdersSocieties.id))
        .innerJoin(realms, eq(realms.id, guildsOrdersSocieties.ownerRealmId))
        .where(and(eq(gosRealmMemberships.realmId, realmId), eq(realms.gameId, gameId))),
    ]);

    const governsByNobleId = new Map<string, string[]>();
    const officeAssignmentsByNobleId = new Map<string, string[]>();
    const addGovernanceLabel = (nobleId: string, label: string) => {
      const labels = governsByNobleId.get(nobleId) ?? [];
      labels.push(label);
      governsByNobleId.set(nobleId, labels);
    };
    const addOfficeAssignment = (nobleId: string, label: string) => {
      const labels = officeAssignmentsByNobleId.get(nobleId) ?? [];
      labels.push(label);
      officeAssignmentsByNobleId.set(nobleId, labels);
    };

    if (realm?.rulerNobleId) {
      addGovernanceLabel(realm.rulerNobleId, 'Ruler');
    }
    for (const settlement of settlementList) {
      if (settlement.kind !== 'watchtower' && settlement.governingNobleId) {
        const label = `${settlement.name} Governor`;
        addGovernanceLabel(settlement.governingNobleId, label);
        addOfficeAssignment(settlement.governingNobleId, label);
      }
    }
    for (const army of armyList) {
      if (army.generalId) {
        const label = `${army.name} General`;
        addGovernanceLabel(army.generalId, label);
        addOfficeAssignment(army.generalId, label);
      }
    }
    for (const fleet of fleetList) {
      if (fleet.admiralId) {
        const label = `${fleet.name} Admiral`;
        addGovernanceLabel(fleet.admiralId, label);
        addOfficeAssignment(fleet.admiralId, label);
      }
    }
    for (const gos of gosList) {
      if (gos.leaderId) {
        const label = `${gos.name} Leader`;
        addGovernanceLabel(gos.leaderId, label);
        addOfficeAssignment(gos.leaderId, label);
      }
    }

    const displayEstateByNobleId = getDisplayEstateLevelsForRealm({
      realmRulerNobleId: realm?.rulerNobleId,
      settlements: settlementList,
    });
    const paidEstateByNobleId = getPaidEstateLevelsForRealm({
      realmRulerNobleId: realm?.rulerNobleId,
      settlements: settlementList,
    });

    return NextResponse.json(nobleList.map((noble) => {
      const governs = governsByNobleId.get(noble.id) ?? ['At court'];
      const paidEstateLevel = paidEstateByNobleId.get(noble.id);

      return sanitizeNobleForRole({
        ...noble,
        isRuler: noble.id === realm?.rulerNobleId,
        isHeir: noble.id === realm?.heirNobleId,
        isActingRuler: noble.id === realm?.actingRulerNobleId,
        title: governs[0] ?? null,
        governs,
        officeAssignments: officeAssignmentsByNobleId.get(noble.id) ?? [],
        estateLevel: displayEstateByNobleId.get(noble.id) ?? null,
        estateCost: paidEstateLevel ? ESTATE_COSTS[paidEstateLevel] : 0,
      }, isGm);
    }));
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
    const body = await parseJsonBody(request, createNobleSchema);
    const { realmId } = await requireOwnedRealmAccess(gameId, body.realmId);

    const family = await db.select({ id: nobleFamilies.id })
      .from(nobleFamilies)
      .where(and(eq(nobleFamilies.id, body.familyId), eq(nobleFamilies.realmId, realmId)))
      .get();

    if (!family) {
      return NextResponse.json({ error: 'Noble family not found for this realm' }, { status: 404 });
    }

    const hasManualPersonality = typeof body.personality === 'string';
    const generatedPersonality = hasManualPersonality ? null : generateNoblePersonality();
    const gender = body.gender || generateNobleGender();
    const age = body.age || generateNobleAge();
    const reasonSkill = body.reasonSkill ?? generateNobleSkill();
    const cunningSkill = body.cunningSkill ?? generateNobleSkill();
    const personality = hasManualPersonality
      ? {
        personality: body.personality,
        relationshipWithRuler: body.relationshipWithRuler ?? null,
        belief: body.belief ?? null,
        valuedObject: body.valuedObject ?? null,
        valuedPerson: body.valuedPerson ?? null,
        greatestDesire: body.greatestDesire ?? null,
      }
      : generatedPersonality;

    const noble = {
      id: uuid(),
      familyId: body.familyId,
      realmId,
      originRealmId: realmId,
      displacedFromRealmId: null,
      name: body.name,
      gender,
      age,
      backstory: body.backstory ?? null,
      race: body.race ?? null,
      personality: personality?.personality ?? null,
      relationshipWithRuler: personality?.relationshipWithRuler ?? null,
      belief: personality?.belief ?? null,
      valuedObject: personality?.valuedObject ?? null,
      valuedPerson: personality?.valuedPerson ?? null,
      greatestDesire: personality?.greatestDesire ?? null,
      reasonSkill,
      cunningSkill,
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
      gmStatusText: null,
      locationTerritoryId: null,
      locationHexId: null,
    };

    db.transaction((tx) => {
      tx.insert(nobles).values(noble).run();
      recomputeGameInitState(gameId, tx);
    });

    return NextResponse.json({ noble });
  } catch (error) {
    return handleApiError(error);
  }
}
