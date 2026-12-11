/**
 * What /api/health says about Orbit. One type for the Worker that writes it and the app that reads it.
 * A layer a Worker does not know about is absent, and absent means off.
 */
export type OrbitHealth = {
  /** The app shell is on. */
  enabled: boolean;
  /** YYYY-MM-DD: accounts created on or after this day get Orbit by default; null for everyone. */
  since: string | null;
  /** The stage on Home. Needs the shell. */
  stage?: boolean;
  /** Orbit in the Telegram Mini App and the bot's cards. Needs the shell. */
  telegram?: boolean;
  /** The Android Orbit app. Needs the activity feed, not the shell. */
  android?: boolean;
  /** Per-project approval rules. */
  rules?: boolean;
};
