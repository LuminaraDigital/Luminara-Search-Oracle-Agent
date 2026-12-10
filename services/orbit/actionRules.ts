/**
 * Approval rules per project (Track TM3, plan 4.3): the six action types, the three modes and the
 * one place that says which modes are allowed. Pure, no imports, so the Worker (governance and the
 * rules route) and the app (the Rules panel) read the same table and cannot drift apart.
 *
 * Rules can only tighten. Publish, spend, send and delete can be moved to Block, never to Allow
 * (owner decision D4). That is enforced where a rule is written AND where it is read: a stored row
 * that says Allow for one of those four is treated as Ask.
 */

export const ACTION_TYPES = ['read', 'draft', 'publish', 'spend', 'send', 'delete'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export const RULE_MODES = ['allow', 'ask', 'block'] as const;
export type RuleMode = (typeof RULE_MODES)[number];

/** Strictness order: a higher number is stricter. */
const STRICTNESS: Record<RuleMode, number> = { allow: 0, ask: 1, block: 2 };

/** The mode used when a project has no row for the type. */
export const DEFAULT_RULE_MODES: Readonly<Record<ActionType, RuleMode>> = {
  read: 'allow',
  draft: 'allow',
  publish: 'ask',
  spend: 'ask',
  send: 'ask',
  delete: 'ask',
};

/** One mode per action type. */
export type RuleMap = Record<ActionType, RuleMode>;

export function defaultRuleMap(): RuleMap {
  return { ...DEFAULT_RULE_MODES };
}

/** Types that may never be set to Allow (D4). */
export const NEVER_ALLOW: readonly ActionType[] = ['publish', 'spend', 'send', 'delete'];

export function isActionType(value: unknown): value is ActionType {
  return typeof value === 'string' && (ACTION_TYPES as readonly string[]).includes(value);
}

export function isRuleMode(value: unknown): value is RuleMode {
  return typeof value === 'string' && (RULE_MODES as readonly string[]).includes(value);
}

/** The modes a person may choose for a type. Allow is offered for read and draft only. */
export function allowedModes(type: ActionType): readonly RuleMode[] {
  return NEVER_ALLOW.includes(type) ? ['ask', 'block'] : ['allow', 'ask', 'block'];
}

/** True when a write of this mode for this type is permitted. */
export function modeIsAllowed(type: ActionType, mode: unknown): mode is RuleMode {
  return isRuleMode(mode) && allowedModes(type).includes(mode);
}

/**
 * The mode that applies, given what is stored (or nothing). A missing, unknown or forbidden value
 * (Allow on a never-allow type) falls back: Ask for the four risky types, the default for the rest.
 */
export function effectiveMode(type: ActionType, stored: unknown): RuleMode {
  if (isRuleMode(stored) && modeIsAllowed(type, stored)) return stored;
  return NEVER_ALLOW.includes(type) ? 'ask' : DEFAULT_RULE_MODES[type];
}

/**
 * Effective modes for every type from (type, mode) pairs, as rows or a server answer carry them.
 * An unknown type is ignored; a missing, unknown or forbidden mode reads as effectiveMode says.
 */
export function modesFromEntries(entries: Iterable<readonly [unknown, unknown]>): RuleMap {
  const out = defaultRuleMap();
  for (const [type, mode] of entries) {
    if (isActionType(type)) out[type] = effectiveMode(type, mode);
  }
  return out;
}

/** The stricter of two modes. */
export function stricterMode(a: RuleMode, b: RuleMode): RuleMode {
  return STRICTNESS[a] >= STRICTNESS[b] ? a : b;
}

/** Plain-English label for each type, as the Rules panel shows it. */
export const ACTION_TYPE_LABELS: Readonly<Record<ActionType, { label: string; help: string }>> = {
  read: { label: 'Read and audit', help: 'Look at your site, reports and saved notes.' },
  draft: { label: 'Draft a fix', help: 'Write a draft that is not published anywhere.' },
  publish: { label: 'Publish to your website', help: 'Change something your visitors can see.' },
  spend: {
    label: 'Spend paid credits or ad money',
    help: 'Use paid research credits or a paid crawler. Ask means your budget: calls run until it is reached, then you are asked. Free and own-key calls never ask. Block does not cover opening a hosted browser page to look at it.',
  },
  send: { label: 'Send email or messages', help: 'Contact someone or act on another site.' },
  delete: { label: 'Delete anything', help: 'Remove or close something.' },
};

const RULE_MODE_LABELS: Readonly<Record<RuleMode, string>> = {
  allow: 'Allow',
  ask: 'Ask me first',
  block: 'Block',
};

/** The label for one choice. For spend, Ask is the budget ceiling that already exists, not a prompt on every call. */
export function modeLabel(type: ActionType, mode: RuleMode): string {
  return type === 'spend' && mode === 'ask' ? 'Ask when your budget is reached' : RULE_MODE_LABELS[mode];
}
