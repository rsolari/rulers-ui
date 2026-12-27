import { z } from 'zod';
import { RESOURCE_RARITY, TRADITION_DEFS } from '@/lib/game-logic/constants';
import type { ResourceType, Tradition } from '@/types/game';

export const entityIdSchema = z.string().trim().min(1);
export const settlementSizeSchema = z.enum(['Village', 'Town', 'City']);
export const governmentTypeSchema = z.enum(['Monarch', 'ElectedMonarch', 'Council', 'Ecclesiastical', 'Consortium', 'Magistrate', 'Warlord']);
export const traditionsSchema = z.array(z.enum(Object.keys(TRADITION_DEFS) as Tradition[]));
export const resourceTypeSchema = z.enum(Object.keys(RESOURCE_RARITY) as ResourceType[]);
export const resourceRaritySchema = z.enum(['Common', 'Luxury']);
