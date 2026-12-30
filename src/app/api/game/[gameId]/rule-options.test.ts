import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DB } from '@/db';
import { migrateDatabase } from '@/db/migrate';
import * as schema from '@/db/schema';
import { AuthError } from '@/lib/auth';
import type * as auth from '@/lib/auth';
import { GET as getArmies } from './armies/route';
import { GET as getFleets } from './fleets/route';
import { GET as getBuildings } from './settlements/[settlementId]/buildings/route';
import { GET as getUpgrades } from './settlements/[settlementId]/buildings/[buildingId]/upgrade/route';

const database = vi.hoisted(() => ({ current: null as DB | null }));
const requireOwnedRealmAccess = vi.hoisted(() => vi.fn());
vi.mock('@/db', () => ({ get db() { return database.current; } }));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof auth>()),
  requireOwnedRealmAccess,
}));

const gameId = 'game';
const realmId = 'realm';
const armyUrl = 'http://localhost/api/game/game/armies?realmId=realm';
const fleetUrl = 'http://localhost/api/game/game/fleets?realmId=realm';
const buildingsUrl = 'http://localhost/api/game/game/settlements/harbor/buildings';

function seedWorld(db: DB) {
  db.insert(schema.games).values([
    { id: gameId, name: 'Game', gmCode: 'gm' },
    { id: 'different-game', name: 'Other game', gmCode: 'gm-other' },
  ]).run();
  db.insert(schema.realms).values([
    { id: realmId, gameId, name: 'Realm', governmentType: 'Monarch' },
    { id: 'trade-partner', gameId, name: 'Trade partner', governmentType: 'Monarch' },
  ]).run();
  db.insert(schema.territories).values([
    { id: 'coast', gameId, realmId, name: 'Coast', hasSeaAccess: true },
    { id: 'inland', gameId, realmId, name: 'Inland' },
    { id: 'partner-land', gameId, realmId: 'trade-partner', name: 'Partner land' },
    { id: 'different-land', gameId: 'different-game', name: 'Foreign land' },
  ]).run();
  db.insert(schema.settlements).values([
    { id: 'harbor', territoryId: 'coast', realmId, name: 'Harbor', size: 'Town' },
    { id: 'watchtower', territoryId: 'coast', realmId, name: 'Watchtower', size: 'Village', kind: 'watchtower' },
    { id: 'partner-town', territoryId: 'partner-land', realmId: 'trade-partner', name: 'Partner town', size: 'Town' },
    { id: 'different-town', territoryId: 'different-land', realmId, name: 'Foreign town', size: 'Town' },
  ]).run();
  db.insert(schema.tradeRoutes).values({
    id: 'route', gameId, realm1Id: realmId, realm2Id: 'trade-partner', settlement1Id: 'harbor', settlement2Id: 'partner-town',
  }).run();
  db.insert(schema.resourceSites).values({
    id: 'stone', territoryId: 'partner-land', resourceType: 'Stone', rarity: 'Common',
  }).run();
  db.insert(schema.buildings).values([
    { id: 'port', settlementId: 'harbor', type: 'Port', category: 'Civic', size: 'Medium' },
    { id: 'chapel', settlementId: 'harbor', type: 'Chapel', category: 'Civic', size: 'Small' },
    { id: 'stables', settlementId: 'partner-town', type: 'Stables', category: 'Military', size: 'Medium' },
    { id: 'foundry', settlementId: 'partner-town', type: 'CannonFoundry', category: 'Military', size: 'Large' },
  ]).run();
}

function addSettlements(db: DB) {
  db.insert(schema.settlements).values([
    { id: 'closed-harbor', territoryId: 'coast', realmId, name: 'Closed harbor', size: 'Town' },
    { id: 'inland-town', territoryId: 'inland', realmId, name: 'Inland town', size: 'Town' },
  ]).run();
  db.insert(schema.buildings).values([
    { id: 'closed-port', settlementId: 'closed-harbor', type: 'Port', category: 'Civic', size: 'Medium', isOperational: false },
    { id: 'inland-port', settlementId: 'inland-town', type: 'Port', category: 'Civic', size: 'Medium' },
  ]).run();
}

