/**
 * The one place a denial becomes a review rule (worker/denialRule.ts), shared by the web deny route and
 * the bot's "Not this one". It takes plain values, so neither caller needs an HTTP request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker/env';

const compile = vi.fn();
vi.mock('../worker/selfDrivingHabitat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../worker/selfDrivingHabitat')>();
  return { ...actual, compileFeedbackIntoSkillRule: (...args: unknown[]) => compile(...args) };
});

const { compileDenialRule } = await import('../worker/denialRule');

const env = {} as Env;
const base = { accountId: 'acc_1', userId: 'u_1', requestId: 'req_1', toolName: 'prepare_cms_mcp_call', projectId: null, argsJson: null };

beforeEach(() => {
  compile.mockReset();
  compile.mockResolvedValue({ ok: true, ruleText: 'rule', factId: 'fact_1' });
});
afterEach(() => vi.restoreAllMocks());

describe('compileDenialRule', () => {
  it('teaches nothing without a reason (a bot tap has none)', async () => {
    expect(await compileDenialRule(env, base)).toBeNull();
    expect(await compileDenialRule(env, { ...base, reason: '   ' })).toBeNull();
    expect(await compileDenialRule(env, { ...base, reason: 42 })).toBeNull();
    expect(compile).not.toHaveBeenCalled();
  });

  it('compiles a reason scoped to the denied call', async () => {
    const out = await compileDenialRule(env, { ...base, projectId: 'proj_1', argsJson: JSON.stringify({ domain: 'acme.io' }), reason: 'Never touch the pricing page' });
    expect(out).toEqual({ ruleText: 'rule', factId: 'fact_1' });
    expect(compile).toHaveBeenCalledWith(env, {
      accountId: 'acc_1',
      userId: 'u_1',
      domain: 'acme.io',
      projectId: 'proj_1',
      reason: 'Never touch the pricing page',
      targetToolOrAsset: 'prepare_cms_mcp_call',
      sourceRef: 'mcp_deny:req_1',
      trust: { tier: 'owner_stated', origin: 'app:mcp_deny' },
    });
  });

  it('uses the domain on screen only when the request names no domain and no project', async () => {
    await compileDenialRule(env, { ...base, reason: 'Not this one', screenDomain: 'on-screen.example' });
    expect(compile.mock.calls[0][1].domain).toBe('on-screen.example');
    compile.mockClear();
    await compileDenialRule(env, { ...base, projectId: 'proj_1', reason: 'Not this one', screenDomain: 'on-screen.example' });
    expect(compile.mock.calls[0][1].domain).toBeNull();
    compile.mockClear();
    await compileDenialRule(env, { ...base, argsJson: JSON.stringify({ domain: 'from-args.example' }), reason: 'Not this one', screenDomain: 'on-screen.example' });
    expect(compile.mock.calls[0][1].domain).toBe('from-args.example');
  });

  it('malformed args only lose the domain', async () => {
    await compileDenialRule(env, { ...base, argsJson: '{not json', reason: 'Not this one' });
    expect(compile.mock.calls[0][1].domain).toBeNull();
  });

  it('a refused or failing compile returns null and never throws', async () => {
    compile.mockResolvedValueOnce({ ok: false, error: 'too short', status: 400 });
    expect(await compileDenialRule(env, { ...base, reason: 'no' })).toBeNull();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    compile.mockRejectedValueOnce(new Error('db down'));
    expect(await compileDenialRule(env, { ...base, reason: 'Not this one' })).toBeNull();
  });
});
