import React, { useCallback, useEffect, useId, useState } from 'react';
import { AUDIT_ACTIVITY_EVENT } from '../../services/audit/auditActivity';
import { listAudits, syncAuditHistoryFromServer } from '../../services/audit/auditHistoryService';
import { FINDINGS_BOARD_KEY } from '../../services/audit/findingBoardService';
import { onWorkspaceRestored, workspaceHistoryReady } from '../../services/sync/workspaceSyncService';
import { parseFindingsBoard, weekTiles, type WeekTile } from './orbitStage';

export type WeekSync = 'loading' | 'ready' | 'failed';

function readActivity() {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(FINDINGS_BOARD_KEY);
  } catch {
    /* storage blocked: the fixes tile reads "not measured" */
  }
  const audits = workspaceHistoryReady() ? listAudits() : [];
  return {
    tiles: weekTiles({ audits, board: parseFindingsBoard(raw), now: Date.now() }),
    recent: audits.slice(0, 5),
  };
}

/**
 * Runs the history refresh once, when the account's stored workspace is ready: at once if it
 * already is, otherwise after it is restored. Until then nothing has failed, so nothing is reported.
 * Returns the unsubscribe.
 */
export function syncOnceReady(deps: {
  ready: () => boolean;
  onRestored: (listener: () => void) => () => void;
  sync: () => Promise<{ ok: boolean }>;
  settle: (ok: boolean) => void;
}): () => void {
  let started = false;
  const start = () => {
    if (started || !deps.ready()) return;
    started = true;
    deps.sync().then((r) => deps.settle(r.ok), () => deps.settle(false));
  };
  start();
  return deps.onRestored(start);
}

/**
 * The week's tiles from rows the client already holds: the account's audit history (its saved
 * view carries how many AI answers were checked) and the findings board's done fixes. The
 * history is refreshed once from the existing endpoint, after the account's workspace is ready; if
 * that fails, what this browser has is shown.
 */
export function useWeekTiles(enabled: boolean) {
  const [activity, setActivity] = useState(() => enabled ? readActivity() : { tiles: [], recent: [] });
  const [sync, setSync] = useState<WeekSync>('loading');
  const recompute = useCallback(() => setActivity(readActivity()), []);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    recompute();
    const stop = syncOnceReady({
      ready: workspaceHistoryReady,
      onRestored: onWorkspaceRestored,
      sync: () => syncAuditHistoryFromServer(50),
      settle: (ok) => { if (live) { setSync(ok ? 'ready' : 'failed'); recompute(); } },
    });
    window.addEventListener(AUDIT_ACTIVITY_EVENT, recompute);
    return () => { live = false; stop(); window.removeEventListener(AUDIT_ACTIVITY_EVENT, recompute); };
  }, [enabled, recompute]);

  return { tiles: activity.tiles, sync, recent: sync === 'ready' ? activity.recent : [] };
}

/**
 * What a tile with no count says. With the account history synced and no audit in the week, audits
 * and the answers they check are known to be none yet; anything else without a row is not measured
 * (no data source, or the sync failed).
 */
export function emptyTileWords(tile: WeekTile, tiles: readonly WeekTile[], sync: WeekSync): string {
  const noAudits = sync === 'ready' && tiles.find((t) => t.id === 'audits')?.value === null;
  return noAudits && (tile.id === 'audits' || tile.id === 'answers') ? 'none yet' : 'not measured';
}

/** "This week, together": a tile with no stored row behind it never shows 0. */
export const WeekTiles: React.FC<{ tiles: readonly WeekTile[]; sync: WeekSync }> = ({ tiles, sync }) => {
  const titleId = useId();
  return (
    <section className="ob-week" aria-labelledby={titleId}>
      <h3 id={titleId} className="ob-eyebrow">This week, together</h3>
      <ul className="ob-tiles">
        {tiles.map((t) => (
          <li key={t.id} className="ob-tile">
            {t.value === null
              ? <span className="ob-tile-none">{emptyTileWords(t, tiles, sync)}</span>
              : <span className="ob-serif ob-tile-value">{t.value}</span>}
            <span className="ob-tile-label">{t.label}</span>
          </li>
        ))}
      </ul>
      <p className="ob-muted ob-week-note">Fixes marked done counts what you ticked in this browser only.</p>
      {sync === 'failed' && <p className="ob-muted ob-week-note" role="status">Your account history did not load, so the rest shows only what this browser has.</p>}
    </section>
  );
};
