import { useEffect, useRef } from 'react';
import type { ActionRequestRow } from '../../components/orbit/useActionRequests';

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

interface DesktopNeedsYouApi {
  setNeedsYou?: (state: { count: number; items: NeedsYouItem[] }) => Promise<unknown>;
  onOpenApproval?: (callback: (id: string) => void) => () => void;
}

const MAX_ITEMS = 20;

function desktopApi(): DesktopNeedsYouApi | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { luminaraDesktop?: DesktopNeedsYouApi }).luminaraDesktop ?? null;
}

/** Fixer prepares changes to the site; everything else a teammate asks for is Auditor's or Coach's, shown under the team name. */
export function teammateFor(row: Pick<ActionRequestRow, 'tool_name'>): string {
  return row.tool_name === 'prepare_cms_mcp_call' ? 'Fixer' : 'Luminara';
}

export function needsYouState(open: ActionRequestRow[]): { count: number; items: NeedsYouItem[] } {
  return {
    count: Math.min(open.length, 999),
    items: open.slice(0, MAX_ITEMS).map((row) => ({
      id: row.id,
      teammate: teammateFor(row),
      actionType: row.tool_name.replace(/_/g, ' ').trim() || 'action',
    })),
  };
}

/** Tell the desktop app what is waiting. A no-op without the desktop bridge. Never throws. */
export function sendNeedsYou(open: ActionRequestRow[]): void {
  const api = desktopApi();
  if (!api?.setNeedsYou) return;
  try {
    void Promise.resolve(api.setNeedsYou(needsYouState(open))).catch(() => undefined);
  } catch {
    /* the tray is a nicety; the app works without it */
  }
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

  useEffect(() => {
    if (ready) sendNeedsYou(inbox.open);
  }, [ready, inbox.open]);

  useEffect(() => {
    const api = desktopApi();
    if (!api?.onOpenApproval) return undefined;
    return api.onOpenApproval((id) => openRef.current(id));
  }, []);
}
