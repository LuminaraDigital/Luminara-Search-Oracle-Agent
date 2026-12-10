/**
 * The Orbit app shell flag (Track TM1), as public health reports it. The client decides per
 * account from `since` and the account's creation time (services/orbit/orbitFlag.ts).
 */
import type { Env } from './env';
import { flagEnabled } from './preprodFlags';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function orbitShellHealth(
  env: Pick<Env, 'ORBIT_SHELL' | 'ORBIT_SHELL_SINCE' | 'ORBIT_STAGE'>,
): { enabled: boolean; since: string | null; stage: boolean } {
  const enabled = flagEnabled(env.ORBIT_SHELL);
  const since = String(env.ORBIT_SHELL_SINCE ?? '').trim();
  const dated = enabled && DAY_RE.test(since) && !Number.isNaN(Date.parse(`${since}T00:00:00Z`));
  // The stage (TM1.5) is a layer on Orbit: with the shell off it is off too.
  return { enabled, since: dated ? since : null, stage: enabled && flagEnabled(env.ORBIT_STAGE) };
}
