/**
 * Who gets the Orbit app shell (Track TM1). The Worker flag is the kill switch: off means
 * nobody, whatever else is set. On the web, with the flag on, accounts created on or after `since` get
 * Orbit, and anyone can opt in with ?orbit=1 or out with ?orbit=0 (also the shell's "Switch to classic").
 *
 * Inside the Telegram Mini App (TM2) Orbit needs the Worker's separate `telegram` flag too. Account age
 * cannot be read there: a Telegram session carries no creation time (the signed token holds the user id,
 * name and expiry only), so inside Telegram the flags alone decide, and `since` does not apply.
 * ?orbit=0 still opts out, and ?orbit=1 still opts in.
 */

export type OrbitChoice = 'on' | 'off' | null;

export const ORBIT_CHOICE_KEY = 'lx_orbit';

export interface OrbitInputs {
  /** `/api/health` `orbit`, absent on older Workers. */
  health: { enabled: boolean; since: string | null; stage?: boolean; telegram?: boolean } | undefined;
  inTelegram: boolean;
  signedIn: boolean;
  /** Firebase `user.metadata.creationTime` in ms, or null when unknown. */
  accountCreatedMs: number | null;
  choice: OrbitChoice;
}

export function orbitEligible({ health, inTelegram, signedIn, accountCreatedMs, choice }: OrbitInputs): boolean {
  if (!health?.enabled || !signedIn) return false;
  if (inTelegram && !health.telegram) return false;
  if (choice === 'off') return false;
  if (choice === 'on') return true;
  if (inTelegram) return true;
  if (!health.since || accountCreatedMs === null) return false;
  return accountCreatedMs >= Date.parse(`${health.since}T00:00:00Z`);
}

/**
 * Orbit is on (or this device opted in) but the answer is not in yet: the app shows a loader
 * instead of the classic shell, so nobody starts work in one shell and is moved to the other.
 * With the flag off (production) nobody ever waits on this.
 */
export function orbitPending(i: {
  authLoading: boolean;
  signedIn: boolean;
  inTelegram: boolean;
  choice: OrbitChoice;
  health: OrbitInputs['health'];
  healthReady: boolean;
  ageReady: boolean;
}): boolean {
  if (i.authLoading || !i.signedIn || i.choice === 'off') return false;
  if (i.choice === 'on') return !i.healthReady;
  // Inside Telegram there is no account age to wait for, but the answer is still awaited: until health is
  // known the app shows the loader, so the Mini App never flashes the classic shell and then switches.
  if (i.inTelegram) return !i.healthReady;
  return Boolean(i.health?.enabled) && !i.ageReady;
}

/** The TM1.5 stage layer: only when Orbit itself is on and the Worker says stage. Absent means off. */
export function orbitStageOn(health: OrbitInputs['health']): boolean {
  return Boolean(health?.enabled && health.stage);
}

/** ?orbit=1 or ?orbit=0 in a URL's query, or null. */
export function choiceFromSearch(search: string): OrbitChoice {
  const v = new URLSearchParams(search).get('orbit');
  if (v === '1' || v === 'on') return 'on';
  if (v === '0' || v === 'off') return 'off';
  return null;
}

export function readOrbitChoice(storage: Pick<Storage, 'getItem'> | null): OrbitChoice {
  try {
    const v = storage?.getItem(ORBIT_CHOICE_KEY);
    return v === 'on' || v === 'off' ? v : null;
  } catch {
    return null;
  }
}

export function writeOrbitChoice(storage: Pick<Storage, 'setItem'> | null, choice: 'on' | 'off'): void {
  try {
    storage?.setItem(ORBIT_CHOICE_KEY, choice);
  } catch {
    /* private mode: the choice lasts this page only */
  }
}
