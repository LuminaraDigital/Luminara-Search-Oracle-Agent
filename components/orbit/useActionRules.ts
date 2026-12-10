import { useCallback, useEffect, useRef, useState } from 'react';
import { apiBase, loadServerHealth, getServerHealthSync, workerFetchWithAuthRetry } from '../../services/apiClient';
import { listSeoProjects } from '../../services/projects/projectClient';
import type { ActionType, RuleMode } from '../../services/orbit/actionRules';
import { applySavedRow, beginChange, defaultRulesMap, failureMessage, parseRules, revertChange, type RulesMap } from './orbitRules';

/**
 * The project rules for the Inbox Rules panel (Track TM3). Hidden entirely (`state: 'off'`) unless
 * /api/health says rules are on. Saving is optimistic; a failed save reverts the control.
 */

export interface RulesProject {
  id: string;
  domain: string;
}

export type RulesState = 'off' | 'loading' | 'empty' | 'ready' | 'error';

function rulesUrl(projectId: string): string {
  return `${apiBase()}/api/projects/${encodeURIComponent(projectId)}/action-rules`;
}

export function useActionRules(signedIn: boolean) {
  const [on, setOn] = useState(() => getServerHealthSync().orbit?.rules === true);
  const [state, setState] = useState<RulesState>(on ? 'loading' : 'off');
  const [projects, setProjects] = useState<RulesProject[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [rules, setRules] = useState<RulesMap>(defaultRulesMap);
  const [saving, setSaving] = useState<ActionType | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // What a save started from, so a late answer for another project cannot overwrite this one.
  const current = useRef<{ projectId: string | null; rules: RulesMap }>({ projectId: null, rules: defaultRulesMap() });
  current.current = { projectId, rules };

  useEffect(() => {
    let live = true;
    loadServerHealth()
      .then((h) => { if (live) setOn(h.orbit?.rules === true); })
      .catch(() => { /* stays as it was: off */ });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!signedIn || !on) {
      setState('off');
      return;
    }
    let live = true;
    setState('loading');
    listSeoProjects()
      .then((list) => {
        if (!live) return;
        const mapped = list.map((p) => ({ id: p.id, domain: p.domain }));
        setProjects(mapped);
        setProjectId((prev) => (prev && mapped.some((p) => p.id === prev) ? prev : mapped[0]?.id ?? null));
        if (mapped.length === 0) setState('empty');
      })
      .catch(() => { if (live) setState('error'); });
    return () => { live = false; };
  }, [signedIn, on]);

  useEffect(() => {
    if (!signedIn || !on || !projectId) return;
    let live = true;
    setState('loading');
    setMessage(null);
    workerFetchWithAuthRetry(rulesUrl(projectId))
      .then(async (res) => {
        const parsed = res.ok ? parseRules(await res.json()) : null;
        if (!live) return;
        if (!parsed) { setState('error'); return; }
        setRules(parsed);
        setState('ready');
      })
      .catch(() => { if (live) setState('error'); });
    return () => { live = false; };
  }, [signedIn, on, projectId]);

  const choose = useCallback(async (type: ActionType, mode: RuleMode) => {
    const at = current.current;
    if (!at.projectId) return;
    const change = beginChange(at.rules, type, mode);
    if (!change.ok) return;
    const forProject = at.projectId;
    setRules(change.next);
    setSaving(type);
    setMessage(null);
    let saved = false;
    try {
      const res = await workerFetchWithAuthRetry(rulesUrl(forProject), {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ type, mode }),
      });
      saved = res.ok;
      const fromServer = res.ok ? parseRules(await res.json()) : null;
      // Only the row that was saved: the answer may be older than a change made to another row since.
      if (saved && fromServer && current.current.projectId === forProject) setRules((now) => applySavedRow(now, type, fromServer));
    } catch {
      saved = false;
    }
    if (current.current.projectId === forProject) {
      if (!saved) {
        setRules((now) => revertChange(now, type, change.previous));
        setMessage(failureMessage(type, change.previous));
      }
      setSaving(null);
    }
  }, []);

  return { state, projects, projectId, setProjectId, rules, saving, message, choose };
}
