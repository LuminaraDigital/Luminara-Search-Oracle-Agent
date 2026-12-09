import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker/env';
import type { HostedIdentity } from '../worker/userTypes';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';
import { saveConnection } from '../worker/connectorVault';
import { encodeWpSecret } from '../worker/wordpressPublish';
import { decidePublish, executePublish, requestPublish, type PublishDeps } from '../worker/publishService';
import {
  decideAgencyApproval,
  listPendingApprovals,
  portfolioFor,
  setApprovalPolicy,
  setClientApprover,
} from '../worker/agencyService';
import { handleAgencyRoute, isAgencyPath } from '../worker/agencyRoutes';
import { inviteMember } from '../worker/clientWorkspace';
import { collectExportPayload, eraseAccountRows } from '../worker/privacyService';
import { flagEnabled, PREPROD_GATED_FLAGS } from '../worker/preprodFlags';

const KEY = 'k'.repeat(40);
const ACCOUNT = 'acct';
const P1 = 'proj1';
const P2 = 'proj2';
const id = (userId: string, accountId: string): HostedIdentity => ({ id: userId, source: 'telegram', accountId });
const OWNER = id('tg-owner', ACCOUNT);
const STAFF = id('tg-staff', 'acct-staff');
const STAFF_NO_GRANT = id('tg-staff2', 'acct-staff2');
const CLIENT_A = id('tg-ca', 'acct-ca');
const CLIENT_B = id('tg-cb', 'acct-cb');
const VIEWER = id('tg-viewer', 'acct-viewer');
const PENDING = id('tg-pending', 'acct-pending');
const OUTSIDER = id('tg-out', 'acct-out');

type Harness = { db: SqliteD1; env: Env; connectionId: string; fetchMock: ReturnType<typeof vi.fn>; deps: PublishDeps };

async function setup(opts: { agency?: string } = {}): Promise<Harness> {
  const db = createSqliteD1();
  const env = {
    DB: db,
    MK_PUBLISH_ENABLED: 'true',
    MK_AGENCY_ENABLED: opts.agency ?? 'true',
    CONNECTOR_ENCRYPTION_KEY: KEY,
    ENVIRONMENT: 'staging',
  } as unknown as Env;
  db.sqlite.exec(`
    INSERT INTO projects (id, account_id, client_id, domain, name, created_at, updated_at) VALUES
      ('${P1}', '${ACCOUNT}', 'c1', 'one.example.com', 'Client One', 1, 1),
      ('${P2}', '${ACCOUNT}', 'c2', 'two.example.com', 'Client Two', 1, 1);
    INSERT INTO prepared_assets (id, account_id, kind, title, body_md, status, project_id, channel, scheduled_for, created_at, updated_at) VALUES
      ('asset1', '${ACCOUNT}', 'blog_post', 'Hello', 'First paragraph.', 'ready', '${P1}', 'wordpress', NULL, 1, 1),
      ('asset2', '${ACCOUNT}', 'blog_post', 'Other', 'Second client text.', 'ready', '${P2}', 'wordpress', NULL, 1, 1);
    INSERT INTO client_workspaces (id, account_id, name, created_at, updated_at) VALUES ('ws1', '${ACCOUNT}', 'Agency', 1, 1);
    INSERT INTO client_workspace_members (workspace_id, email, user_id, role, client_id, status, invited_at, publish_approver, client_approver) VALUES
      ('ws1', 'owner@x.com', 'tg-owner', 'owner', NULL, 'active', 1, 0, 0),
      ('ws1', 'staff@x.com', 'tg-staff', 'staff', NULL, 'active', 1, 1, 0),
      ('ws1', 'staff2@x.com', 'tg-staff2', 'staff', NULL, 'active', 1, 0, 0),
      ('ws1', 'ca@x.com', 'tg-ca', 'client_viewer', 'c1', 'active', 1, 0, 1),
      ('ws1', 'cb@x.com', 'tg-cb', 'client_viewer', 'c2', 'active', 1, 0, 1),
      ('ws1', 'viewer@x.com', 'tg-viewer', 'client_viewer', 'c1', 'active', 1, 0, 0),
      ('ws1', 'pending@x.com', 'tg-pending', 'client_viewer', 'c1', 'invited', 1, 0, 1);
  `);
  const connectionId = await (async () => {
    const saved = await saveConnection(env, {
      accountId: ACCOUNT, projectId: P1, provider: 'wordpress', externalId: 'https://one.example.com',
      scopes: 'posts:draft,posts:future', secret: encodeWpSecret('editor', 'abcd efgh ijkl'),
    });
    if (!saved.ok) throw new Error(saved.error);
    await saveConnection(env, {
      accountId: ACCOUNT, projectId: P2, provider: 'wordpress', externalId: 'https://two.example.com',
      scopes: 'posts:draft,posts:future', secret: encodeWpSecret('editor', 'abcd efgh ijkl'),
    });
    return saved.id;
  })();
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ id: 42, link: 'https://one.example.com/?p=42', status: 'draft' }), { status: 201 }),
  );
  return {
    db, env, connectionId, fetchMock,
    deps: { check: async () => ({ ok: true }), wp: { fetchFn: fetchMock as unknown as typeof fetch, hostIsPublic: async () => true } },
  };
}

