import { afterEach, describe, expect, it, vi } from 'vitest';
import { crewRoute, runCrewTick } from '../worker/crewProfiles';
import type { Env } from '../worker/env';
import { createSqliteD1 } from './helpers/sqliteD1';

describe('account crew', () => {
  const settings = { memory: 'blue', task: 'Write a brief', cap: 1, cadence: 'daily' };
  function setup() {
    const db = createSqliteD1();
    afterEachCleanup = () => db.sqlite.close();
    const run = vi.fn(async (model: string) => model === '@cf/qwen/qwen3.8-27b'
      ? { choices: [{ message: { content: 'GOLD 823' } }] }
      : { response: 'draft' });
    const env = { DB: db, AI: { run } } as unknown as Env;
    const jobs: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => jobs.push(p) } as unknown as ExecutionContext;
    function request(method: string, body?: unknown, account = 'a', member = 'oracle') {
      return crewRoute(new Request('https://example.org/api/crew/' + member, {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }), env, ctx, account, member);
    }
    return { request, env, jobs, run, db };
  }
  let afterEachCleanup: () => void;
  afterEach(() => afterEachCleanup?.());

  it('isolates account and member and reserves a single run under contention', async () => {
    const { request, jobs, run } = setup();
    expect((await request('PUT', settings)).status).toBe(200);
    const responses = await Promise.all([request('POST', {}), request('POST', {})]);
    expect(responses.map(r => r.status).sort()).toEqual([202, 429]);
    await Promise.all(jobs);
    expect(run).toHaveBeenCalledTimes(1);
    expect(await (await request('GET')).json()).toMatchObject({ memory: 'blue', used: 1, runs: [{ result: 'draft' }] });
    for (const r of [await request('GET', undefined, 'b'), await request('GET', undefined, 'a', 'studio')]) {
      expect(await r.json()).toMatchObject({ memory: '', used: 0, runs: [] });
    }
    await request('DELETE');
    await request('PUT', settings);
    expect(await (await request('GET')).json()).toMatchObject({ used: 1, runs: [] });
    expect((await request('POST', { image: 'data:image/jpeg;base64,/9j/AAAA' })).status).toBe(429);
  });

  it('includes this morning when enabling a routine before 08:00 UTC on Monday', async () => {
    const { request, db } = setup();
    const monday = Date.UTC(2026, 11, 21, 8);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(monday - 60000);
    try {
      await request('PUT', { ...settings, cadence: 'weekly' });
      expect(db.sqlite.prepare('SELECT due FROM crew_profiles').get().due).toBe(monday);
    } finally {
      clock.mockRestore();
    }
  });

  it('deduplicates scheduled tasks', async () => {
    const { request, env, run, db } = setup();
    await request('PUT', { ...settings, cap: 5 });
    const now = db.sqlite.prepare('SELECT due FROM crew_profiles').get().due;
    await Promise.all([runCrewTick(env, now), runCrewTick(env, now)]);
    await runCrewTick(env, now);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not retain images or descriptions and rejects remote URLs', async () => {
    const { request } = setup();
    expect((await request('PUT', { ...settings, cap: -1 })).status).toBe(400);
    await request('PUT', settings);
    expect((await request('POST', { image: 'https://example.org' })).status).toBe(400);
    expect(await (await request('POST', { image: 'data:image/jpeg;base64,/9j/AAAA' })).json()).toEqual({ text: 'GOLD 823' });
    expect(await (await request('GET')).json()).toMatchObject({ runs: [{ result: '' }] });
  });
});
