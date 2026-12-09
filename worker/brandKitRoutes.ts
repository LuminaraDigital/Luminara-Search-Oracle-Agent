/**
 * Brand kit and asset check routes (Track MK-1). 404 unless MK_ASSET_CHECK_ENABLED is "true".
 *
 *   GET  /brand-kit?projectId=   the kit for the account, or for one project (empty kit when none saved)
 *   PUT  /brand-kit              save the kit; body is the kit plus an optional projectId
 *   POST /brand-kit/check        run checkAsset against the saved kit
 *
 * Session auth. A project id goes through openProject, so a client login only reads its own client's kit
 * and cannot save. Approved claims, banned words and the rest are the owner's own rules, so they are
 * stored as given after validation. A check never trusts the request for evidence, competitors or the
 * never-say list: competitors and negativeConstraints are read from the account's saved Business DNA, and
 * facts can cite approved claims only until the audit and claim ledger feed evidence in a later slice.
 */
import type { Env } from './env';
import { json, identify, billingId } from './workerUtils';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { flagEnabled } from './preprodFlags';
import { openProject } from './tenantGate';
import { getWorkspace } from './userStore';
import { EMPTY_BRAND_KIT, parseBrandKit, type BrandKit } from '../services/marketing/brandKit';
import { SEGMENT_KINDS, checkAsset, type AssetKind, type AssetSegment, type EmailFields } from '../services/marketing/checkAsset';

const ASSET_KINDS: readonly AssetKind[] = ['social_post', 'email', 'gbp_post', 'faq_block', 'video_script', 'ad'];

export function isBrandKitEnabled(env: Pick<Env, 'MK_ASSET_CHECK_ENABLED'>): boolean {
  return flagEnabled(env.MK_ASSET_CHECK_ENABLED);
}

export function isBrandKitPath(path: string): boolean {
  return path === '/brand-kit' || path === '/brand-kit/check';
}

async function loadKit(env: Env, accountId: string, projectId: string): Promise<{ kit: BrandKit; updatedAt: number | null }> {
  const row = await env.DB!.prepare(`SELECT kit_json, updated_at FROM brand_kits WHERE account_id = ? AND project_id = ?`)
    .bind(accountId, projectId)
    .first<{ kit_json: string; updated_at: number }>();
  if (!row) return { kit: EMPTY_BRAND_KIT, updatedAt: null };
  try {
    const parsed = parseBrandKit(JSON.parse(row.kit_json));
    if (parsed.ok) return { kit: parsed.kit, updatedAt: row.updated_at };
  } catch {
    /* fall through to the empty kit */
  }
  return { kit: EMPTY_BRAND_KIT, updatedAt: row.updated_at };
}

/** Competitors and the never-say list from the account's saved Business DNA, never from the request. */
export async function savedDna(env: Env, accountId: string): Promise<{ competitors: string[]; bannedClaims: string[] }> {
  const empty = { competitors: [], bannedClaims: [] };
  try {
    const record = await getWorkspace(env, accountId);
    const raw = record?.payload.storage?.luminara_business_dna;
    if (!raw) return empty;
    const dna = JSON.parse(raw) as { competitors?: unknown; negativeConstraints?: unknown };
    const list = (v: unknown, max: number) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, max).map((x) => x.trim().slice(0, 200)) : [];
    return { competitors: list(dna.competitors, 50), bannedClaims: list(dna.negativeConstraints, 100) };
  } catch {
    return empty;
  }
}

function readSegments(value: unknown): AssetSegment[] | null {
  if (!Array.isArray(value) || value.length > 60) return null;
  const out: AssetSegment[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return null;
    const row = entry as Record<string, unknown>;
    // Unknown kinds are kept as sent so checkAsset reports them as invalid_segment.
    out.push({
      kind: (typeof row.kind === 'string' ? row.kind : '') as AssetSegment['kind'],
      text: typeof row.text === 'string' ? row.text : '',
      ...(typeof row.source_id === 'string' ? { source_id: row.source_id.slice(0, 120) } : {}),
    });
  }
  return out;
}

function readEmail(value: unknown): EmailFields | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  const pick = (v: unknown) => (typeof v === 'string' ? v.slice(0, 300) : undefined);
  return { senderName: pick(row.senderName), unsubscribeUrl: pick(row.unsubscribeUrl), postalAddress: pick(row.postalAddress) };
}

export async function handleBrandKitRoute(request: Request, env: Env, path: string): Promise<Response | null> {
  if (!isBrandKitPath(path)) return null;
  if (!isBrandKitEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  const who = await identify(request, env);
  if (who.error || !who.user) return json({ ok: false, error: who.error || 'Unauthorized', code: 'AUTH_REQUIRED' }, 401);
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const user = who.user;
  const write = request.method !== 'GET';
  if (request.method !== 'GET' && request.method !== 'PUT' && request.method !== 'POST') {
    return json({ ok: false, error: 'Method not allowed' }, 405);
  }

  let body: Record<string, unknown> = {};
  if (write) {
    const read = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!read.ok) return json({ ok: false, error: read.error }, read.status);
    if (!read.value || typeof read.value !== 'object' || Array.isArray(read.value)) return json({ ok: false, error: 'Send a JSON object.' }, 400);
    body = read.value as Record<string, unknown>;
  }

  const projectId = String((write ? body.projectId : new URL(request.url).searchParams.get('projectId')) ?? '').trim();
  let accountId = billingId(user);
  if (projectId) {
    const opened = await openProject(env, user, projectId, write && !(path === '/brand-kit/check'));
    if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
    accountId = opened.accountId;
  }

  if (path === '/brand-kit' && request.method === 'GET') {
    const { kit, updatedAt } = await loadKit(env, accountId, projectId);
    return json({ ok: true, kit, updatedAt });
  }

  if (path === '/brand-kit' && request.method === 'PUT') {
    const { projectId: _ignored, ...rest } = body;
    const parsed = parseBrandKit(rest);
    if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO brand_kits (account_id, project_id, kit_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(account_id, project_id) DO UPDATE SET kit_json = excluded.kit_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
      .bind(accountId, projectId, JSON.stringify(parsed.kit), user.id, now)
      .run();
    return json({ ok: true, kit: parsed.kit, updatedAt: now });
  }

  if (path === '/brand-kit/check' && request.method === 'POST') {
    const kind = body.kind as AssetKind;
    if (!ASSET_KINDS.includes(kind)) return json({ ok: false, error: `kind must be one of ${ASSET_KINDS.join(', ')}.` }, 400);
    const segments = readSegments(body.segments);
    if (!segments) return json({ ok: false, error: `segments must be a list of up to 60 items, each with a kind of ${SEGMENT_KINDS.join(', ')}.` }, 400);
    const { kit } = await loadKit(env, accountId, projectId);
    const dna = await savedDna(env, accountId);
    const result = checkAsset({
      kind,
      segments,
      kit,
      bannedClaims: dna.bannedClaims,
      competitors: dna.competitors,
      email: readEmail(body.email),
    });
    // Evidence in the request is ignored on purpose: only approved claims can back a fact here.
    return json({ ok: true, ...result, evidenceAccepted: false });
  }

  return json({ ok: false, error: 'Method not allowed' }, 405);
}
