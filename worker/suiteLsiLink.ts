/**
 * Opt-in link between a Suite workspace and an LSI org.
 * A code is shown once. A credential token is shown once. Both are stored as SHA-256.
 * Unlink revokes the link and every credential before the response returns.
 */
import type { D1Database } from '@cloudflare/workers-types';
import { flagEnabled } from './preprodFlags';
import { readBody } from './security';
import { billingId, json } from './workerUtils';
import type { HostedIdentity, McpCredential } from './userTypes';
import { LSI_MCP_SCOPES, lsiMonthlyCap, parseSuiteEventV2, suiteReceiptFor, type SuiteEventV2 } from '../services/suiteLsi/eventsV2';
import { signSuiteEvent, SUITE_SIGNATURE_HEADER, verifySuiteSignature } from '../services/suiteLsi/signature';
import { utcPeriodKey } from '../services/visibilityWatch/budget';
import { getActiveSubscription } from './quotaMiddleware';
import { normalizePlanId } from '../services/plans/planEntitlements';

const ORG_ID = /^org_[a-z0-9-]{3,40}$/;
const LINK_ID = /^lnk_[a-f0-9]{16,32}$/;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export type SuiteLsiLinkEnv = {
  DB?: D1Database;
  SUITE_LSI_LINK_ENABLED?: string;
  SUITE_LSI_BRIDGE_ENABLED?: string;
  SUITE_LSI_OUTBOUND_SECRET?: string;
  SUITE_LSI_INBOUND_SECRET?: string;
  SUITE_LSI_INBOUND_SECRET_PREVIOUS?: string;
  SUITE_LSI_WEBHOOK_SECRET?: string;
};

type LinkRow = {
  id: string;
  account_id: string;
  lsi_org_id: string;
  status: string;
  consented_at: number | null;
  revoked_at: number | null;
  monthly_cap: number;
};

export function suiteLsiLinkEnabled(env: { SUITE_LSI_LINK_ENABLED?: string }): boolean {
  return flagEnabled(env.SUITE_LSI_LINK_ENABLED);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
}

function linkCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
}

function inboundSecrets(env: SuiteLsiLinkEnv): string[] {
  return [env.SUITE_LSI_INBOUND_SECRET, env.SUITE_LSI_WEBHOOK_SECRET, env.SUITE_LSI_INBOUND_SECRET_PREVIOUS]
    .map((value) => String(value || '').trim())
    .filter((value, index, all) => value.length >= 32 && all.indexOf(value) === index);
}

function outboundSecret(env: SuiteLsiLinkEnv): string {
  return String(env.SUITE_LSI_OUTBOUND_SECRET || env.SUITE_LSI_WEBHOOK_SECRET || '').trim();
}

function rowOf(value: unknown): LinkRow | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || typeof row.account_id !== 'string' || typeof row.lsi_org_id !== 'string') return null;
  return {
    id: row.id,
    account_id: row.account_id,
    lsi_org_id: row.lsi_org_id,
    status: String(row.status || ''),
    consented_at: typeof row.consented_at === 'number' ? row.consented_at : null,
    revoked_at: typeof row.revoked_at === 'number' ? row.revoked_at : null,
    monthly_cap: Number(row.monthly_cap || 20),
  };
}

export async function handleSuiteLsiLinkRoute(
  request: Request,
  env: SuiteLsiLinkEnv,
  user: HostedIdentity | null,
  path: string,
): Promise<Response> {
  if (!suiteLsiLinkEnabled(env)) return json({ ok: false, error: 'Not found' }, 404);
  if (!env.DB) return json({ ok: false, error: 'Database is not configured.', code: 'NO_DATABASE' }, 503);
  if (path === '/lsi/links/redeem' && request.method === 'POST') return redeemLink(request, env);
  if (!user) return json({ ok: false, error: 'Sign in required.', code: 'AUTH_REQUIRED' }, 401);
  const accountId = billingId(user);
  if (path === '/lsi/links' && request.method === 'GET') return listLinks(env, accountId);
  if (path === '/lsi/links' && request.method === 'POST') return createLink(request, env, accountId);
  const consent = path.match(/^\/lsi\/links\/(lnk_[a-f0-9]{16,32})\/consent$/);
  if (consent && request.method === 'POST') return consentLink(env, accountId, consent[1]);
  const unlink = path.match(/^\/lsi\/links\/(lnk_[a-f0-9]{16,32})\/unlink$/);
  if (unlink && request.method === 'POST') return unlinkAccount(env, accountId, unlink[1]);
  return json({ ok: false, error: 'Not found' }, 404);
}