const rows = (h: Harness, sql: string) => h.db.sqlite.prepare(sql).all() as Array<Record<string, unknown>>;

async function request(h: Harness, project = P1, asset = 'asset1') {
  const conn = rows(h, `SELECT id FROM connector_connections WHERE project_id = '${project}'`)[0]!.id as string;
  const req = await requestPublish(h.env, h.deps, { accountId: ACCOUNT, projectId: project, assetId: asset, connectionId: conn });
  if (!req.ok) throw new Error(req.code);
  return req;
}

const decide = (h: Harness, user: HostedIdentity, requestId: string, hash: string, over: Record<string, unknown> = {}) =>
  decideAgencyApproval(h.env, h.deps, { user, projectId: P1, requestId, decision: 'approve', seenBodyHash: hash, ...over } as never);

async function setMode(h: Harness, mode: string, clientId = 'c1') {
  const res = await setApprovalPolicy(h.env, OWNER, { clientId, mode });
  if (!res.ok) throw new Error(res.code);
}

afterEach(() => vi.unstubAllGlobals());

describe('MK-4 flag', () => {
  it('is gated preprod and off unless set', () => {
    expect(PREPROD_GATED_FLAGS).toContain('MK_AGENCY_ENABLED');
    expect(flagEnabled(undefined)).toBe(false);
    expect(isAgencyPath('/agency/portfolio')).toBe(true);
    expect(isAgencyPath('/agencyx')).toBe(false);
  });

  it('refuses every agency action with the flag off, and a saved client rule still blocks staff approving alone', async () => {
    const h = await setup();
    await setMode(h, 'client');
    const req = await request(h);
    h.env.MK_AGENCY_ENABLED = 'false';
    expect(await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'AGENCY_DISABLED' });
    expect(await portfolioFor(h.env, OWNER)).toMatchObject({ ok: false, code: 'AGENCY_DISABLED' });
    expect(await listPendingApprovals(h.env, CLIENT_A, P1)).toMatchObject({ ok: false, code: 'AGENCY_DISABLED' });
    expect(await setApprovalPolicy(h.env, OWNER, { clientId: 'c1', mode: 'staff' })).toMatchObject({ ok: false, code: 'AGENCY_DISABLED' });
    expect(await setClientApprover(h.env, OWNER, { email: 'ca@x.com', allowed: false })).toMatchObject({ ok: false, code: 'AGENCY_DISABLED' });
    // MK-3 route cannot be used to skip the client.
    const viaMk3 = await decidePublish(h.env, h.deps, { accountId: ACCOUNT, user: OWNER, requestId: req.requestId, decision: 'approve', seenBodyHash: req.preview.bodyHash });
    expect(viaMk3).toMatchObject({ ok: false, code: 'USE_AGENCY_APPROVAL' });
    const route = await handleAgencyRoute(new Request('https://x.test/api/agency/portfolio'), h.env, OWNER, '/agency/portfolio');
    expect(await route!.json()).toMatchObject({ ok: true, enabled: false, clients: [] });
    expect(rows(h, `SELECT status FROM mcp_action_requests`)).toEqual([{ status: 'pending' }]);
  });
});

