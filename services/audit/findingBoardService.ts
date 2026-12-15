/**
 * Client sync for audit findings board. Optimistic local + optional D1 via Worker.
 * Never map Oracle ValidatorFinding into this board.
 */
import type { AuditFinding, FindingWorkStatus } from '../agentCore/types';
import { isOrganizationEntityType } from './brandName';
import { findingStableKey } from './findingStableKey';
import { MAX_TARGET_URLS } from './ruleDefinitions';
import { workerFetchWithAuthRetry, apiBase } from '../apiClient';
import { noteWorkspaceDirty } from '../sync/workspaceSyncService';
import { formatAuDay } from '../../utils/formatAuDate';

export { pickPrimaryFinding } from './reportBlocks';

const LOCAL_PREFIX = 'luminara_findings_v1_';
/** One bag for every domain. The workspace save already pushes this key. A tick does not call the findings API. */
export const FINDINGS_BOARD_KEY = 'luminara_findings_board_v1';
const LAST_DOMAIN_KEY = 'luminara_findings_last_domain_v1';

export type BoardFinding = {
  id: string;
  domain: string;
  stableKey: string;
  category: AuditFinding['category'];
  severity: AuditFinding['severity'];
  title: string;
  description: string;
  status: FindingWorkStatus;
  /** Sydney calendar day (YYYY-MM-DD) the fix was marked done. Absent until then. */
  doneOn?: string;
  evidence?: unknown;
  auditRunId?: string;
  synced?: boolean;
};

function normalizeDomain(raw: string): string {
  return raw
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .toLowerCase()
    .trim();
}

function storageKey(domain: string): string {
  return `${LOCAL_PREFIX}${normalizeDomain(domain)}`;
}

