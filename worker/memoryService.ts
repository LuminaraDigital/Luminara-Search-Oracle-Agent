/**
 * Hosted memory facts API (W8 incremental before Vectorize).
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, json } from './workerUtils';
import { putCounterBestEffort } from './securityHardening';
import { randomId } from '../services/projects/projectUtils';
import { OWNER_STAMPS, toTrustTier } from './memoryTrust';

const DAILY_INSERT_CAP = 100;

const LIST_PAGE_SIZE = 100;

/** `<createdAt>_<id>` from a previous page, or null for the first page or a malformed value. */
function parseListCursor(raw: string | null): { createdAt: number; id: string } | null {
  const match = raw ? /^(\d{1,16})_([A-Za-z0-9_-]{1,80})$/.exec(raw) : null;
  return match ? { createdAt: Number(match[1]), id: match[2] } : null;
}

/**
 * The owner's memory list, newest first. Deleted facts are left out; replaced facts are kept and
 * marked, so the owner can see what changed. `?before=<nextBefore>` returns the next page.
 */
export async function listMemoryFacts(env: Env, user: HostedIdentity, request?: Request): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const accountId = billingId(user);
  const cursor = parseListCursor(request ? new URL(request.url).searchParams.get('before') : null);
  const res = await env.DB.prepare(
    `SELECT id, account_id, text, source, kind, status, created_at, trust_tier, origin FROM memory_facts
     WHERE account_id = ? AND (status IS NULL OR status <> 'deleted')
       AND (? IS NULL OR created_at < ? OR (created_at = ? AND id < ?))
     ORDER BY created_at DESC, id DESC LIMIT ?`,
  )
    .bind(accountId, cursor?.createdAt ?? null, cursor?.createdAt ?? null, cursor?.createdAt ?? null, cursor?.id ?? null, LIST_PAGE_SIZE + 1)
    .all<{
      id: string;
      account_id: string;
      text: string;
      source: string;
      kind: string | null;
      status: string | null;
      created_at: number;
      trust_tier: string | null;
      origin: string | null;
    }>();

  const rows = res.results || [];
  const page = rows.slice(0, LIST_PAGE_SIZE);
  return json({
    ok: true,
    facts: page.map((r) => ({
      id: r.id,
      accountId: r.account_id,
      text: r.text,
      source: r.source,
      kind: r.kind || 'fact',
      status: r.status === 'superseded' ? 'superseded' : 'active',
      createdAt: r.created_at,
      trustTier: toTrustTier(r.trust_tier),
      origin: r.origin || 'legacy',
    })),
    nextBefore: rows.length > LIST_PAGE_SIZE ? `${page[page.length - 1].created_at}_${page[page.length - 1].id}` : null,
  });
}

export async function createMemoryFact(
  request: Request,
  env: Env,
  user: HostedIdentity,
): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const body = (await request.json().catch(() => ({}))) as { text?: string; accountId?: unknown; userId?: unknown };
  // Reject client-supplied tenancy fields (mass assignment / IDOR).
  if (body.accountId !== undefined || body.userId !== undefined) {
    return json(
      { ok: false, error: 'accountId/userId are not accepted; identity comes from auth', code: 'INVALID_PAYLOAD' },
      400,
    );
  }
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 2000) : '';
  if (!text) return json({ ok: false, error: 'text required' }, 400);

  const accountId = billingId(user);

  if (env.LUMINARA_KV) {
    const day = new Date().toISOString().slice(0, 10);
    const quotaKey = `memory_daily:${accountId}:${day}`;
    const used = Number((await env.LUMINARA_KV.get(quotaKey)) || 0);
    if (used >= DAILY_INSERT_CAP) {
      return json(
        {
          ok: false,
          error: `Daily memory write limit of ${DAILY_INSERT_CAP} reached.`,
          code: 'MEMORY_DAILY_CAP',
        },
        429,
      );
    }
    await putCounterBestEffort(env, quotaKey, String(used + 1), 2 * 86400);
  }

  const id = randomId('mem', 10);
  const createdAt = Date.now();
  const { upsertMemoryVector, appendMemoryHistory } = await import('./memoryRag');
  const vector = await upsertMemoryVector(env, accountId, id, text, { source: 'hosted' });
  await env.DB.prepare(
    `INSERT INTO memory_facts (id, account_id, text, source, created_at, embedding_provider, vector_id, metadata_json, trust_tier, origin)
     VALUES (?, ?, ?, 'hosted', ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      accountId,
      text,
      createdAt,
      vector.provider === 'none' ? null : vector.provider,
      vector.vectorId,
      JSON.stringify({ source: 'hosted' }),
      OWNER_STAMPS.memoryFacts.tier,
      OWNER_STAMPS.memoryFacts.origin,
    )
    .run();
  await appendMemoryHistory(env, {
    accountId,
    memoryFactId: id,
    event: 'ADD',
    text,
    metadata: { source: 'hosted', provider: vector.provider },
  });

  return json({
    ok: true,
    fact: { id, accountId, text, source: 'hosted', createdAt, provider: vector.provider },
  });
}
