/**
 * Luminara Social publish. Off unless CREW_SOCIAL_PUBLISH_ENABLED is on.
 * A post leaves the account only after the owner approves that exact text
 * on the existing action-request card. Replies and direct messages are refused.
 * With no Buffer token, the approved text is handed back to open on X.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { identifiedForRequest } from './authMiddleware';
import { identify, json, billingId } from './workerUtils';
import { flagEnabled } from './preprodFlags';
import { encryptGscToken, decryptGscToken } from './gscOAuth';
import { consumeApprovedRequest, createActionRequest } from './mcpGovernance';

export const SOCIAL_PUBLISH_TOOL = 'social_publish';
export const SOCIAL_VOICE_TOOL = 'social_voice';
export const HANDOFF_MESSAGE = 'Copy this post and open it on X. Luminara Suite did not publish it.';
const BUFFER_CREATE = 'https://api.bufferapp.com/1/updates/create.json';

export type SocialPostArgs = {
  mode: 'post';
  text: string;
  profileId: string;
  scheduledAt: string;
};

export type Poster = (input: {
  token: string;
  text: string;
  profileId: string;
  scheduledAt: string;
}) => Promise<{ id: string } | { error: string }>;

export function socialPublishEnabled(env: { CREW_SOCIAL_PUBLISH_ENABLED?: string }): boolean {
  return flagEnabled(env.CREW_SOCIAL_PUBLISH_ENABLED);
}

/** Owner text for a post. Reply and direct-message modes are refused. */
export function parsePostArgs(raw: unknown): SocialPostArgs | 'not_a_post' | 'bad_text' {
  if (!raw || typeof raw !== 'object') return 'not_a_post';
  const body = raw as Record<string, unknown>;
  if (body.mode !== undefined && body.mode !== 'post') return 'not_a_post';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > 2000) return 'bad_text';
  const profileId = typeof body.profileId === 'string' ? body.profileId.trim() : '';
  if (profileId && !/^[A-Za-z0-9_-]{1,80}$/.test(profileId)) return 'bad_text';
  const scheduledAt = typeof body.scheduledAt === 'string' ? body.scheduledAt.trim() : '';
  if (scheduledAt && !/^\d{10}$/.test(scheduledAt)) return 'bad_text';
  return { mode: 'post', text, profileId, scheduledAt };
}

export function xHandoff(text: string): { message: string; url: string } {
  return {
    message: HANDOFF_MESSAGE,
    url: `https://x.com/intent/post?text=${encodeURIComponent(text.slice(0, 240))}`,
  };
}

export async function bufferCreateUpdate(
  input: { token: string; text: string; profileId: string; scheduledAt: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string } | { error: string }> {
  const form = new URLSearchParams();
  form.set('text', input.text);
  form.set('profile_ids[]', input.profileId);
  form.set('access_token', input.token);
  if (input.scheduledAt) form.set('scheduled_at', input.scheduledAt);
  let response: Response;
  try {
    response = await fetchImpl(BUFFER_CREATE, { method: 'POST', body: form });
  } catch {
    return { error: 'buffer_unreachable' };
  }
  let payload: { success?: unknown; updates?: Array<{ id?: unknown }> } = {};
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    payload = {};
  }
  const id = payload.updates?.[0]?.id;
  if (!response.ok || payload.success === false || typeof id !== 'string' || !id) {
    return { error: 'buffer_rejected' };
  }
  return { id };
}

type Stored = { voice_text: string | null; buffer_token_enc: string | null; buffer_profile_id: string | null };

async function readAccount(env: Env, accountId: string): Promise<Stored | null> {
  if (!env.DB) return null;
  return env.DB.prepare(
    `SELECT voice_text, buffer_token_enc, buffer_profile_id FROM social_accounts WHERE account_id = ?`,
  ).bind(accountId).first<Stored>();
}

export async function requestSocialPublish(
  env: Env,
  accountId: string,
  args: SocialPostArgs,
): Promise<{ id: string }> {
  const created = await createActionRequest(env, { userId: accountId, toolName: SOCIAL_PUBLISH_TOOL, args });
  return { id: created.id };
}

