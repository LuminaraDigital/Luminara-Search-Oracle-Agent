import { useEffect, useState } from 'react';
import { getServerHealthSync, loadServerHealth } from '../apiClient';
import { orbitLaunchFromSearch } from './orbitTelegram';
import { choiceFromSearch, orbitEligible, orbitPending, orbitStageOn, readOrbitChoice, writeOrbitChoice, type OrbitChoice } from './orbitFlag';

const HEALTH_WAIT_MS = 4000;
const AGE_TRIES = 5;
const AGE_RETRY_MS = 400;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Whether this signed-in web visit shows the Orbit shell (services/orbit/orbitFlag.ts decides).
 * `openClassic` steps into the classic workspace for this page view; `leave` turns Orbit off on
 * this device.
 */
export function useOrbitShell(auth: { loading: boolean; authenticated: boolean; source: string | null }, inTelegram: boolean) {
  const [choice, setChoice] = useState<OrbitChoice>(() => {
    const fromUrl = choiceFromSearch(window.location.search);
    if (fromUrl) writeOrbitChoice(storage(), fromUrl);
    return fromUrl ?? readOrbitChoice(storage());
  });
  const [health, setHealth] = useState(() => getServerHealthSync().orbit);
  // Health already read this page (ok) needs no wait.
  const [healthReady, setHealthReady] = useState(() => getServerHealthSync().ok);
  const [createdMs, setCreatedMs] = useState<number | null>(null);
  const [ageReady, setAgeReady] = useState(false);
  // A bot button can open the Mini App at a place (?orbit_open=), only inside Telegram.
  const [launch] = useState(() => (inTelegram ? orbitLaunchFromSearch(window.location.search) : null));
  const [classicForNow, setClassicForNow] = useState(launch === 'classic');

  useEffect(() => {
    let live = true;
    // A slow health read must not hold the app: after HEALTH_WAIT_MS it counts as off.
    const timer = window.setTimeout(() => { if (live) setHealthReady(true); }, HEALTH_WAIT_MS);
    loadServerHealth()
      .then((h) => { if (live) setHealth(h.orbit); })
      .catch(() => { /* stays off */ })
      .finally(() => { if (live) setHealthReady(true); });
    return () => { live = false; window.clearTimeout(timer); };
  }, []);

  useEffect(() => {
    setCreatedMs(null);
    if (!auth.authenticated || auth.source !== 'firebase') {
      setAgeReady(true);
      return;
    }
    setAgeReady(false);
    let live = true;
    let tries = 0;
    let timer = 0;
    // The Firebase user object can land a moment after the session: look again a few times.
    const read = () => {
      import('../auth/firebaseAuthService')
        .then((mod) => {
          if (!live) return;
          const created = mod.getFirebaseUserSync()?.metadata.creationTime;
          if (!created && ++tries < AGE_TRIES) {
            timer = window.setTimeout(read, AGE_RETRY_MS);
            return;
          }
          const ms = created ? Date.parse(created) : Number.NaN;
          setCreatedMs(Number.isNaN(ms) ? null : ms);
          setAgeReady(true);
        })
        .catch(() => { if (live) setAgeReady(true); });
    };
    read();
    return () => { live = false; window.clearTimeout(timer); };
  }, [auth.authenticated, auth.source]);

  const eligible = !auth.loading && orbitEligible({
    health,
    inTelegram,
    signedIn: auth.authenticated,
    accountCreatedMs: createdMs,
    choice,
  });

  const pending = orbitPending({
    authLoading: auth.loading, signedIn: auth.authenticated, inTelegram, choice, health, healthReady, ageReady,
  });

  return {
    eligible,
    pending,
    /** Where a bot button asked the Mini App to open, or null. */
    launch,
    active: eligible && !classicForNow,
    /** TM1.5 stage layer (Worker flag ORBIT_STAGE); only ever true while Orbit is active. */
    stage: eligible && !classicForNow && orbitStageOn(health),
    openClassic: () => setClassicForNow(true),
    backToOrbit: () => setClassicForNow(false),
    leave: () => {
      writeOrbitChoice(storage(), 'off');
      setChoice('off');
    },
  };
}
