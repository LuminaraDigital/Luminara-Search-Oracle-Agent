/**
 * White-label console, public scorecards, referrals, templates and listing drafts.
 * Off unless VISIBILITY_GROWTH_ENABLED is on. Public pages record a view and publish nothing.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { brandEmailSubject, brandPdfLines, brandPromptPrefix, escapeHtml, parseBrand, type BrandMark } from '../services/visibilityGrowth/brand';
import { buildListingDraft } from '../services/visibilityGrowth/listingDraft';
import type { ListingCreatedEvent } from '../services/suiteLsi/events';
import { flagEnabled } from './preprodFlags';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { safePublicHostname } from '../services/security/publicHostname';
import type { HostedIdentity } from './userTypes';
import { billingId, json } from './workerUtils';

export type VisibilityGrowthEnv = {
  DB?: D1Database;
  VISIBILITY_GROWTH_ENABLED?: string;
};

export function visibilityGrowthEnabled(env: { VISIBILITY_GROWTH_ENABLED?: string }): boolean {
  return flagEnabled(env.VISIBILITY_GROWTH_ENABLED);
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

function field(row: unknown, key: string): unknown {
  if (!row || typeof row !== 'object') return undefined;
  for (const [name, value] of Object.entries(row)) {
    if (name === key) return value;
  }
  return undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function loadBrand(db: D1Database, accountId: string): Promise<BrandMark | null> {
  const row = await db.prepare(`SELECT org_name, brand_name, accent FROM visibility_brands WHERE account_id = ?`).bind(accountId).first();
  return parseBrand({ orgName: field(row, 'org_name'), brandName: field(row, 'brand_name'), accent: field(row, 'accent') });
}

export async function queueListingDraft(env: VisibilityGrowthEnv, event: ListingCreatedEvent): Promise<void> {
  if (!visibilityGrowthEnabled(env) || !env.DB) return;
  const accountId = event.org.suiteWorkspaceId ?? event.org.lsiOrgId;
  const draft = buildListingDraft(event.data);
  const now = Date.now();
  const id = newId('vd');
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO visibility_listing_drafts (id, account_id, event_id, address, schema_json, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, accountId, event.id, event.data.address, draft.schemaJsonLd, draft.content, now),
      env.DB.prepare(
        `INSERT INTO visibility_approvals (id, account_id, finding_id, kind, status, summary, payload_json, created_at) VALUES (?, ?, NULL, 'listing_review', 'pending', ?, ?, ?)`,
      ).bind(newId('va'), accountId, `Listing draft for ${event.data.address}. Nothing is published until you approve.`, JSON.stringify(draft), now),
    ]);
  } catch (err) {
    if (!/unique/i.test(err instanceof Error ? err.message : String(err))) throw err;
  }
}

export async function handleVisibilityGrowthRoute(
  request: Request,
  env: VisibilityGrowthEnv,
  user: HostedIdentity,
  path: string,
): Promise<Response> {
  if (!visibilityGrowthEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  if (!env.DB) return json({ ok: false, error: 'Database is not configured.', code: 'NO_DATABASE' }, 503);
  const accountId = billingId(user);
  const db = env.DB;
  if (path === '/visibility-growth/brand' && request.method === 'GET') {
    const brand = await loadBrand(db, accountId);
    return json({ ok: true, brand, prompt: brand ? brandPromptPrefix(brand) : null, pdf: brand ? brandPdfLines(brand) : [] });
  }
  if (path === '/visibility-growth/brand' && request.method === 'PUT') return saveBrand(request, db, accountId);
  if (path === '/visibility-growth/console' && request.method === 'GET') return consoleView(db, accountId);
  if (path === '/visibility-growth/clients' && request.method === 'POST') return addClient(request, db, accountId);
  if (path === '/visibility-growth/scorecards' && request.method === 'POST') return addScorecard(request, db, accountId);
  if (path === '/visibility-growth/referrals' && request.method === 'GET') return listReferrals(db, accountId);
  if (path === '/visibility-growth/referrals' && request.method === 'POST') return createReferral(db, accountId);
  if (path === '/visibility-growth/referrals/claim' && request.method === 'POST') return claimReferral(request, db, accountId);
  if (path === '/visibility-growth/templates' && request.method === 'GET') return listTemplates(db, accountId);
  if (path === '/visibility-growth/templates' && request.method === 'POST') return saveTemplate(request, db, accountId);
  const install = path.match(/^\/visibility-growth\/templates\/([A-Za-z0-9_-]{8,80})\/install$/);
  if (install && request.method === 'POST') return installTemplate(db, accountId, install[1]);
  return json({ ok: false, error: 'Not found' }, 404);
}

async function saveBrand(request: Request, db: D1Database, accountId: string): Promise<Response> {
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  if (!isObject(body.value)) return json({ ok: false, error: 'Expected a JSON object.', code: 'BAD_BODY' }, 400);
  const brand = parseBrand(body.value);
  if (!brand) return json({ ok: false, error: 'orgName and brandName are required.', code: 'BAD_BODY' }, 400);
  await db.prepare(
    `INSERT INTO visibility_brands (account_id, org_name, brand_name, accent, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET org_name = excluded.org_name, brand_name = excluded.brand_name, accent = excluded.accent, updated_at = excluded.updated_at`,
  ).bind(accountId, brand.orgName, brand.brandName, brand.accent, Date.now()).run();
  return json({
    ok: true,
    brand,
    prompt: brandPromptPrefix(brand),
    emailSubject: brandEmailSubject(brand, 'Monday briefing'),
    pdf: brandPdfLines(brand),
  });
}

async function consoleView(db: D1Database, accountId: string): Promise<Response> {
  const brand = await loadBrand(db, accountId);
  const clients = await db.prepare(`SELECT id, name FROM visibility_clients WHERE account_id = ? ORDER BY created_at DESC LIMIT 20`).bind(accountId).all();
  let workspaceName: string | null = null;
  try {
    const row = await db.prepare(`SELECT name FROM client_workspaces WHERE account_id = ?`).bind(accountId).first();
    const name = field(row, 'name');
    workspaceName = typeof name === 'string' ? name : null;
  } catch {
    workspaceName = null;
  }
  const referrals = await db.prepare(`SELECT COUNT(*) AS n FROM visibility_referrals WHERE account_id = ?`).bind(accountId).first();
  const signups = await db.prepare(
    `SELECT COUNT(*) AS n FROM visibility_referral_signups WHERE code IN (SELECT code FROM visibility_referrals WHERE account_id = ?)`,
  ).bind(accountId).first();
  const views = await db.prepare(`SELECT COUNT(*) AS n FROM visibility_scorecard_views WHERE account_id = ?`).bind(accountId).first();
  return json({
    ok: true,
    org: brand,
    clients: clients.results ?? [],
    workspaceName,
    referrals: typeof field(referrals, 'n') === 'number' ? field(referrals, 'n') : 0,
    referralSignups: typeof field(signups, 'n') === 'number' ? field(signups, 'n') : 0,
    scorecardViews: typeof field(views, 'n') === 'number' ? field(views, 'n') : 0,
    prompt: brand ? brandPromptPrefix(brand) : null,
    pdf: brand ? brandPdfLines(brand) : [],
  });
}

async function addClient(request: Request, db: D1Database, accountId: string): Promise<Response> {
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok || !isObject(body.value) || typeof body.value.name !== 'string') {
    return json({ ok: false, error: 'Send { name }.', code: 'BAD_BODY' }, 400);
  }
  const name = body.value.name.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) return json({ ok: false, error: 'Name is required.', code: 'BAD_BODY' }, 400);
  const id = newId('cl');
  await db.prepare(`INSERT INTO visibility_clients (id, account_id, name, created_at) VALUES (?, ?, ?, ?)`).bind(id, accountId, name, Date.now()).run();
  return json({ ok: true, id, name }, 201);
}

async function addScorecard(request: Request, db: D1Database, accountId: string): Promise<Response> {
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok || !isObject(body.value) || typeof body.value.domain !== 'string') {
    return json({ ok: false, error: 'Send { domain }.', code: 'BAD_BODY' }, 400);
  }
  const domain = safePublicHostname(body.value.domain);
  if (!domain) return json({ ok: false, error: 'Domain is not a public site.', code: 'BAD_DOMAIN' }, 400);
  const slug = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const id = newId('sc');
  await db.prepare(`INSERT INTO visibility_scorecards (id, account_id, domain, slug, created_at) VALUES (?, ?, ?, ?, ?)`).bind(id, accountId, domain, slug, Date.now()).run();
  return json({ ok: true, id, slug, domain }, 201);
}

export async function handlePublicScorecard(env: VisibilityGrowthEnv, path: string): Promise<Response> {
  if (!visibilityGrowthEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  if (!env.DB) return json({ ok: false, error: 'Database is not configured.' }, 503);
  const badge = path.match(/^\/scorecards\/([a-z0-9]{8,16})\/badge\.svg$/);
  const page = path.match(/^\/scorecards\/([a-z0-9]{8,16})$/);
  const slug = badge?.[1] || page?.[1];
  if (!slug) return json({ ok: false, error: 'Not found' }, 404);
  const card = await env.DB.prepare(`SELECT id, account_id, domain FROM visibility_scorecards WHERE slug = ?`).bind(slug).first();
  const id = field(card, 'id');
  const accountId = field(card, 'account_id');
  const domain = field(card, 'domain');
  if (typeof id !== 'string' || typeof accountId !== 'string' || typeof domain !== 'string') {
    return json({ ok: false, error: 'Not found' }, 404);
  }
  await env.DB.prepare(`INSERT INTO visibility_scorecard_views (id, scorecard_id, account_id, viewed_at) VALUES (?, ?, ?, ?)`).bind(newId('sv'), id, accountId, Date.now()).run();
  const brand = (await loadBrand(env.DB, accountId)) ?? { orgName: 'Luminara Suite', brandName: 'Luminara Suite', accent: '#14532d' };
  if (badge) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="48"><rect width="240" height="48" rx="6" fill="${brand.accent}"/><text x="12" y="30" fill="#ffffff" font-family="sans-serif" font-size="14">Checked by Suite: ${escapeHtml(domain)}</text></svg>`;
    return new Response(svg, { status: 200, headers: { 'content-type': 'image/svg+xml; charset=utf-8' } });
  }
  const html = `<!doctype html><html><head><title>${escapeHtml(brand.brandName)} scorecard</title></head><body><h1>${escapeHtml(brand.brandName)}</h1><p>${escapeHtml(brand.orgName)}</p><p>${escapeHtml(domain)}</p><p>Signals are not measured on this page until a watch has stored them.</p><p>Checked by Suite</p></body></html>`;
  return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

async function listReferrals(db: D1Database, accountId: string): Promise<Response> {
  const listed = await db.prepare(`SELECT code, created_at FROM visibility_referrals WHERE account_id = ? ORDER BY created_at DESC LIMIT 20`).bind(accountId).all();
  return json({ ok: true, referrals: listed.results ?? [] });
}

async function createReferral(db: D1Database, accountId: string): Promise<Response> {
  const code = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  await db.prepare(`INSERT INTO visibility_referrals (code, account_id, created_at) VALUES (?, ?, ?)`).bind(code, accountId, Date.now()).run();
  return json({ ok: true, code }, 201);
}

async function claimReferral(request: Request, db: D1Database, accountId: string): Promise<Response> {
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok || !isObject(body.value) || typeof body.value.code !== 'string' || !/^[a-z0-9]{8}$/.test(body.value.code)) {
    return json({ ok: false, error: 'Send { code }.', code: 'BAD_BODY' }, 400);
  }
  const owner = await db.prepare(`SELECT account_id FROM visibility_referrals WHERE code = ?`).bind(body.value.code).first();
  const ownerId = field(owner, 'account_id');
  if (typeof ownerId !== 'string') return json({ ok: false, error: 'Unknown code.', code: 'UNKNOWN_CODE' }, 404);
  if (ownerId === accountId) return json({ ok: false, error: 'You cannot claim your own code.', code: 'OWN_CODE' }, 400);
  try {
    await db.prepare(`INSERT INTO visibility_referral_signups (id, code, account_id, created_at) VALUES (?, ?, ?, ?)`).bind(newId('rs'), body.value.code, accountId, Date.now()).run();
  } catch (err) {
    if (!/unique/i.test(err instanceof Error ? err.message : String(err))) throw err;
  }
  return json({ ok: true, code: body.value.code });
}

async function listTemplates(db: D1Database, accountId: string): Promise<Response> {
  const listed = await db.prepare(`SELECT id, name, installed_at, created_at FROM visibility_agent_templates WHERE account_id = ? ORDER BY created_at DESC LIMIT 20`).bind(accountId).all();
  return json({ ok: true, templates: listed.results ?? [] });
}

async function saveTemplate(request: Request, db: D1Database, accountId: string): Promise<Response> {
  const body = await readBody(request, MAX_SMALL_BODY_BYTES);
  if (!body.ok || !isObject(body.value) || typeof body.value.name !== 'string' || typeof body.value.body !== 'string') {
    return json({ ok: false, error: 'Send { name, body }.', code: 'BAD_BODY' }, 400);
  }
  const name = body.value.name.replace(/\s+/g, ' ').trim().slice(0, 80);
  const text = body.value.body.trim().slice(0, 4000);
  if (!name || text.length < 8) return json({ ok: false, error: 'Name and a short body are required.', code: 'BAD_BODY' }, 400);
  const id = newId('tp');
  await db.prepare(`INSERT INTO visibility_agent_templates (id, account_id, name, body, created_at) VALUES (?, ?, ?, ?, ?)`).bind(id, accountId, name, text, Date.now()).run();
  return json({ ok: true, id, name }, 201);
}

async function installTemplate(db: D1Database, accountId: string, id: string): Promise<Response> {
  const updated = await db.prepare(`UPDATE visibility_agent_templates SET installed_at = ? WHERE id = ? AND account_id = ?`).bind(Date.now(), id, accountId).run();
  const changes = updated.meta?.changes;
  if (changes !== 1) return json({ ok: false, error: 'Not found' }, 404);
  return json({ ok: true, id, installed: true });
}