async function listLinks(env: SuiteLsiLinkEnv, accountId: string): Promise<Response> {
  const rows = await env.DB!.prepare(
    `SELECT id, lsi_org_id, status, consented_at, revoked_at FROM suite_lsi_links WHERE account_id = ? ORDER BY created_at DESC LIMIT 50`,
  )
    .bind(accountId)
    .all();
  const links = (rows.results || []).map((row) => {
    const item = row as Record<string, unknown>;
    return {
      id: item.id,
      lsiOrgId: item.lsi_org_id,
      status: item.status,
      consentedAt: item.consented_at,
      revokedAt: item.revoked_at,
    };
  });
  return json({ ok: true, links });
}

async function createLink(request: Request, env: SuiteLsiLinkEnv, accountId: string): Promise<Response> {
  const body = await readBody(request, 2048);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const lsiOrgId = body.value && typeof body.value === 'object' ? (body.value as { lsiOrgId?: unknown }).lsiOrgId : null;
  if (typeof lsiOrgId !== 'string' || !ORG_ID.test(lsiOrgId)) {
    return json({ ok: false, error: 'lsiOrgId must look like org_harbour.', code: 'BAD_ORG' }, 400);
  }
  const code = linkCode();
  const codeHash = await sha256Hex(code);
  const now = Date.now();
  const existing = rowOf(
    await env.DB!.prepare(`SELECT id, account_id, lsi_org_id, status, consented_at, revoked_at, monthly_cap FROM suite_lsi_links WHERE account_id = ? AND lsi_org_id = ?`)
      .bind(accountId, lsiOrgId)
      .first(),
  );
  if (existing && existing.status === 'linked') {
    return json({ ok: false, error: 'This org is already linked. Unlink it before creating a new code.', code: 'ALREADY_LINKED' }, 409);
  }
  const id = existing?.id || newId('lnk');
  if (existing) {
    await env.DB!.prepare(
      `UPDATE suite_lsi_links SET code_hash = ?, status = 'pending', consented_at = NULL, revoked_at = NULL, created_at = ? WHERE id = ? AND account_id = ?`,
    )
      .bind(codeHash, now, id, accountId)
      .run();
  } else {
    await env.DB!.prepare(
      `INSERT INTO suite_lsi_links (id, account_id, lsi_org_id, code_hash, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)`,
    )
      .bind(id, accountId, lsiOrgId, codeHash, now)
      .run();
  }
  return json({ ok: true, id, accountId, lsiOrgId, status: 'pending', code });
}

async function consentLink(env: SuiteLsiLinkEnv, accountId: string, id: string): Promise<Response> {
  if (!LINK_ID.test(id)) return json({ ok: false, error: 'Not found' }, 404);
  const now = Date.now();
  const result = await env.DB!.prepare(
    `UPDATE suite_lsi_links SET consented_at = ? WHERE id = ? AND account_id = ? AND status = 'pending' AND revoked_at IS NULL`,
  )
    .bind(now, id, accountId)
    .run();
  if (!result.meta.changes) return json({ ok: false, error: 'Not found' }, 404);
  return json({ ok: true, id, status: 'pending', consentedAt: now });
}

async function unlinkAccount(env: SuiteLsiLinkEnv, accountId: string, id: string): Promise<Response> {
  if (!LINK_ID.test(id)) return json({ ok: false, error: 'Not found' }, 404);
  const now = Date.now();
  const result = await env.DB!.prepare(
    `UPDATE suite_lsi_links SET status = 'revoked', revoked_at = ?, code_hash = NULL WHERE id = ? AND account_id = ? AND status != 'revoked'`,
  )
    .bind(now, id, accountId)
    .run();
  if (!result.meta.changes) return json({ ok: false, error: 'Not found' }, 404);
  await env.DB!.prepare(`UPDATE suite_lsi_credentials SET revoked_at = ? WHERE link_id = ? AND account_id = ? AND revoked_at IS NULL`)
    .bind(now, id, accountId)
    .run();
  return json({ ok: true, id, status: 'revoked', revokedAt: now });
}

