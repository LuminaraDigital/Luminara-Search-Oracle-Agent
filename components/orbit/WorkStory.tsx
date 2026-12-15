import React, { useEffect, useMemo, useState } from 'react';
import type { AgentActivityEvent } from '../../services/agentCore/types';
import { TEAMMATE_NAMES, type AuditPhase } from './orbitActivity';
import { CHAPTER_STATE_WORDS, chapters, relativeTime } from './orbitStory';

/** How often the chapters' relative times are read again. */
const TICK_MS = 30_000;

/** The current time, refreshed while there is a time on screen to keep honest. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

/**
 * The Work panel's ledger as four chapters (stage only): the step, how it stands, one sentence
 * from its own events, one relative time, and the raw lines behind "Show detail". Lines carry a
 * small still mark for who sent them; nothing in a chapter moves.
 */
export const WorkStory: React.FC<{ events: readonly AgentActivityEvent[]; phase: AuditPhase }> = ({ events, phase }) => {
  const story = useMemo(() => chapters(events, phase), [events, phase]);
  const now = useNow(story.some((c) => c.at !== null));

  return (
    <ol className="ob-chapters" role="list" aria-label="What the crew did, step by step">
      {story.map((chapter) => (
        <li key={chapter.label} className={`ob-chapter ob-chapter--${chapter.state}`}>
          <div className="ob-chapter-head">
            <h3 className="ob-chapter-title">
              {chapter.label}
              <span className="ob-sr"> ({CHAPTER_STATE_WORDS[chapter.state]})</span>
            </h3>
            {chapter.at !== null && (
              <time className="ob-chapter-time" dateTime={new Date(chapter.at).toISOString()}>{relativeTime(chapter.at, now)}</time>
            )}
          </div>
          <p className="ob-chapter-sum">{chapter.summary ?? 'Not started.'}</p>
          {chapter.lines.length > 0 && (
            <details className="ob-chapter-detail">
              <summary>
                <span className="ob-when-closed">Show detail</span>
                <span className="ob-when-open">Hide detail</span>
              </summary>
              <ol className="ob-ledger" role="list" aria-label={`${chapter.label}: every update`}>
                {chapter.lines.map((line) => (
                  <li key={line.id} className={line.failed ? 'ob-line ob-line--failed' : 'ob-line'}>
                    <span className={`ob-line-mark ob-line-mark--${line.teammate}`} aria-hidden="true" />
                    <span className="ob-line-body">
                      <b>{TEAMMATE_NAMES[line.teammate]}</b> {line.text}
                      {line.failed && <span className="ob-sr"> (failed)</span>}
                      {line.evidence && <q className="ob-evidence">{line.evidence}</q>}
                    </span>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </li>
      ))}
    </ol>
  );
};
