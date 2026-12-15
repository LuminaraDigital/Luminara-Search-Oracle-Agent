import {
  ACTION_TYPES,
  ACTION_TYPE_LABELS,
  modeLabel,
  allowedModes,
  modeIsAllowed,
  modesFromEntries,
  type ActionType,
  type RuleMap,
  type RuleMode,
} from '../../services/orbit/actionRules';

/**
 * The logic behind the Inbox Rules panel (Track TM3), kept free of React so tests can run it.
 * Which options a row offers comes from the same table the Worker enforces, so the panel never
 * offers Allow for publish, spend, send or delete.
 */

interface RuleOption {
  mode: RuleMode;
  label: string;
}

interface RuleRow {
  type: ActionType;
  label: string;
  help: string;
  mode: RuleMode;
  options: RuleOption[];
}

/** What the server sent, made safe: unknown types are dropped and a forbidden Allow reads as Ask. */
export function parseRules(body: unknown): RuleMap | null {
  if (!body || typeof body !== 'object') return null;
  const raw = (body as { rules?: unknown }).rules;
  if (!raw || typeof raw !== 'object') return null;
  return modesFromEntries(Object.entries(raw as Record<string, unknown>));
}

export function ruleRows(rules: RuleMap): RuleRow[] {
  return ACTION_TYPES.map((type) => ({
    type,
    label: ACTION_TYPE_LABELS[type].label,
    help: ACTION_TYPE_LABELS[type].help,
    mode: rules[type],
    options: allowedModes(type).map((mode) => ({ mode, label: modeLabel(type, mode) })),
  }));
}

type RuleChange =
  | { ok: true; next: RuleMap; previous: RuleMode }
  | { ok: false; reason: 'not_offered' | 'unchanged' };

/** The optimistic step: the new map and the mode to go back to. A mode the server forbids is refused here too. */
export function beginChange(rules: RuleMap, type: ActionType, mode: RuleMode): RuleChange {
  if (!modeIsAllowed(type, mode)) return { ok: false, reason: 'not_offered' };
  if (rules[type] === mode) return { ok: false, reason: 'unchanged' };
  return { ok: true, next: { ...rules, [type]: mode }, previous: rules[type] };
}

/** A failed save puts the control back to what it was, whatever happened in between to other rows. */
export function revertChange(rules: RuleMap, type: ActionType, previous: RuleMode): RuleMap {
  return { ...rules, [type]: previous };
}

export function failureMessage(type: ActionType, previous: RuleMode): string {
  return `Could not save the rule for “${ACTION_TYPE_LABELS[type].label}”. It is back to “${modeLabel(type, previous)}”. Try again.`;
}

/** A saved answer applies to the row that was saved only; it may be older than a change made to another row since. */
export function applySavedRow(current: RuleMap, type: ActionType, fromServer: RuleMap): RuleMap {
  return { ...current, [type]: fromServer[type] };
}
