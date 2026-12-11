/**
 * Orbit stage (Track TM1.5): the pure rules behind Home's mission-control stage, the Work panel's
 * "This week, together" tiles and the receipt seal. Everything here reads state the app already
 * has (the audit's crew events, pending action requests, stored audits and the findings board).
 * Nothing is written for effect: no line, count or hand-off exists unless a real row or event does.
 */
import type { AgentActivityEvent } from '../../services/agentCore/types';
import { CREW_STATE_WORDS, STEP_LABELS, TEAMMATES, stepReached, workLines, type AuditPhase, type CrewState, type TeammateId } from './orbitActivity';

/** Steps finished so far: a report covers every step, otherwise the step the events reached. */
export function stepsDone(events: readonly AgentActivityEvent[], phase: AuditPhase): number {
  if (phase === 'report') return STEP_LABELS.length;
  if (phase === 'idle') return 0;
  return stepReached(events);
}

/** Open requests need the owner's OK, which outranks whatever else Fixer is doing. */
export function stageCrewStates(
  states: Record<TeammateId, CrewState>,
  pendingCount: number,
): Record<TeammateId, CrewState> {
  return pendingCount > 0 ? { ...states, fixer: 'needs' } : states;
}

/**
 * One speech line per teammate, only where state backs it: the working teammate says its latest
 * step, Auditor says it handed over once Fixer took the work, a finished run says so, and open
 * requests are Fixer's. Coach has no activity source today, so Coach never speaks.
 */
export function stageSpeech(
  events: readonly AgentActivityEvent[],
  phase: AuditPhase,
  pendingCount: number,
): Partial<Record<TeammateId, string>> {
  const out: Partial<Record<TeammateId, string>> = {};
  const lines = workLines(events);
  const last = lines[lines.length - 1];
  if (phase === 'idle') out.auditor = 'Give me your website and I will start.';
  if (phase === 'running') {
    if (last) out[last.teammate] = last.text;
    else out.auditor = 'Starting.';
    if (last?.teammate === 'fixer' && lines.some((l) => l.teammate === 'auditor')) out.auditor = 'Handed what I found to Fixer.';
  }
  if (phase === 'report') {
    out.auditor = 'The report is ready.';
    if (lines.some((l) => l.teammate === 'fixer')) out.fixer = 'My fixes are in the report.';
  }
  if (phase === 'no_report') out.auditor = 'I could not finish a report this time.';
  if (pendingCount > 0) {
    out.fixer = `${pendingCount === 1 ? 'One thing needs' : `${pendingCount} things need`} your OK.`;
  }
  return out;
}

export interface Handoff {
  /** The id of the event where the new teammate took over: one comet per hand-off. */
  id: string;
  from: TeammateId;
  to: TeammateId;
}

/** Every time the crew's event stream moves from one teammate to another. */
export function handoffs(events: readonly AgentActivityEvent[]): Handoff[] {
  const lines = workLines(events);
  const out: Handoff[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].teammate !== lines[i - 1].teammate) out.push({ id: lines[i].id, from: lines[i - 1].teammate, to: lines[i].teammate });
  }
  return out;
}

/** The hand-off happening now: a running audit whose newest line is the new teammate's first. */
export function liveHandoff(events: readonly AgentActivityEvent[], phase: AuditPhase): Handoff | null {
  if (phase !== 'running') return null;
  const lines = workLines(events);
  const newest = lines[lines.length - 1];
  const found = handoffs(events).pop();
  return newest && found && found.id === newest.id ? found : null;
}

const TEAMMATE_NAMES = Object.fromEntries(TEAMMATES.map((t) => [t.id, t.name])) as Record<TeammateId, string>;

/**
 * The polite live-region sentence. It changes only when something the owner should hear changes:
 * a teammate's state (or the count waiting on them), a hand-off, or how the run ended. Per-step
 * text is never in it, so a busy audit does not talk over a screen reader.
 */
export function stageLiveLine(
  states: Record<TeammateId, CrewState>,
  extra: { pendingCount: number; handoff: Handoff | null; phase: AuditPhase },
): string {
  const parts = (Object.keys(TEAMMATE_NAMES) as TeammateId[]).map((id) => {
    const waiting = id === 'fixer' && states.fixer === 'needs' && extra.pendingCount > 0 ? `, ${extra.pendingCount} waiting` : '';
    return `${TEAMMATE_NAMES[id]}, ${CREW_STATE_WORDS[states[id]]}${waiting}.`;
  });
  if (extra.handoff) parts.push(`${TEAMMATE_NAMES[extra.handoff.from]} handed over to ${TEAMMATE_NAMES[extra.handoff.to]}.`);
  if (extra.phase === 'report') parts.push('The report is ready.');
  if (extra.phase === 'no_report') parts.push('There is no report this time.');
  return parts.join(' ');
}

/* ---- "This week, together" ---- */

export interface WeekTile {
  id: 'fixes' | 'audits' | 'answers';
  label: string;
  /** null: no stored row backs a count, so the tile reads "not measured". Never a celebrated 0. */
  value: number | null;
}

interface StoredAudit {
  measuredAt: number;
  savedView?: { mentions?: { total: number } | null };
}
type StoredBoard = Record<string, Array<{ status?: string; doneOn?: string }>>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Sydney calendar day (YYYY-MM-DD), the day the findings board stamps `doneOn` with. */
function sydneyDay(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/** The findings board from localStorage, or an empty board when it is missing or damaged. */
export function parseFindingsBoard(raw: string | null): StoredBoard {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as StoredBoard) : {};
  } catch {
    return {};
  }
}

/** Counts from stored rows in the last seven days. A count of nothing is `null`, not 0. */
export function weekTiles(input: { audits: readonly StoredAudit[]; board: StoredBoard; now: number }): WeekTile[] {
  const { audits, board, now } = input;
  const since = sydneyDay(now - 6 * DAY_MS);
  const fixes = Object.values(board).reduce((sum, rows) => {
    if (!Array.isArray(rows)) return sum;
    return sum + rows.filter((r) => r?.status === 'done' && typeof r.doneOn === 'string' && r.doneOn >= since).length;
  }, 0);
  const thisWeek = audits.filter((a) => a.measuredAt > now - 7 * DAY_MS && a.measuredAt <= now);
  const answered = thisWeek.reduce((sum, a) => sum + (a.savedView?.mentions && a.savedView.mentions.total > 0 ? a.savedView.mentions.total : 0), 0);
  const orNull = (n: number) => (n > 0 ? n : null);
  return [
    { id: 'fixes', label: 'Fixes marked done', value: orNull(fixes) },
    { id: 'audits', label: 'Audits run', value: orNull(thisWeek.length) },
    { id: 'answers', label: 'AI answers checked', value: orNull(answered) },
  ];
}

/* ---- Receipt seal ---- */

export function dayLabel(when: string | number): string {
  const d = new Date(when);
  return Number.isNaN(d.getTime()) ? String(when) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * What the foil seal states: the day, and the checks the run made (every page read and every
 * source cited). A run that measured neither states only the day.
 */
export function sealFields(receipt: { checkedAt: string; pagesRead: number; sources: { length: number } }): { date: string; checks: number | null } {
  const checks = Math.max(0, receipt.pagesRead) + receipt.sources.length;
  return { date: dayLabel(receipt.checkedAt), checks: checks > 0 ? checks : null };
}

/** Where each teammate sits across the stage in percent: the comet travels between these. */
export const STAGE_X: Record<TeammateId, number> = { auditor: 16.67, fixer: 50, coach: 83.33 };
