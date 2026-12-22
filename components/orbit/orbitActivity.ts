/**
 * Orbit (Track TM1) reads the Instant Audit's own crew events and nothing else: every crew
 * state, step and Work panel line below comes from an AgentActivityEvent that happened.
 */
import type { AgentActivityEvent, AgentRole } from '../../services/agentCore/types';
import { advanceAuditStep, AUDIT_STEPS } from '../../services/audit/auditProgress';

export type TeammateId = 'auditor' | 'fixer' | 'coach';
export type CrewState = 'resting' | 'working' | 'needs' | 'done';

export interface Teammate {
  id: TeammateId;
  name: string;
  /** One line, what this teammate does for the owner. */
  job: string;
}

/** What an audit does, said once wherever the website field is. */
export const AUDIT_PROMISE = 'Auditor reads it the way search and AI answer engines do, and shows you what stops them recommending you.';

/** The TM1 crew (plan section 4.2). Analyst and Prospector arrive in their own slices. */
export const TEAMMATES: readonly Teammate[] = [
  { id: 'auditor', name: 'Auditor', job: 'Finds what stops AI and search from recommending you, and shows the proof.' },
  { id: 'fixer', name: 'Fixer', job: 'Drafts fixes for what Auditor finds. Nothing goes live without your yes.' },
  { id: 'coach', name: 'Oracle', job: "Picks this week's one move and checks later whether it worked." },
];

export const TEAMMATE_NAMES = Object.fromEntries(TEAMMATES.map((t) => [t.id, t.name])) as Record<TeammateId, string>;

export const CREW_STATE_WORDS: Record<CrewState, string> = {
  resting: 'resting',
  working: 'working',
  needs: 'needs you',
  done: 'done',
};

/** Writing fixes is Fixer's job; every other step of an audit is Auditor's. */
export function teammateForRole(role: AgentRole): TeammateId {
  return role === 'remediation_architect' ? 'fixer' : 'auditor';
}

export type AuditPhase = 'idle' | 'running' | 'report' | 'no_report';

/** Each teammate's state from the audit's events and how the run ended. Coach has no part in an audit. */
export function crewStates(events: readonly AgentActivityEvent[], phase: AuditPhase): Record<TeammateId, CrewState> {
  const states: Record<TeammateId, CrewState> = { auditor: 'resting', fixer: 'resting', coach: 'resting' };
  if (phase === 'idle') return states;
  const seen = new Set(events.map((e) => teammateForRole(e.agentRole)));
  if (phase === 'running') {
    const last = events[events.length - 1];
    if (last) states[teammateForRole(last.agentRole)] = 'working';
    else states.auditor = 'working';
    return states;
  }
  if (phase === 'report') {
    states.auditor = 'done';
    if (seen.has('fixer')) states.fixer = 'done';
  }
  return states;
}

/** The step reached so far (0 to 3). Steps only move forward, as in the classic progress bar. */
export function stepReached(events: readonly AgentActivityEvent[]): number {
  return events.reduce((step, e) => advanceAuditStep(step, e.message), 0);
}

export const STEP_LABELS = AUDIT_STEPS;

export interface WorkLine {
  id: string;
  at: number;
  teammate: TeammateId;
  text: string;
  evidence?: string;
  failed: boolean;
  /** The audit step (0 to 3) the run had reached when this line arrived. */
  step: number;
}

/** Work panel lines, oldest first. A message repeated by the same teammate shows once. */
export function workLines(events: readonly AgentActivityEvent[]): WorkLine[] {
  const out: WorkLine[] = [];
  let step = 0;
  for (const e of events) {
    step = advanceAuditStep(step, e.message);
    const teammate = teammateForRole(e.agentRole);
    const text = e.message.trim();
    if (!text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.teammate === teammate && prev.text === text) continue;
    out.push({
      id: e.id,
      at: e.timestamp,
      teammate,
      text,
      evidence: e.evidenceSnippet?.trim() || undefined,
      failed: e.status === 'failed',
      step,
    });
  }
  return out;
}

/** The site's host for display ("acme.com"), or the input when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