async function redeemLink(request: Request, env: SuiteLsiLinkEnv): Promise<Response> {
  const secrets = inboundSecrets(env);
  if (secrets.length === 0) return json({ ok: false, error: 'LSI bridge is not configured.', code: 'NOT_CONFIGURED' }, 503);
  const body = await readBody(request, 2048);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const signed = await verifySuiteSignature(request.headers.get(SUITE_SIGNATURE_HEADER), body.text, secrets, new Date());
  if (!signed) return json({ ok: false, error: 'Signature was rejected.', code: 'BAD_SIGNATURE' }, 401);
  const raw = body.value && typeof body.value === 'object' ? (body.value as { code?: unknown; lsiOrgId?: unknown }) : {};
  if (typeof raw.code !== 'string' || typeof raw.lsiOrgId !== 'string' || !ORG_ID.test(raw.lsiOrgId)) {
    return json({ ok: false, error: 'code and lsiOrgId are required.', code: 'BAD_BODY' }, 400);
  }
  const codeHash = await sha256Hex(raw.code.trim());
  const link = rowOf(
    await env.DB!.prepare(
      `SELECT id, account_id, lsi_org_id, status, consented_at, revoked_at, monthly_cap FROM suite_lsi_links WHERE code_hash = ? AND lsi_org_id = ?`,
    )
      .bind(codeHash, raw.lsiOrgId)
      .first(),
  );
  if (!link || link.status === 'revoked' || link.revoked_at) {
    return json({ ok: false, error: 'This code is not active.', code: 'UNLINKED' }, 403);
  }
  if (!link.consented_at) return json({ ok: false, error: 'The Suite account has not consented.', code: 'CONSENT_REQUIRED' }, 403);
  const plan = await linkedPlan(env, link.account_id);
  const cap = lsiMonthlyCap(plan);
  const token = `lsi_live_${crypto.randomUUID().replace(/-/g, '')}${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const credentialId = newId('lcr');
  const period = utcPeriodKey(now);
  await env.DB!.batch([
    env.DB!.prepare(
      `UPDATE suite_lsi_links SET status = 'linked', code_hash = NULL, monthly_cap = ?, mcp_calls = 0, mcp_period = ? WHERE id = ? AND status = 'pending' AND consented_at IS NOT NULL`,
    ).bind(cap, period, link.id),
    env.DB!.prepare(
      `INSERT INTO suite_lsi_credentials (id, link_id, account_id, lsi_org_id, token_hash, scopes, monthly_cap, calls_used, period_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).bind(credentialId, link.id, link.account_id, link.lsi_org_id, tokenHash, LSI_MCP_SCOPES.join(','), cap, period, now),
  ]);
  return json({
    ok: true,
    linkId: link.id,
    accountId: link.account_id,
    lsiOrgId: link.lsi_org_id,
    status: 'linked',
    scopes: [...LSI_MCP_SCOPES],
    monthlyCap: cap,
    token,
  });
}

