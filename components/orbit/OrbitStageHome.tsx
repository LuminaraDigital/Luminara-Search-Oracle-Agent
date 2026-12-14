import React, { useState } from 'react';
import type { AgentActivityEvent } from '../../services/agentCore/types';
import { DecisionCard } from './DecisionCard';
import { Stage } from './Stage';
import { WeekTiles, type WeekSync } from './WeekTiles';
import { liveHandoff, stageSpeech, type WeekTile } from './orbitStage';
import type { AuditPhase, TeammateId, crewStates } from './orbitActivity';
import type { ActionRequestRow, useActionRequests } from './useActionRequests';

/** How many decision cards Home shows before pointing at the Inbox. */
const MAX_DECISIONS = 3;

/**
 * The stage version of Home (Worker flag ORBIT_STAGE): the stage, the decision cards, then whatever the
 * shell puts between (the audit's result), then the week tiles. This is the one place the tiles are drawn.
 */
export const OrbitStageHome: React.FC<{
  states: Record<TeammateId, ReturnType<typeof crewStates>[TeammateId]>;
  events: readonly AgentActivityEvent[];
  phase: AuditPhase;
  businessName: string;
  inbox: ReturnType<typeof useActionRequests>;
  animate: boolean;
  tiles: readonly WeekTile[];
  sync: WeekSync;
  onShowMe: (id: string) => void;
  onInbox: () => void;
  children: React.ReactNode;
}> = ({ states, events, phase, businessName, inbox, animate, tiles, sync, onShowMe, onInbox, children }) => {
  // A decided card stays until "Got it", even after the next Inbox read no longer lists it.
  const [pinned, setPinned] = useState<Record<string, ActionRequestRow>>({});
  const openCount = inbox.open.length;
  const cards = [...inbox.open, ...Object.values(pinned).filter((p) => !inbox.open.some((o) => o.id === p.id))];

  return (
    <>
      <Stage
        states={states}
        speech={stageSpeech(events, phase, openCount)}
        phase={phase}
        pendingCount={openCount}
        handoff={liveHandoff(events, phase)}
        businessName={businessName}
        animate={animate}
      />
      {inbox.state === 'error' && <p className="ob-warn" role="alert">I could not check your Inbox just now. I will try again in a minute.</p>}
      {cards.slice(0, MAX_DECISIONS).map((row) => (
        <DecisionCard
          key={row.id}
          row={row}
          first={row.id === inbox.open[0]?.id}
          onShowMe={onShowMe}
          onSettled={(r) => setPinned((p) => ({ ...p, [r.id]: r }))}
          onDecided={() => {
            setPinned((p) => Object.fromEntries(Object.entries(p).filter(([id]) => id !== row.id)));
            void inbox.refresh();
          }}
        />
      ))}
      {cards.length > MAX_DECISIONS && (
        <button type="button" className="ob-link" onClick={onInbox}>{cards.length - MAX_DECISIONS} more waiting in your Inbox</button>
      )}
      {children}
      {/* No styles of its own: the wrapper names the one place the tiles are drawn, and the tests count it. */}
      <div className="ob-week-home"><WeekTiles tiles={tiles} sync={sync} /></div>
    </>
  );
};
