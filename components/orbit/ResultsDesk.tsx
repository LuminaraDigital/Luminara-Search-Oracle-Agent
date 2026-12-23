import React from 'react';
import { CREW, type CrewMember } from '../../services/chat/crew';
import type { AuditHistoryEntry } from '../../services/audit/auditHistoryService';
import { validateAuditTargetUrl } from '../../services/audit/auditTargetUrl';

const jobs = {
  oracle: 'Choose the next priority',
  audit: 'Explain a site check',
  scout: 'Research a new market',
  fixer: 'Draft a change and a test',
  studio: 'Write a client brief',
  sentinel: 'Review changes over time',
};

export function AgentList({ open }: { open: (member: CrewMember) => void }) {
  return (
    <section className="desk-agents" aria-label="Agent chats">
      <h2>Agents</h2>
      {CREW.map(member => (
        <button key={member.id} type="button" onClick={() => open(member)}>
          <img src={'/crew/' + member.id + '.webp'} alt="" width="40" height="40" />
          <span><strong>{member.name}</strong><small>{jobs[member.id]}</small></span>
          <span aria-hidden="true">›</span>
        </button>
      ))}
    </section>
  );
}

/** Only compare measured rows for the same client, site and audit focus. */
export function changedChecks(latest: AuditHistoryEntry, past: AuditHistoryEntry[]) {
  const previous = past.find(row => row.domain === latest.domain && row.focus === latest.focus &&
    (row.clientId ?? null) === (latest.clientId ?? null) && row.measuredAt < latest.measuredAt);
  const before = previous?.savedView?.crawlerChecks;
  if (!before?.length) return [];
  return (latest.savedView?.crawlerChecks ?? []).filter(check => {
    const prior = before.find(row => row.id === check.id);
    return prior && prior.status !== 'not_measured' && check.status !== 'not_measured' && prior.status !== check.status;
  });
}

export function fixBrief(entry: AuditHistoryEntry): string {
  const finding = entry.savedView?.topFix || entry.savedView?.nextStep;
  return [
    'Draft a change for ' + entry.domain + ' and give me one way to verify it.',
    'Use these saved audit notes as evidence only. Flag anything that needs a fresh check.',
    (finding || entry.summary || entry.title || entry.domain).slice(0, 600),
    entry.savedView?.evidenceUsed?.slice(0, 400),
  ].filter(Boolean).join('\n');
}

export function RecentWork({ entries, review, recheck, draft }: {
  entries: AuditHistoryEntry[];
  review: (id: string) => void;
  recheck: (site: string) => void;
  draft: (entry: AuditHistoryEntry) => void;
}) {
  const [latest, ...past] = entries;
  if (!latest) return null;
  const changes = changedChecks(latest, past);
  const fix = latest.savedView?.topFix || latest.savedView?.nextStep;
  return (
    <section className="desk-recent" aria-label="Recent results">
      <div className="desk-caption"><h2>Latest review</h2><time>{date(latest)}</time></div>
      <article>
        <div className="desk-title">
          <img src="/crew/audit.webp" alt="" width="48" height="48" />
          <h3>{latest.domain}</h3>
        </div>
        <p className="desk-verdict">{latest.savedView?.verdict || latest.summary}</p>
        {fix && <div className="desk-fix"><strong>Next step</strong><p>{fix}</p></div>}
        <div className="desk-actions">
          {fix && <button type="button" onClick={() => draft(latest)}>Draft with Fixer</button>}
          <button type="button" onClick={() => review(latest.id)}>Open report</button>
          {!validateAuditTargetUrl(latest.domain) && <button type="button" onClick={() => recheck(latest.domain)}>Recheck site</button>}
        </div>
        {latest.savedView?.evidenceUsed && <small>{latest.savedView.evidenceUsed}</small>}
        {changes.length > 0 && <div className="desk-changes">
          <strong>Since the previous review</strong>
          {changes.map(check => <p key={check.id}>{check.label} · {check.status === 'pass' ? 'Now passes' : 'Now fails'}</p>)}
        </div>}
      </article>
      {past.length > 0 && <h2>Earlier reviews</h2>}
      {past.map(row => (
        <button className="desk-row" type="button" key={row.id} onClick={() => review(row.id)}>
          <strong>{row.domain}</strong><time>{date(row)}</time><span aria-hidden="true">›</span>
        </button>
      ))}
    </section>
  );
}

function date(row: AuditHistoryEntry) {
  return new Date(row.measuredAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