export async function acceptV2Event(env: SuiteLsiLinkEnv, rawBody: string, value: unknown): Promise<Response> {
  if (!suiteLsiLinkEnabled(env)) {
    return json({ ok: false, error: 'This endpoint accepts lsi.listing_created.', code: 'BAD_EVENT' }, 400);
  }
  const event = parseSuiteEventV2(value);
  if (!event || event.type === 'suite.handoff' || event.type === 'suite.decision' || event.type === 'suite.receipt' || event.type === 'suite.listing_suggestion') {
    return json({ ok: false, error: 'This endpoint accepts an inbound v2 handoff, decision or receipt.', code: 'BAD_EVENT' }, 400);
  }
  if (!env.DB) return json({ ok: false, error: 'Database is not configured.', code: 'NO_DATABASE' }, 503);
  const link = rowOf(
    await env.DB.prepare(
      `SELECT id, account_id, lsi_org_id, status, consented_at, revoked_at, monthly_cap FROM suite_lsi_links WHERE lsi_org_id = ? AND account_id = ?`,
    )
      .bind(event.org.lsiOrgId, event.org.suiteWorkspaceId)
      .first(),
  );
  if (!link || link.status !== 'linked' || link.revoked_at) {
    return json({ ok: false, error: 'This org is not linked to that Suite workspace.', code: 'UNLINKED' }, 403);
  }
  if (link.account_id !== event.org.suiteWorkspaceId) {
    return json({ ok: false, error: 'Workspace does not match the link.', code: 'TENANT' }, 403);
  }
  const now = Date.now();
  const receipt = suiteReceiptFor(event, new Date(now).toISOString());
  if (!receipt) return json({ ok: false, error: 'Could not build a receipt.', code: 'BAD_EVENT' }, 400);
  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO lsi_inbound_events (id, account_id, event_type, payload_json, received_at) VALUES (?, ?, ?, ?, ?)`,
      ).bind(event.id, link.account_id, event.type, rawBody, now),
      env.DB.prepare(
        `INSERT INTO suite_lsi_receipts (id, account_id, event_id, direction, event_type, created_at) VALUES (?, ?, ?, 'lsi-to-suite', ?, ?)`,
      ).bind(receipt.id, link.account_id, event.id, event.type, now),
    ]);
  } catch (err) {
    if (!/unique/i.test(err instanceof Error ? err.message : String(err))) throw err;
    const existing = await env.DB.prepare(`SELECT id FROM suite_lsi_receipts WHERE event_id = ? AND account_id = ?`)
      .bind(event.id, link.account_id)
      .first();
    if (!existing) return json({ ok: false, error: 'Duplicate event.', code: 'DUPLICATE' }, 409);
    return signedReceipt(env, receipt, true);
  }
  return signedReceipt(env, receipt, false);
}

async function linkedPlan(env: SuiteLsiLinkEnv, accountId: string): Promise<string> {
  try {
    const sub = await getActiveSubscription(env as never, { id: accountId, source: 'firebase', accountId });
    return normalizePlanId(sub?.plan);
  } catch {
    return 'free';
  }
}

async function signedReceipt(env: SuiteLsiLinkEnv, receipt: SuiteEventV2, duplicate: boolean): Promise<Response> {
  const secret = outboundSecret(env);
  const body = JSON.stringify({ ok: true, duplicate, receipt });
  const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
  if (secret.length >= 32) {
    headers[SUITE_SIGNATURE_HEADER] = await signSuiteEvent(body, secret, Math.floor(Date.now() / 1000));
  }
  return new Response(body, { status: 200, headers });
}

type Resolved = { user: HostedIdentity; credential: McpCredential };

export async function resolveLsiMcpUser(
  request: Request,
  env: SuiteLsiLinkEnv,
): Promise<Resolved | { response: Response } | null> {
  const header = request.headers.get('authorization') || '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  const signature = request.headers.get(SUITE_SIGNATURE_HEADER);
  const looksLikeLsi = bearer.startsWith('lsi_live_') || (suiteLsiLinkEnabled(env) && !!signature);
  if (!looksLikeLsi) return null;
  if (!suiteLsiLinkEnabled(env)) {
    return { response: json({ ok: false, error: 'LSI link is off.', code: 'LINK_DISABLED' }, 404) };
  }
  if (!env.DB) return { response: json({ ok: false, error: 'Database is not configured.', code: 'NO_DATABASE' }, 503) };
  if (bearer.startsWith('lsi_live_')) return resolveBearer(env, bearer);
  return resolveHmac(request, env, signature || '');
}

async function resolveBearer(env: SuiteLsiLinkEnv, token: string): Promise<Resolved | { response: Response }> {
  const tokenHash = await sha256Hex(token);
  const row = await env.DB!.prepare(
    `SELECT c.id, c.account_id, c.lsi_org_id, c.scopes, c.revoked_at AS credential_revoked, l.status, l.revoked_at AS link_revoked
     FROM suite_lsi_credentials c JOIN suite_lsi_links l ON l.id = c.link_id
     WHERE c.token_hash = ?`,
  )
    .bind(tokenHash)
    .first();
  const found = row as Record<string, unknown> | null;
  if (!found || found.credential_revoked || found.link_revoked || found.status !== 'linked') {
    return { response: json({ ok: false, error: 'LSI credential was revoked or the link is closed.', code: 'UNLINKED' }, 401) };
  }
  return identity(String(found.account_id), String(found.lsi_org_id), String(found.id), String(found.scopes || ''));
}

async function resolveHmac(request: Request, env: SuiteLsiLinkEnv, signature: string): Promise<Resolved | { response: Response }> {
  const secrets = inboundSecrets(env);
  const raw = await request.clone().text();
  const ok = await verifySuiteSignature(signature, raw, secrets, new Date());
  if (!ok) return { response: json({ ok: false, error: 'Signature was rejected.', code: 'BAD_SIGNATURE' }, 401) };
  const lsiOrgId = request.headers.get('x-luminara-org') || '';
  const workspace = request.headers.get('x-luminara-workspace') || '';
  if (!ORG_ID.test(lsiOrgId) || workspace.length < 3) {
    return { response: json({ ok: false, error: 'X-Luminara-Org and X-Luminara-Workspace are required.', code: 'BAD_ORG' }, 401) };
  }
  const link = rowOf(
    await env.DB!.prepare(
      `SELECT id, account_id, lsi_org_id, status, consented_at, revoked_at, monthly_cap FROM suite_lsi_links WHERE lsi_org_id = ? AND account_id = ? AND status = 'linked' AND revoked_at IS NULL`,
    )
      .bind(lsiOrgId, workspace)
      .first(),
  );
  if (!link) return { response: json({ ok: false, error: 'This org is not linked.', code: 'UNLINKED' }, 401) };
  return identity(link.account_id, link.lsi_org_id, `hmac:${link.id}`, LSI_MCP_SCOPES.join(','));
}

function identity(accountId: string, lsiOrgId: string, id: string, scopes: string): Resolved {
  return {
    user: { id: `lsi:${lsiOrgId}`, source: 'firebase', accountId },
    credential: {
      kind: 'lsi_link',
      id,
      scopes: scopes.split(',').map((scope) => scope.trim()).filter(Boolean),
    },
  };
}

export async function spendLsiLinkCall(
  db: D1Database,
  credentialId: string,
  tool: string,
  now: number,
): Promise<{ ok: true } | { ok: false; error: string; code: string }> {
  if (!(LSI_MCP_SCOPES as readonly string[]).includes(tool)) {
    return { ok: false, error: 'This LSI credential cannot call that tool.', code: 'SCOPE_INSUFFICIENT' };
  }
  const period = utcPeriodKey(now);
  if (credentialId.startsWith('hmac:')) {
    const linkId = credentialId.slice(5);
    await db.prepare(
      `UPDATE suite_lsi_links SET mcp_calls = 0, mcp_period = ? WHERE id = ? AND status = 'linked' AND revoked_at IS NULL AND mcp_period != ?`,
    )
      .bind(period, linkId, period)
      .run();
    const spent = await db.prepare(
      `UPDATE suite_lsi_links SET mcp_calls = mcp_calls + 1 WHERE id = ? AND status = 'linked' AND revoked_at IS NULL AND mcp_period = ? AND mcp_calls < monthly_cap`,
    )
      .bind(linkId, period)
      .run();
    if (!spent.meta.changes) return { ok: false, error: 'The monthly LSI cap is spent or the link is closed.', code: 'UNLINKED' };
    return { ok: true };
  }
  const row = await db.prepare(
    `SELECT c.period_key, l.status, l.revoked_at, c.revoked_at AS credential_revoked
     FROM suite_lsi_credentials c JOIN suite_lsi_links l ON l.id = c.link_id WHERE c.id = ?`,
  )
    .bind(credentialId)
    .first();
  const found = row as Record<string, unknown> | null;
  if (!found || found.status !== 'linked' || found.revoked_at || found.credential_revoked) {
    return { ok: false, error: 'This LSI credential was revoked.', code: 'UNLINKED' };
  }
  if (found.period_key !== period) {
    await db.prepare(`UPDATE suite_lsi_credentials SET calls_used = 0, period_key = ? WHERE id = ? AND revoked_at IS NULL`)
      .bind(period, credentialId)
      .run();
  }
  const spent = await db.prepare(
    `UPDATE suite_lsi_credentials SET calls_used = calls_used + 1 WHERE id = ? AND revoked_at IS NULL AND period_key = ? AND calls_used < monthly_cap`,
  )
    .bind(credentialId, period)
    .run();
  if (!spent.meta.changes) return { ok: false, error: 'The monthly LSI cap is spent.', code: 'PLAN_CAP' };
  return { ok: true };
}