describe('MK-4 client approver', () => {
  it('approves for their own client, and the publication row records who approved', async () => {
    const h = await setup();
    await setMode(h, 'client');
    const req = await request(h);
    const res = await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash);
    expect(res).toMatchObject({ ok: true, status: 'approved' });
    const done = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId });
    expect(done.ok).toBe(true);
    expect(rows(h, `SELECT approved_by, staff_approved_by, client_approved_by FROM asset_publications`)).toEqual([
      { approved_by: 'tg-ca', staff_approved_by: null, client_approved_by: 'tg-ca' },
    ]);
  });

  it('refuses another client, reading as not found, in both directions', async () => {
    const h = await setup();
    await setMode(h, 'client');
    await setMode(h, 'client', 'c2');
    const r1 = await request(h);
    expect(await decide(h, CLIENT_B, r1.requestId, r1.preview.bodyHash)).toMatchObject({ ok: false, status: 404 });
    expect(await listPendingApprovals(h.env, CLIENT_B, P1)).toMatchObject({ ok: false, status: 404 });
    const r2 = await request(h, P2, 'asset2');
    const wrong = await decideAgencyApproval(h.env, h.deps, { user: CLIENT_A, projectId: P2, requestId: r2.requestId, decision: 'approve', seenBodyHash: r2.preview.bodyHash });
    expect(wrong).toMatchObject({ ok: false, status: 404 });
    // Right project id but the wrong request id is also not found.
    const mixed = await decideAgencyApproval(h.env, h.deps, { user: CLIENT_A, projectId: P1, requestId: r2.requestId, decision: 'approve', seenBodyHash: r2.preview.bodyHash });
    expect(mixed).toMatchObject({ ok: false, status: 404 });
    expect(rows(h, `SELECT status FROM mcp_action_requests`).every((r) => r.status === 'pending')).toBe(true);
  });

  it('never lets a plain client viewer, a pending invite, staff without the grant or an outsider approve', async () => {
    const h = await setup();
    await setMode(h, 'client');
    const req = await request(h);
    expect(await decide(h, VIEWER, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'NOT_APPROVER' });
    expect(await decide(h, PENDING, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, status: 404 });
    expect(await decide(h, STAFF_NO_GRANT, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'NOT_APPROVER' });
    expect(await decide(h, OUTSIDER, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, status: 404 });
    // The viewer can look but not decide.
    const view = await listPendingApprovals(h.env, VIEWER, P1);
    expect(view).toMatchObject({ ok: true, yourStep: null });
    if (view.ok) expect(view.pending[0]).toMatchObject({ canDecide: false });
    expect(rows(h, `SELECT status FROM mcp_action_requests`)).toEqual([{ status: 'pending' }]);
  });

  it('keeps staff out of a client-only client, and lets the client approver reject with a note', async () => {
    const h = await setup();
    await setMode(h, 'client');
    const req = await request(h);
    expect(await decide(h, STAFF, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'STEP_NOT_ALLOWED' });
    expect(await decide(h, OWNER, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'STEP_NOT_ALLOWED' });
    const rej = await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash, { decision: 'reject', note: 'Wrong price on the second line.' });
    expect(rej).toMatchObject({ ok: true, status: 'denied' });
    expect(rows(h, `SELECT status, decided_by FROM mcp_action_requests`)).toEqual([{ status: 'denied', decided_by: 'tg-ca' }]);
    expect(rows(h, `SELECT step, decision, note FROM publish_approval_steps`)).toEqual([
      { step: 'client', decision: 'rejected', note: 'Wrong price on the second line.' },
    ]);
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the default staff-only behaviour when no rule is saved', async () => {
    const h = await setup();
    const req = await request(h);
    expect(await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'STEP_NOT_ALLOWED' });
    expect(await decide(h, STAFF, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: true, status: 'approved' });
    const publication = await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId });
    expect(publication.ok).toBe(true);
    expect(rows(h, `SELECT approved_by, staff_approved_by, client_approved_by FROM asset_publications`)).toEqual([
      { approved_by: 'tg-staff', staff_approved_by: 'tg-staff', client_approved_by: null },
    ]);
  });
});

