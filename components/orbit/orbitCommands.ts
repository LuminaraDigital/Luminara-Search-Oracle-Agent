/**
 * Orbit command bar (Track TM1.5): what a typed line or a slash chip means. Every move here
 * routes to something that exists today: an Instant Audit of a pasted site, the Work panel, or
 * the classic tools through the shell's own `onOpenClassic`. `@teammate` mentions and voice are
 * left out on purpose (no teammate threads exist yet; voice is decision D6).
 */
import { validateAuditTargetUrl } from '../../services/audit/auditTargetUrl';
import type { TeammateId } from './orbitActivity';

export type ChipId = 'audit' | 'fix' | 'plan' | 'watch';

export const CHIPS: ReadonlyArray<{ id: ChipId; label: string; teammate: TeammateId }> = [
  { id: 'audit', label: '/audit a competitor', teammate: 'auditor' },
  { id: 'fix', label: '/fix the top issue', teammate: 'fixer' },
  { id: 'plan', label: '/plan my week', teammate: 'coach' },
  { id: 'watch', label: '/watch live', teammate: 'auditor' },
];

export type Command =
  | { kind: 'empty' }
  | { kind: 'audit'; url: string }
  | { kind: 'fix' }
  | { kind: 'plan' }
  | { kind: 'watch' }
  | { kind: 'problem'; message: string };

export const UNKNOWN_MOVE_MESSAGE = 'I do not know that move. Try /audit, /fix, /plan or /watch, or paste a website.';
export const AUDIT_NEEDS_SITE_MESSAGE = 'Paste the website to audit after /audit.';

/** A typed line or a pasted link, as a move. A bare address is an audit; nothing else is guessed. */
export function parseCommand(input: string): Command {
  const text = input.trim();
  if (!text) return { kind: 'empty' };
  if (text.startsWith('/')) {
    const [word, ...rest] = text.slice(1).split(/\s+/);
    const arg = rest.join(' ').trim();
    switch (word.toLowerCase()) {
      case 'audit': {
        if (!arg) return { kind: 'problem', message: AUDIT_NEEDS_SITE_MESSAGE };
        const err = validateAuditTargetUrl(arg);
        return err ? { kind: 'problem', message: err } : { kind: 'audit', url: arg };
      }
      case 'fix': return { kind: 'fix' };
      case 'plan': return { kind: 'plan' };
      case 'watch': return { kind: 'watch' };
      default: return { kind: 'problem', message: UNKNOWN_MOVE_MESSAGE };
    }
  }
  const err = validateAuditTargetUrl(text);
  return err ? { kind: 'problem', message: err } : { kind: 'audit', url: text };
}

/** Whose face the bar wears: the teammate the line is for. A pasted link is Auditor's. */
export function answeringTeammate(input: string): TeammateId {
  const word = input.trim().toLowerCase().match(/^\/(\w+)/)?.[1];
  if (word === 'fix') return 'fixer';
  if (word === 'plan') return 'coach';
  return 'auditor';
}

/** The text a chip puts in the bar. Only /audit needs more from the owner, so only it waits for a site. */
export function chipNeedsInput(id: ChipId): boolean {
  return id === 'audit';
}
