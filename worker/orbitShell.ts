/**
 * The Orbit app shell flag (Track TM1), as public health reports it. The client decides per
 * account from `since` and the account's creation time (services/orbit/orbitFlag.ts).
 */
import type { Env } from './env';
import { flagEnabled } from './preprodFlags';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function orbitShellHealth(
  env: Pick<Env, 'ORBIT_SHELL' | 'ORBIT_SHELL_SINCE' | 'ORBIT_STAGE' | 'ORBIT_TELEGRAM' | 'ORBIT_ACTIVITY' | 'ORBIT_ANDROID' | 'ORBIT_RULES'>,
): { enabled: boolean; since: string | null; stage: boolean; telegram: boolean; android: boolean; rules: boolean } {
  const enabled = flagEnabled(env.ORBIT_SHELL);
  const since = String(env.ORBIT_SHELL_SINCE ?? '').trim();
  const dated = enabled && DAY_RE.test(since) && !Number.isNaN(Date.parse(`${since}T00:00:00Z`));
  // The stage (TM1.5) is a layer on Orbit: with the shell off it is off too.
  // Orbit in the Telegram Mini App and bot cards (TM2) is a layer on Orbit too.
  // The Android Orbit app (TM3) reads this one switch. It needs the activity feed it draws, and nothing else:
  // not the web shell and not the web's account-age day.
  const android = flagEnabled(env.ORBIT_ANDROID) && flagEnabled(env.ORBIT_ACTIVITY);
  return { enabled, since: dated ? since : null, stage: enabled && flagEnabled(env.ORBIT_STAGE), telegram: enabled && flagEnabled(env.ORBIT_TELEGRAM), android, rules: flagEnabled(env.ORBIT_RULES) };
}