describe('MK-4 two-step approval', () => {
  it('needs staff first, then the client approver, then spends once', async () => {
    const h = await setup();
    await setMode(h, 'both');
    const req = await request(h);
    expect(await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'STAFF_FIRST' });
    expect(await decide(h, STAFF, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: true, status: 'waiting', waitingFor: 'client' });
    expect(rows(h, `SELECT status FROM mcp_action_requests`)).toEqual([{ status: 'pending' }]);
    // Not spendable after one step, and the MK-3 route cannot finish it.
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
    expect(await decidePublish(h.env, h.deps, { accountId: ACCOUNT, user: OWNER, requestId: req.requestId, decision: 'approve', seenBodyHash: req.preview.bodyHash }))
      .toMatchObject({ ok: false, code: 'USE_AGENCY_APPROVAL' });
    const pending = await listPendingApprovals(h.env, CLIENT_A, P1);
    if (!pending.ok) throw new Error(pending.code);
    expect(pending.pending[0]).toMatchObject({ canDecide: true, steps: [{ step: 'staff', state: 'approved' }, { step: 'client', state: 'waiting' }] });
    expect(await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: true, status: 'approved' });
    expect((await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).ok).toBe(true);
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    expect(rows(h, `SELECT approved_by, staff_approved_by, client_approved_by FROM asset_publications`)).toEqual([
      { approved_by: 'tg-ca', staff_approved_by: 'tg-staff', client_approved_by: 'tg-ca' },
    ]);
  });

  it('voids every approval when the asset is edited after the first step', async () => {
    const h = await setup();
    await setMode(h, 'both');
    const req = await request(h);
    expect(await decide(h, STAFF, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: true, status: 'waiting' });
    h.db.sqlite.exec(`UPDATE prepared_assets SET body_md = body_md || ' Edited.' WHERE id = 'asset1'`);
    expect(await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'ASSET_CHANGED' });
    expect(rows(h, `SELECT step FROM publish_approval_steps`)).toEqual([]);
    // Reverting the edit does not bring the staff step back.
    h.db.sqlite.exec(`UPDATE prepared_assets SET body_md = 'First paragraph.' WHERE id = 'asset1'`);
    expect(await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'STAFF_FIRST' });
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('voids a fully approved request when the asset is edited before it is sent', async () => {
    const h = await setup();
    await setMode(h, 'both');
    const req = await request(h);
    await decide(h, STAFF, req.requestId, req.preview.bodyHash);
    await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash);
    h.db.sqlite.exec(`UPDATE prepared_assets SET title = 'Changed' WHERE id = 'asset1'`);
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'SIGNOFF_REQUIRED' });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a stale screen, and lets either step reject the request', async () => {
    const h = await setup();
    await setMode(h, 'both');
    const req = await request(h);
    expect(await decide(h, STAFF, req.requestId, 'not-the-hash')).toMatchObject({ ok: false, code: 'ASSET_CHANGED' });
    await decide(h, STAFF, req.requestId, req.preview.bodyHash);
    expect(await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash, { decision: 'reject', note: 'No.' })).toMatchObject({ ok: true, status: 'denied' });
    expect(await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: false, code: 'ALREADY_DECIDED' });
  });
});

