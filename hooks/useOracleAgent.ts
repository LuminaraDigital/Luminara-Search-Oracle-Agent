import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import {
  decideOracleAction,
  getServerHealthSync,
  loadOracleActions,
  loadServerHealth,
  type OracleActionCard,
  type streamOracleChat,
} from '../services/apiClient';
import { listSeoProjects } from '../services/projects/projectClient';
import { onWorkspaceRestored } from '../services/sync/workspaceSyncService';
import type { Message, OracleApprovalCardData, OracleStep } from '../types';

type OracleEvent = ReturnType<typeof streamOracleChat> extends AsyncGenerator<infer E> ? E : never;

/** After the server closes the step-by-step Oracle (a cap, or no answer), use the simple chat this long. */
const RETRY_AFTER_MS = 5 * 60 * 1000;
let closedUntil = 0;

/** Steps and approval cards collected from one Oracle reply's stream. */
export function createOracleTurnCollector() {
  let steps: OracleStep[] = [];
  const cards: OracleApprovalCardData[] = [];
  return {
    onEvent(ev: OracleEvent): void {
      if (ev.type === 'error' && (ev.code === 'AGENT_CAP' || ev.fallback)) closedUntil = Date.now() + RETRY_AFTER_MS;
      if (ev.type === 'tool' && ev.stage === 'needs_approval' && ev.actionId) {
        cards.push({
          actionId: ev.actionId,
          preview: ev.preview || '',
          costNote: ev.costNote || '',
          tainted: ev.tainted !== false,
          // The server always sends the session object's expiry; a card without one is not shown as live.
          expiresAt: ev.expiresAt ?? 0,
          status: 'pending',
        });
      }
      if (ev.type === 'done' && ev.receipts) {
        steps = ev.receipts.map((r) => ({ summary: r.summary, status: r.status, measured: r.measured }));
      }
    },
    reset(): void {
      steps = [];
      cards.length = 0;
    },
    /** Fields to set on the reply message, or null when there is nothing to show. */
    extras(): Pick<Message, 'oracleSteps' | 'approvalCards'> | null {
      return steps.length > 0 || cards.length > 0 ? { oracleSteps: steps, approvalCards: [...cards] } : null;
    },
  };
}

/** Applies a card's new state to every copy of it in the chat (a reload can show one card twice). */
export function withCardUpdate(messages: Message[], actionId: string, patch: Partial<OracleApprovalCardData>): Message[] {
  return messages.map((m) =>
    m.approvalCards?.some((c) => c.actionId === actionId)
      ? { ...m, approvalCards: m.approvalCards.map((c) => (c.actionId === actionId ? { ...c, ...patch } : c)) }
      : m,
  );
}

/**
 * After a reload: cards already in the chat take the server's state (a card decided or expired
 * since stays without buttons), and pending cards not yet shown are added once in a new message.
 */
export function withServerCards(messages: Message[], actions: OracleActionCard[], now: number): Message[] {
  const byId = new Map(actions.map((a) => [a.actionId, a]));
  const shown = new Set<string>();
  const synced = messages.map((m) => {
    if (!m.approvalCards?.length) return m;
    let changed = false;
    const approvalCards = m.approvalCards.map((c) => {
      shown.add(c.actionId);
      const a = byId.get(c.actionId);
      if (!a || a.status === c.status) return c;
      changed = true;
      return { ...c, status: a.status, summary: a.summary ?? c.summary };
    });
    return changed ? { ...m, approvalCards } : m;
  });
  const fresh = actions.filter((a) => a.status === 'pending' && a.expiresAt > now && !shown.has(a.actionId));
  if (fresh.length === 0) return synced;
  return [
    ...synced,
    {
      id: `oracle-pending-${now}`,
      role: 'model',
      content: fresh.length === 1 ? 'One action is waiting for your approval.' : `${fresh.length} actions are waiting for your approval.`,
      timestamp: now,
      approvalCards: fresh.map((a) => ({
        actionId: a.actionId,
        preview: a.preview,
        costNote: a.costNote,
        tainted: a.tainted,
        expiresAt: a.expiresAt,
        status: a.status,
        summary: a.summary,
      })),
    },
  ];
}

