import { z } from 'zod';
import { BUILDING_DEFS, SHIP_DEFS, TROOP_DEFS } from '@/lib/game-logic/constants';
import { ACTION_WORDS, type BuildingType, type ShipType, type TroopType } from '@/types/game';

export const turnSelectorSchema = z.string().trim().min(1);
export const turnSeasonSchema = z.enum(['Spring', 'Summer', 'Autumn', 'Winter']);

const description = z.string().optional();
const nullableId = turnSelectorSchema.nullable().optional();
const size = z.enum(['Tiny', 'Small', 'Medium', 'Large', 'Colossal']);
const draftFields = {
  description,
};

export const politicalDraftFields = {
  ...draftFields,
  actionWords: z.array(z.enum(ACTION_WORDS)).optional(),
  targetRealmId: nullableId,
  assignedNobleId: nullableId,
  triggerCondition: z.string().nullable().optional(),
};

const financialType = z.enum(['build', 'recruit', 'constructShip', 'taxChange', 'spending']);
export const financialDraftFields = {
  ...draftFields,
  financialType: financialType.optional(),
  buildingType: z.enum(Object.keys(BUILDING_DEFS) as BuildingType[]).nullable().optional(),
  troopType: z.enum(Object.keys(TROOP_DEFS) as TroopType[]).nullable().optional(),
  shipType: z.enum(Object.keys(SHIP_DEFS) as ShipType[]).nullable().optional(),
  fleetId: nullableId,
  settlementId: nullableId,
  territoryId: nullableId,
  material: z.enum(['Timber', 'Stone']).nullable().optional(),
  wallSize: size.nullable().optional(),
  ownerGosId: nullableId,
  allottedGosId: nullableId,
  locationType: z.enum(['settlement', 'territory']).nullable().optional(),
  buildingSize: size.nullable().optional(),
  takesBuildingSlot: z.boolean().nullable().optional(),
  constructionTurns: z.int().nonnegative().nullable().optional(),
  taxType: z.enum(['Tribute', 'Levy']).nullable().optional(),
  technicalKnowledgeKey: nullableId,
  cost: z.int().nonnegative().optional(),
};

const realmSelector = { realmId: turnSelectorSchema.optional() };

export const turnActionCreateSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...politicalDraftFields, ...realmSelector, kind: z.literal('political') }),
  z.strictObject({ ...financialDraftFields, ...realmSelector, kind: z.literal('financial'), financialType }),
]);

export const playerTurnActionPatchSchema = z.strictObject({
  ...politicalDraftFields,
  ...financialDraftFields,
  ...realmSelector,
});

const resolutionRoll = z.strictObject({
  sides: z.int().min(2).max(100),
  target: z.int().positive(),
  dice: z.array(z.int().positive()).min(1).max(100),
  successes: z.int().nonnegative(),
  failures: z.int().nonnegative(),
  rolledAt: z.string().trim().min(1).nullable(),
}).refine(({ target, sides, dice }) => target <= sides && dice.every((die) => die <= sides), {
  message: 'Roll target and results must fit the die size.',
});

export const gmTurnActionPatchSchema = z.strictObject({
  ...realmSelector,
  status: z.enum(['submitted', 'executed']).optional(),
  outcome: z.enum(['pending', 'success', 'failure', 'partial', 'void']).optional(),
  resolutionSummary: z.string().nullable().optional(),
  resolutionRolls: z.array(resolutionRoll).optional(),
  event: z.strictObject({
    title: z.string().trim().min(1),
    description: z.string().trim().min(1),
    treasuryDelta: z.int().optional(),
    turmoilAmount: z.int().optional(),
  }).nullable().optional(),
});
