import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { z } from 'zod';
import { db } from '@/db';
import { gameMaps, mapHexes, mapLandmarks } from '@/db/schema';
import { requireGM, requireGameParticipant } from '@/lib/auth';
import { handleApiError, parseJsonBody } from '@/lib/route-handler';

const createLandmarkSchema = z.strictObject({
  hexId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  kind: z.string().trim().min(1).max(80),
  description: z.string().max(4000).nullable().optional(),
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ gameId: string }> }
) {
  try {
    const { gameId } = await params;
    await requireGameParticipant(gameId);
    const url = new URL(request.url);
    const hexId = z.string().min(1).nullable().parse(url.searchParams.get('hexId'));

    const landmarks = hexId
      ? await db.select().from(mapLandmarks).where(and(
        eq(mapLandmarks.gameId, gameId),
        eq(mapLandmarks.hexId, hexId),
      ))
      : await db.select().from(mapLandmarks).where(eq(mapLandmarks.gameId, gameId));

    return NextResponse.json(landmarks);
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
    const body = await parseJsonBody(request, createLandmarkSchema);

    const gameMap = await db.select().from(gameMaps).where(eq(gameMaps.gameId, gameId)).get();
    if (!gameMap) {
      return NextResponse.json({ error: 'Map not found for game' }, { status: 404 });
    }

    const landHex = await db.select({
      id: mapHexes.id,
    }).from(mapHexes).where(and(
      eq(mapHexes.id, body.hexId),
      eq(mapHexes.gameMapId, gameMap.id),
      eq(mapHexes.hexKind, 'land'),
    )).get();

    if (!landHex) {
      return NextResponse.json({ error: 'Landmark must target a land hex on this game map' }, { status: 400 });
    }

    const id = uuid();
    await db.insert(mapLandmarks).values({
      id,
      gameId,
      hexId: landHex.id,
      name: body.name,
      kind: body.kind,
      description: body.description ?? null,
    });

    return NextResponse.json({
      id,
      gameId,
      hexId: landHex.id,
      name: body.name,
      kind: body.kind,
      description: body.description ?? null,
    }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
