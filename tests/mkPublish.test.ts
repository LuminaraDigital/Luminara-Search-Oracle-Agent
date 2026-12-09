import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker/env';
import type { HostedIdentity } from '../worker/userTypes';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';
import { checkOrRecordExternalEffect, DEFAULT_EXTERNAL_EFFECT_LEASE_MS } from '../worker/externalEffectsService';
import {
  approveActionRequest,
  consumeApprovedRequest,
  getOwnedToolRequest,
} from '../worker/mcpGovernance';
import { getConnectionWithSecret, saveConnection } from '../worker/connectorVault';
import { checkWordPressSite, encodeWpSecret, markdownToHtml } from '../worker/wordpressPublish';
import {
  cancelScheduledPublications,
  canApprovePublish,
  decidePublish,
  executePublish,
  failClosedChecker,
  requestPublish,
  type PublishDeps,
} from '../worker/publishService';
import { handlePublishRoute } from '../worker/publishRoutes';
import { collectExportPayload, eraseAccountRows } from '../worker/privacyService';

const KEY = 'k'.repeat(40);
const ACCOUNT = 'acct';
const PROJECT = 'proj1';
const OWNER: HostedIdentity = { id: 'tg-owner', source: 'telegram', accountId: ACCOUNT };
const STAFF: HostedIdentity = { id: 'tg-staff', source: 'telegram', accountId: 'acct-staff' };
const VIEWER: HostedIdentity = { id: 'tg-viewer', source: 'telegram', accountId: 'acct-viewer' };

type Harness = {
  db: SqliteD1;
  env: Env;
  connectionId: string;
  fetchMock: ReturnType<typeof vi.fn>;
  deps: PublishDeps;
};

function okResponse(status = 201) {
  return () => new Response(JSON.stringify({ id: 42, link: 'https://blog.example.com/?p=42', status: 'draft' }), { status });
}

async function setup(opts: { flag?: string; reply?: () => Response | Promise<Response> } = {}): Promise<Harness> {
  const db = createSqliteD1();
  const env = { DB: db, MK_PUBLISH_ENABLED: opts.flag ?? 'true', CONNECTOR_ENCRYPTION_KEY: KEY, ENVIRONMENT: 'staging' } as unknown as Env;
  db.sqlite.exec(`
    INSERT INTO projects (id, account_id, client_id, domain, name, created_at, updated_at) VALUES ('${PROJECT}', '${ACCOUNT}', 'c1', 'blog.example.com', 'Blog', 1, 1);
    INSERT INTO prepared_assets (id, account_id, kind, title, body_md, status, project_id, channel, scheduled_for, created_at, updated_at)
      VALUES ('asset1', '${ACCOUNT}', 'blog_post', 'Hello', 'First paragraph.\n\nSecond <b>paragraph</b>.', 'ready', '${PROJECT}', 'wordpress', NULL, 1, 1);
    INSERT INTO client_workspaces (id, account_id, name, created_at, updated_at) VALUES ('ws1', '${ACCOUNT}', 'Agency', 1, 1);
    INSERT INTO client_workspace_members (workspace_id, email, user_id, role, client_id, status, invited_at)
      VALUES ('ws1', 'staff@x.com', 'tg-staff', 'staff', NULL, 'active', 1),
             ('ws1', 'viewer@x.com', 'tg-viewer', 'client_viewer', 'c1', 'active', 1);
  `);
  const saved = await saveConnection(env, {
    accountId: ACCOUNT,
    projectId: PROJECT,
    provider: 'wordpress',
    externalId: 'https://blog.example.com',
    scopes: 'posts:draft,posts:future',
    secret: encodeWpSecret('editor', 'abcd efgh ijkl'),
  });
  if (!saved.ok) throw new Error(saved.error);
  const fetchMock = vi.fn(async () => (opts.reply ?? okResponse())());
  return {
    db,
    env,
    connectionId: saved.id,
    fetchMock,
    deps: { check: async () => ({ ok: true }), wp: { fetchFn: fetchMock as unknown as typeof fetch, hostIsPublic: async () => true } },
  };
}

