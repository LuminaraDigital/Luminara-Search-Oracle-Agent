/**
 * Orbit inside the Telegram Mini App (Track TM2): the small pure rules the shell and App use there.
 */
import type { CrewState, TeammateId } from '../../components/orbit/orbitActivity';

export type OrbitLaunch = 'work' | 'inbox' | 'home' | 'classic';

/**
 * Where a bot button asks the Mini App to open (`?orbit_open=`). Bot cards use `work` (Watch),
 * `home` (Open) and `classic` (Do it, with `startapp=dashboard`). Anything else is ignored.
 */
export function orbitLaunchFromSearch(search: string): OrbitLaunch | null {
  const v = new URLSearchParams(search).get('orbit_open');
  return v === 'work' || v === 'inbox' || v === 'home' || v === 'classic' ? v : null;
}

/**
 * Telegram does not pass reduced motion reliably, so inside it at most one character moves: the one that
 * is working, else the one that needs you (the first of each, in crew order). Everyone else is still.
 */
export function telegramMotionFocus(states: Record<TeammateId, CrewState>): TeammateId | null {
  const order: TeammateId[] = ['auditor', 'fixer', 'coach'];
  return order.find((id) => states[id] === 'working') ?? order.find((id) => states[id] === 'needs') ?? null;
}
