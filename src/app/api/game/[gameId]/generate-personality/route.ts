import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireGameParticipant } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';
import { generateNobleAge, generateNobleGender, generateNoblePersonality } from '@/lib/tables';

const PERSONALITY_FIELDS = [
  'personality',
  'relationshipWithRuler',
  'belief',
  'valuedObject',
  'valuedPerson',
  'greatestDesire',
] as const;

const ALL_FIELDS = [...PERSONALITY_FIELDS, 'gender', 'age'] as const;

const generatePersonalitySchema = z.object({
  fields: z.array(z.enum(ALL_FIELDS)).optional(),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    await requireGameParticipant(gameId);

    const body = await parseJsonBody(request, generatePersonalitySchema);
    const requestedFields = body.fields && body.fields.length > 0
      ? body.fields
      : [...ALL_FIELDS];

    const response: Record<string, string> = {};
    const needsPersonality = requestedFields.some((field) =>
      PERSONALITY_FIELDS.includes(field as typeof PERSONALITY_FIELDS[number]),
    );

    if (needsPersonality) {
      const generatedPersonality = generateNoblePersonality();

      if (requestedFields.includes('personality')) {
        response.personality = generatedPersonality.personality;
      }
      if (requestedFields.includes('relationshipWithRuler')) {
        response.relationshipWithRuler = generatedPersonality.relationshipWithRuler;
      }
      if (requestedFields.includes('belief')) {
        response.belief = generatedPersonality.belief;
      }
      if (requestedFields.includes('valuedObject')) {
        response.valuedObject = generatedPersonality.valuedObject;
      }
      if (requestedFields.includes('valuedPerson')) {
        response.valuedPerson = generatedPersonality.valuedPerson;
      }
      if (requestedFields.includes('greatestDesire')) {
        response.greatestDesire = generatedPersonality.greatestDesire;
      }
    }

    if (requestedFields.includes('gender')) {
      response.gender = generateNobleGender();
    }

    if (requestedFields.includes('age')) {
      response.age = generateNobleAge();
    }

    return NextResponse.json(response);
  } catch (error) {
    return handleApiError(error);
  }
}
