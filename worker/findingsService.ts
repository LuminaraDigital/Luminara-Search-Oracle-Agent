/**
 * Findings board (W2 / WDL Product): D1-backed work items from Instant Audit crew findings.
 * Never ingest Oracle chat ValidatorFinding rows here.
 */
import type { Env } from './env';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { identify, json, billingId } from './workerUtils';
import { findingStableKey } from '../services/audit/findingStableKey';

const MAX_BULK = 50;
const STATUSES = new Set(['open', 'in_progress', 'done', 'wont_fix']);
const CATEGORIES = new Set([
  'schema',
  'technical',
  'content_quality',
  'eeat',
  'citations',
  'competitor_gap',
]);
const SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);
/** Crew rule ids such as finding-schema-org. Server ids (fnd_...) and stable keys (fk_...) never match. */
const RULE_ID = /^[a-z0-9-]{1,64}$/;

export type FindingRow = {
  id: string;
  audit_run_id: string;
  account_id: string;
  client_id: string | null;
  domain: string;
  stable_key: string;
  category: string;
  severity: string;
  title: string;
  description: string;
  evidence_json: string | null;
  status: string;
  owner: string | null;
  due_at: number | null;
  created_at: number;
  updated_at: number;
};

export function randomId(prefix: string): string {
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  return `${prefix}_${Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function normalizeDomain(raw: string): string {
  return raw
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .toLowerCase()
    .trim();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Keeps the client's rule id as evidence.provenance.ruleId, never as the row id.
 * Any other value in that slot is dropped.
 */
function withRuleId(evidence: unknown, itemId: unknown): unknown {
  if (!isPlainObject(evidence)) return evidence;
  const next = { ...evidence };
  const provenance = isPlainObject(next.provenance) ? { ...next.provenance } : {};
  const ruleId = [provenance.ruleId, itemId].find((v) => typeof v === 'string' && RULE_ID.test(v));
  if (ruleId) provenance.ruleId = ruleId;
  else delete provenance.ruleId;
  if (Object.keys(provenance).length) next.provenance = provenance;
  else delete next.provenance;
  return next;
}

export function rowToPublic(row: FindingRow) {
  let evidence: unknown = null;
  if (row.evidence_json) {
    try {
      evidence = JSON.parse(row.evidence_json);
    } catch {
      evidence = null;
    }
  }
  return {
    id: row.id,
    auditRunId: row.audit_run_id,
    domain: row.domain,
    stableKey: row.stable_key,
    category: row.category,
    severity: row.severity,
    title: row.title,
    description: row.description,
    evidence,
    status: row.status,
    owner: row.owner,
    dueAt: row.due_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    clientId: row.client_id,
  };
}

export type FindingUpsert = {
  id: string;
  auditRunId: string;
  accountId: string;
  clientId: string | null;
  domain: string;
  stableKey: string;
  category: string;
  severity: string;
  title: string;
  description: string;
  evidenceJson: string | null;
  status: string;
  owner: string | null;
  dueAt: number | null;
  now: number;
};

/** One row per account, domain and stable key. A repeat updates the text and evidence and keeps the work status. */
export async function upsertAuditFinding(env: Env, f: FindingUpsert): Promise<FindingRow | null> {
  await env.DB!.prepare(
    `INSERT INTO audit_findings (
      id, audit_run_id, account_id, client_id, domain, stable_key,
      category, severity, title, description, evidence_json, status, owner, due_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, domain, stable_key) DO UPDATE SET
      audit_run_id = excluded.audit_run_id,
      category = excluded.category,
      severity = excluded.severity,
      title = excluded.title,
      description = excluded.description,
      evidence_json = COALESCE(excluded.evidence_json, audit_findings.evidence_json),
      updated_at = excluded.updated_at,
      client_id = COALESCE(excluded.client_id, audit_findings.client_id)
    `,
  )
    .bind(
      f.id,
      f.auditRunId,
      f.accountId,
      f.clientId,
      f.domain,
      f.stableKey,
      f.category,
      f.severity,
      f.title,
      f.description,
      f.evidenceJson,
      f.status,
      f.owner,
      f.dueAt,
      f.now,
      f.now,
    )
    .run();
  return env.DB!.prepare(`SELECT * FROM audit_findings WHERE account_id = ? AND domain = ? AND stable_key = ?`)
    .bind(f.accountId, f.domain, f.stableKey)
    .first<FindingRow>();
}

type BulkItem = {
  category?: string;
  severity?: string;
  title?: string;
  description?: string;
  evidence?: unknown;
  status?: string;
  owner?: string;
  dueAt?: number;
  auditRunId?: string;
  stableKey?: string;
  id?: string;
};

export async function handleFindingsRoute(
  request: Request,
  env: Env,
  path: string,
): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);

  const who = await identify(request, env);
  if (who.error || !who.user) {
    return json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
  }
  const accountId = billingId(who.user);

  // GET /findings?domain=
  if (path === '/findings' && request.method === 'GET') {
    const url = new URL(request.url);
    const domainRaw = url.searchParams.get('domain') || '';
    const domain = normalizeDomain(domainRaw);
    if (!domain) return json({ ok: false, error: 'domain query required' }, 400);
    const status = url.searchParams.get('status');
    let sql = `SELECT * FROM audit_findings WHERE account_id = ? AND domain = ?`;
    const binds: unknown[] = [accountId, domain];
    if (status && STATUSES.has(status)) {
      sql += ` AND status = ?`;
      binds.push(status);
    }
    sql += ` ORDER BY updated_at DESC LIMIT 200`;
    const res = await env.DB.prepare(sql)
      .bind(...binds)
      .all<FindingRow>();
    const rows = (res.results || []) as FindingRow[];
    return json({ ok: true, findings: rows.map(rowToPublic) });
  }

  // POST /findings/bulk
  if (path === '/findings/bulk' && request.method === 'POST') {
    const raw = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!raw.ok) return json({ ok: false, error: raw.error }, raw.status);
    const body = (raw.value || {}) as { domain?: string; clientId?: string | null; findings?: BulkItem[]; auditRunId?: string };
    const domain = normalizeDomain(body.domain || '');
    if (!domain) return json({ ok: false, error: 'domain required' }, 400);
    const items = Array.isArray(body.findings) ? body.findings.slice(0, MAX_BULK) : [];
    if (items.length === 0) return json({ ok: false, error: 'findings array required' }, 400);

    const auditRunId = (body.auditRunId || items[0]?.auditRunId || randomId('run')).slice(0, 64);
    const clientId = body.clientId ? String(body.clientId).slice(0, 128) : null;
    const now = Date.now();
    const upserted: ReturnType<typeof rowToPublic>[] = [];
    let skipped = 0;

    for (const item of items) {
      const title = String(item.title || '').trim().slice(0, 240);
      const category = String(item.category || '').trim();
      const severity = String(item.severity || 'medium').trim();
      const description = String(item.description || '').trim().slice(0, 4000);
      if (!title || !CATEGORIES.has(category) || !SEVERITIES.has(severity)) {
        skipped += 1;
        continue;
      }
      const status = item.status && STATUSES.has(item.status) ? item.status : 'open';
      const stableKey =
        (item.stableKey && String(item.stableKey).slice(0, 64)) ||
        findingStableKey(domain, category, title);
      // Crew ids such as finding-schema-org are the same for every account.
      // The primary key is global, so a second account's insert throws and /findings/bulk returns 500.
      const id = randomId('fnd');
      let evidenceJson: string | null = null;
      if (item.evidence !== undefined) {
        try {
          evidenceJson = JSON.stringify(withRuleId(item.evidence, item.id)).slice(0, 20_000);
        } catch {
          evidenceJson = null;
        }
      }
      const owner = item.owner ? String(item.owner).slice(0, 120) : null;
      const dueAt = typeof item.dueAt === 'number' && Number.isFinite(item.dueAt) ? item.dueAt : null;

      const row = await upsertAuditFinding(env, {
        id,
        auditRunId,
        accountId,
        clientId,
        domain,
        stableKey,
        category,
        severity,
        title,
        description,
        evidenceJson,
        status,
        owner,
        dueAt,
        now,
      });
      if (row) upserted.push(rowToPublic(row));
    }

    try {
      const { ingestAuditFindingsToGraph } = await import('./memoryAutoIngest');
      await ingestAuditFindingsToGraph(env, {
        accountId,
        domain,
        findings: upserted.map((f) => ({
          id: f.id,
          severity: f.severity,
          category: f.category,
          title: f.title,
          status: (f.status as 'open' | 'in_progress' | 'done' | 'wont_fix') || 'open',
        })),
      });
    } catch {
      /* optional bi-temporal graph ingest */
    }

    return json({ ok: true, auditRunId, findings: upserted, skipped });
  }

  // PATCH /findings/:id
  const patchMatch = path.match(/^\/findings\/([^/]+)$/);
  if (patchMatch && request.method === 'PATCH') {
    const findingId = decodeURIComponent(patchMatch[1]);
    const raw = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!raw.ok) return json({ ok: false, error: raw.error }, raw.status);
    const body = (raw.value || {}) as {
      status?: string;
      owner?: string | null;
      dueAt?: number | null;
      domain?: string;
    };

    let existing = await env.DB.prepare(
      `SELECT * FROM audit_findings WHERE id = ? AND account_id = ?`,
    )
      .bind(findingId, accountId)
      .first<FindingRow>();
    // A client whose row has not synced yet only knows the stable key, which is unique per domain.
    const patchDomain = normalizeDomain(typeof body.domain === 'string' ? body.domain : '');
    if (!existing && patchDomain) {
      existing = await env.DB.prepare(
        `SELECT * FROM audit_findings WHERE account_id = ? AND domain = ? AND stable_key = ?`,
      )
        .bind(accountId, patchDomain, findingId)
        .first<FindingRow>();
    }
    if (!existing) return json({ ok: false, error: 'Not found' }, 404);

    const nextStatus =
      body.status && STATUSES.has(body.status) ? body.status : existing.status;
    const nextOwner =
      body.owner === null
        ? null
        : body.owner !== undefined
          ? String(body.owner).slice(0, 120)
          : existing.owner;
    const nextDue =
      body.dueAt === null
        ? null
        : typeof body.dueAt === 'number' && Number.isFinite(body.dueAt)
          ? body.dueAt
          : existing.due_at;
    const now = Date.now();

    await env.DB.prepare(
      `UPDATE audit_findings SET status = ?, owner = ?, due_at = ?, updated_at = ? WHERE id = ? AND account_id = ?`,
    )
      .bind(nextStatus, nextOwner, nextDue, now, existing.id, accountId)
      .run();

    const row = await env.DB.prepare(`SELECT * FROM audit_findings WHERE id = ? AND account_id = ?`)
      .bind(existing.id, accountId)
      .first<FindingRow>();
    if (row) {
      try {
        const { ingestAuditFindingsToGraph } = await import('./memoryAutoIngest');
        await ingestAuditFindingsToGraph(env, {
          accountId,
          domain: row.domain,
          findings: [
            {
              id: row.id,
              severity: row.severity,
              category: row.category,
              title: row.title,
              status: (row.status as 'open' | 'in_progress' | 'done' | 'wont_fix') || 'open',
            },
          ],
        });
      } catch {
        /* optional bi-temporal graph ingest */
      }
    }
    return json({ ok: true, finding: row ? rowToPublic(row) : null });
  }

  return json({ error: 'Method not allowed' }, 405);
}
