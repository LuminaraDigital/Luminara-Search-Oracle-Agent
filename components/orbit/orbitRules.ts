import {
  ACTION_TYPES,
  ACTION_TYPE_LABELS,
  DEFAULT_RULE_MODES,
  modeLabel,
  allowedModes,
  effectiveMode,
  isActionType,
  modeIsAllowed,
  type ActionType,
  type RuleMode,
} from '../../services/orbit/actionRules';

/**
 * The logic behind the Inbox Rules panel (Track TM3), kept free of React so tests can run it.
 * Which options a row offers comes from the same table the Worker enforces, so the panel never
 * offers Allow for publish, spend, send or delete.
 */

export type RulesMap = Record<ActionType, RuleMode>;

export interface RuleOption {
  mode: RuleMode;
  label: string;
}

export interface RuleRow {
  type: ActionType;
  label: string;
  help: string;
  mode: RuleMode;
  options: RuleOption[];
}

export function defaultRulesMap(): RulesMap {
  return { ...DEFAULT_RULE_MODES };
}

/** What the server sent, made safe: unknown types are dropped and a forbidden Allow reads as Ask. */
export function parseRules(body: unknown): RulesMap | null {
  if (!body || typeof body !== 'object') return null;
  const raw = (body as { rules?: unknown }).rules;
  if (!raw || typeof raw !== 'object') return null;
  const out = defaultRulesMap();
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isActionType(key)) out[key] = effectiveMode(key, value);
  }
  return out;
}

export function ruleRows(rules: RulesMap): RuleRow[] {
  return ACTION_TYPES.map((type) => ({
    type,
    label: ACTION_TYPE_LABELS[type].label,
    help: ACTION_TYPE_LABELS[type].help,
    mode: rules[type],
    options: allowedModes(type).map((mode) => ({ mode, label: modeLabel(type, mode) })),
  }));
}

export type RuleChange =
  | { ok: true; next: RulesMap; previous: RuleMode }
  | { ok: false; reason: 'not_offered' | 'unchanged' };

/** The optimistic step: the new map and the mode to go back to. A mode the server forbids is refused here too. */
export function beginChange(rules: RulesMap, type: ActionType, mode: RuleMode): RuleChange {
  if (!modeIsAllowed(type, mode)) return { ok: false, reason: 'not_offered' };
  if (rules[type] === mode) return { ok: false, reason: 'unchanged' };
  return { ok: true, next: { ...rules, [type]: mode }, previous: rules[type] };
}

/** A failed save puts the control back to what it was, whatever happened in between to other rows. */
export function revertChange(rules: RulesMap, type: ActionType, previous: RuleMode): RulesMap {
  return { ...rules, [type]: previous };
}

export function failureMessage(type: ActionType, previous: RuleMode): string {
  return `Could not save the rule for “${ACTION_TYPE_LABELS[type].label}”. It is back to “${modeLabel(type, previous)}”. Try again.`;
}

/** A saved answer applies to the row that was saved only; it may be older than a change made to another row since. */
export function applySavedRow(current: RulesMap, type: ActionType, fromServer: RulesMap): RulesMap {
  return { ...current, [type]: fromServer[type] };
}
