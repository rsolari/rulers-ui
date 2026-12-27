import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import * as schema from '@/db/schema';
import { createEconomyService } from '@/lib/economy-service';
import { createTurnActionService, TurnActionError } from '@/lib/turn-action-service';

function createTestDatabase() {
  const sqlite = new Database(':memory:');
  migrateDatabase(sqlite);
  return {
    sqlite,
    db: drizzle(sqlite, { schema }),
  };
}

function seedRealm(db: ReturnType<typeof createTestDatabase>['db']) {
  db.insert(schema.games).values({
    id: 'game-1',
    name: 'Turn Action Test',
    gmCode: 'gm-code',
    currentYear: 2,
    currentSeason: 'Spring',
    turnPhase: 'Submission',
  }).run();

  db.insert(schema.realms).values([
    {
      id: 'realm-1',
      gameId: 'game-1',
      name: 'Aster',
      governmentType: 'Monarch',
      treasury: 5000,
      taxType: 'Tribute',
    },
    {
      id: 'realm-2',
      gameId: 'game-1',
      name: 'Bastion',
      governmentType: 'Council',
      treasury: 5000,
      taxType: 'Tribute',
    },
  ]).run();

  db.insert(schema.territories).values([
    { id: 'territory-1', gameId: 'game-1', name: 'Aster Vale', realmId: 'realm-1' },
    { id: 'territory-2', gameId: 'game-1', name: 'Bastion Reach', realmId: 'realm-2' },
  ]).run();

  db.insert(schema.settlements).values([
    { id: 'settlement-1', territoryId: 'territory-1', realmId: 'realm-1', name: 'Aster Keep', size: 'Village' },
    { id: 'settlement-2', territoryId: 'territory-2', realmId: 'realm-2', name: 'Bastion Port', size: 'Town' },
  ]).run();
}

