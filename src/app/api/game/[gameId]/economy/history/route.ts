import { NextResponse } from 'next/server';
import { z } from 'zod';
import { ValidationError } from '@/lib/api-errors';
import { requireRealmOwner, resolveSessionFromCookies } from '@/lib/auth';
import { getEconomyHistory } from '@/lib/economy-service';
import { handleApiError } from '@/lib/route-handler';
import type { Season } from '@/types/game';

const seasonSchema = z.enum(['Spring', 'Summer', 'Autumn', 'Winter']);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> },
) {
  try {
    const { gameId } = await params;
    const url = new URL(request.url);
    const session = await resolveSessionFromCookies();
    const requestedRealmId = url.searchParams.get('realmId');
    const effectiveRealmId = session.gameId === gameId && session.role === 'player'
      ? session.realmId
      : requestedRealmId;

    if (session.gameId === gameId && session.role === 'player' && !effectiveRealmId) {
      return NextResponse.json({ error: 'Realm access required' }, { status: 403 });
    }

    if (!effectiveRealmId) {
      return NextResponse.json({ error: 'realmId required' }, { status: 400 });
    }

    await requireRealmOwner(gameId, effectiveRealmId);

    const yearParam = url.searchParams.get('year');
    const seasonParam = url.searchParams.get('season');

    let year: number | undefined;
    if (yearParam !== null) {
      const parsedYear = Number(yearParam);
      if (!yearParam.trim() || !Number.isInteger(parsedYear)) {
        throw new ValidationError('Invalid year parameter');
      }
      year = parsedYear;
    }

    let season: Season | undefined;
    if (seasonParam !== null) {
      const parsedSeason = seasonSchema.safeParse(seasonParam);
      if (!parsedSeason.success) {
        throw new ValidationError('Invalid season parameter');
      }
      season = parsedSeason.data;
    }

    const result = getEconomyHistory(gameId, effectiveRealmId, {
      year,
      season,
    });

    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
