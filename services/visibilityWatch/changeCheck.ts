/** Plain comparison of site-check signals. A fetch that was not measured is not a change. */

export type SignalStatus = 'pass' | 'fail' | 'not_measured';

export type WatchSignal = {
  id: string;
  status: SignalStatus;
};

export type WatchFix = {
  id: string;
  title: string;
  detail: string;
};

export type SignalRead = {
  signals: WatchSignal[];
  fixes: WatchFix[];
};

export type SignalChange = {
  id: string;
  from: 'pass' | 'fail';
  to: 'pass' | 'fail';
};

export type SignalDiff =
  | { kind: 'baseline'; snapshot: WatchSignal[] }
  | { kind: 'unchanged'; snapshot: WatchSignal[] }
  | { kind: 'changed'; snapshot: WatchSignal[]; changes: SignalChange[] };

const ID_RE = /^[a-z0-9_]{1,64}$/;

function isStatus(value: string): value is SignalStatus {
  return value === 'pass' || value === 'fail' || value === 'not_measured';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeSignals(input: readonly WatchSignal[]): WatchSignal[] {
  const byId = new Map<string, WatchSignal>();
  for (const signal of input) {
    const id = signal.id.trim().toLowerCase();
    if (!ID_RE.test(id) || !isStatus(signal.status)) continue;
    byId.set(id, { id, status: signal.status });
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Stored snapshot JSON. A bad payload is an empty snapshot, which cannot invent a flip. */
export function parseStoredSignals(raw: string): WatchSignal[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const signals: WatchSignal[] = [];
  for (const item of parsed) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.status !== 'string' || !isStatus(item.status)) continue;
    signals.push({ id: item.id, status: item.status });
  }
  return normalizeSignals(signals);
}

function measured(signals: readonly WatchSignal[]): Map<string, 'pass' | 'fail'> {
  const out = new Map<string, 'pass' | 'fail'>();
  for (const signal of signals) {
    if (signal.status === 'pass' || signal.status === 'fail') out.set(signal.id, signal.status);
  }
  return out;
}

function mergeSnapshot(previous: readonly WatchSignal[] | null, current: readonly WatchSignal[]): WatchSignal[] {
  const prev = new Map((previous ?? []).map((signal) => [signal.id, signal]));
  const ids = new Set<string>([...prev.keys(), ...current.map((signal) => signal.id)]);
  const merged: WatchSignal[] = [];
  for (const id of [...ids].sort()) {
    const fresh = current.find((signal) => signal.id === id);
    const old = prev.get(id);
    if (fresh && fresh.status !== 'not_measured') merged.push(fresh);
    else if (old) merged.push(old);
    else if (fresh) merged.push(fresh);
  }
  return merged;
}

/**
 * First snapshot is a baseline. After that, only a pass/fail flip on the same id counts.
 * not_measured keeps the last measured status so a blocked fetch does not open an inbox item.
 */
export function diffSignals(previous: WatchSignal[] | null, current: readonly WatchSignal[]): SignalDiff {
  const next = normalizeSignals(current);
  const prior = previous === null ? null : normalizeSignals(previous);
  const snapshot = mergeSnapshot(prior, next);
  if (prior === null) return { kind: 'baseline', snapshot };
  const before = measured(prior);
  const after = measured(next);
  const changes: SignalChange[] = [];
  for (const [id, to] of after) {
    const from = before.get(id);
    if (!from || from === to) continue;
    changes.push({ id, from, to });
  }
  changes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (changes.length === 0) return { kind: 'unchanged', snapshot };
  return { kind: 'changed', snapshot, changes };
}

export function plainProposal(changes: readonly SignalChange[], fixes: readonly WatchFix[]): string {
  const flips = changes.map((change) => `${change.id}: ${change.from} to ${change.to}`).join('; ');
  const fixText = fixes
    .slice(0, 3)
    .map((fix) => `${fix.title}. ${fix.detail}`.trim())
    .filter(Boolean)
    .join(' ');
  const text = fixText ? `${flips}. ${fixText}` : flips;
  return cleanProposal(text);
}

function withoutControls(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    out += code < 32 || code === 127 ? ' ' : char;
  }
  return out;
}

export function cleanProposal(text: string): string {
  return withoutControls(text).replace(/\s+/g, ' ').trim().slice(0, 480);
}
