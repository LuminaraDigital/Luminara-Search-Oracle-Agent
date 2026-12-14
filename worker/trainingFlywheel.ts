/**
 * Opt-in Clean-Room Trajectory Flywheel (strictly OFF by default, Apache-2.0 allowlist only).
 * Applies 2-pass PII + decoded-JSON secret redaction before persisting ShareGPT traces to R2
 * and deleting them on GDPR account erasure.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import { billingId, json } from './workerUtils';
import { MAX_SMALL_BODY_BYTES, readBody } from './security';
import { sanitizePii } from '../services/trust/piiSanitizer';
import { isErasedSubject } from './accountMirror';
import { randomId } from '../services/projects/projectUtils';

export const ALLOWLISTED_TRAINING_MODELS: readonly string[] = [
  'luminara-code',
  'luminara-mini',
  'luminara-pro',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'microsoft/phi-4',
  'microsoft/phi-4-reasoning',
  'microsoft/phi-4-reasoning-plus',
  'qwen/qwen3.5-4b',
  'qwen/qwen4-35b-a3b',
];

const CLOSED_MODEL_OR_PROVIDER_RE =
  /(?:gemini|claude|anthropic|gpt-4|gpt-3\.5|chatgpt|o1-|o3-|o4-|grok|xai|perplexity|openrouter|cohere|bedrock)/i;

const EXTRA_SECRET_RE =
  /\b(?:lm_(?:live|dev|hab)_[A-Za-z0-9_-]{8,}|(?:sk_(?:live|test)|whsec)_[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xai-[A-Za-z0-9_-]{12,})\b/g;

const SENSITIVE_KEY_RE =
  /^(?:secret|.*_secret|api_?key|.*_api_?key|password|passwd|authorization|cookie|private_?key|token|(?:access|refresh|auth|bearer|session|csrf|oauth|id)_?token)$/i;
const XML_TOOL_BLOCK_RE = /(<(tool_call|tool_response)>)([\s\S]*?)(<\/\2>)/g;

export type TrajectoryMessage = {
  role: string;
  content: unknown;
  [k: string]: unknown;
};

const ALLOWLISTED_OPEN_TEACHER_MAP: Record<string, string> = {
  'openai/gpt-oss-120b': 'openai/gpt-oss-120b',
  'openai/gpt-oss-20b': 'openai/gpt-oss-20b',
  'microsoft/phi-4': 'microsoft/phi-4',
  'microsoft/phi-4-reasoning': 'microsoft/Phi-4-reasoning',
  'microsoft/phi-4-reasoning-plus': 'microsoft/Phi-4-reasoning-plus',
};

const QWEN_SPECIAL_TOKENS_RE =
  /<\|(?:im_start|im_end|endoftext|vision_start|vision_end|vision_pad|image_pad|video_pad|object_ref_start|object_ref_end|box_start|box_end|quad_start|quad_end|fim_prefix|fim_middle|fim_suffix|fim_pad|repo_name|file_sep|audio_start|audio_end|audio_pad|think_off|think_low|think_medium|think_high|think_xhigh|\/?tool_call|\/?tool_response)\|>|<\/?(?:think|tool_call|tool_response)>/g;

export function stripQwenControlTokens(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.replace(QWEN_SPECIAL_TOKENS_RE, '').trim();
  if (depth >= 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => stripQwenControlTokens(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = stripQwenControlTokens(v, depth + 1);
  }
  return out;
}

export function canonicalizeOpenTeacherId(modelId: string | null | undefined): string {
  const raw = String(modelId || '').trim();
  return ALLOWLISTED_OPEN_TEACHER_MAP[raw.toLowerCase()] ?? raw;
}

/**
 * Clean-room license firewall: only Luminara first-party Apache-2.0 models or explicitly
 * allowlisted Apache/MIT open teachers may ever enter the trajectory bucket.
 */
