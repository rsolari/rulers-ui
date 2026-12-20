import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { apiErrorResponse, ValidationError } from '@/lib/api-errors';

export async function parseJsonBody<T = Record<string, unknown>>(
  request: Request,
  schema?: z.ZodType<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ValidationError('Request body must be valid JSON');
  }

  if (schema) {
    return schema.parse(raw);
  }

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError('Request body must be a JSON object');
  }

  return raw as T;
}

export function handleApiError(error: unknown): NextResponse {
  const knownResponse = apiErrorResponse(error);
  if (knownResponse) {
    return knownResponse;
  }

  if (process.env.NODE_ENV !== 'test') {
    console.error('Unhandled API error:', error);
  }

  return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
}

export function createRouteHandler<P extends Record<string, string> = Record<string, string>>(
  handler: (request: Request, context: { params: P }) => Promise<Response>,
) {
  return async (
    request: Request,
    context?: { params: Promise<P> },
  ): Promise<Response> => {
    try {
      const params = context?.params ? await context.params : ({} as P);
      return await handler(request, { params });
    } catch (error) {
      return handleApiError(error);
    }
  };
}
