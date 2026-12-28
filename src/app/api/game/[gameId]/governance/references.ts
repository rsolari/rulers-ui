import { and, eq } from 'drizzle-orm';
import type { DatabaseExecutor } from '@/db';
import { armies, fleets, gosRealmMemberships, guildsOrdersSocieties, realms, settlements, territories } from '@/db/schema';
import { GovernanceError, requireRealm } from '@/server/services/nobles';

export function validateOfficeReferences(database: DatabaseExecutor, input: {
  gameId: string;
  realmId: string;
  settlementId?: string | null;
  armyId?: string | null;
  fleetId?: string | null;
  gosId?: string | null;
}) {
  const { gameId, realmId, settlementId, armyId, fleetId, gosId } = input;
  requireRealm(database, gameId, realmId);

  if (settlementId && !database.select({ id: settlements.id }).from(settlements)
    .innerJoin(territories, eq(territories.id, settlements.territoryId))
    .where(and(eq(settlements.id, settlementId), eq(settlements.realmId, realmId), eq(territories.gameId, gameId)))
    .get()) {
    throw new GovernanceError('Settlement not found for this realm', 404);
  }
  if (armyId && !database.select({ id: armies.id }).from(armies)
    .where(and(eq(armies.id, armyId), eq(armies.realmId, realmId))).get()) {
    throw new GovernanceError('Army not found for this realm', 404);
  }
  if (fleetId && !database.select({ id: fleets.id }).from(fleets)
    .where(and(eq(fleets.id, fleetId), eq(fleets.realmId, realmId))).get()) {
    throw new GovernanceError('Fleet not found for this realm', 404);
  }
  if (gosId && !database.select({ id: guildsOrdersSocieties.id }).from(guildsOrdersSocieties)
    .innerJoin(realms, eq(realms.id, guildsOrdersSocieties.ownerRealmId))
    .innerJoin(gosRealmMemberships, eq(gosRealmMemberships.gosId, guildsOrdersSocieties.id))
    .where(and(eq(guildsOrdersSocieties.id, gosId), eq(realms.gameId, gameId), eq(gosRealmMemberships.realmId, realmId)))
    .get()) {
    throw new GovernanceError('Guild, order, or society not found for this realm', 404);
  }
}
