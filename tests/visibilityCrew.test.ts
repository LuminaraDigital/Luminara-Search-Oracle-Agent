import { describe, expect, it } from 'vitest';
import { gscAdapter, gbpAdapter } from '../services/visibilityCrew/adapters';
import { gradeFix } from '../services/visibilityCrew/checker';
import { runFixerLoop, type PublishJob } from '../services/visibilityCrew/fixerLoop';
import { CREW_ROLES } from '../services/visibilityCrew/roles';
import type { HostedIdentity } from '../worker/userTypes';
import { handleVisibilityCrewRoute } from '../worker/visibilityCrew';
import { createSqliteD1 } from './helpers/sqliteD1';

const user: HostedIdentity = { id: 'fb:u1', source: 'firebase', accountId: 'acct' };
const schema = '{"@type":"Organization","name":"Acme Realty"}';

function memorySite() {
  const state = {
    page: '<html><head></head></html>',
    publishes: 0,
    publisher: {
      async publish(job: PublishJob) {
        state.publishes += 1;
        state.page = `<html><head><script type="application/ld+json">${job.schemaJsonLd}</script></head></html>`;
        return { ok: true, detail: `mock ${job.platform} updated` };
      },
      async readBack() {
        return { body: state.page };
      },
    },
  };
  return state;
}

describe('fixer loop', () => {
  it('writes an audit row and publishes nothing while the item is pending', async () => {
    const site = memorySite();
    const result = await runFixerLoop({
      status: 'pending',
      job: { platform: 'wordpress', pageUrl: 'https://acme.io/', schemaJsonLd: schema, title: 'Identity' },
      publisher: site.publisher,
    });
    expect(result.published).toBe(false);
    expect(result.audit.action).toBe('publish_refused');
    expect(result.check).toBeNull();
    expect(site.publishes).toBe(0);
    expect(site.page).not.toContain('Acme Realty');
  });

  it('publishes only after approval, then the checker grades the live page', async () => {
    const db = createSqliteD1();
    db.sqlite.prepare(
      `INSERT INTO visibility_approvals (id, account_id, kind, status, summary, payload_json, created_at) VALUES ('va_fix00001', 'acct', 'proposed_fix', 'approved', 'Add identity', '{}', 1)`,
    ).run();
    const site = memorySite();
    const env = { DB: db, VISIBILITY_CREW_ENABLED: 'true' };
    const res = await handleVisibilityCrewRoute(
      new Request('http://localhost/api/visibility-fixes/run', {
        method: 'POST',
        body: JSON.stringify({
          approvalId: 'va_fix00001',
          platform: 'wordpress',
          pageUrl: 'https://acme.io/',
          schemaJsonLd: schema,
          title: 'Identity',
        }),
      }),
      env,
      user,
      '/visibility-fixes/run',
      { publisher: site.publisher },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, published: true, grade: 'verified' });
    expect(site.publishes).toBe(1);
    const log = db.sqlite.prepare(`SELECT role, action FROM visibility_crew_log ORDER BY created_at`).all() as Array<{ role: string; action: string }>;
    expect(log.map((row) => `${row.role}:${row.action}`)).toEqual(['fixer:publish_sent', 'checker:verified']);
    const board = await handleVisibilityCrewRoute(new Request('http://localhost/api/visibility-board'), env, user, '/visibility-board');
    const body = (await board.json()) as { roles: Array<{ id: string }> };
    expect(body.roles.map((role) => role.id)).toEqual(CREW_ROLES.map((role) => role.id));
  });

  it('the checker only looks at the proposal and the page', () => {
    expect(gradeFix({ proposed: schema, liveBody: `<html>${schema}</html>` }).grade).toBe('verified');
    expect(gradeFix({ proposed: schema, liveBody: '<html></html>' }).grade).toBe('not_verified');
  });
});

describe('search adapters', () => {
  it('stays not measured when OAuth is missing and when it is only configured', async () => {
    const bare = await gscAdapter({}).read('acme.io');
    const ready = await gscAdapter({
      GSC_OAUTH_ENABLED: 'true',
      GOOGLE_OAUTH_CLIENT_ID: 'sample-client',
      GOOGLE_OAUTH_CLIENT_SECRET: 'sample-secret',
    }).read('acme.io');
    const gbp = await gbpAdapter({}).read('acme.io');
    expect(bare.status).toBe('not_measured');
    expect(ready.status).toBe('not_measured');
    expect(ready.note).toContain('does not call Google');
    expect(gbp.status).toBe('not_measured');
  });

  it('answers 404 while the crew flag is off', async () => {
    const db = createSqliteD1();
    const res = await handleVisibilityCrewRoute(
      new Request('http://localhost/api/visibility-board'),
      { DB: db, VISIBILITY_CREW_ENABLED: 'false' },
      user,
      '/visibility-board',
    );
    expect(res.status).toBe(404);
  });
});
