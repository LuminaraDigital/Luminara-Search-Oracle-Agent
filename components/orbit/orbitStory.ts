/**
 * The Work panel as a story (stage only): the audit's own events grouped under its four steps.
 * Each chapter's sentence is counted and quoted from the events in it (who sent them, how many,
 * how many failed or carried evidence, and the latest message, word for word, cut short when long). Nothing is
 * written for effect, and a step with no events says so.
 */
import type { AgentActivityEvent } from '../../services/agentCore/types';
import { STEP_LABELS, TEAMMATE_NAMES, stepReached, workLines, type AuditPhase, type WorkLine } from './orbitActivity';
import { dayLabel, stepsDone } from './orbitStage';

export type ChapterState = 'done' | 'now' | 'stopped' | 'todo';

export const CHAPTER_STATE_WORDS: Record<ChapterState, string> = {
  done: 'done',
  now: 'in progress',
  stopped: 'stopped here',
  todo: 'not started',
};

export interface Chapter {
  step: number;
  label: string;
  state: ChapterState;
  lines: WorkLine[];
  /** One sentence from the chapter's own events. Null for a step the run has not reached. */
  summary: string | null;
  /** When the chapter's latest event arrived. Null with no events (or no usable timestamp). */
  at: number | null;
}

/** The longest quote a summary carries. The whole message is one "Show detail" away. */
const QUOTE_MAX = 140;

/** The message as sent, cut at a word when it is long. */
function quoted(text: string): string {
  if (text.length <= QUOTE_MAX) return text;
  const cut = text.slice(0, QUOTE_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), QUOTE_MAX - 30)).trimEnd()}…`;
}

/** The sentence for a chapter with events: every part is a count of them or a quote from them. */
export function chapterSummary(lines: readonly WorkLine[]): string {
  const who = [...new Set(lines.map((l) => TEAMMATE_NAMES[l.teammate]))].join(' and ');
  const failed = lines.filter((l) => l.failed).length;
  const evidence = lines.filter((l) => l.evidence).length;
  const notes = [failed > 0 ? `${failed} failed` : '', evidence > 0 ? `${evidence} with evidence` : ''].filter(Boolean).join(', ');
  const latest = quoted(lines[lines.length - 1].text);
  if (lines.length === 1) return `${who} sent one update${notes ? ` (${notes})` : ''}: "${latest}"`;
  return `${who} sent ${lines.length} updates${notes ? ` (${notes})` : ''}, the latest "${latest}"`;
}

/** The four steps as chapters, in order, each with the lines that arrived while the run was on it. */
export function chapters(events: readonly AgentActivityEvent[], phase: AuditPhase): Chapter[] {
  const lines = workLines(events);
  const done = stepsDone(events, phase);
  const reached = stepReached(events);
  return STEP_LABELS.map((label, step): Chapter => {
    const own = lines.filter((l) => l.step === step);
    const state: ChapterState = step < done ? 'done'
      : phase === 'running' && step === reached ? 'now'
      : own.length > 0 ? 'stopped' : 'todo';
    const last = own[own.length - 1];
    const summary = own.length > 0 ? chapterSummary(own)
      : state === 'todo' ? null
      : state === 'now' ? 'No update has arrived for this step yet.'
      : 'No updates arrived for this step.';
    return { step, label, state, lines: own, summary, at: last && Number.isFinite(last.at) && last.at > 0 ? last.at : null };
  });
}

/** How long ago, in words: one per chapter, in place of a clock time on every line. */
export function relativeTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return dayLabel(at);
}
