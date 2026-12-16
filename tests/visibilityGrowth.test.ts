import { describe, expect, it } from 'vitest';
import { buildListingDraft } from '../services/visibilityGrowth/listingDraft';
import type { ListingCreatedEvent } from '../services/suiteLsi/events';
import type { HostedIdentity } from '../worker/userTypes';
import { handlePublicScorecard, handleVisibilityGrowthRoute, queueListingDraft } from '../worker/visibilityGrowth';
import { createSqliteD1 } from './helpers/sqliteD1';

const owner: HostedIdentity = { id: 'fb:owner', source: 'firebase', accountId: 'acct' };
const friend: HostedIdentity = { id: 'fb:friend', source: 'firebase', accountId: 'friend' };

function env(db: ReturnType<typeof createSqliteD1>) {
  return { DB: db, VISIBILITY_GROWTH_ENABLED: 'true' };
}

describe('white-label growth surfaces', () => {
  it('applies one brand to the prompt, the email subject, the PDF lines and the public scorecard', async () => {
    const db = createSqliteD1();
    const on = env(db);
    const saved = await handleVisibilityGrowthRoute(
      new Request('http://localhost/api/visibility-growth/brand', {
        method: 'PUT',
        body: JSON.stringify({ orgName: 'Acme Agency', brandName: 'Acme Desk', accent: '#14532d' }),
      }),
      on,
      owner,
      '/visibility-growth/brand',
    );
    const brand = (await saved.json()) as { prompt: string; emailSubject: string; pdf: string[] };
    expect(brand.prompt).toContain('Acme Desk');
    expect(brand.emailSubject).toBe('Acme Desk: Monday briefing');
    expect(brand.pdf).toContain('Checked by Suite');
    await handleVisibilityGrowthRoute(
      new Request('http://localhost/api/visibility-growth/clients', { method: 'POST', body: JSON.stringify({ name: 'North Office' }) }),
      on,
      owner,
      '/visibility-growth/clients',
    );
    const created = await handleVisibilityGrowthRoute(
      new Request('http://localhost/api/visibility-growth/scorecards', { method: 'POST', body: JSON.stringify({ domain: 'acme.io' }) }),
      on,
      owner,
      '/visibility-growth/scorecards',
    );
    const card = (await created.json()) as { slug: string };
    const page = await handlePublicScorecard(on, `/scorecards/${card.slug}`);
    const html = await page.text();
    expect(html).toContain('Acme Desk');
    expect(html).toContain('not measured');
    const badge = await handlePublicScorecard(on, `/scorecards/${card.slug}/badge.svg`);
    expect(await badge.text()).toContain('Checked by Suite');
    const views = db.sqlite.prepare(`SELECT COUNT(*) AS n FROM visibility_scorecard_views`).get() as { n: number };
    expect(views.n).toBe(2);
    const off = await handlePublicScorecard({ DB: db, VISIBILITY_GROWTH_ENABLED: 'false' }, `/scorecards/${card.slug}`);
    expect(off.status).toBe(404);
  });

  it('tracks a referral sign-up and an installed template', async () => {
    const db = createSqliteD1();
    const on = env(db);
    const made = await handleVisibilityGrowthRoute(
      new Request('http://localhost/api/visibility-growth/referrals', { method: 'POST' }),
      on,
      owner,
      '/visibility-growth/referrals',
    );
    const code = ((await made.json()) as { code: string }).code;
    const claimed = await handleVisibilityGrowthRoute(
      new Request('http://localhost/api/visibility-growth/referrals/claim', { method: 'POST', body: JSON.stringify({ code }) }),
      on,
      friend,
      '/visibility-growth/referrals/claim',
    );
    expect(claimed.status).toBe(200);
    const signups = db.sqlite.prepare(`SELECT account_id FROM visibility_referral_signups`).get() as { account_id: string };
    expect(signups.account_id).toBe('friend');
    const saved = await handleVisibilityGrowthRoute(
      new Request('http://localhost/api/visibility-growth/templates', {
        method: 'POST',
        body: JSON.stringify({ name: 'Suburb page', body: 'Draft a suburb page from measured signals only.' }),
      }),
      on,
      owner,
      '/visibility-growth/templates',
    );
    const id = ((await saved.json()) as { id: string }).id;
    const installed = await handleVisibilityGrowthRoute(
      new Request('http://localhost/api/visibility-growth/templates/' + id + '/install', { method: 'POST' }),
      on,
      owner,
      `/visibility-growth/templates/${id}/install`,
    );
    expect(installed.status).toBe(200);
    const row = db.sqlite.prepare(`SELECT installed_at FROM visibility_agent_templates`).get() as { installed_at: number };
    expect(row.installed_at).toBeGreaterThan(0);
  });

  it('files a listing draft into the inbox without a price or a room count', async () => {
    const db = createSqliteD1();
    const event: ListingCreatedEvent = {
      spec: 'suite-lsi-events.v1',
      id: 'listing_evt_009',
      type: 'lsi.listing_created',
      occurredAt: '2026-12-13T08:00:00.000Z',
      org: { lsiOrgId: 'org_harbour', suiteWorkspaceId: 'acct' },
      data: { listingId: 'lst_9', address: '12 King Street' },
    };
    const draft = buildListingDraft(event.data);
    const schema = JSON.parse(draft.schemaJsonLd) as Record<string, unknown>;
    expect(schema).not.toHaveProperty('price');
    expect(schema).not.toHaveProperty('numberOfBedrooms');
    expect(draft.content).toContain('not measured');
    await queueListingDraft({ DB: db, VISIBILITY_GROWTH_ENABLED: 'true' }, event);
    const rows = db.sqlite.prepare(`SELECT summary FROM visibility_approvals`).all() as Array<{ summary: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0].summary).toContain('12 King Street');
    await queueListingDraft({ DB: db, VISIBILITY_GROWTH_ENABLED: 'false' }, { ...event, id: 'listing_evt_010' });
    const after = db.sqlite.prepare(`SELECT COUNT(*) AS n FROM visibility_listing_drafts`).get() as { n: number };
    expect(after.n).toBe(1);
  });
});
