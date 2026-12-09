import { describe, expect, it } from 'vitest';
import type { Env } from '../worker/env';
import { encryptGscToken } from '../worker/gscOAuth';
import { approvalConsequence, approveActionRequest } from '../worker/mcpGovernance';
import { findForeignBrands } from '../services/prompts/crew';
import {
  HANDOFF_MESSAGE,
  handleSocialPublishRoute,
  loadApprovedVoice,
  parsePostArgs,
  publishApprovedPost,
  requestSocialPublish,
  requestVoiceSave,
  saveApprovedVoice,
  type Poster,
} from '../worker/socialPublish';
import { createSqliteD1 } from './helpers/sqliteD1';

const KEY = 'test-secret-key-32chars-minimum';
const post = { mode: 'post' as const, text: 'We open at 9.', profileId: 'prof1', scheduledAt: '' };

function makeEnv(flag = 'true'): Env {
  return { DB: createSqliteD1(), CREW_SOCIAL_PUBLISH_ENABLED: flag, SOCIAL_TOKEN_KEY: KEY } as unknown as Env;
}

describe('social publish approval gate', () => {
  it('refuses a reply or a direct message before any approval', () => {
    expect(parsePostArgs({ mode: 'reply', text: 'thanks' })).toBe('not_a_post');
    expect(parsePostArgs({ mode: 'dm', text: 'hello' })).toBe('not_a_post');
  });

  it('does not publish without a fresh approval, and does not call the poster', async () => {
    const env = makeEnv();
    const calls: string[] = [];
    const poster: Poster = async () => {
      calls.push('sent');
      return { id: 'nope' };
    };
    expect(await publishApprovedPost(env, 'acct', post, poster)).toEqual({ ok: false, code: 'no_approval' });
    expect(calls).toEqual([]);
  });

  it('sends once after approval and refuses a second send of the same text', async () => {
    const env = makeEnv();
    const enc = await encryptGscToken(KEY, 'buffer-token-value-0001');
    await env.DB!.prepare(
      `INSERT INTO social_accounts (account_id, buffer_token_enc, buffer_profile_id, updated_at) VALUES (?, ?, ?, ?)`,
    ).bind('acct', enc, 'prof1', 1).run();
    const calls: string[] = [];
    const poster: Poster = async (input) => {
      calls.push(input.text);
      return { id: 'buf-1' };
    };
    const created = await requestSocialPublish(env, 'acct', post);
    await approveActionRequest(env, created.id, 'acct', 'acct');
    expect(await publishApprovedPost(env, 'acct', post, poster)).toEqual({ ok: true, channel: 'buffer', remoteId: 'buf-1' });
    expect(calls).toEqual(['We open at 9.']);
    expect(await publishApprovedPost(env, 'acct', post, poster)).toEqual({ ok: false, code: 'no_approval' });
    expect(calls).toEqual(['We open at 9.']);
  });

  it('hands the approved text back when Buffer is not connected', async () => {
    const env = makeEnv();
    const poster: Poster = async () => ({ id: 'should-not' });
    const created = await requestSocialPublish(env, 'acct', post);
    await approveActionRequest(env, created.id, 'acct', 'acct');
    const result = await publishApprovedPost(env, 'acct', post, poster);
    expect(result).toEqual({ ok: true, channel: 'handoff', message: HANDOFF_MESSAGE, url: expect.stringContaining('https://x.com/intent/post?text=') });
  });

  it('stays off when the flag is off', async () => {
    const env = makeEnv('false');
    const poster: Poster = async () => ({ id: 'nope' });
    expect(await publishApprovedPost(env, 'acct', post, poster)).toEqual({ ok: false, code: 'off' });
    const response = await handleSocialPublishRoute(
      new Request('https://luminarasuite.com/api/social/publish', { method: 'POST', body: '{}' }),
      env,
      '/social/publish',
    );
    expect(response?.status).toBe(404);
    const status = await handleSocialPublishRoute(
      new Request('https://luminarasuite.com/api/social/status'),
      env,
      '/social/status',
    );
    expect(await status?.json()).toEqual({ ok: true, enabled: false });
  });

  it('saves a voice profile only after its own approval', async () => {
    const env = makeEnv();
    expect(await saveApprovedVoice(env, 'acct', 'warm and short')).toBe('no_approval');
    expect(await loadApprovedVoice(env, 'acct')).toBeNull();
    const created = await requestVoiceSave(env, 'acct', 'warm and short');
    expect(created).not.toBe('bad_text');
    if (created === 'bad_text') return;
    await approveActionRequest(env, created.id, 'acct', 'acct');
    expect(await saveApprovedVoice(env, 'acct', 'warm and short')).toBe('saved');
    expect(await loadApprovedVoice(env, 'acct')).toBe('warm and short');
    expect(await saveApprovedVoice(env, 'acct', 'warm and short')).toBe('no_approval');
  });

  it('names only Luminara Suite in the card and the handoff line', () => {
    expect(findForeignBrands(HANDOFF_MESSAGE)).toEqual([]);
    expect(findForeignBrands(approvalConsequence('social_publish'))).toEqual([]);
    expect(findForeignBrands(approvalConsequence('social_voice'))).toEqual([]);
    const dash = /[\u2014\u2013]/;
    expect(HANDOFF_MESSAGE).not.toMatch(dash);
    expect(approvalConsequence('social_publish')).not.toMatch(dash);
  });
});
