import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import * as schema from '@/db/schema';
import { createEconomyService } from '@/server/services/economy-service';
import { createTurnActionService } from '@/server/services/turn-action-service';
import { TurnActionError } from '@/server/services/turn-errors';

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
    initState: 'active',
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

  it('submits political, build and recruit actions without executing them', () => {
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
      expect.objectContaining({ kind: 'political', status: 'submitted' }),
      expect.objectContaining({ financialType: 'build', status: 'submitted' }),
      expect.objectContaining({ financialType: 'recruit', status: 'submitted' }),
    ]));
    expect(db.select().from(schema.buildings).all()).toEqual([]);
    expect(db.select().from(schema.troops).all()).toEqual([]);
    const realm = db.select().from(schema.realms).where(eq(schema.realms.id, 'realm-1')).get();
    expect(realm?.treasury).toBe(5000);

    sqlite.close();
  });

  it('resolves an unaffordable order as a visible failure during advance', () => {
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

    const submission = service.submitTurn('game-1', 'realm-1', { role: 'player', label: 'Aster Player' });
    expect(submission.actions[0].status).toBe('submitted');
    createEconomyService(db).advanceGameTurn('game-1');
    expect(db.select().from(schema.turnActions).where(eq(schema.turnActions.id, submission.actions[0].id)).get()).toMatchObject({
      status: 'resolved', outcome: 'failure', resolutionSummary: expect.stringContaining('cannot afford'),
    });

    const building = db.select().from(schema.buildings).where(eq(schema.buildings.settlementId, 'settlement-1')).get();
    expect(building).toBeUndefined();

    const realm = db.select().from(schema.realms).where(eq(schema.realms.id, 'realm-1')).get();
    expect(realm?.treasury).toBeGreaterThanOrEqual(1000);

    sqlite.close();
  });

  it('blocks advance for submitted political actions and voids unsubmitted drafts when unblocked', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);
    const economy = createEconomyService(db);
    const submitted = service.createAction('game-1', 'realm-1', {
      kind: 'political', actionWords: ['Declare'], description: 'Declare a holiday.',
    });
    service.submitTurn('game-1', 'realm-1', { role: 'player', label: 'Aster Player' });
    service.updateAction('game-1', submitted.id, 'realm-1', { role: 'gm', label: 'GM' }, { status: 'pending' });
    const draft = service.createAction('game-1', 'realm-2', {
      kind: 'financial', financialType: 'spending', cost: 100, description: 'Unsubmitted expenditure.',
    });
    expect(() => economy.advanceGameTurn('game-1')).toThrow(expect.objectContaining({
      status: 409, code: 'unresolved_political_actions', details: { actionIds: [submitted.id] },
    }));
    expect(db.select().from(schema.economicSnapshots).all()).toEqual([]);
    expect(db.select().from(schema.turnActions).where(eq(schema.turnActions.id, draft.id)).get()?.status).toBe('draft');
    service.updateAction('game-1', submitted.id, 'realm-1', { role: 'gm', label: 'GM' }, {
      status: 'resolved', outcome: 'success', resolutionSummary: 'Declared.',
    });
    economy.advanceGameTurn('game-1');
    expect(db.select().from(schema.turnActions).where(eq(schema.turnActions.id, draft.id)).get()).toMatchObject({
      status: 'resolved', outcome: 'void', resolutionSummary: expect.stringContaining('expired'),
    });
    expect(db.select().from(schema.economicEntries).all()).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ category: 'report-spending' }),
    ]));
    sqlite.close();
  });

  it('cannot advance before activation and applies queued spending after activation', () => {
    const { sqlite, db } = createTestDatabase();
    seedRealm(db);
    const service = createTurnActionService(db);
    const economy = createEconomyService(db);
    const spending = service.createAction('game-1', 'realm-1', {
      kind: 'financial', financialType: 'spending', cost: 375, description: 'Pay for a banquet.',
    });
    service.submitTurn('game-1', 'realm-1', { role: 'player', label: 'Aster Player' });
    expect(() => service.updateAction('game-1', spending.id, 'realm-1', { role: 'gm', label: 'GM' }, {
      status: 'resolved', outcome: 'success',
    })).toThrow(expect.objectContaining({ code: 'invalid_action_kind' }));

    db.update(schema.games).set({ initState: 'gm_world_setup' }).where(eq(schema.games.id, 'game-1')).run();
    expect(() => economy.advanceGameTurn('game-1')).toThrow(expect.objectContaining({ status: 409, code: 'game_not_active' }));
    expect(db.select().from(schema.economicSnapshots).all()).toEqual([]);
    db.update(schema.games).set({ initState: 'active' }).where(eq(schema.games.id, 'game-1')).run();
    economy.advanceGameTurn('game-1');
    expect(db.select().from(schema.economicEntries).where(eq(schema.economicEntries.category, 'report-spending')).all()).toEqual([
      expect.objectContaining({ realmId: 'realm-1', year: 2, season: 'Spring', amount: 375 }),
    ]);
    expect(db.select().from(schema.turnActions).where(eq(schema.turnActions.id, spending.id)).get()).toMatchObject({
      status: 'resolved', outcome: 'success',
    });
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

  it('starts a submitted building once and completes its original action and report', () => {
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
      status: 'submitted',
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
    economy.advanceGameTurn('game-1');
    economy.advanceGameTurn('game-1');
    expect(db.select().from(schema.buildings).where(eq(schema.buildings.type, 'Theatre')).all()).toEqual([
      expect.objectContaining({ constructionTurnsRemaining: 0, isOperational: true }),
    ]);
    expect(db.select().from(schema.turnReports).where(eq(schema.turnReports.id, submitted.report.id)).get()?.status).toBe('resolved');
    expect(db.select().from(schema.turnEvents).where(eq(schema.turnEvents.actionId, submitted.actions[0].id)).all()).toEqual([
      expect.objectContaining({ kind: 'construction_complete', realmId: 'realm-1' }),
    ]);

    sqlite.close();
  });

  it('constructs a submitted ship only at advance and links its completion', () => {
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

    expect(submitted.actions[0]).toMatchObject({ financialType: 'constructShip', status: 'submitted' });
    expect(db.select().from(schema.ships).all()).toEqual([]);
    createEconomyService(db).advanceGameTurn('game-1');
    expect(db.select().from(schema.turnActions).where(eq(schema.turnActions.id, submitted.actions[0].id)).get()).toMatchObject({
      status: 'resolved', outcome: 'success', cost: 250,
    });
    expect(db.select().from(schema.turnEvents).where(eq(schema.turnEvents.actionId, submitted.actions[0].id)).all()).toEqual([
      expect.objectContaining({ kind: 'ship_complete' }),
    ]);

    const ship = db.select().from(schema.ships).where(eq(schema.ships.realmId, 'realm-1')).get();
    expect(ship).toMatchObject({
      type: 'Galley',
      constructionSettlementId: 'settlement-1',
      constructionTurnsRemaining: 0,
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

  it('blocks advancement until the GM resolves pending political actions', () => {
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

    const turn = { expectedYear: 2, expectedSeason: 'Spring' } as const;
    expect(() => economy.advanceGameTurn('game-1', turn)).toThrow('Resolve submitted political actions before advancing.');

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
      season: 'Spring',
      kind: 'action_resolution',
    });
    expect(economy.advanceGameTurn('game-1', turn)).toMatchObject({ season: 'Summer' });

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