describe('MK-4 sign-off re-checked when the request is spent', () => {
  it('refuses a staff-approved request once the owner switches the client to client or both', async () => {
    for (const mode of ['client', 'both']) {
      const h = await setup();
      const req = await request(h);
      expect(await decide(h, STAFF, req.requestId, req.preview.bodyHash)).toMatchObject({ ok: true, status: 'approved' });
      await setMode(h, mode);
      expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'SIGNOFF_REQUIRED' });
      expect(h.fetchMock).not.toHaveBeenCalled();
    }
  });

  it('starts waiting requests over when the rule changes', async () => {
    const h = await setup();
    await setMode(h, 'both');
    const req = await request(h);
    await decide(h, STAFF, req.requestId, req.preview.bodyHash);
    expect(rows(h, `SELECT step FROM publish_approval_steps`)).toHaveLength(1);
    await setMode(h, 'client');
    expect(rows(h, `SELECT step FROM publish_approval_steps`)).toEqual([]);
  });

  it('refuses an approved request after its client approver is revoked, and drops their waiting steps', async () => {
    const h = await setup();
    await setMode(h, 'both');
    const req = await request(h);
    await decide(h, STAFF, req.requestId, req.preview.bodyHash);
    await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash);
    expect(await setClientApprover(h.env, OWNER, { email: 'ca@x.com', allowed: false })).toMatchObject({ ok: true });
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'SIGNOFF_REQUIRED' });
    expect(h.fetchMock).not.toHaveBeenCalled();
  });

  it('refuses when a staff step was given by someone whose grant was removed', async () => {
    const h = await setup();
    await setMode(h, 'both');
    const req = await request(h);
    await decide(h, STAFF, req.requestId, req.preview.bodyHash);
    await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash);
    h.db.sqlite.exec(`UPDATE client_workspace_members SET publish_approver = 0 WHERE user_id = 'tg-staff'`);
    expect(await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId })).toMatchObject({ ok: false, code: 'SIGNOFF_REQUIRED' });
  });
});

describe('MK-4 policy and invites', () => {
  it('lets only the owner set a rule, and client sign-off needs an active client approver', async () => {
    const h = await setup();
    expect(await setApprovalPolicy(h.env, STAFF, { clientId: 'c1', mode: 'both' })).toMatchObject({ ok: false, code: 'NOT_OWNER' });
    expect(await setApprovalPolicy(h.env, OWNER, { clientId: 'c1', mode: 'sometimes' })).toMatchObject({ ok: false, code: 'BAD_MODE' });
    expect(await setApprovalPolicy(h.env, OWNER, { clientId: 'nope', mode: 'staff' })).toMatchObject({ ok: false, status: 404 });
    h.db.sqlite.exec(`UPDATE client_workspace_members SET client_approver = 0 WHERE user_id = 'tg-ca'`);
    expect(await setApprovalPolicy(h.env, OWNER, { clientId: 'c1', mode: 'client' })).toMatchObject({ ok: false, code: 'NO_CLIENT_APPROVER' });
    expect(await setClientApprover(h.env, STAFF, { email: 'ca@x.com', allowed: true })).toMatchObject({ ok: false, code: 'NOT_OWNER' });
    expect(await setClientApprover(h.env, OWNER, { email: 'ca@x.com', allowed: true })).toMatchObject({ ok: true });
    expect(await setApprovalPolicy(h.env, OWNER, { clientId: 'c1', mode: 'client' })).toMatchObject({ ok: true, mode: 'client' });
    expect(await setClientApprover(h.env, OWNER, { email: 'staff@x.com', allowed: true })).toMatchObject({ ok: false, status: 404 });
  });

  it('stores the approver flag on a new client invite and grants nothing until it is accepted', async () => {
    const h = await setup();
    const workspace = { id: 'ws1', accountId: ACCOUNT } as never;
    const invited = await inviteMember(h.env, workspace, { email: 'new@client.com', role: 'client_viewer', clientId: 'c1', clientApprover: true });
    expect(invited).toMatchObject({ ok: true, member: { status: 'invited', clientApprover: true } });
    expect(rows(h, `SELECT client_approver, status, user_id FROM client_workspace_members WHERE email = 'new@client.com'`)).toEqual([
      { client_approver: 1, status: 'invited', user_id: null },
    ]);
    const staffInvite = await inviteMember(h.env, workspace, { email: 'new2@client.com', role: 'staff', clientApprover: true });
    expect(staffInvite).toMatchObject({ ok: true, member: { clientApprover: false } });
  });
});