function readLocal(domain: string): BoardFinding[] {
  try {
    const raw = sessionStorage.getItem(storageKey(domain));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BoardFinding[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocal(domain: string, findings: BoardFinding[]): void {
  try {
    sessionStorage.setItem(storageKey(domain), JSON.stringify(findings.slice(0, 100)));
  } catch {
    /* ignore quota */
  }
}

function readBag(): Record<string, BoardFinding[]> {
  try {
    const raw = localStorage.getItem(FINDINGS_BOARD_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, BoardFinding[]>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeBag(domain: string, findings: BoardFinding[]): void {
  const host = normalizeDomain(domain);
  if (!host) return;
  try {
    const bag = readBag();
    bag[host] = findings.slice(0, 100);
    localStorage.setItem(FINDINGS_BOARD_KEY, JSON.stringify(bag));
  } catch {
    /* ignore quota */
  }
}

/** Remember last audited domain so Decision Card remounts after AUDIT_URL draft clear / reload. */
export function rememberBoardDomain(domain: string): void {
  const host = normalizeDomain(domain);
  if (!host) return;
  try {
    sessionStorage.setItem(LAST_DOMAIN_KEY, host);
  } catch {
    /* ignore */
  }
}

export function readLastBoardDomain(): string {
  try {
    return sessionStorage.getItem(LAST_DOMAIN_KEY) || '';
  } catch {
    return '';
  }
}

/** Reject Oracle chat ValidatorFinding-shaped rows (validator + excerpt, no title). */
export function isCrewAuditFinding(f: unknown): f is AuditFinding {
  if (!f || typeof f !== 'object') return false;
  const o = f as Record<string, unknown>;
  if (typeof o.validator === 'string' && typeof o.excerpt === 'string' && !o.title) {
    return false;
  }
  return typeof o.title === 'string' && !!o.title && typeof o.category === 'string' && !!o.category;
}

/** Overlay remote upsert rows onto local board; never drop local keys missing from remote. */
export function mergeBoardWithRemote(
  local: BoardFinding[],
  remoteRows: Array<{
    id: string;
    domain?: string;
    stableKey: string;
    category: BoardFinding['category'];
    severity: BoardFinding['severity'];
    title: string;
    description: string;
    status?: FindingWorkStatus;
    evidence?: unknown;
    auditRunId?: string;
  }>,
  domain: string,
): BoardFinding[] {
  const byKey = new Map(local.map((m) => [m.stableKey, { ...m }]));
  for (const r of remoteRows) {
    if (!r.stableKey) continue;
    const prev = byKey.get(r.stableKey);
    byKey.set(r.stableKey, {
      id: r.id || prev?.id || r.stableKey,
      domain: r.domain || domain,
      stableKey: r.stableKey,
      category: r.category,
      severity: r.severity,
      title: r.title,
      description: r.description,
      status: (r.status || prev?.status || 'open') as FindingWorkStatus,
      evidence: r.evidence !== undefined ? r.evidence : prev?.evidence,
      auditRunId: r.auditRunId || prev?.auditRunId,
      synced: true,
    });
  }
  return Array.from(byKey.values());
}

function isOrgMissingRow(row: { id?: string; title?: string }): boolean {
  if (row.id === 'finding-schema-org' || row.id === 'finding-schema-org-partial') return true;
  return /^(Missing Organization|Organization markup is not on)\b/i.test(row.title || '');
}

/**
 * A new run replaces Organization-missing rows it does not repeat.
 * An older "schema types: none" card must not stay beside a crawl that found the type.
 * The partial card names its pages, so a run over other pages replaces it too.
 */
export function retireStaleOrgFindings(previous: BoardFinding[], incoming: BoardFinding[]): BoardFinding[] {
  const keptKeys = new Set(incoming.filter(isOrgMissingRow).map((row) => row.stableKey));
  return previous.filter((row) => !isOrgMissingRow(row) || keptKeys.has(row.stableKey));
}

/** Ids the findings API mints (`fnd_` plus 24 hex). Anything else is a local rule id or stable key. */
export function isServerFindingId(id: string | undefined): boolean {
  return !!id && /^fnd_[0-9a-f]{24}$/.test(id);
}

function crewStableKey(domain: string, f: AuditFinding): string {
  return f.stableKey || findingStableKey(domain, f.category, f.title);
}

/**
 * The board rows one run itself reported, matched on the keys ingestCrewFindings gives its findings.
 * The board keeps older rows for the domain; they are left out here. A row keeps the board's status.
 */
export function boardRowsForRun(board: BoardFinding[], runFindings: unknown[], domain: string): BoardFinding[] {
  const d = normalizeDomain(domain);
  const keys = new Set(runFindings.filter(isCrewAuditFinding).map((f) => crewStableKey(d, f)));
  return board.filter((row) => keys.has(row.stableKey));
}

/** Map crew AuditFinding[] into board rows (local + optional remote upsert). */
export async function ingestCrewFindings(opts: {
  domain: string;
  findings: AuditFinding[];
  auditRunId?: string;
  syncRemote?: boolean;
}): Promise<BoardFinding[]> {
  const domain = normalizeDomain(opts.domain);
  const auditRunId = opts.auditRunId || `local_${Date.now().toString(36)}`;
  const mapped: BoardFinding[] = opts.findings.filter(isCrewAuditFinding).map((f) => {
    const stableKey = crewStableKey(domain, f);
    return {
      id: f.id || stableKey,
      domain,
      stableKey,
      category: f.category,
      severity: f.severity,
      title: f.title,
      description: f.description || '',
      status: f.status || 'open',
      evidence: {
        evidenceSource: f.evidenceSource,
        howWeKnowItFailed: f.howWeKnowItFailed,
        leadingIndicator: f.leadingIndicator,
        criticVerified: f.criticVerified,
        source: 'instant_audit_crew',
        ...(f.ruleId || f.id
          ? {
              provenance: {
                ruleId: f.ruleId || f.id,
                ...(f.targetUrls?.length ? { targetUrls: f.targetUrls.slice(0, MAX_TARGET_URLS) } : {}),
              },
            }
          : {}),
      },
      auditRunId,
      synced: false,
    };
  });

  const prev = retireStaleOrgFindings(readLocal(domain), mapped);
  const byKey = new Map(prev.map((p) => [p.stableKey, p]));
  for (const m of mapped) {
    const existing = byKey.get(m.stableKey);
    // A re-audit must not swap the server's row id back to the crew rule id.
    const id = existing && isServerFindingId(existing.id) ? existing.id : m.id;
    byKey.set(m.stableKey, existing ? { ...existing, ...m, id, status: existing.status } : m);
  }
  const merged = Array.from(byKey.values());
  writeLocal(domain, merged);
  writeBag(domain, merged);
  rememberBoardDomain(domain);

  // The route refuses an empty list, and a clean run has nothing to save.
  if (opts.syncRemote === false || merged.length === 0) return merged;

  try {
    const res = await workerFetchWithAuthRetry(`${apiBase()}/api/findings/bulk`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        domain,
        auditRunId,
        findings: merged.map((m) => ({
          id: m.id,
          stableKey: m.stableKey,
          category: m.category,
          severity: m.severity,
          title: m.title,
          description: m.description,
          status: m.status,
          evidence: m.evidence,
          auditRunId,
        })),
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { findings?: BoardFinding[] };
      if (Array.isArray(data.findings) && data.findings.length) {
        const next = mergeBoardWithRemote(merged, data.findings as any, domain);
        writeLocal(domain, next);
        writeBag(domain, next);
        return next;
      }
    }
  } catch {
    /* offline / unsigned: keep local */
  }
  return merged;
}

function recordedTypeList(text: string): string[] {
  const match = /Tags on the page:\s*([\s\S]+?)(?:\.\s+[A-Z]|\.\s*$|$)/i.exec(text);
  if (!match) return [];
  return match[1]
    .split(/,|\band\b/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.toLowerCase() !== 'none');
}

function evidenceText(row: BoardFinding): string {
  const evidence = row.evidence;
  const how = evidence && typeof evidence === 'object' && 'howWeKnowItFailed' in evidence
    ? evidence.howWeKnowItFailed
    : '';
  return `${row.description || ''}\n${typeof how === 'string' ? how : ''}`;
}

/**
 * A stored critical identity card whose recorded tags now pass.
 * shortcut: a card with no "Tags on the page" sentence stays until the next audit. This read has no page HTML.
 */
function orgMissResolvedOnRead(row: BoardFinding): boolean {
  const criticalOrg = row.severity === 'critical'
    && (row.id === 'finding-schema-org' || /^(Missing Organization|Organization markup is not on)\b/i.test(row.title || ''));
  if (!criticalOrg) return false;
  const types = recordedTypeList(evidenceText(row));
  if (types.length === 0) return false;
  return types.some((type) => isOrganizationEntityType(type));
}

export function listLocalFindings(domain: string): BoardFinding[] {
  const local = readLocal(domain);
  const saved = local.length ? local : readBag()[normalizeDomain(domain)];
  if (!saved?.length) return [];
  const visible = saved.filter((row) => !orgMissResolvedOnRead(row));
  // Write the shorter list back so the session copy and the shared bag agree.
  // Does not schedule a workspace push. The remote copy waits for the next audit.
  if (visible.length !== saved.length) {
    writeLocal(domain, visible);
    writeBag(domain, visible);
  } else if (!local.length) {
    writeLocal(domain, saved);
  }
  return visible;
}

/** Updates the board in place and marks the workspace dirty. It does not PATCH the findings API. */
export function setFindingStatusLocal(
  domain: string,
  findings: readonly BoardFinding[],
  findingId: string,
  status: FindingWorkStatus,
): BoardFinding[] {
  const today = formatAuDay(new Date());
  const next = findings.map((finding) => {
    if (finding.id !== findingId && finding.stableKey !== findingId) return finding;
    if (status !== 'done') {
      const cleared: BoardFinding = { ...finding, status };
      delete cleared.doneOn;
      return cleared;
    }
    return { ...finding, status, doneOn: finding.doneOn || today };
  });
  writeLocal(domain, next);
  writeBag(domain, next);
  try {
    noteWorkspaceDirty();
  } catch {
    /* the bag already holds the status */
  }
  return next;
}

export async function patchFindingStatus(
  domain: string,
  findingId: string,
  status: FindingWorkStatus,
): Promise<BoardFinding | null> {
  const local = readLocal(domain);
  const idx = local.findIndex((f) => f.id === findingId || f.stableKey === findingId);
  // Until a row has a server id, the server only knows it by stable key and domain.
  const row = idx >= 0 ? local[idx] : undefined;
  const target = row && row.stableKey && !isServerFindingId(row.id) ? row.stableKey : findingId;
  if (idx >= 0) {
    local[idx] = { ...local[idx], status };
    writeLocal(domain, local);
  }
  try {
    const res = await workerFetchWithAuthRetry(
      `${apiBase()}/api/findings/${encodeURIComponent(target)}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status, domain: normalizeDomain(domain) }),
      },
    );
    if (res.ok) {
      const data = (await res.json()) as { finding?: any };
      if (data.finding) {
        const updated: BoardFinding = {
          id: data.finding.id,
          domain: data.finding.domain || normalizeDomain(domain),
          stableKey: data.finding.stableKey,
          category: data.finding.category,
          severity: data.finding.severity,
          title: data.finding.title,
          description: data.finding.description,
          status: data.finding.status,
          evidence: data.finding.evidence,
          auditRunId: data.finding.auditRunId,
          synced: true,
        };
        const next = readLocal(domain);
        const i = next.findIndex((f) => f.stableKey === updated.stableKey || f.id === updated.id);
        if (i >= 0) next[i] = updated;
        else next.unshift(updated);
        writeLocal(domain, next);
        return updated;
      }
    }
  } catch {
    /* keep local */
  }
  return idx >= 0 ? local[idx] : null;
}