describe('realm rule option reads', () => {
  let sqlite: Database.Database;
  let db: DB;
  let queries: string[];

  beforeEach(() => {
    sqlite = new Database(':memory:');
    migrateDatabase(sqlite);
    queries = [];
    db = drizzle(sqlite, { schema, logger: { logQuery: (query) => { queries.push(query); } } });
    database.current = db;
    seedWorld(db);
    queries.length = 0;
    requireOwnedRealmAccess.mockReset().mockResolvedValue({ realmId, session: { gameId, role: 'player' } });
  });

  afterEach(() => {
    database.current = null;
    sqlite.close();
  });

  function expectOneRuleLoad() {
    expect(queries.filter((query) => query.includes('from "trade_routes"'))).toHaveLength(1);
  }

  it('reuses realm-wide troop prerequisites as eligible settlements are added', async () => {
    const read = () => getArmies(new Request(armyUrl), { params: Promise.resolve({ gameId }) });
    expect((await read()).status).toBe(200);
    expectOneRuleLoad();
    const singleSettlementReads = queries.length;

    addSettlements(db);
    queries.length = 0;
    const response = await read();
    expect(response.status).toBe(200);
    expectOneRuleLoad();
    expect(queries).toHaveLength(singleSettlementReads);

    const result = await response.json();
    expect(Object.keys(result.troopRecruitmentOptionsBySettlement).sort()).toEqual(['closed-harbor', 'harbor', 'inland-town']);
    for (const options of Object.values(result.troopRecruitmentOptionsBySettlement)) {
      expect(options).toEqual(result.troopRecruitmentOptions);
    }
    expect(result.troopRecruitmentOptions).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'Spearmen', canRecruit: true, usesTradeAccess: false }),
      expect.objectContaining({ type: 'LightCavalry', canRecruit: true, usesTradeAccess: true }),
      expect.objectContaining({ type: 'Shieldbearers', canRecruit: false, usesTradeAccess: false }),
    ]));
  });

  it('batches ship reads while requiring the specific settlement to have an operational port and water access', async () => {
    const read = () => getFleets(new Request(fleetUrl), { params: Promise.resolve({ gameId }) });
    expect((await read()).status).toBe(200);
    expectOneRuleLoad();
    const singleSettlementReads = queries.length;

    addSettlements(db);
    queries.length = 0;
    const response = await read();
    expect(response.status).toBe(200);
    expectOneRuleLoad();
    expect(queries).toHaveLength(singleSettlementReads);

    const result = await response.json();
    const options = result.shipConstructionOptionsBySettlement;
    expect(Object.keys(options).sort()).toEqual(['closed-harbor', 'harbor', 'inland-town']);
    expect(result.shipConstructionOptions).toEqual(options.harbor);
    expect(options.harbor).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'Galley', canConstruct: true, usesTradeAccess: false }),
      expect.objectContaining({ type: 'Caravel', canConstruct: true, usesTradeAccess: true }),
      expect.objectContaining({ type: 'Galleon', canConstruct: false, usesTradeAccess: false }),
    ]));
    for (const id of ['closed-harbor', 'inland-town']) {
      expect(options[id]).toContainEqual(expect.objectContaining({ type: 'Galley', canConstruct: false, usesTradeAccess: false }));
    }
  });

  it('uses one settlement context for construction costs and per-option errors', async () => {
    const response = await getBuildings(new Request(buildingsUrl), { params: Promise.resolve({ gameId, settlementId: 'harbor' }) });
    expect(response.status).toBe(200);
    expectOneRuleLoad();
    expect(queries.filter((query) => query.includes('from "buildings"'))).toHaveLength(3);
    await expect(response.json()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'Port', canBuild: false, reason: 'building_duplicate_in_settlement' }),
      expect.objectContaining({ type: 'Castle', canBuild: true, usesTradeAccess: true, cost: 3750 }),
      expect.objectContaining({ type: 'Fort', canBuild: false, reason: 'building_prerequisite_unmet' }),
    ]));
  });

  it('shares one upgrade context across targets and keeps in-progress errors per option', async () => {
    const read = () => getUpgrades(new Request(`${buildingsUrl}/chapel/upgrade`), {
      params: Promise.resolve({ gameId, settlementId: 'harbor', buildingId: 'chapel' }),
    });
    const response = await read();
    expect(response.status).toBe(200);
    expectOneRuleLoad();
    expect(queries.filter((query) => query.includes('from "buildings"'))).toHaveLength(5);
    await expect(response.json()).resolves.toMatchObject({ options: [
      { targetType: 'Church', canUpgrade: false, reason: 'allotted_gos_required' },
      { targetType: 'Cathedral', canUpgrade: false, reason: 'allotted_gos_required' },
    ] });

    db.update(schema.buildings).set({ constructionTurnsRemaining: 1 }).where(eq(schema.buildings.id, 'chapel')).run();
    const inProgress = await read();
    expect(inProgress.status).toBe(200);
    await expect(inProgress.json()).resolves.toMatchObject({ options: [
      { targetType: 'Church', canUpgrade: false, reason: 'building_upgrade_in_progress' },
      { targetType: 'Cathedral', canUpgrade: false, reason: 'building_upgrade_in_progress' },
    ] });
  });

  it('does not preview buildings in a settlement transferred during authorization', async () => {
    requireOwnedRealmAccess.mockImplementationOnce(async () => {
      db.update(schema.settlements).set({ realmId: 'trade-partner' }).where(eq(schema.settlements.id, 'harbor')).run();
      return { realmId, session: { gameId, role: 'player' } };
    });

    const response = await getBuildings(new Request(buildingsUrl), { params: Promise.resolve({ gameId, settlementId: 'harbor' }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toContainEqual(expect.objectContaining({
      type: 'Port', canBuild: false, reason: 'building_location_not_owned',
    }));
    expect(queries.some((query) => query.includes('from "trade_routes"'))).toBe(false);
  });

  it('does not load realm rules when ownership access is denied', async () => {
    requireOwnedRealmAccess.mockRejectedValue(new AuthError('Forbidden', 403));
    const response = await getBuildings(new Request(buildingsUrl), { params: Promise.resolve({ gameId, settlementId: 'harbor' }) });
    expect(response.status).toBe(403);
    expect(queries.some((query) => query.includes('from "trade_routes"'))).toBe(false);
  });
});