describe('MK-4 portfolio', () => {
  async function seedActivity(h: Harness) {
    h.db.sqlite.exec(`
      INSERT INTO weekly_decisions (id, account_id, project_id, domain, week_key, title, status, created_at, updated_at)
        VALUES ('d1', '${ACCOUNT}', '${P1}', 'one.example.com', '2026-W50', 'Fix the title tags', 'open', 1, 2),
               ('d2', '${ACCOUNT}', '${P2}', 'two.example.com', '2026-W50', 'Add FAQ schema', 'open', 1, 2);
      INSERT INTO asset_publications (id, account_id, project_id, asset_id, asset_body_hash, target, connection_id, approval_id, status, scheduled_for, created_at, updated_at) VALUES
        ('pub1', '${ACCOUNT}', '${P1}', 'asset1', 'h', 'wordpress', 'c', 'a1', 'handed_off', ${Date.now() + 86_400_000}, 1, 1),
        ('pub2', '${ACCOUNT}', '${P1}', 'asset1', 'h', 'wordpress', 'c', 'a2', 'published', NULL, 1, 1),
        ('pub3', '${ACCOUNT}', '${P2}', 'asset2', 'h', 'wordpress', 'c', 'a3', 'handed_off', NULL, 1, 1);
    `);
    await request(h);
  }

  it('shows the owner and staff every client with decision, waiting, scheduled and published counts', async () => {
    const h = await setup();
    await seedActivity(h);
    for (const user of [OWNER, STAFF_NO_GRANT]) {
      const res = await portfolioFor(h.env, user);
      if (!res.ok) throw new Error(res.code);
      expect(res.clients.map((c) => c.clientId).sort()).toEqual(['c1', 'c2']);
      const one = res.clients.find((c) => c.clientId === 'c1')!;
      expect(one).toMatchObject({
        projectId: P1, decision: { title: 'Fix the title tags' }, assetsReady: 1, waitingApproval: 1, scheduled: 1, published: 1, approvalMode: 'staff',
        proof: { measurement: 'not_measured' },
      });
      expect(res.clients.find((c) => c.clientId === 'c2')).toMatchObject({ decision: { title: 'Add FAQ schema' }, waitingApproval: 0, handedOff: 1 });
    }
  });

  it('shows a client approver only their own client, and a plain viewer or pending invite nothing', async () => {
    const h = await setup();
    await seedActivity(h);
    const a = await portfolioFor(h.env, CLIENT_A);
    if (!a.ok) throw new Error(a.code);
    expect(a.clients.map((c) => c.clientId)).toEqual(['c1']);
    const b = await portfolioFor(h.env, CLIENT_B);
    if (!b.ok) throw new Error(b.code);
    expect(b.clients.map((c) => c.clientId)).toEqual(['c2']);
    for (const user of [VIEWER, PENDING, OUTSIDER]) {
      const res = await portfolioFor(h.env, user);
      expect(res).toMatchObject({ ok: true, clients: [] });
    }
    expect(JSON.stringify(a)).not.toContain('Add FAQ schema');
  });
});

