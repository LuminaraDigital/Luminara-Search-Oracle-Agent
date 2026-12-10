import { useEffect, useRef } from 'react';
import { actionQuestion, type ActionRequestRow } from '../../components/orbit/useActionRequests';

/**
 * Orbit's link to the desktop app's tray, badge and notifications. In a normal browser
 * `window.luminaraDesktop` does not exist and everything here does nothing.
 * Only the teammate and the kind of action leave the page, never a request's arguments or content.
 */

export interface NeedsYouItem {
  id: string;
  teammate: string;
  actionType: string;
}

export interface NeedsYouState {
  count: number;
  /** Labels for the newest requests (at most 20). */
  items: NeedsYouItem[];
  /** Every open request id, so older requests sliding into view are not announced as new. */
  ids: string[];
}

interface DesktopNeedsYouApi {
  setNeedsYou?: (state: NeedsYouState) => Promise<unknown>;
  clearNeedsYou?: () => Promise<unknown>;
  onOpenApproval?: (callback: (id: string) => void) => () => void;
  onFocusAsk?: (callback: () => void) => () => void;
}

const MAX_ITEMS = 20;
const MAX_COUNT = 999;

function desktopApi(): DesktopNeedsYouApi | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { luminaraDesktop?: DesktopNeedsYouApi }).luminaraDesktop ?? null;
}

/** Only Fixer is known by name today (it prepares changes to the site); every other request shows under "Luminara". */
export function teammateFor(row: Pick<ActionRequestRow, 'tool_name'>): string {
  return row.tool_name === 'prepare_cms_mcp_call' ? 'Fixer' : 'Luminara';
}

export function needsYouState(open: ActionRequestRow[]): NeedsYouState {
  return {
    count: Math.min(open.length, MAX_COUNT),
    items: open.slice(0, MAX_ITEMS).map((row) => ({
      id: row.id,
      teammate: teammateFor(row),
      // The Orbit wording of the action ("Prepare a change to your website?"), never its arguments.
      actionType: actionQuestion(row),
    })),
    ids: open.slice(0, MAX_COUNT).map((row) => row.id),
  };
}

function callBridge(call: (api: DesktopNeedsYouApi) => Promise<unknown> | undefined): void {
  const api = desktopApi();
  if (!api) return;
  try {
    void Promise.resolve(call(api)).catch(() => undefined);
  } catch {
    /* the tray is a nicety; the app works without it */
  }
}

/** Tell the desktop app what is waiting. A no-op without the desktop bridge. Never throws. */
export function sendNeedsYou(open: ActionRequestRow[]): void {
  callBridge((api) => api.setNeedsYou?.(needsYouState(open)));
}

/** Nothing to report (signed out, not loaded, leaving): empties the tray and starts notifications over. */
export function clearNeedsYou(): void {
  callBridge((api) => api.clearNeedsYou?.());
}

/**
 * Keeps the desktop tray in step with the Inbox and opens an approval when its notification is
 * clicked. Waits for the first load so approvals that already existed are not announced.
 */
export function useDesktopNeedsYou(
  inbox: { open: ActionRequestRow[]; state: string },
  onOpenApproval: (id: string) => void,
): void {
  const openRef = useRef(onOpenApproval);
  openRef.current = onOpenApproval;
  const ready = inbox.state === 'ready';
  // useActionRequests returns a new array every render; only a change in what is sent should send.
  const latest = useRef(inbox.open);
  latest.current = inbox.open;
  const key = JSON.stringify(needsYouState(inbox.open));

  useEffect(() => {
    if (ready) sendNeedsYou(latest.current);
  }, [ready, key]);

  // Runs when the Inbox stops being ready (signed out, reloading) and when Orbit unmounts.
  useEffect(() => {
    if (!ready) return undefined;
    return () => clearNeedsYou();
  }, [ready]);

  useEffect(() => {
    const api = desktopApi();
    if (!api?.onOpenApproval) return undefined;
    return api.onOpenApproval((id) => openRef.current(id));
  }, []);
}

const ASK_INPUT_SELECTOR = '.ob-app input[type="text"], .ob-app input[type="url"], .ob-app textarea';

/** Focus the first text field of the Orbit page; does nothing when there is none. */
export function focusAskInput(): void {
  if (typeof document === 'undefined') return;
  document.querySelector<HTMLElement>(ASK_INPUT_SELECTOR)?.focus();
}

/** The desktop's global shortcut has shown the window: run `onAsk` (no-op in a browser). */
export function useDesktopFocusAsk(onAsk: () => void): void {
  const askRef = useRef(onAsk);
  askRef.current = onAsk;

  useEffect(() => {
    const api = desktopApi();
    if (!api?.onFocusAsk) return undefined;
    return api.onFocusAsk(() => askRef.current());
  }, []);
}