export function isCleanRoomTrainingEligible(
  provider: string,
  modelId: string | null | undefined,
): boolean {
  const prov = String(provider || '').trim().toLowerCase();
  const model = String(modelId || '').trim().toLowerCase();
  if (!prov || !model) return false;
  if (CLOSED_MODEL_OR_PROVIDER_RE.test(prov) || CLOSED_MODEL_OR_PROVIDER_RE.test(model)) {
    return false;
  }
  if (prov === 'luminara' || prov === 'ollama') {
    return ALLOWLISTED_TRAINING_MODELS.some(
      (allowed) => model === allowed || model.startsWith(`${allowed}:`) || model.startsWith(`${allowed}-`),
    );
  }
  if (prov === 'groq' || prov === 'nim') {
    return Object.prototype.hasOwnProperty.call(ALLOWLISTED_OPEN_TEACHER_MAP, model);
  }
  return false;
}

function redactPlainText(raw: string): string {
  // Pass 1: standard PII & vendor credentials
  const p1 = sanitizePii(raw).sanitized;
  // Pass 2: Luminara/Stripe/HF/AWS/XAI keys
  return p1.replace(EXTRA_SECRET_RE, '[REDACTED_SECRET]');
}

function redactJsonNode(node: unknown, depth = 0): unknown {
  if (typeof node === 'string') {
    const trimmed = node.trim();
    if (
      depth < 6 &&
      ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']')))
    ) {
      return redactTrajectoryValue(node, depth + 1);
    }
    return redactPlainText(node);
  }
  if (Array.isArray(node)) return node.map((item) => redactJsonNode(item, depth + 1));
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = typeof v === 'string' && v.startsWith('Bearer ') ? 'Bearer [REDACTED_SECRET]' : '[REDACTED_SECRET]';
      } else {
        out[k] = redactJsonNode(v, depth + 1);
      }
    }
    return out;
  }
  return node;
}

/**
 * 2-pass redaction across plain text, JSON objects/strings, and embedded <tool_call>/<tool_response> JSON blocks.
 */
export function redactTrajectoryValue(value: unknown, depth = 0): unknown {
  if (typeof value !== 'string') {
    return redactJsonNode(value, depth);
  }
  const trimmed = value.trim();
  if (
    depth < 6 &&
    ((trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']')))
  ) {
    try {
      const parsed = JSON.parse(trimmed);
      return JSON.stringify(redactJsonNode(parsed, depth + 1));
    } catch {
      /* fall through to tag / text passes */
    }
  }
  const withCleanXml = value.replace(
    XML_TOOL_BLOCK_RE,
    (_full, openTag: string, _tagName: string, inner: string, closeTag: string) => {
      const innerTrim = inner.trim();
      if (depth < 6 && (innerTrim.startsWith('{') || innerTrim.startsWith('['))) {
        try {
          const parsed = JSON.parse(innerTrim);
          return `${openTag}\n${JSON.stringify(redactJsonNode(parsed, depth + 1))}\n${closeTag}`;
        } catch {
          /* fall through */
        }
      }
      return `${openTag}${redactPlainText(inner)}${closeTag}`;
    },
  );
  return redactPlainText(withCleanXml);
}

export function redactTrajectoryMessages(messages: unknown): TrajectoryMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object' && !Array.isArray(m)))
    .map((m) => {
      const copy: TrajectoryMessage = {
        role: typeof m.role === 'string' ? m.role : 'user',
        content: redactTrajectoryValue(m.content ?? ''),
      };
      if (Array.isArray(m.tool_calls)) {
        copy.tool_calls = redactJsonNode(m.tool_calls);
      }
      if (typeof m.tool_call_id === 'string') {
        copy.tool_call_id = m.tool_call_id;
      }
      if (typeof m.name === 'string') {
        copy.name = m.name;
      }
      return copy;
    });
}

