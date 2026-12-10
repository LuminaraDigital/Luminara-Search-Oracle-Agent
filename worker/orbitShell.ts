/**
 * The Orbit app shell flag (Track TM1), as public health reports it. The client decides per
 * account from `since` and the account's creation time (services/orbit/orbitFlag.ts).
 */
import type { Env } from './env';
import { flagEnabled } from './preprodFlags';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function orbitShellHealth(
  env: Pick<Env, 'ORBIT_SHELL' | 'ORBIT_SHELL_SINCE' | 'ORBIT_RULES'>,
): { enabled: boolean; since: string | null; rules: boolean } {
  const enabled = flagEnabled(env.ORBIT_SHELL);
  const since = String(env.ORBIT_SHELL_SINCE ?? '').trim();
  return {
    enabled,
    since: enabled && DAY_RE.test(since) && !Number.isNaN(Date.parse(`${since}T00:00:00Z`)) ? since : null,
    // Per-project approval rules (Track TM3). Independent of the shell flag.
    rules: flagEnabled(env.ORBIT_RULES),
  };
}
