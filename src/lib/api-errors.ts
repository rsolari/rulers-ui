import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { isAuthError } from '@/lib/auth';
import { isTurnActionError } from '@/server/services/turn-errors';
import { isGovernanceError } from '@/server/services/nobles';
import { isRuleValidationError } from '@/server/services/rules-context';
import { isEconomyResolutionError } from '@/server/services/economy-service';
import { isQuickCombatError } from '@/server/services/quick-combat-service';

export class ValidationError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(message: string, details?: unknown, status = 400, code = 'validation_error') {
    super(message);
    this.name = 'ValidationError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isValidationError(error: unknown): error is ValidationError {
  return error instanceof ValidationError;
}

export function apiErrorResponse(error: unknown): NextResponse | null {
  if (error instanceof ZodError) {
    const firstIssueMessage = error.issues[0]?.message ?? 'Invalid request payload';
    return NextResponse.json(
      { error: firstIssueMessage, code: 'validation_error', details: error.issues },
      { status: 400 },
    );
  }

  if (isValidationError(error)) {
    return NextResponse.json(
      { error: error.message, code: error.code, details: error.details ?? null },
      { status: error.status },
    );
  }

  if (isAuthError(error) || isGovernanceError(error)) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }

  if (isTurnActionError(error) || isRuleValidationError(error) || isEconomyResolutionError(error)) {
    return NextResponse.json(
      { error: error.message, code: error.code, details: error.details ?? null },
      { status: error.status },
    );
  }

  if (isQuickCombatError(error)) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.status },
    );
  }

  return null;
}
