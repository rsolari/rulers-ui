import { and, eq, inArray } from 'drizzle-orm';
import { type DatabaseExecutor } from '@/db';
import { actionComments, realms, turnActions, turnEventAudiences, turnEvents, turnReports } from '@/db/schema';
import { compareTurns } from '@/domain/constants';
import type { ReportStatus, Season } from '@/domain/types';
import type { ActionCommentRecord, TurnActionRecord, TurnEventRecord, TurnReportBundle, TurnReportRecord } from '@/types/turn';
import { mapEventAudiences, serializeAction, serializeComment, serializeEvent } from '@/server/services/turn-projections';

export type TurnReportRow = typeof turnReports.$inferSelect;
type TurnActionRow = typeof turnActions.$inferSelect;
type ActionCommentRow = typeof actionComments.$inferSelect;

export function sortTurnsDescending(a: { year: number; season: Season }, b: { year: number; season: Season }) {
  return compareTurns(b, a);
}

export function serializeReport(report: TurnReportRow | null): TurnReportRecord | null {
  if (!report) return null;

  return {
    id: report.id,
    gameId: report.gameId,
    realmId: report.realmId,
    year: report.year,
    season: report.season as Season,
    status: report.status as ReportStatus,
    gmNotes: report.gmNotes ?? null,
  };
}

export function mapCommentsByAction(commentRows: ActionCommentRow[]) {
  const byAction = new Map<string, ActionCommentRecord[]>();

  for (const comment of commentRows) {
    const existing = byAction.get(comment.actionId) ?? [];
    existing.push(serializeComment(comment));
    byAction.set(comment.actionId, existing);
  }

  for (const comments of byAction.values()) {
    comments.sort((a, b) => {
      const left = a.createdAt ? Date.parse(a.createdAt) : 0;
      const right = b.createdAt ? Date.parse(b.createdAt) : 0;
      return left - right;
    });
  }

  return byAction;
}

export type TurnEventRow = typeof turnEvents.$inferSelect;

export function loadBundlesForReports(
  realmRows: Array<typeof realms.$inferSelect>,
  reportRows: TurnReportRow[],
  actionRows: TurnActionRow[],
  commentRows: ActionCommentRow[],
  eventRows: TurnEventRow[] = [],
  audienceRows: Array<typeof turnEventAudiences.$inferSelect> = [],
): TurnReportBundle[] {
  const reportByRealm = new Map<string, TurnReportRow>();
  for (const report of reportRows) {
    reportByRealm.set(report.realmId, report);
  }

  const commentsByAction = mapCommentsByAction(commentRows);
  const actionsByReport = new Map<string, TurnActionRecord[]>();
  for (const action of actionRows) {
    const existing = actionsByReport.get(action.turnReportId) ?? [];
    existing.push(serializeAction(action, commentsByAction.get(action.id) ?? []));
    actionsByReport.set(action.turnReportId, existing);
  }

  for (const actions of actionsByReport.values()) {
    actions.sort((left, right) => left.sortOrder - right.sortOrder || left.createdAt!.localeCompare(right.createdAt!));
  }

  const audiencesByEvent = mapEventAudiences(audienceRows);
  const eventsByRealm = new Map<string, TurnEventRecord[]>();
  for (const event of eventRows) {
    const audienceRealmIds = audiencesByEvent.get(event.id) ?? (event.realmId ? [event.realmId] : []);
    const serialized = serializeEvent(event, audienceRealmIds);
    for (const audienceRealmId of audienceRealmIds) {
      const existing = eventsByRealm.get(audienceRealmId) ?? [];
      existing.push(serialized);
      eventsByRealm.set(audienceRealmId, existing);
    }
  }

  return realmRows.map((realm) => {
    const report = reportByRealm.get(realm.id) ?? null;
    return {
      realmId: realm.id,
      realmName: realm.name,
      report: serializeReport(report),
      actions: report ? (actionsByReport.get(report.id) ?? []) : [],
      events: eventsByRealm.get(realm.id) ?? [],
    };
  });
}

export function loadTurnBundles(
  database: DatabaseExecutor,
  gameId: string,
  year: number,
  season: Season,
  realmId?: string,
) {
  const realmQuery = realmId
    ? database.select().from(realms).where(and(eq(realms.gameId, gameId), eq(realms.id, realmId)))
    : database.select().from(realms).where(eq(realms.gameId, gameId));
  const realmRows = realmQuery.all();

  if (realmRows.length === 0) {
    return [];
  }

  const realmIds = realmRows.map((realm) => realm.id);
  const reportRows = database
    .select()
    .from(turnReports)
    .where(and(
      eq(turnReports.gameId, gameId),
      inArray(turnReports.realmId, realmIds),
      eq(turnReports.year, year),
      eq(turnReports.season, season),
    ))
    .all();

  const reportIds = reportRows.map((report) => report.id);
  const actionRows = reportIds.length > 0
    ? database.select().from(turnActions).where(and(
      eq(turnActions.gameId, gameId), inArray(turnActions.realmId, realmIds), inArray(turnActions.turnReportId, reportIds),
    )).all()
    : [];
  const actionIds = actionRows.map((action) => action.id);
  const commentRows = actionIds.length > 0
    ? database.select().from(actionComments).where(inArray(actionComments.actionId, actionIds)).all()
    : [];

  const eventConditions = [
    eq(turnEvents.gameId, gameId),
    eq(turnEvents.year, year),
    eq(turnEvents.season, season),
  ];
  const eventRows = database.select().from(turnEvents).where(and(...eventConditions)).all();
  const eventIds = eventRows.map((event) => event.id);
  const audienceRows = eventIds.length > 0
    ? database.select().from(turnEventAudiences).where(inArray(turnEventAudiences.eventId, eventIds)).all()
    : [];

  return loadBundlesForReports(realmRows, reportRows, actionRows, commentRows, eventRows, audienceRows);
}
