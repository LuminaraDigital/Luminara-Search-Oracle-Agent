import React from 'react';
import './orbitRules.css';
import { ruleRows } from './orbitRules';
import { useActionRules } from './useActionRules';

/**
 * Rules for one project (Track TM3, plan 4.3): what a teammate or a connected agent may do alone,
 * what waits for your OK, and what is never allowed. Shown above the Inbox list, and only when
 * the Worker says rules are on. Publish, spend, send and delete are never offered as Allow.
 */
export const RulesPanel: React.FC<{ signedIn?: boolean }> = ({ signedIn = true }) => {
  const { state, projects, projectId, setProjectId, rules, saving, message, choose } = useActionRules(signedIn);
  if (state === 'off') return null;

  return (
    <section className="ob-card ob-rules" aria-labelledby="ob-rules-title">
      <p className="ob-eyebrow">Rules</p>
      <h2 id="ob-rules-title" className="ob-serif">What may happen without asking</h2>
      <p className="ob-muted">
        Choose, for each kind of action, whether it just happens, waits for your OK, or is refused. Anything that
        publishes, spends, sends or deletes can wait for you or be blocked, never run on its own. A rule also covers
        account-wide actions of that type, such as forgetting a saved memory, that do not name a project: the strictest
        rule across your projects applies.
      </p>

      {state === 'loading' && <p className="ob-muted" role="status">Loading your rules…</p>}
      {state === 'empty' && (
        <p className="ob-muted">Rules belong to a project. Add a site first, then come back to set them.</p>
      )}
      {state === 'error' && (
        <p className="ob-warn" role="alert">Your rules could not load. Nothing was changed; the safe defaults still apply.</p>
      )}

      {state === 'ready' && (
        <>
          {projects.length > 1 && (
            <label className="ob-rules-project">
              <span>Project</span>
              <select value={projectId ?? ''} onChange={(e) => setProjectId(e.target.value)}>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.domain}</option>)}
              </select>
            </label>
          )}
          {projects.length === 1 && <p className="ob-muted">For {projects[0].domain}</p>}
          <div className="ob-rules-grid">
            {ruleRows(rules).map((row) => (
              <fieldset key={row.type} className="ob-rule" aria-disabled={saving === row.type} aria-describedby={`ob-rule-help-${row.type}`}>
                <legend>{row.label}</legend>
                <p id={`ob-rule-help-${row.type}`} className="ob-muted ob-rule-help">{row.help}</p>
                <div className="ob-rule-options">
                  {row.options.map((opt) => (
                    <label key={opt.mode} className="ob-rule-option">
                      <input
                        type="radio"
                        name={`ob-rule-${row.type}`}
                        value={opt.mode}
                        checked={row.mode === opt.mode}
                        onChange={() => { if (saving === null) void choose(row.type, opt.mode); }}
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        </>
      )}
      <p className="ob-rules-status ob-muted" role="status" aria-live="polite">
        {saving ? 'Saving…' : ''}
      </p>
      {message && <p className="ob-warn" role="alert">{message}</p>}
    </section>
  );
};