export async function publishApprovedPost(
  env: Env,
  accountId: string,
  args: SocialPostArgs,
  poster: Poster,
): Promise<
  | { ok: false; code: 'off' | 'no_approval' | 'no_storage' | 'buffer_rejected' | 'buffer_unreachable' }
  | { ok: true; channel: 'buffer'; remoteId: string }
  | { ok: true; channel: 'handoff'; message: string; url: string }
> {
  if (!socialPublishEnabled(env)) return { ok: false, code: 'off' };
  if (!env.DB) return { ok: false, code: 'no_storage' };
  const row = await readAccount(env, accountId);
  const token = row?.buffer_token_enc && env.SOCIAL_TOKEN_KEY
    ? await decryptGscToken(env.SOCIAL_TOKEN_KEY, row.buffer_token_enc)
    : null;
  const profileId = args.profileId || row?.buffer_profile_id || '';
  const consumed = await consumeApprovedRequest(env, accountId, SOCIAL_PUBLISH_TOOL, null, args);
  if (!consumed) return { ok: false, code: 'no_approval' };
  if (!token || !profileId) return { ok: true, channel: 'handoff', ...xHandoff(args.text) };
  const sent = await poster({ token, text: args.text, profileId, scheduledAt: args.scheduledAt });
  if ('error' in sent) return { ok: false, code: sent.error === 'buffer_unreachable' ? 'buffer_unreachable' : 'buffer_rejected' };
  return { ok: true, channel: 'buffer', remoteId: sent.id };
}

export async function requestVoiceSave(env: Env, accountId: string, text: string): Promise<{ id: string } | 'bad_text'> {
  const voice = text.trim();
  if (!voice || voice.length > 4000) return 'bad_text';
  const created = await createActionRequest(env, { userId: accountId, toolName: SOCIAL_VOICE_TOOL, args: { text: voice } });
  return { id: created.id };
}