describe('MK-4 routes', () => {
  it('reject a bad decision and answer the decide route', async () => {
    const h = await setup();
    await setMode(h, 'client');
    const req = await request(h);
    const post = (user: HostedIdentity, path: string, body: unknown) =>
      handleAgencyRoute(new Request(`https://x.test/api${path}`, { method: 'POST', body: JSON.stringify(body) }), h.env, user, path, h.deps);
    expect((await post(CLIENT_A, `/agency/approvals/${req.requestId}/decide`, { projectId: P1, decision: 'maybe' }))!.status).toBe(400);
    const bad = await post(VIEWER, `/agency/approvals/${req.requestId}/decide`, { projectId: P1, decision: 'approve', bodyHash: req.preview.bodyHash });
    expect(bad!.status).toBe(403);
    const ok = await post(CLIENT_A, `/agency/approvals/${req.requestId}/decide`, { projectId: P1, decision: 'approve', bodyHash: req.preview.bodyHash });
    expect(ok!.status).toBe(200);
    expect(await ok!.json()).toMatchObject({ ok: true, status: 'approved' });
    expect((await post(STAFF, '/agency/policy', { clientId: 'c1', mode: 'staff' }))!.status).toBe(403);
    expect((await post(OWNER, '/agency/policy', { clientId: 'c1', mode: 'staff' }))!.status).toBe(200);
  });
});

describe('MK-4 privacy', () => {
  it('exports and erases rules and steps for one account only, and clears an approver from other accounts', async () => {
    const h = await setup();
    await setMode(h, 'both');
    const req = await request(h);
    await decide(h, STAFF, req.requestId, req.preview.bodyHash);
    await decide(h, CLIENT_A, req.requestId, req.preview.bodyHash);
    await executePublish(h.env, h.deps, { accountId: ACCOUNT, requestId: req.requestId });
    h.db.sqlite.exec(`
      INSERT INTO client_approval_policies (workspace_id, account_id, client_id, mode, updated_at) VALUES ('ws-o', 'other', 'x', 'both', 1);
      INSERT INTO publish_approval_steps (request_id, account_id, step, decision, decided_by, note, body_hash, decided_at) VALUES ('r-o', 'other', 'client', 'rejected', 'u-o', 'private note', 'h', 1);
    `);
    const payload = await collectExportPayload(h.env, ACCOUNT);
    expect((payload.clientApprovalPolicies as unknown[]).length).toBe(1);
    expect((payload.publishApprovalSteps as unknown[]).length).toBe(2);
    expect(JSON.stringify(payload)).not.toContain('private note');

    // The client approver erases their own account: the agency keeps the step, minus the person.
    h.db.sqlite.exec(`INSERT INTO users (id, account_id, source, created_at, last_seen_at) VALUES ('tg-ca', 'acct-ca', 'telegram', 1, 1)`);
    await eraseAccountRows(h.env, 'acct-ca');
    expect(rows(h, `SELECT step, decided_by, note FROM publish_approval_steps WHERE account_id = '${ACCOUNT}' ORDER BY step`)).toEqual([
      { step: 'client', decided_by: 'erased', note: null },
      { step: 'staff', decided_by: 'tg-staff', note: null },
    ]);
    expect(rows(h, `SELECT approved_by, staff_approved_by, client_approved_by FROM asset_publications`)).toEqual([
      { approved_by: 'erased', staff_approved_by: 'tg-staff', client_approved_by: 'erased' },
    ]);

    await eraseAccountRows(h.env, ACCOUNT);
    expect(rows(h, `SELECT account_id FROM client_approval_policies`)).toEqual([{ account_id: 'other' }]);
    expect(rows(h, `SELECT account_id FROM publish_approval_steps`)).toEqual([{ account_id: 'other' }]);
  });
});
