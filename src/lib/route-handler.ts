import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { apiErrorResponse, ValidationError } from '@/lib/api-errors';

export async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxBytes?: number,
): Promise<T> {
  let raw: unknown;
  try {
    if (maxBytes === undefined || !request.body) {
      raw = await request.json();
    } else {
      const reader = request.body.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      let text = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > maxBytes) {
            void reader.cancel().catch(() => {});
            throw new ValidationError('Request body is too large', undefined, 413, 'body_too_large');
          }
          text += decoder.decode(value, { stream: true });
        }
        raw = JSON.parse(text + decoder.decode());
      } finally {
        reader.releaseLock();
      }
    }
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError('Request body must be valid JSON');
  }

  return schema.parse(raw);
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
    context: { params: Promise<P> },
  ): Promise<Response> => {
    try {
      return await handler(request, { params: await context.params });
    } catch (error) {
      return handleApiError(error);
    }
  };
}