/**
 * Keeps shown cards in step with the server: once now (unless already done), and again whenever the
 * workspace pull replaces the chat with a stored copy. Returns the stop function.
 */
export function startCardSync(deps: {
  runNow: boolean;
  isAgentOn: () => Promise<boolean>;
  loadActions: () => Promise<OracleActionCard[]>;
  setMessages: Dispatch<SetStateAction<Message[]>>;
  onRestored: (listener: () => void) => () => void;
  onSynced?: () => void;
  now?: () => number;
}): () => void {
  let stopped = false;
  const sync = async () => {
    if (!(await deps.isAgentOn()) || stopped) return;
    const actions = await deps.loadActions();
    if (stopped || actions.length === 0) return;
    deps.onSynced?.();
    deps.setMessages((prev) => withServerCards(prev, actions, (deps.now ?? Date.now)()));
  };
  if (deps.runNow) void sync();
  const unsubscribe = deps.onRestored(() => void sync());
  return () => {
    stopped = true;
    unsubscribe();
  };
}

/**
 * Oracle chat's step-by-step mode on the client: whether it is open, which project it reads,
 * pending cards after a reload, and deciding a card. Agency keeps the server chat regardless.
 */
export function useOracleAgent(opts: { authenticated: boolean; setMessages: Dispatch<SetStateAction<Message[]>> }) {
  const { authenticated, setMessages } = opts;

  const isOpen = useCallback(() => getServerHealthSync().oracleAgent === true && Date.now() >= closedUntil, []);

  // The account's only project, or its most recently updated one; the step list names the domain
  // it read. A failed lookup is not remembered, so the next message tries again.
  const projectRef = useRef<{ forAuth: boolean; id: string } | null>(null);
  const resolveProjectId = useCallback(async (): Promise<string | null> => {
    if (projectRef.current?.forAuth === authenticated) return projectRef.current.id;
    try {
      const projects = await listSeoProjects();
      const id = [...projects].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]?.id ?? null;
      if (id) projectRef.current = { forAuth: authenticated, id };
      return id;
    } catch {
      return null;
    }
  }, [authenticated]);

  // Cards survive a reload: after sign-in, bring shown cards up to date and add pending ones. The
  // workspace pull can replace the chat later with an older stored copy, so it syncs again then.
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (!authenticated) return;
    return startCardSync({
      runNow: !hydratedRef.current,
      isAgentOn: async () => (await loadServerHealth()).oracleAgent === true,
      loadActions: () => loadOracleActions(),
      setMessages,
      onRestored: onWorkspaceRestored,
      onSynced: () => {
        hydratedRef.current = true;
      },
    });
  }, [authenticated, setMessages]);

  /** Decide a card, show the outcome on it, and continue the chat when it was decided. */
  const decide = useCallback(
    async (_messageId: string, actionId: string, approved: boolean, onContinue: (actionId: string, approved: boolean) => void) => {
      const res = await decideOracleAction(actionId, approved).catch(() => ({ ok: false, status: 'network', summary: undefined, action: undefined }));
      // A network failure decided nothing: the card stays pending so the user can try again.
      const status = res.status === 'network' ? 'pending' : res.action?.status || res.status;
      setMessages((prev) =>
        withCardUpdate(prev, actionId, {
          status,
          summary: res.summary ?? res.action?.summary ?? (res.status === 'network' ? 'Could not reach Luminara. Nothing was decided; try again.' : null),
        }),
      );
      if (status === 'approved_done' || status === 'denied') onContinue(actionId, approved);
    },
    [setMessages],
  );

  return { isOpen, resolveProjectId, decide };
}
