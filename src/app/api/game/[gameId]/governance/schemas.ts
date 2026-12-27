import { z } from 'zod';
import { SEASONS } from '@/lib/game-logic/constants';

export const idSchema = z.string().trim().min(1);
export const optionalIdSchema = idSchema.nullish();
export const turnSchema = z.object({
  year: z.number().int(),
  season: z.enum(SEASONS),
});
export const datedNotesSchema = turnSchema.extend({ notes: z.string().nullish() });
export const officeAssignmentSchema = z.object({
  nobleId: optionalIdSchema,
  year: turnSchema.shape.year.nullish(),
  season: turnSchema.shape.season.nullish(),
  notes: datedNotesSchema.shape.notes,
});
export const officeReferencesSchema = z.object({
  settlementId: optionalIdSchema,
  armyId: optionalIdSchema,
  fleetId: optionalIdSchema,
  gosId: optionalIdSchema,
});