export async function getTrainingConsent(
  env: Env,
  accountId: string,
): Promise<{ optIn: boolean; updatedAt: number | null }> {
  if (!env.DB || !accountId) return { optIn: false, updatedAt: null };
  try {
    const row = await env.DB.prepare(
      `SELECT opt_in, updated_at FROM training_consent WHERE account_id = ?`,
    )
      .bind(accountId)
      .first<{ opt_in: number; updated_at: number | null }>();
    return {
      optIn: Number(row?.opt_in ?? 0) === 1,
      updatedAt: typeof row?.updated_at === 'number' ? row.updated_at : null,
    };
  } catch (err) {
    if (/no such table/i.test(err instanceof Error ? err.message : String(err))) {
      return { optIn: false, updatedAt: null };
    }
    throw err;
  }
}

export async function setTrainingConsent(
  env: Env,
  accountId: string,
  optIn: boolean,
  actorId: string,
  now = Date.now(),
): Promise<{ ok: true; optIn: boolean; updatedAt: number } | { ok: false; error: string; status: number }> {
  if (!env.DB) return { ok: false, error: 'Database unavailable', status: 503 };
  if (await isErasedSubject(env.DB, accountId, actorId)) {
    return { ok: false, error: 'Account erased.', status: 403 };
  }
  await env.DB.prepare(
    `INSERT INTO training_consent (account_id, opt_in, updated_at, updated_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET
       opt_in = excluded.opt_in,
       updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`,
  )
    .bind(accountId, optIn ? 1 : 0, now, actorId)
    .run();
  return { ok: true, optIn, updatedAt: now };
}

