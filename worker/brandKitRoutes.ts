/**
 * Brand kit and asset check routes (Track MK-1). 404 unless MK_ASSET_CHECK_ENABLED is "true".
 *
 *   GET  /brand-kit?projectId=   the kit for the account, or for one project (empty kit when none saved)
 *   PUT  /brand-kit              save the kit; body is the kit plus an optional projectId
 *   POST /brand-kit/check        run checkAsset against the saved kit
 *   GET,PUT /brand-kit/interview  MK-1b essence answers (mission, vision, values, purpose, tone, archetype, hooks);
 *                                 404 unless MK_BRAND_INTERVIEW_ENABLED is "true". GET adds a prefill from saved Business DNA.
 *                                 The answers are voice guidance only: checkAsset never reads them.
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
import { EMPTY_BRAND_KIT, EMPTY_ESSENCE, parseBrandEssence, parseBrandKit, type BrandKit } from '../services/marketing/brandKit';
import { SEGMENT_KINDS, checkAsset, type AssetKind, type AssetSegment, type EmailFields } from '../services/marketing/checkAsset';

const ASSET_KINDS: readonly AssetKind[] = ['social_post', 'email', 'gbp_post', 'faq_block', 'video_script', 'ad'];

export function isBrandKitEnabled(env: Pick<Env, 'MK_ASSET_CHECK_ENABLED'>): boolean {
  return flagEnabled(env.MK_ASSET_CHECK_ENABLED);
}

export function isBrandInterviewEnabled(env: Pick<Env, 'MK_BRAND_INTERVIEW_ENABLED'>): boolean {
  return flagEnabled(env.MK_BRAND_INTERVIEW_ENABLED);
}

export function isBrandKitPath(path: string): boolean {
  return path === '/brand-kit' || path === '/brand-kit/check' || path === '/brand-kit/interview';
}

async function loadKit(env: Env, accountId: string, projectId: string): Promise<{ kit: BrandKit; updatedAt: number | null; corrupt: boolean }> {
  const row = await env.DB!.prepare(`SELECT kit_json, updated_at FROM brand_kits WHERE account_id = ? AND project_id = ?`)
    .bind(accountId, projectId)
    .first<{ kit_json: string; updated_at: number }>();
  if (!row) return { kit: EMPTY_BRAND_KIT, updatedAt: null, corrupt: false };
  try {
    const parsed = parseBrandKit(JSON.parse(row.kit_json));
    if (parsed.ok) return { kit: parsed.kit, updatedAt: row.updated_at, corrupt: false };
  } catch {
    /* stored kit is unreadable */
  }
  // Never fall back to an empty kit: the next save would overwrite what is stored.
  return { kit: EMPTY_BRAND_KIT, updatedAt: row.updated_at, corrupt: true };
}

const CORRUPT_KIT = { ok: false, error: 'The saved brand kit could not be read. Contact support before saving again.', code: 'BRAND_KIT_UNREADABLE' };
const KIT_CHANGED = { ok: false, error: 'Your brand kit changed somewhere else. Reload the page and try again.', code: 'BRAND_KIT_CHANGED' };

/** Saves only if the row is still the one that was read (compare-and-swap on updated_at). Null means it moved. */
async function saveKit(env: Env, accountId: string, projectId: string, userId: string, kit: BrandKit, expected: number | null): Promise<number | null> {
  const now = Math.max(Date.now(), (expected ?? 0) + 1);
  const json = JSON.stringify(kit);
  const result =
    expected === null
      ? await env.DB!.prepare(
          `INSERT INTO brand_kits (account_id, project_id, kit_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id, project_id) DO NOTHING`,
        )
          .bind(accountId, projectId, json, userId, now)
          .run()
      : await env.DB!.prepare(
          `UPDATE brand_kits SET kit_json = ?, updated_by = ?, updated_at = ? WHERE account_id = ? AND project_id = ? AND updated_at = ?`,
        )
          .bind(json, userId, now, accountId, projectId, expected)
          .run();
  return (result.meta?.changes ?? 0) === 1 ? now : null;
}

