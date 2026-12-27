import { NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { games, realms, settlements } from '@/db/schema';
import { and, eq, inArray } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import {
  getGmCode,
  requireGM,
  requireGameParticipant,
  requireInitState,
  requireRealmOwner,
} from '@/lib/auth';
import { toRealmDto } from '@/lib/dto';
import { getEconomyOverview } from '@/lib/economy-service';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { sanitizeTechnicalKnowledge } from '@/lib/technical-knowledge';

const REALM_COLORS = [
  '#8b2020', '#2a4a7a', '#5a7a4a', '#8a5a24', '#7a3e6a',
  '#7a6a2a', '#4a667a', '#5f3f2b', '#576636', '#7a4b4b',
  '#3f5f66', '#6a4f2d',
];

const governmentTypeSchema = z.enum([
  'Monarch',
  'ElectedMonarch',
  'Council',
  'Ecclesiastical',
  'Consortium',
  'Magistrate',
  'Warlord',
]);

const traditionSchema = z.enum([
  'Academic',
  'Diplomatic',
  'Sporting',
  'Outrider',
  'Pious',
  'Mercantile',
  'Artisanal',
  'BornInTheSaddle',
  'Architectural',
  'MastersOfVillainy',
  'Pathfinder',
  'Militaristic',
  'HordeTactics',
  'Chivalric',
  'TheImmortals',
  'EncouragedLabour',
]);

const taxTypeSchema = z.enum(['Tribute', 'Levy']);
const seasonSchema = z.enum(['Spring', 'Summer', 'Autumn', 'Winter']);

const createRealmSchema = z.object({
  name: z.string().trim().min(1, 'name is required'),
  governmentType: governmentTypeSchema,
  traditions: z.array(traditionSchema).optional().default([]),
  isNPC: z.boolean().optional().default(false),
  treasury: z.number().int().optional().default(0),
  taxType: taxTypeSchema.optional().default('Tribute'),
  levyExpiresYear: z.number().int().nullable().optional(),
  levyExpiresSeason: seasonSchema.nullable().optional(),
  foodBalance: z.number().int().optional().default(0),
  consecutiveFoodShortageSeasons: z.number().int().optional().default(0),
  consecutiveFoodRecoverySeasons: z.number().int().optional().default(0),
  technicalKnowledge: z.array(z.string()).optional(),
  color: z.string().trim().min(1).nullable().optional(),
});

const patchRealmSchema = z.object({
  realmId: z.string().min(1, 'realmId required'),
  name: z.string().trim().min(1, 'name must not be empty').optional(),
  governmentType: governmentTypeSchema.optional(),
  traditions: z.array(traditionSchema).optional(),
  treasury: z.number().int().optional(),
  taxType: taxTypeSchema.optional(),
  levyExpiresYear: z.number().int().nullable().optional(),
  levyExpiresSeason: seasonSchema.nullable().optional(),
  foodBalance: z.number().int().optional(),
  consecutiveFoodShortageSeasons: z.number().int().optional(),
  consecutiveFoodRecoverySeasons: z.number().int().optional(),
  technicalKnowledge: z.array(z.string()).optional(),
}).passthrough();

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const { isGm, realmId: sessionRealmId } = await requireGameParticipant(gameId);

    const realmList = await db.select().from(realms).where(eq(realms.gameId, gameId));
    const realmIds = realmList.map((realm) => realm.id);
    const capitalRows = realmIds.length > 0
      ? await db.select({ id: settlements.id, realmId: settlements.realmId })
        .from(settlements)
        .where(and(inArray(settlements.realmId, realmIds), eq(settlements.isCapital, true)))
      : [];
    const capitalByRealmId = new Map(
      capitalRows
        .filter((row): row is { id: string; realmId: string } => row.realmId !== null)
        .map((row) => [row.realmId, row.id]),
    );
    const overview = getEconomyOverview(gameId);
    const overviewByRealmId = new Map((overview?.realms ?? []).map((entry) => [entry.realmId, entry]));

    return NextResponse.json(realmList.map((realm) => {
      const canViewPrivate = isGm || realm.id === sessionRealmId;
      return toRealmDto(realm, {
        canViewPrivate,
        capitalSettlementId: capitalByRealmId.get(realm.id) ?? null,
        overview: canViewPrivate ? overviewByRealmId.get(realm.id) ?? null : null,
      });
    }));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGM(gameId);
    const body = await parseJsonBody(request, createRealmSchema);
    const technicalKnowledge = sanitizeTechnicalKnowledge(body.technicalKnowledge);

    const id = uuid();
    const existingRealms = await db.select().from(realms).where(eq(realms.gameId, gameId));
    const color = body.color ?? REALM_COLORS[existingRealms.length % REALM_COLORS.length];
    await db.insert(realms).values({
      id,
      gameId,
      name: body.name,
      governmentType: body.governmentType,
      traditions: body.traditions,
      isNPC: body.isNPC,
      treasury: body.treasury,
      taxType: body.taxType,
      levyExpiresYear: body.levyExpiresYear ?? null,
      levyExpiresSeason: body.levyExpiresSeason ?? null,
      foodBalance: body.foodBalance,
      consecutiveFoodShortageSeasons: body.consecutiveFoodShortageSeasons,
      consecutiveFoodRecoverySeasons: body.consecutiveFoodRecoverySeasons,
      technicalKnowledge,
      color,
    });

    return NextResponse.json({ id, ...body, color, technicalKnowledge });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    const body = await parseJsonBody(request, patchRealmSchema);

    await requireRealmOwner(gameId, body.realmId);
    const game = await db.select().from(games).where(eq(games.id, gameId)).get();
    const gmCode = await getGmCode();
    const isGM = Boolean(game && gmCode && gmCode === game.gmCode);

    if (!isGM) {
      await requireInitState(gameId, 'parallel_final_setup', 'ready_to_start');
    }

    const allowedFields = isGM
      ? [
        'name',
        'governmentType',
        'traditions',
        'treasury',
        'taxType',
        'levyExpiresYear',
        'levyExpiresSeason',
        'foodBalance',
        'consecutiveFoodShortageSeasons',
        'consecutiveFoodRecoverySeasons',
        'technicalKnowledge',
      ]
      : ['name', 'governmentType', 'traditions'];

    const disallowedKeys = Object.keys(body).filter((key) => key !== 'realmId' && !allowedFields.includes(key));
    if (disallowedKeys.length > 0) {
      return NextResponse.json({ error: `Forbidden fields: ${disallowedKeys.join(', ')}` }, { status: 403 });
    }

    const updates: Record<string, unknown> = {};
    if (body.name !== undefined) updates.name = body.name;
    if (body.governmentType !== undefined) updates.governmentType = body.governmentType;
    if (body.traditions !== undefined) updates.traditions = body.traditions;
    if (isGM && body.treasury !== undefined) updates.treasury = body.treasury;
    if (isGM && body.taxType !== undefined) updates.taxType = body.taxType;
    if (isGM && body.levyExpiresYear !== undefined) updates.levyExpiresYear = body.levyExpiresYear;
    if (isGM && body.levyExpiresSeason !== undefined) updates.levyExpiresSeason = body.levyExpiresSeason;
    if (isGM && body.foodBalance !== undefined) updates.foodBalance = body.foodBalance;
    if (isGM && body.consecutiveFoodShortageSeasons !== undefined) {
      updates.consecutiveFoodShortageSeasons = body.consecutiveFoodShortageSeasons;
    }
    if (isGM && body.consecutiveFoodRecoverySeasons !== undefined) {
      updates.consecutiveFoodRecoverySeasons = body.consecutiveFoodRecoverySeasons;
    }
    if (isGM && body.technicalKnowledge !== undefined) {
      updates.technicalKnowledge = sanitizeTechnicalKnowledge(body.technicalKnowledge);
    }

    if (Object.keys(updates).length > 0) {
      await db.update(realms)
        .set(updates)
        .where(and(
          eq(realms.id, body.realmId),
          eq(realms.gameId, gameId),
        ));
    }

    return NextResponse.json({ updated: true });
  } catch (error) {
    return handleApiError(error);
  }
}