export async function captureOptInTrajectory(
  env: Env,
  input: {
    accountId: string | null | undefined;
    provider: string;
    modelId: string | null | undefined;
    requestMessages: unknown;
    requestTools?: unknown;
    assistantContent: unknown;
    assistantToolCalls?: unknown;
    byok?: boolean;
    now?: number;
  },
): Promise<{ captured: boolean; reason?: string; id?: string; r2Key?: string }> {
  const accountId = String(input.accountId || '').trim();
  if (!accountId) return { captured: false, reason: 'no_account' };
  if (input.byok) return { captured: false, reason: 'byok_excluded' };
  if (!isCleanRoomTrainingEligible(input.provider, input.modelId)) {
    return { captured: false, reason: 'model_not_clean_room_eligible' };
  }
  const consent = await getTrainingConsent(env, accountId);
  if (!consent.optIn) return { captured: false, reason: 'opt_in_off' };
  if (!env.DB || !env.TRAINING_TRACES_R2) {
    return { captured: false, reason: 'storage_unconfigured' };
  }

  const now = input.now ?? Date.now();
  const redactedTools = Array.isArray(input.requestTools)
    ? (redactJsonNode(input.requestTools) as Array<Record<string, unknown>>)
        .filter((t) => Boolean(t && typeof t === 'object' && !Array.isArray(t)))
        .map((t) => stripQwenControlTokens(t) as Record<string, unknown>)
    : [];
  const baseMessages = redactTrajectoryMessages(input.requestMessages);
  const assistantMsg: TrajectoryMessage = {
    role: 'assistant',
    content: redactTrajectoryValue(input.assistantContent ?? ''),
    ...(Array.isArray(input.assistantToolCalls) && input.assistantToolCalls.length > 0
      ? { tool_calls: redactJsonNode(input.assistantToolCalls) }
      : {}),
  };
  const allMessages = [...baseMessages, assistantMsg].map((msg) => stripQwenControlTokens(msg) as TrajectoryMessage);
  if (allMessages.length < 2) return { captured: false, reason: 'empty_conversation' };

  const id = randomId('tr');
  const day = new Date(now).toISOString().slice(0, 10);
  const r2Key = `trajectories/optin/${day}/${id}.jsonl`;
  const provLower = String(input.provider || '').trim().toLowerCase();
  const modelStr = canonicalizeOpenTeacherId(input.modelId || 'luminara-code') || 'luminara-code';
  const modelLower = modelStr.toLowerCase();
  const license = modelLower.startsWith('microsoft/phi-4') ? 'mit' : 'apache-2.0';
  const author =
    provLower === 'luminara' || provLower === 'ollama'
      ? 'programmatic:luminara_optin_flywheel'
      : `teacher:${modelStr}`;

  const row = {
    id,
    ...(redactedTools.length > 0 ? { tools: redactedTools } : {}),
    messages: allMessages,
    provenance: {
      author,
      teacher: modelStr,
      license,
      reviewed_by: 'pending',
      captured_at: now,
    },
  };

  await env.TRAINING_TRACES_R2.put(r2Key, `${JSON.stringify(row)}\n`, {
    httpMetadata: { contentType: 'application/x-ndjson' },
  });

  try {
    await env.DB.prepare(
      `INSERT INTO training_trace_refs (id, account_id, r2_key, source_model, provider, created_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    )
      .bind(id, accountId, r2Key, modelStr, String(input.provider), now)
      .run();
  } catch (err) {
    await env.TRAINING_TRACES_R2.delete(r2Key).catch(() => undefined);
    throw err;
  }

  return { captured: true, id, r2Key };
}

/**
 * GDPR / account deletion cascade: clears consent and deletes all R2 trajectory objects + D1 refs.
 * Preserves D1 refs and throws if any R2 delete fails so erasure jobs retry without orphaning blobs.
 */
export async function deleteAccountTrainingTraces(env: Env, accountId: string): Promise<number> {
  if (!env.DB || !accountId) return 0;
  let refs: Array<{ id: string; r2_key: string }> = [];
  try {
    const res = await env.DB.prepare(
      `SELECT id, r2_key FROM training_trace_refs WHERE account_id = ?`,
    )
      .bind(accountId)
      .all<{ id: string; r2_key: string }>();
    refs = res.results || [];
  } catch (err) {
    if (/no such table/i.test(err instanceof Error ? err.message : String(err))) {
      return 0;
    }
    throw err;
  }

  const succeededIds: string[] = [];
  const failedKeys: string[] = [];
  if (refs.length > 0 && !env.TRAINING_TRACES_R2) {
    throw new Error('TRAINING_TRACES_R2 binding unavailable; preserving training_trace_refs for GDPR retry.');
  }
  if (env.TRAINING_TRACES_R2 && refs.length > 0) {
    for (const r of refs) {
      try {
        await env.TRAINING_TRACES_R2.delete(r.r2_key);
        succeededIds.push(r.id);
      } catch {
        failedKeys.push(r.r2_key);
      }
    }
  }

  for (const id of succeededIds) {
    await env.DB.prepare(`DELETE FROM training_trace_refs WHERE id = ?`).bind(id).run();
  }
  await env.DB.prepare(`DELETE FROM training_consent WHERE account_id = ?`).bind(accountId).run().catch(() => undefined);
  if (failedKeys.length > 0) {
    throw new Error(`Failed to delete ${failedKeys.length} trajectory object(s) from R2.`);
  }
  return succeededIds.length;
}

export async function handleTrainingConsentRoute(
  request: Request,
  env: Env,
  user: HostedIdentity,
): Promise<Response> {
  const accountId = billingId(user);
  if (request.method === 'GET') {
    const consent = await getTrainingConsent(env, accountId);
    return json({
      ok: true,
      optIn: consent.optIn,
      updatedAt: consent.updatedAt,
      r2Configured: Boolean(env.TRAINING_TRACES_R2),
    });
  }
  if (request.method === 'PUT') {
    const body = await readBody(request, MAX_SMALL_BODY_BYTES);
    if (!body.ok) return json({ ok: false, error: body.error }, body.status);
    const raw = (body.value || {}) as { optIn?: unknown };
    if (typeof raw.optIn !== 'boolean') {
      return json({ ok: false, error: 'optIn must be a boolean.' }, 400);
    }
    const updated = await setTrainingConsent(env, accountId, raw.optIn, user.id);
    if (!updated.ok) return json({ ok: false, error: updated.error }, updated.status);
    return json(updated);
  }
  return json({ error: 'Method not allowed' }, 405);
}