/** Competitors and the never-say list from the account's saved Business DNA, never from the request. */
export async function savedDna(env: Env, accountId: string): Promise<{ competitors: string[]; bannedClaims: string[]; mission: string }> {
  const empty = { competitors: [], bannedClaims: [], mission: '' };
  try {
    const record = await getWorkspace(env, accountId);
    const raw = record?.payload.storage?.luminara_business_dna;
    if (!raw) return empty;
    const dna = JSON.parse(raw) as { competitors?: unknown; negativeConstraints?: unknown; mission?: unknown };
    const list = (v: unknown, max: number) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, max).map((x) => x.trim().slice(0, 200)) : [];
    return { competitors: list(dna.competitors, 50), bannedClaims: list(dna.negativeConstraints, 100),
      mission: typeof dna.mission === 'string' ? dna.mission.trim().slice(0, 400) : '' };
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
  if (path === '/brand-kit/interview' && !isBrandInterviewEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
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

  if (path === '/brand-kit/interview' && request.method === 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);

  const projectId = String((write ? body.projectId : new URL(request.url).searchParams.get('projectId')) ?? '').trim();
  let accountId = billingId(user);
  if (projectId) {
    const opened = await openProject(env, user, projectId, write && !(path === '/brand-kit/check'));
    if (!opened.ok) return json({ ok: false, error: opened.error }, opened.status);
    accountId = opened.accountId;
  }

  if (path === '/brand-kit' && request.method === 'GET') {
    const { kit, updatedAt, corrupt } = await loadKit(env, accountId, projectId);
    if (corrupt) return json(CORRUPT_KIT, 409);
    return json({ ok: true, kit, updatedAt });
  }

  if (path === '/brand-kit/interview' && request.method === 'GET') {
    const { kit, updatedAt, corrupt } = await loadKit(env, accountId, projectId);
    if (corrupt) return json(CORRUPT_KIT, 409);
    const dna = await savedDna(env, accountId);
    // Only answers the site already holds are offered, and only as a suggestion the owner confirms.
    return json({ ok: true, essence: kit.essence ?? EMPTY_ESSENCE, archetype: kit.archetype, emotionalHooks: kit.emotionalHooks, prefill: dna.mission ? { mission: dna.mission } : {}, updatedAt });
  }

  if (path === '/brand-kit/interview' && request.method === 'PUT') {
    const essence = parseBrandEssence(body);
    if (!essence.ok) return json({ ok: false, error: essence.error }, 400);
    const { kit: current, updatedAt: expected, corrupt } = await loadKit(env, accountId, projectId);
    if (corrupt) return json(CORRUPT_KIT, 409);
    const parsed = parseBrandKit({
      ...current,
      essence: essence.essence,
      ...('archetype' in body ? { archetype: body.archetype } : {}),
      ...('emotionalHooks' in body ? { emotionalHooks: body.emotionalHooks } : {}),
    });
    if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);
    const now = await saveKit(env, accountId, projectId, user.id, parsed.kit, expected);
    if (now === null) return json(KIT_CHANGED, 409);
    return json({ ok: true, kit: parsed.kit, updatedAt: now });
  }

  if (path === '/brand-kit' && request.method === 'PUT') {
    const { projectId: _ignored, essence: _essence, ...rest } = body;
    // The interview owns the essence: a plain kit save keeps what is stored.
    const { kit: current, updatedAt: expected, corrupt } = await loadKit(env, accountId, projectId);
    if (corrupt) return json(CORRUPT_KIT, 409);
    const parsed = parseBrandKit({ ...rest, ...(current.essence ? { essence: current.essence } : {}) });
    if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);
    const now = await saveKit(env, accountId, projectId, user.id, parsed.kit, expected);
    if (now === null) return json(KIT_CHANGED, 409);
    return json({ ok: true, kit: parsed.kit, updatedAt: now });
  }

  if (path === '/brand-kit/check' && request.method === 'POST') {
    const kind = body.kind as AssetKind;
    if (!ASSET_KINDS.includes(kind)) return json({ ok: false, error: `kind must be one of ${ASSET_KINDS.join(', ')}.` }, 400);
    const segments = readSegments(body.segments);
    if (!segments) return json({ ok: false, error: `segments must be a list of up to 60 items, each with a kind of ${SEGMENT_KINDS.join(', ')}.` }, 400);
    const { kit, corrupt } = await loadKit(env, accountId, projectId);
    if (corrupt) return json(CORRUPT_KIT, 409);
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