describe('turn action service', () => {
  it('creates canonical actions, auto-creates the report container, and enforces aggregate validation', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    const firstAction = service.createAction('game-1', 'realm-1', {
      kind: 'financial',
      financialType: 'taxChange',
      taxType: 'Levy',
      cost: 0,
    });

    expect(firstAction.kind).toBe('financial');

    const report = db.select().from(schema.turnReports).where(eq(schema.turnReports.realmId, 'realm-1')).get();
    expect(report).toMatchObject({
      gameId: 'game-1',
      realmId: 'realm-1',
      status: 'draft',
    });

    expect(() => service.createAction('game-1', 'realm-1', {
      kind: 'financial',
      financialType: 'taxChange',
      taxType: 'Tribute',
      cost: 0,
    })).toThrow(TurnActionError);

    const totalReports = db.select().from(schema.turnReports).all();
    expect(totalReports).toHaveLength(1);

    sqlite.close();
  });

  it('preserves omitted political draft fields and rejects financial fields on the same draft', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);
    const actor = { role: 'player', label: 'Player' } as const;
    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political', actionWords: ['Negotiate'], targetRealmId: 'realm-2', description: 'Offer an accord.',
    });

    expect(() => service.updateAction('game-1', action.id, 'realm-1', actor, {
      description: 'This must not be saved.', financialType: 'spending',
    })).toThrow('Draft fields must match the action kind.');
    expect(service.listCurrentActions('game-1', 'realm-1').actions[0].description).toBe('Offer an accord.');

    const updated = service.updateAction('game-1', action.id, 'realm-1', actor, { description: 'Offer a trade pact.' });
    expect(updated).toMatchObject({
      description: 'Offer a trade pact.', actionWords: ['Negotiate'], targetRealmId: 'realm-2',
    });

    sqlite.close();
  });

  it('submits political actions while auto-resolving build and recruit actions', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    expect(() => service.createAction('game-1', 'realm-1', {
      kind: 'financial',
      financialType: 'build',
      buildingType: 'Fort',
      settlementId: 'settlement-2',
      cost: 100,
    })).toThrow(TurnActionError);

    service.createAction('game-1', 'realm-1', {
      kind: 'political',
      actionWords: ['Discuss', 'Offer'],
      description: 'Open negotiations with our neighbors.',
    });

    service.createAction('game-1', 'realm-1', {
      kind: 'financial',
      financialType: 'build',
      buildingType: 'Theatre',
      settlementId: 'settlement-1',
      description: 'Raise a public theatre.',
      cost: 0,
    });

    service.createAction('game-1', 'realm-1', {
      kind: 'financial',
      financialType: 'recruit',
      troopType: 'Spearmen',
      settlementId: 'settlement-1',
      description: 'Muster the town militia.',
      cost: 0,
    });

    const result = service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    expect(result.report.status).toBe('submitted');
    expect(result.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'political',
        status: 'submitted',
      }),
      expect.objectContaining({
        financialType: 'build',
        status: 'pending',
        outcome: 'success',
        buildingSize: 'Medium',
        cost: 1500,
      }),
      expect.objectContaining({
        financialType: 'recruit',
        status: 'pending',
        outcome: 'success',
        cost: 250,
      }),
    ]));

    const building = db.select().from(schema.buildings).where(eq(schema.buildings.settlementId, 'settlement-1')).get();
    expect(building).toMatchObject({
      type: 'Theatre',
      constructionTurnsRemaining: 3,
    });

    const troop = db.select().from(schema.troops).where(eq(schema.troops.realmId, 'realm-1')).get();
    expect(troop).toMatchObject({
      type: 'Spearmen',
      garrisonSettlementId: 'settlement-1',
      recruitmentSettlementId: 'settlement-1',
      recruitmentTurnsRemaining: 1,
    });

    const realm = db.select().from(schema.realms).where(eq(schema.realms.id, 'realm-1')).get();
    expect(realm?.treasury).toBe(3250);

    sqlite.close();
  });

  it('rolls back submission when an auto-resolved financial action fails validation', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    db.update(schema.realms)
      .set({ treasury: 1000 })
      .where(eq(schema.realms.id, 'realm-1'))
      .run();

    service.createAction('game-1', 'realm-1', {
      kind: 'financial',
      financialType: 'build',
      buildingType: 'Theatre',
      settlementId: 'settlement-1',
      description: 'Raise a public theatre.',
      cost: 0,
    });

    expect(() => service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    })).toThrow(TurnActionError);

    const building = db.select().from(schema.buildings).where(eq(schema.buildings.settlementId, 'settlement-1')).get();
    expect(building).toBeUndefined();

    const realm = db.select().from(schema.realms).where(eq(schema.realms.id, 'realm-1')).get();
    expect(realm?.treasury).toBe(1000);

    sqlite.close();
  });

  it('lets the GM execute submitted political actions and resolves the report once all actions are resolved', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political',
      actionWords: ['Declare', 'Send'],
      description: 'Send a declaration to Bastion.',
    });

    service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    const updated = service.updateAction('game-1', action.id, 'realm-1', {
      role: 'gm',
      label: 'GM',
    }, {
      status: 'resolved',
      outcome: 'success',
      resolutionSummary: 'The message was delivered without incident.',
      resolutionRolls: [{
        dice: [6, 5, 2, 1, 4],
        sides: 6,
        target: 5,
        successes: 0,
        failures: 0,
        rolledAt: '2026-04-16T12:00:00.000Z',
      }],
    });

    expect(updated.status).toBe('resolved');
    expect(updated.outcome).toBe('success');
    expect(updated.resolutionSummary).toBe('The message was delivered without incident.');
    expect(updated.resolutionRolls).toEqual([{
      dice: [6, 5, 2, 1, 4],
      sides: 6,
      target: 5,
      successes: 2,
      failures: 2,
      rolledAt: '2026-04-16T12:00:00.000Z',
    }]);

    const report = db.select().from(schema.turnReports).where(eq(schema.turnReports.realmId, 'realm-1')).get();
    expect(report?.status).toBe('resolved');

    sqlite.close();
  });

  it('spawns a turn event atomically when the GM resolves with an event payload', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political',
      actionWords: ['Negotiate'],
      description: 'Negotiate a trade pact with Bastion.',
    });

    service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    const updated = service.updateAction('game-1', action.id, 'realm-1', {
      role: 'gm',
      label: 'GM',
    }, {
      status: 'resolved',
      outcome: 'success',
      resolutionSummary: 'A trade pact was signed.',
      event: {
        title: 'Trade Pact Signed',
        description: 'Aster and Bastion agree to favourable terms.',
        treasuryDelta: 500,
        turmoilAmount: 2,
      },
    });

    expect(updated.status).toBe('resolved');

    const event = db.select().from(schema.turnEvents)
      .where(eq(schema.turnEvents.actionId, updated.id))
      .get();

    expect(event).toMatchObject({
      gameId: 'game-1',
      realmId: 'realm-1',
      year: 2,
      season: 'Spring',
      kind: 'action_resolution',
      status: 'resolved',
      autoGenerated: false,
    });

    const payload = JSON.parse(event!.payload);
    expect(payload.sourceActionId).toBe(action.id);

    expect(event!.mechanicalEffect).toBeNull();

    sqlite.close();
  });

  it('skips event creation when the action already has a spawned event', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political',
      actionWords: ['Investigate'],
      description: 'Investigate corruption in the capital.',
    });

    service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    const firstUpdate = service.updateAction('game-1', action.id, 'realm-1', {
      role: 'gm',
      label: 'GM',
    }, {
      status: 'resolved',
      outcome: 'partial',
      resolutionSummary: 'Evidence was found but inconclusive.',
      event: {
        title: 'Corruption Exposed',
        description: 'Rumours of corruption spread.',
      },
    });

    expect(firstUpdate.status).toBe('resolved');

    const secondUpdate = service.updateAction('game-1', action.id, 'realm-1', {
      role: 'gm',
      label: 'GM',
    }, {
      resolutionSummary: 'Updated notes after further review.',
      event: {
        title: 'Should Not Be Created',
        description: 'This event should be ignored.',
      },
    });

    expect(secondUpdate.status).toBe('resolved');

    const allEvents = db.select().from(schema.turnEvents)
      .where(eq(schema.turnEvents.gameId, 'game-1'))
      .all();
    expect(allEvents).toHaveLength(1);
    expect(allEvents[0].title).toBe('Corruption Exposed');

    sqlite.close();
  });

  it('creates event without mechanical effects when deltas are zero', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political',
      actionWords: ['Declare'],
      description: 'Declare a day of celebration.',
    });

    service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    const updated = service.updateAction('game-1', action.id, 'realm-1', {
      role: 'gm',
      label: 'GM',
    }, {
      status: 'resolved',
      outcome: 'success',
      resolutionSummary: 'The realm celebrates.',
      event: {
        title: 'Day of Celebration',
        description: 'A joyous day across the realm.',
        treasuryDelta: 0,
        turmoilAmount: 0,
      },
    });

    const event = db.select().from(schema.turnEvents)
      .where(eq(schema.turnEvents.actionId, updated.id))
      .get();

    expect(event).toMatchObject({
      kind: 'action_resolution',
      status: 'resolved',
    });
    expect(event!.mechanicalEffect).toBeNull();

    sqlite.close();
  });

  it('does not replay pending financial work during turn advancement', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);
    const economy = createEconomyService(db);

    service.createAction('game-1', 'realm-1', {
      kind: 'financial',
      financialType: 'build',
      buildingType: 'Theatre',
      settlementId: 'settlement-1',
      description: 'Raise a public theatre.',
      cost: 0,
    });

    const submitted = service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    expect(submitted.actions[0]).toMatchObject({
      financialType: 'build',
      status: 'pending',
    });

    economy.advanceGameTurn('game-1', {
      expectedYear: 2,
      expectedSeason: 'Spring',
    });

    const theatres = db.select().from(schema.buildings)
      .where(eq(schema.buildings.type, 'Theatre'))
      .all();
    expect(theatres).toHaveLength(1);
    expect(theatres[0]).toMatchObject({
      originatingActionId: submitted.actions[0].id,
      constructionTurnsRemaining: 2,
    });

    sqlite.close();
  });

  it('starts ship construction as a pending action on submit', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    db.update(schema.territories)
      .set({ hasSeaAccess: true })
      .where(eq(schema.territories.id, 'territory-1'))
      .run();
    db.insert(schema.buildings).values({
      id: 'port-1',
      settlementId: 'settlement-1',
      territoryId: 'territory-1',
      type: 'Port',
      category: 'Civic',
      size: 'Medium',
      constructionTurnsRemaining: 0,
    }).run();

    service.createAction('game-1', 'realm-1', {
      kind: 'financial',
      financialType: 'constructShip',
      shipType: 'Galley',
      settlementId: 'settlement-1',
      description: 'Lay down a galley.',
      cost: 0,
    });

    const submitted = service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    expect(submitted.actions[0]).toMatchObject({
      financialType: 'constructShip',
      status: 'pending',
      outcome: 'success',
      cost: 250,
    });

    const ship = db.select().from(schema.ships).where(eq(schema.ships.realmId, 'realm-1')).get();
    expect(ship).toMatchObject({
      type: 'Galley',
      constructionSettlementId: 'settlement-1',
      constructionTurnsRemaining: 1,
      originatingActionId: submitted.actions[0].id,
    });

    sqlite.close();
  });

  it('shows action resolution events to every audience realm', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political',
      actionWords: ['Negotiate'],
      targetRealmId: 'realm-2',
      description: 'Negotiate a trade pact with Bastion.',
    });

    service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    service.updateAction('game-1', action.id, 'realm-1', {
      role: 'gm',
      label: 'GM',
    }, {
      status: 'resolved',
      outcome: 'success',
      resolutionSummary: 'A trade pact was signed.',
    });

    const storedEvent = db.select().from(schema.turnEvents)
      .where(eq(schema.turnEvents.actionId, action.id))
      .get();
    expect(storedEvent?.realmId).toBeNull();

    const realmOneTurn = service.getCurrentTurn('game-1', 'realm-1');
    const realmTwoTurn = service.getCurrentTurn('game-1', 'realm-2');

    expect(realmOneTurn.realm?.events).toHaveLength(1);
    expect(realmTwoTurn.realm?.events).toHaveLength(1);
    expect(realmTwoTurn.realm?.events[0].audienceRealmIds).toEqual(['realm-1', 'realm-2']);

    sqlite.close();
  });

  it('keeps an action submitted when its resolution specifies an audience from another game', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    db.insert(schema.games).values({ id: 'game-2', name: 'Other game', gmCode: 'gm-other' }).run();
    db.insert(schema.realms).values({
      id: 'realm-other', gameId: 'game-2', name: 'Other realm', governmentType: 'Monarch',
    }).run();
    const service = createTurnActionService(db);
    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political', actionWords: ['Negotiate'], description: 'Negotiate a trade pact.',
    });
    service.submitTurn('game-1', 'realm-1', { role: 'player', label: 'Player' });

    expect(() => service.updateAction('game-1', action.id, undefined, { role: 'gm', label: 'GM' }, {
      status: 'resolved', outcome: 'success', audienceRealmIds: ['realm-1', 'realm-other'],
    })).toThrow('Audience realms must belong to this game.');
    expect(service.listCurrentActions('game-1', 'realm-1').actions).toMatchObject([{ status: 'submitted' }]);
    expect(db.select().from(schema.turnEvents).all()).toEqual([]);

    sqlite.close();
  });

  it('lets the GM resolve pending political actions in a later turn', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);
    const economy = createEconomyService(db);

    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political',
      actionWords: ['Search'],
      description: 'Search the borderlands for raiders.',
    });

    service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    service.updateAction('game-1', action.id, 'realm-1', {
      role: 'gm',
      label: 'GM',
    }, {
      status: 'pending',
      outcome: 'pending',
    });

    economy.advanceGameTurn('game-1', {
      expectedYear: 2,
      expectedSeason: 'Spring',
    });

    const resolved = service.updateAction('game-1', action.id, 'realm-1', {
      role: 'gm',
      label: 'GM',
    }, {
      status: 'resolved',
      outcome: 'success',
      resolutionSummary: 'The raiders were found.',
    });

    expect(resolved.status).toBe('resolved');

    const event = db.select().from(schema.turnEvents)
      .where(eq(schema.turnEvents.actionId, action.id))
      .get();
    expect(event).toMatchObject({
      year: 2,
      season: 'Summer',
      kind: 'action_resolution',
    });

    sqlite.close();
  });

  it('returns read-only history scoped to the requested realm with comments attached', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);

    const action = service.createAction('game-1', 'realm-1', {
      kind: 'political',
      actionWords: ['Search'],
      description: 'Search for spies in the port.',
    });

    service.createComment('game-1', action.id, {
      role: 'player',
      label: 'Aster Player',
    }, 'We suspect activity near the docks.', 'realm-1');

    service.submitTurn('game-1', 'realm-1', {
      role: 'player',
      label: 'Aster Player',
    });

    db.update(schema.games).set({ currentSeason: 'Summer' }).where(eq(schema.games.id, 'game-1')).run();

    const history = service.getTurnHistory('game-1', 'realm-1');
    expect(history.history).toHaveLength(1);
    expect(history.history[0]).toMatchObject({
      realmId: 'realm-1',
      realmName: 'Aster',
    });
    expect(history.history[0].actions[0].comments[0].body).toContain('docks');

    sqlite.close();
  });
});
