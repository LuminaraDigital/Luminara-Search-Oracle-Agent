import { describe, expect, it } from 'vitest';
import type { Env } from '../worker/env';
import { oncePerWindow } from '../worker/securityHardening';

function kvEnv(): Env {
  const store = new Map<string, string>();
  const LUMINARA_KV = {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => void store.set(k, v),
    delete: async (k: string) => void store.delete(k),
  } as unknown as KVNamespace;
  return { LUMINARA_KV } as Env;
}

describe('oncePerWindow', () => {
  it('says yes the first time for a key and no for the rest of the window', async () => {
    const env = kvEnv();
    expect(await oncePerWindow(env, 'rl:test:a', 60)).toBe(true);
    expect(await oncePerWindow(env, 'rl:test:a', 60)).toBe(false);
    expect(await oncePerWindow(env, 'rl:test:a', 60)).toBe(false);
  });

  it('counts each key on its own', async () => {
    const env = kvEnv();
    expect(await oncePerWindow(env, 'rl:test:a', 60)).toBe(true);
    expect(await oncePerWindow(env, 'rl:test:b', 60)).toBe(true);
  });
});
