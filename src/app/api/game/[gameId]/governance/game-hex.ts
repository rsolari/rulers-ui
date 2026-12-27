import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { gameMaps, mapHexes } from '@/db/schema';
import type { MapHexKind } from '@/lib/maps/types';

export function findGameHex(gameId: string, hexId: string, kind?: MapHexKind) {
  return db.select({ id: mapHexes.id, territoryId: mapHexes.territoryId })
    .from(mapHexes)
    .innerJoin(gameMaps, eq(gameMaps.id, mapHexes.gameMapId))
    .where(and(
      eq(mapHexes.id, hexId),
      eq(gameMaps.gameId, gameId),
      kind ? eq(mapHexes.hexKind, kind) : undefined,
    ))
    .get();
}