async function approvedRequest(h: Harness): Promise<string> {
  const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
  if (!req.ok) throw new Error(req.code);
  const decided = await decidePublish(h.env, h.deps, {
    accountId: ACCOUNT, user: OWNER, requestId: req.requestId, decision: 'approve', seenBodyHash: req.preview.bodyHash,
  });
  if (!decided.ok) throw new Error(decided.code);
  return req.requestId;
}

const rows = (h: Harness, sql: string) => h.db.sqlite.prepare(sql).all() as Array<Record<string, unknown>>;

afterEach(() => vi.unstubAllGlobals());

describe('MK-3 approval', () => {
  it('refuses a new publish while the flag is off', async () => {
    const h = await setup({ flag: 'false' });
    const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    expect(req).toMatchObject({ ok: false, code: 'PUBLISH_DISABLED' });
    expect(rows(h, `SELECT id FROM mcp_action_requests`)).toEqual([]);
  });

  it('fails closed when no asset checker is wired', async () => {
    const h = await setup();
    const req = await requestPublish(h.env, { wp: h.deps.wp }, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    expect(req).toMatchObject({ ok: false, code: 'ASSET_CHECK_FAILED' });
    expect(await failClosedChecker({} as never)).toMatchObject({ ok: false });
    expect(rows(h, `SELECT id FROM mcp_action_requests`)).toEqual([]);
  });

  it('shows the exact body in the preview and stores a publish-kind request', async () => {
    const h = await setup();
    const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    if (!req.ok) throw new Error(req.code);
    expect(req.preview.bodyMd).toBe('First paragraph.\n\nSecond <b>paragraph</b>.');
    expect(req.preview.result).toBe('draft');
    expect(rows(h, `SELECT kind, status, tool_name FROM mcp_action_requests`)).toEqual([
      { kind: 'publish', status: 'pending', tool_name: 'publish:wordpress' },
    ]);
  });

  it('refuses an approval for text that changed after the request, or a stale screen', async () => {
    const h = await setup();
    const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    if (!req.ok) throw new Error(req.code);
    const stale = await decidePublish(h.env, h.deps, { accountId: ACCOUNT, user: OWNER, requestId: req.requestId, decision: 'approve', seenBodyHash: 'not-the-hash' });
    expect(stale).toMatchObject({ ok: false, code: 'ASSET_CHANGED' });
    h.db.sqlite.exec(`UPDATE prepared_assets SET body_md = 'Edited.' WHERE id = 'asset1'`);
    const edited = await decidePublish(h.env, h.deps, { accountId: ACCOUNT, user: OWNER, requestId: req.requestId, decision: 'approve', seenBodyHash: req.preview.bodyHash });
    expect(edited).toMatchObject({ ok: false, code: 'ASSET_CHANGED' });
  });

  it('voids an approval when the body, title or schedule is edited afterwards', async () => {
    for (const edit of [
      `UPDATE prepared_assets SET body_md = body_md || ' extra' WHERE id = 'asset1'`,
      `UPDATE prepared_assets SET title = 'Other' WHERE id = 'asset1'`,
      `UPDATE prepared_assets SET scheduled_for = ${Date.now() + 3 * 3600_000} WHERE id = 'asset1'`,
    ]) {
      const h = await setup();
      const id = await approvedRequest(h);
      h.db.sqlite.exec(edit);
      const res = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
      expect(res).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
      expect(h.fetchMock).not.toHaveBeenCalled();
    }
  });

  it('refuses a replay: the approval is single use', async () => {
    const h = await setup();
    const id = await approvedRequest(h);
    const first = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
    expect(first.ok).toBe(true);
    const second = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
    expect(second).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    expect(rows(h, `SELECT status FROM mcp_action_requests`)).toEqual([{ status: 'consumed' }]);
  });

  it('refuses an expired approval', async () => {
    const h = await setup();
    const id = await approvedRequest(h);
    h.db.sqlite.exec(`UPDATE mcp_action_requests SET expires_at = ${Date.now() - 1}`);
    const res = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
    expect(res).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
    expect(h.fetchMock).not.toHaveBeenCalled();

    const h2 = await setup();
    const req = await requestPublish(h2.env, h2.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h2.connectionId });
    if (!req.ok) throw new Error(req.code);
    h2.db.sqlite.exec(`UPDATE mcp_action_requests SET expires_at = ${Date.now() - 1}`);
    const late = await decidePublish(h2.env, h2.deps, { accountId: ACCOUNT, user: OWNER, requestId: req.requestId, decision: 'approve', seenBodyHash: req.preview.bodyHash });
    expect(late).toMatchObject({ ok: false, code: 'EXPIRED' });
  });

  it('refuses execute for a request nobody approved', async () => {
    const h = await setup();
    const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    if (!req.ok) throw new Error(req.code);
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('never lets client_viewer approve, and lets staff approve only with the owner grant', async () => {
    const h = await setup();
    const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    if (!req.ok) throw new Error(req.code);
    const ask = (user: HostedIdentity) =>
      decidePublish(h.env, h.deps, { accountId: ACCOUNT, user, requestId: req.requestId, decision: 'approve', seenBodyHash: req.preview.bodyHash });
    expect(await ask(VIEWER)).toMatchObject({ ok: false, code: 'NOT_APPROVER' });
    expect(await ask(STAFF)).toMatchObject({ ok: false, code: 'NOT_APPROVER' });
    // Even a viewer row flagged as approver cannot approve: the check only honours role = staff.
    h.db.sqlite.exec(`UPDATE client_workspace_members SET publish_approver = 1 WHERE user_id = 'tg-viewer'`);
    expect(await canApprovePublish(h.env, VIEWER, ACCOUNT)).toBe(false);
    h.db.sqlite.exec(`UPDATE client_workspace_members SET publish_approver = 1 WHERE user_id = 'tg-staff'`);
    expect(await ask(STAFF)).toMatchObject({ ok: true, status: 'approved' });
  });

  it('refuses a client_viewer at the route and cannot grant approvers unless owner', async () => {
    const h = await setup();
    const post = (user: HostedIdentity, path: string, body: unknown) =>
      handlePublishRoute(new Request(`https://x.test/api${path}`, { method: 'POST', body: JSON.stringify(body) }), h.env, user, path, h.deps);
    const asViewer = await post(VIEWER, '/publish/requests', { projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    expect(asViewer!.status).toBe(403);
    const grant = await post(STAFF, '/publish/approvers', { email: 'staff@x.com', allowed: true });
    expect(grant!.status).toBe(403);
    const ownerGrant = await post(OWNER, '/publish/approvers', { email: 'staff@x.com', allowed: true });
    expect(ownerGrant!.status).toBe(200);
    expect(await canApprovePublish(h.env, STAFF, ACCOUNT)).toBe(true);
  });

  it('cannot be approved through the tool approval paths', async () => {
    const h = await setup();
    const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    if (!req.ok) throw new Error(req.code);
    expect(await getOwnedToolRequest(h.env, req.requestId, ACCOUNT)).toBeNull();
    expect(await approveActionRequest(h.env, req.requestId, OWNER.id, ACCOUNT)).toBe(false);
    expect(await consumeApprovedRequest(h.env, ACCOUNT, 'publish:wordpress', PROJECT, {})).toBe(false);
    expect(rows(h, `SELECT status FROM mcp_action_requests`)).toEqual([{ status: 'pending' }]);
  });
});

describe('MK-3 external effects ledger', () => {
  const args = { accountId: ACCOUNT, projectId: PROJECT, targetSystem: 'wordpress', actionKind: 'publish_post', payload: { assetId: 'a', slot: 'draft' } };

  it('noTakeover turns a stale lease into unknown and never reruns it', async () => {
    const h = await setup();
    const t0 = 1_000_000;
    const first = await checkOrRecordExternalEffect(h.env, { ...args, noTakeover: true, now: t0 });
    expect(first.duplicate).toBe(false);
    const later = t0 + DEFAULT_EXTERNAL_EFFECT_LEASE_MS + 1;
    const second = await checkOrRecordExternalEffect(h.env, { ...args, noTakeover: true, now: later });
    expect(second).toMatchObject({ duplicate: true, unknown: true });
    expect(rows(h, `SELECT status FROM external_effects`)).toEqual([{ status: 'unknown' }]);
    const third = await checkOrRecordExternalEffect(h.env, { ...args, noTakeover: true, now: later + 10 });
    expect(third).toMatchObject({ duplicate: true, unknown: true });
  });

  it('noTakeover refuses with no database', async () => {
    const res = await checkOrRecordExternalEffect({} as Env, { ...args, noTakeover: true });
    expect(res).toMatchObject({ duplicate: true, refused: 'no_database' });
  });

  it('existing callers keep today behaviour: stale lease is taken over, no database is not a duplicate', async () => {
    const h = await setup();
    const t0 = 1_000_000;
    expect((await checkOrRecordExternalEffect(h.env, { ...args, now: t0 })).duplicate).toBe(false);
    expect(await checkOrRecordExternalEffect(h.env, { ...args, now: t0 + 1000 })).toMatchObject({ duplicate: true, inProgress: true });
    const takeover = await checkOrRecordExternalEffect(h.env, { ...args, now: t0 + DEFAULT_EXTERNAL_EFFECT_LEASE_MS + 1 });
    expect(takeover.duplicate).toBe(false);
    expect(rows(h, `SELECT status FROM external_effects`)).toEqual([{ status: 'pending' }]);
    const noDb = await checkOrRecordExternalEffect({} as Env, args);
    expect(noDb.duplicate).toBe(false);
  });
});

describe('MK-3 WordPress executor', () => {
  it('sends a draft with Basic auth, finalizes only after 2xx with an id, and keeps the effect result', async () => {
    const h = await setup();
    const id = await approvedRequest(h);
    const res = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
    if (!res.ok) throw new Error(res.code);
    expect(res.publication).toMatchObject({ status: 'handed_off', remote_id: '42', remote_url: 'https://blog.example.com/?p=42' });
    const [url, init] = h.fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://blog.example.com/wp-json/wp/v2/posts');
    expect(init.redirect).toBe('manual');
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${btoa('editor:abcd efgh ijkl')}`);
    const sent = JSON.parse(init.body as string);
    expect(sent.status).toBe('draft');
    expect(sent.content).toContain('Second &lt;b&gt;paragraph&lt;/b&gt;');
    expect(rows(h, `SELECT status, result_json FROM external_effects`)).toEqual([
      { status: 'completed', result_json: JSON.stringify({ remoteId: '42', remoteUrl: 'https://blog.example.com/?p=42' }) },
    ]);
  });

  it('hands a scheduled post to WordPress as future, with the date in GMT', async () => {
    const h = await setup();
    const when = Date.now() + 24 * 3600_000;
    h.db.sqlite.exec(`UPDATE prepared_assets SET scheduled_for = ${when}`);
    const id = await approvedRequest(h);
    const res = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
    expect(res.ok).toBe(true);
    const sent = JSON.parse((h.fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(sent.status).toBe('future');
    expect(sent.date_gmt).toBe(new Date(when).toISOString().slice(0, 19));
  });

  it('refuses a schedule less than five minutes ahead', async () => {
    const h = await setup();
    h.db.sqlite.exec(`UPDATE prepared_assets SET scheduled_for = ${Date.now() + 60_000}`);
    const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId });
    expect(req).toMatchObject({ ok: false, code: 'SCHEDULE_TOO_SOON' });
  });

  it('does not finalize on a 5xx, a timeout or a 2xx without an id: unknown, never retried', async () => {
    const cases: Array<() => Response | Promise<Response>> = [
      () => new Response('boom', { status: 502 }),
      () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      () => { throw new Error('network'); },
    ];
    for (const reply of cases) {
      const h = await setup({ reply });
      const id = await approvedRequest(h);
      const res = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
      expect(res).toMatchObject({ ok: false, code: 'UNKNOWN_NEEDS_READBACK' });
      expect(rows(h, `SELECT status FROM external_effects`)).toEqual([{ status: 'unknown' }]);
      expect(rows(h, `SELECT status, remote_id FROM asset_publications`)).toEqual([{ status: 'unknown', remote_id: null }]);
      // A fresh approval for the same item does not call WordPress again.
      const again = await approvedRequest(h);
      const retry = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: again });
      expect(retry).toMatchObject({ ok: false, code: 'UNKNOWN_NEEDS_READBACK' });
      expect(h.fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('records a 4xx as failed and allows a fresh approval to try again', async () => {
    let status = 401;
    const h = await setup({ reply: () => (status === 401 ? new Response('no', { status }) : okResponse()()) });
    const id = await approvedRequest(h);
    const res = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
    expect(res).toMatchObject({ ok: false, code: 'DESTINATION_REJECTED' });
    expect(rows(h, `SELECT status FROM external_effects`)).toEqual([{ status: 'failed' }]);
    status = 201;
    const again = await approvedRequest(h);
    const retry = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: again });
    expect(retry.ok).toBe(true);
    expect(rows(h, `SELECT status FROM external_effects`)).toEqual([{ status: 'completed' }]);
  });

  it('does not post a second time for the same item and slot', async () => {
    const h = await setup();
    const first = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: await approvedRequest(h) });
    expect(first.ok).toBe(true);
    const second = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: await approvedRequest(h) });
    expect(second).toMatchObject({ ok: true, duplicate: true });
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('runs the asset check again at publish time', async () => {
    const h = await setup();
    const id = await approvedRequest(h);
    const res = await executePublish(h.env, { ...h.deps, check: async () => ({ ok: false, reasons: ['banned claim'] }) }, { accountId: ACCOUNT, requestId: id });
    expect(res).toMatchObject({ ok: false, code: 'ASSET_CHECK_FAILED', reasons: ['banned claim'] });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('refuses execute with the flag off even for an approved request', async () => {
    const h = await setup();
    const id = await approvedRequest(h);
    h.env.MK_PUBLISH_ENABLED = 'false';
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id })).toMatchObject({ ok: false, code: 'PUBLISH_DISABLED' });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('only talks to a public https site on the standard port', async () => {
    const allow = { hostIsPublic: async () => true };
    expect(await checkWordPressSite('http://blog.example.com', allow)).toMatchObject({ ok: false });
    expect(await checkWordPressSite('https://blog.example.com:8443', allow)).toMatchObject({ ok: false });
    expect(await checkWordPressSite('https://127.0.0.1', allow)).toMatchObject({ ok: false });
    expect(await checkWordPressSite('https://localhost', allow)).toMatchObject({ ok: false });
    expect(await checkWordPressSite('https://user:pw@blog.example.com', allow)).toMatchObject({ ok: false });
    expect(await checkWordPressSite('https://blog.example.com', { hostIsPublic: async () => false })).toMatchObject({ ok: false });
    expect(await checkWordPressSite('https://blog.example.com/', allow)).toEqual({ ok: true, base: 'https://blog.example.com' });
  });

  it('escapes HTML when converting the body', () => {
    expect(markdownToHtml('# Title\n\n<script>x</script>')).toBe('<h2>Title</h2>\n<p>&lt;script&gt;x&lt;/script&gt;</p>');
  });
});

describe('MK-3 connector vault, cancel and privacy', () => {
  it('stores the credential encrypted, bound to the account, and never in the clear', async () => {
    const h = await setup();
    const [row] = rows(h, `SELECT token_enc FROM connector_connections`);
    expect(String(row!.token_enc).startsWith('v1:')).toBe(true);
    expect(String(row!.token_enc)).not.toContain('abcd');
    expect((await getConnectionWithSecret(h.env, ACCOUNT, h.connectionId))?.secret).toContain('abcd efgh ijkl');
    expect(await getConnectionWithSecret(h.env, 'other', h.connectionId)).toBeNull();
    h.db.sqlite.exec(`UPDATE connector_connections SET account_id = 'other'`);
    expect(await getConnectionWithSecret(h.env, 'other', h.connectionId)).toBeNull();
  });

  it('moves scheduled posts back to draft when the flag is off (state route kill path)', async () => {
    const h = await setup();
    const when = Date.now() + 24 * 3600_000;
    h.db.sqlite.exec(`UPDATE prepared_assets SET scheduled_for = ${when}`);
    const res = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: await approvedRequest(h) });
    expect(res.ok).toBe(true);
    h.env.MK_PUBLISH_ENABLED = 'false';
    const out = await handlePublishRoute(
      new Request(`https://x.test/api/publish/state?projectId=${PROJECT}`),
      h.env, OWNER, '/publish/state', h.deps,
    );
    expect(((await out!.json()) as { enabled: boolean }).enabled).toBe(false);
    const [, init] = h.fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(h.fetchMock.mock.calls[1]![0]).toBe('https://blog.example.com/wp-json/wp/v2/posts/42');
    expect(JSON.parse(init.body as string)).toEqual({ status: 'draft' });
    expect(rows(h, `SELECT status FROM asset_publications`)).toEqual([{ status: 'cancelled' }]);
    expect(await cancelScheduledPublications(h.env, h.deps, ACCOUNT)).toEqual({ cancelled: 0, failed: 0 });
  });

  it('exports connections without the token and publications, and erases both for one account only', async () => {
    const h = await setup();
    h.db.sqlite.exec(`
      INSERT INTO connector_connections (id, account_id, project_id, provider, external_id, scopes, token_enc, key_version, created_at, updated_at)
        VALUES ('other-conn', 'other', 'p2', 'wordpress', 'https://o.example.com', '', 'v1:x:y', 1, 1, 1);
      INSERT INTO asset_publications (id, account_id, project_id, asset_id, asset_body_hash, target, connection_id, approval_id, status, created_at, updated_at)
        VALUES ('pub-other', 'other', 'p2', 'a', 'h', 'wordpress', 'other-conn', 'ap-other', 'handed_off', 1, 1);
    `);
    const when = Date.now() + 24 * 3600_000;
    h.db.sqlite.exec(`UPDATE prepared_assets SET scheduled_for = ${when}`);
    await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: await approvedRequest(h) });

    const payload = await collectExportPayload(h.env, ACCOUNT);
    expect((payload.connectorConnections as unknown[]).length).toBe(1);
    expect((payload.assetPublications as unknown[]).length).toBe(1);
    const text = JSON.stringify(payload);
    expect(text).not.toContain('token_enc');
    expect(text).not.toContain('abcd efgh');
    expect(text).not.toContain('v1:');

    // DNS-over-HTTPS answers with a public address; the stub counts only calls to the site.
    const fetchStub = vi.fn(async (url: string) =>
      String(url).includes('cloudflare-dns.com')
        ? new Response(JSON.stringify({ Status: 0, Answer: [{ type: String(url).includes('type=AAAA') ? 28 : 1, data: String(url).includes('type=AAAA') ? '2606:4700::1' : '93.184.216.34' }] }))
        : new Response('{}', { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchStub);
    const counts = await eraseAccountRows(h.env, ACCOUNT);
    expect(counts.scheduled_posts_returned_to_draft).toBe(1);
    expect(fetchStub.mock.calls.filter(([u]) => !String(u).includes('cloudflare-dns.com')).length).toBe(1);
    expect(rows(h, `SELECT account_id FROM connector_connections`)).toEqual([{ account_id: 'other' }]);
    expect(rows(h, `SELECT account_id FROM asset_publications`)).toEqual([{ account_id: 'other' }]);
  });
});

describe('MK-3 review fixes', () => {
  it('lets the same unchanged item and slot be published again after a cancel', async () => {
    const h = await setup();
    h.db.sqlite.exec(`UPDATE prepared_assets SET scheduled_for = ${Date.now() + 24 * 3600_000}`);
    const first = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: await approvedRequest(h) });
    if (!first.ok) throw new Error(first.code);
    const cancelled = await cancelScheduledPublications(h.env, h.deps, ACCOUNT);
    expect(cancelled.cancelled).toBe(1);
    const again = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: await approvedRequest(h) });
    expect(again).toMatchObject({ ok: true });
    expect(h.fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not spend the approval when the connection is gone or the ledger refuses', async () => {
    const h = await setup();
    const id = await approvedRequest(h);
    h.db.sqlite.exec(`DELETE FROM connector_connections`);
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id })).toMatchObject({ ok: false, code: 'CONNECTION_NOT_FOUND' });
    expect(rows(h, `SELECT status FROM mcp_action_requests`)).toEqual([{ status: 'approved' }]);

    const h2 = await setup();
    const id2 = await approvedRequest(h2);
    // Another run holds a fresh lease on the same item and slot.
    await checkOrRecordExternalEffect(h2.env, {
      accountId: ACCOUNT, projectId: PROJECT, targetSystem: 'wordpress', actionKind: 'publish_post', noTakeover: true,
      payload: { assetId: 'asset1', slot: 'draft', bodyHash: (await requestPublish(h2.env, h2.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h2.connectionId }) as { preview: { bodyHash: string } }).preview.bodyHash, connectionId: h2.connectionId },
    });
    expect(await executePublish(h2.env, h2.deps, { accountId: ACCOUNT, requestId: id2 })).toMatchObject({ ok: false, code: 'IN_PROGRESS' });
    expect(rows(h2, `SELECT status FROM mcp_action_requests WHERE id = '${id2}'`)).toEqual([{ status: 'approved' }]);
    expect(h2.fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a title or body that would be cut off', async () => {
    const h = await setup();
    h.db.sqlite.exec(`UPDATE prepared_assets SET title = '${'t'.repeat(301)}'`);
    expect(await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId })).toMatchObject({ ok: false, code: 'ASSET_TOO_LONG' });
    h.db.sqlite.exec(`UPDATE prepared_assets SET title = 'ok', body_md = '${'x'.repeat(100_000)}'`);
    expect(await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: PROJECT, assetId: 'asset1', connectionId: h.connectionId })).toMatchObject({ ok: false, code: 'ASSET_TOO_LONG' });
  });

  it('checks the site resolves to a public address at execute and cancel, not only on save', async () => {
    const h = await setup();
    const id = await approvedRequest(h);
    const blocked = { ...h.deps, wp: { ...h.deps.wp, hostIsPublic: async () => false } };
    expect(await executePublish(h.env, blocked, { accountId: ACCOUNT, requestId: id })).toMatchObject({ ok: false, code: 'DESTINATION_REJECTED' });
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(rows(h, `SELECT status FROM mcp_action_requests`)).toEqual([{ status: 'approved' }]);

    const ok = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: id });
    if (!ok.ok) throw new Error(ok.code);
    const cancel = await (await import('../worker/publishService')).cancelPublication(h.env, blocked, { accountId: ACCOUNT, publicationId: ok.publication.id });
    expect(cancel).toMatchObject({ ok: false, code: 'DESTINATION_REJECTED' });
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });
});