export async function saveApprovedVoice(
  env: Env,
  accountId: string,
  text: string,
): Promise<'off' | 'bad_text' | 'no_storage' | 'no_approval' | 'saved'> {
  if (!socialPublishEnabled(env)) return 'off';
  const voice = text.trim();
  if (!voice || voice.length > 4000) return 'bad_text';
  if (!env.DB) return 'no_storage';
  const consumed = await consumeApprovedRequest(env, accountId, SOCIAL_VOICE_TOOL, null, { text: voice });
  if (!consumed) return 'no_approval';
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO social_accounts (account_id, voice_text, voice_approved_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET voice_text = excluded.voice_text, voice_approved_at = excluded.voice_approved_at, updated_at = excluded.updated_at`,
  ).bind(accountId, voice, now, now).run();
  return 'saved';
}

export async function loadApprovedVoice(env: Env, accountId: string): Promise<string | null> {
  const row = await readAccount(env, accountId);
  return row?.voice_text?.trim() || null;
}

async function signedIn(request: Request, env: Env): Promise<HostedIdentity | Response> {
  const who = identifiedForRequest(request) ?? await identify(request, env);
  if (!who.user) return json({ ok: false, error: who.error || 'Sign in required.' }, 401);
  return who.user;
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function handleSocialPublishRoute(
  request: Request,
  env: Env,
  path: string,
  deps: { poster?: Poster } = {},
): Promise<Response | null> {
  const known = path === '/social/status' || path === '/social/publish' || path === '/social/publish/request'
    || path === '/social/voice' || path === '/social/voice/request' || path === '/social/buffer';
  if (!known) return null;
  if (!socialPublishEnabled(env)) {
    if (path === '/social/status' && request.method === 'GET') return json({ ok: true, enabled: false });
    return json({ ok: false, error: 'Social publish is off.', code: 'OFF' }, 404);
  }
  const user = await signedIn(request, env);
  if (user instanceof Response) return user;
  const accountId = billingId(user);
  const poster = deps.poster ?? ((input) => bufferCreateUpdate(input));

  if (path === '/social/status' && request.method === 'GET') {
    const row = await readAccount(env, accountId);
    return json({
      ok: true,
      enabled: true,
      connected: Boolean(row?.buffer_token_enc),
      voiceSaved: Boolean(row?.voice_text),
    });
  }

  if (path === '/social/buffer' && request.method === 'POST') {
    if (!env.SOCIAL_TOKEN_KEY || !env.DB) {
      return json({ ok: false, error: 'Buffer tokens need the SOCIAL_TOKEN_KEY secret.', code: 'NO_SECRET' }, 503);
    }
    const body = await readJson(request) as Record<string, unknown> | null;
    const token = typeof body?.token === 'string' ? body.token.trim() : '';
    const profileId = typeof body?.profileId === 'string' ? body.profileId.trim() : '';
    if (!/^[A-Za-z0-9._-]{20,200}$/.test(token) || !/^[A-Za-z0-9_-]{1,80}$/.test(profileId)) {
      return json({ ok: false, error: 'Send a Buffer access token and a profile id.', code: 'BAD_INPUT' }, 400);
    }
    const enc = await encryptGscToken(env.SOCIAL_TOKEN_KEY, token);
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO social_accounts (account_id, buffer_token_enc, buffer_profile_id, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET buffer_token_enc = excluded.buffer_token_enc, buffer_profile_id = excluded.buffer_profile_id, updated_at = excluded.updated_at`,
    ).bind(accountId, enc, profileId, now).run();
    return json({ ok: true, connected: true });
  }

  if (path === '/social/publish/request' && request.method === 'POST') {
    const parsed = parsePostArgs(await readJson(request));
    if (parsed === 'not_a_post') return json({ ok: false, error: 'Replies and direct messages are not sent.', code: 'NOT_A_POST' }, 400);
    if (parsed === 'bad_text') return json({ ok: false, error: 'The post text is missing or too long.', code: 'BAD_TEXT' }, 400);
    const created = await requestSocialPublish(env, accountId, parsed);
    return json({ ok: true, actionRequestId: created.id, approvePath: `/mcp-action-requests/${created.id}/approve` });
  }

  if (path === '/social/publish' && request.method === 'POST') {
    const parsed = parsePostArgs(await readJson(request));
    if (parsed === 'not_a_post') return json({ ok: false, error: 'Replies and direct messages are not sent.', code: 'NOT_A_POST' }, 400);
    if (parsed === 'bad_text') return json({ ok: false, error: 'The post text is missing or too long.', code: 'BAD_TEXT' }, 400);
    const result = await publishApprovedPost(env, accountId, parsed, poster);
    if (!result.ok) {
      const status = result.code === 'no_approval' ? 403 : result.code === 'no_storage' ? 503 : 502;
      return json({ ok: false, error: result.code, code: result.code }, status);
    }
    if (result.channel === 'handoff') return json({ ok: true, channel: 'handoff', message: result.message, url: result.url });
    return json({ ok: true, channel: 'buffer', remoteId: result.remoteId });
  }

  if (path === '/social/voice/request' && request.method === 'POST') {
    const body = await readJson(request) as Record<string, unknown> | null;
    const text = typeof body?.text === 'string' ? body.text : '';
    const created = await requestVoiceSave(env, accountId, text);
    if (created === 'bad_text') return json({ ok: false, error: 'The voice profile is missing or too long.', code: 'BAD_TEXT' }, 400);
    return json({ ok: true, actionRequestId: created.id, approvePath: `/mcp-action-requests/${created.id}/approve` });
  }

  if (path === '/social/voice' && request.method === 'POST') {
    const body = await readJson(request) as Record<string, unknown> | null;
    const text = typeof body?.text === 'string' ? body.text : '';
    const saved = await saveApprovedVoice(env, accountId, text);
    if (saved !== 'saved') {
      const status = saved === 'no_approval' ? 403 : saved === 'bad_text' ? 400 : 503;
      return json({ ok: false, error: saved, code: saved }, status);
    }
    return json({ ok: true, saved: true });
  }

  return json({ ok: false, error: 'Method not allowed.' }, 405);
}
