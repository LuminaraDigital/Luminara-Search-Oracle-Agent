import React, { useCallback, useEffect, useState } from 'react';
import { AUDIT_ACTIVITY_EVENT } from '../../services/audit/auditActivity';
import { listAudits, syncAuditHistoryFromServer } from '../../services/audit/auditHistoryService';
import { FINDINGS_BOARD_KEY } from '../../services/audit/findingBoardService';
import { parseFindingsBoard, weekTiles, type WeekTile } from './orbitStage';

export type WeekSync = 'loading' | 'ready' | 'failed';

function readTiles(): WeekTile[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(FINDINGS_BOARD_KEY);
  } catch {
    /* storage blocked: the fixes tile reads "not measured" */
  }
  return weekTiles({ audits: listAudits(), board: parseFindingsBoard(raw), now: Date.now() });
}

/**
 * The week's tiles from rows the client already holds: the account's audit history (its saved
 * view carries how many AI answers were checked) and the findings board's done fixes. The
 * history is refreshed once from the existing endpoint; if that fails, what this browser has is shown.
 */
export function useWeekTiles(enabled: boolean) {
  const [tiles, setTiles] = useState<WeekTile[]>(() => (enabled ? readTiles() : []));
  const [sync, setSync] = useState<WeekSync>('loading');
  const recompute = useCallback(() => setTiles(readTiles()), []);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    recompute();
    syncAuditHistoryFromServer(50)
      .then((r) => { if (live) { setSync(r.ok ? 'ready' : 'failed'); recompute(); } })
      .catch(() => { if (live) setSync('failed'); });
    window.addEventListener(AUDIT_ACTIVITY_EVENT, recompute);
    return () => { live = false; window.removeEventListener(AUDIT_ACTIVITY_EVENT, recompute); };
  }, [enabled, recompute]);

  return { tiles, sync };
}

/** "This week, together": a tile with no stored row behind it says "not measured", never 0. */
export const WeekTiles: React.FC<{ tiles: readonly WeekTile[]; sync: WeekSync }> = ({ tiles, sync }) => (
  <section className="ob-week" aria-labelledby="ob-week-title">
    <h3 id="ob-week-title" className="ob-eyebrow">This week, together</h3>
    <ul className="ob-tiles">
      {tiles.map((t) => (
        <li key={t.id} className="ob-tile">
          {t.value === null
            ? <span className="ob-tile-none">not measured</span>
            : <span className="ob-serif ob-tile-value">{t.value}</span>}
          <span className="ob-tile-label">{t.label}</span>
        </li>
      ))}
    </ul>
    {sync === 'failed' && <p className="ob-muted ob-week-note" role="status">Your account history did not load, so this shows only what this browser has.</p>}
  </section>
);
