/**
 * Rakazo-Style Deterministic External Effects Ledger Service
 *
 * Ensures retried webhooks, outbound recovery steps, CRM sync calls, and CMS MCP mutations
 * never double-execute across the Worker.
 */

import type { Env } from './env';
import { computeExternalEffectKey } from '../services/enquiries/playbookQualificationService';
import { safeJsonParse } from '../services/llm/safeJsonParse';

export const DEFAULT_EXTERNAL_EFFECT_LEASE_MS = 5 * 60 * 1000;

export async function checkOrRecordExternalEffect<T>(
  env: Env,
  args: {
    accountId: string;
    projectId: string;
    targetSystem: string;
    actionKind: string;
    payload: unknown;
    now?: number;
    staleLeaseMs?: number;
    /**
     * Opt-in, for effects that must never run twice (publishing). A pending row older than the lease
     * is NOT taken over: it becomes `unknown` and needs a read-back at the destination. With no
     * database the effect is refused, because nothing can record that it ran. Omitted or false keeps
     * the original behaviour that every other caller relies on.
     */
    noTakeover?: boolean;
  },
): Promise<
  | {
      duplicate: true;
      effectKey: string;
      cachedResult: T | null;
      inProgress?: boolean;
      /** noTakeover only: a previous run may have reached the destination; check there before retrying. */
      unknown?: boolean;
      /** noTakeover only: no database, so the effect must not run. */
      refused?: 'no_database';
    }
  | { duplicate: false; effectKey: string; payloadHash: string }
> {
  const { effectKey, payloadHash } = await computeExternalEffectKey(args);
  if (!env.DB) {
    if (args.noTakeover) return { duplicate: true, effectKey, cachedResult: null, refused: 'no_database' };
    return { duplicate: false, effectKey, payloadHash };
  }

  const now = args.now ?? Date.now();
  const staleLeaseMs = args.staleLeaseMs ?? DEFAULT_EXTERNAL_EFFECT_LEASE_MS;

  const inserted = await env.DB.prepare(
    `INSERT INTO external_effects (
      effect_key, account_id, project_id, target_system, action_kind, payload_hash, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    ON CONFLICT(effect_key) DO NOTHING`,
  )
    .bind(
      effectKey,
      args.accountId,
      args.projectId,
      args.targetSystem,
      args.actionKind,
      payloadHash,
      now,
      now,
    )
    .run();

  if (Number(inserted.meta?.changes ?? 0) === 1) {
    return { duplicate: false, effectKey, payloadHash };
  }

  const existing = await env.DB.prepare(
    `SELECT status, result_json, updated_at FROM external_effects WHERE effect_key = ? AND account_id = ?`,
  )
    .bind(effectKey, args.accountId)
    .first<{ status: string; result_json: string | null; updated_at: number }>();

  if (!existing) {
    return { duplicate: true, effectKey, cachedResult: null, inProgress: true };
  }

  if (existing.status === 'completed' || existing.status === 'succeeded') {
    const cachedResult = existing.result_json
      ? safeJsonParse<T | null>(existing.result_json, null)
      : null;
    return { duplicate: true, effectKey, cachedResult };
  }

  if (args.noTakeover) {
    if (existing.status === 'unknown') {
      return { duplicate: true, effectKey, cachedResult: null, unknown: true };
    }
    if (existing.status === 'pending' && Number(existing.updated_at) < now - staleLeaseMs) {
      await markExternalEffect(env, effectKey, args.accountId, 'unknown', { reason: 'stale_lease' }, now, 'pending');
      return { duplicate: true, effectKey, cachedResult: null, unknown: true };
    }
    if (existing.status === 'failed' || existing.status === 'cancelled') {
      // Refused outright (nothing ran) or cancelled by the owner afterwards. Reopen the same key for a fresh approval.
      const reopened = await env.DB.prepare(
        `UPDATE external_effects SET status = 'pending', result_json = NULL, updated_at = ?, payload_hash = ?
         WHERE effect_key = ? AND account_id = ? AND status IN ('failed', 'cancelled')`,
      )
        .bind(now, payloadHash, effectKey, args.accountId)
        .run();
      if (Number(reopened.meta?.changes ?? 0) === 1) return { duplicate: false, effectKey, payloadHash };
    }
    return { duplicate: true, effectKey, cachedResult: null, inProgress: true };
  }

  if (existing.status === 'pending' && Number(existing.updated_at) < now - staleLeaseMs) {
    const takeover = await env.DB.prepare(
      `UPDATE external_effects
       SET updated_at = ?, payload_hash = ?
       WHERE effect_key = ? AND account_id = ? AND status = 'pending' AND updated_at = ?`,
    )
      .bind(now, payloadHash, effectKey, args.accountId, existing.updated_at)
      .run();
    if (Number(takeover.meta?.changes ?? 0) === 1) {
      return { duplicate: false, effectKey, payloadHash };
    }
  }

  return { duplicate: true, effectKey, cachedResult: null, inProgress: true };
}

/**
 * Single-use claim for an approved Oracle action (worker/oracleAgent/approvals.ts). Unlike
 * checkOrRecordExternalEffect this is a lock: the key is the action id, the insert does nothing
 * on conflict, and only the caller whose insert changed a row may run the action. A second caller
 * gets the existing row's status and must not run it (an unknown outcome is never retried).
 */
export async function claimExternalEffect(
  env: Env,
  args: {
    actionId: string;
    accountId: string;
    projectId: string | null;
    targetSystem: string;
    actionKind: string;
    payloadHash: string;
    now?: number;
  },
): Promise<{ claimed: true; effectKey: string } | { claimed: false; effectKey: string; status: string | null }> {
  const effectKey = `oracle_action:${args.actionId}`;
  if (!env.DB) return { claimed: false, effectKey, status: null };
  const now = args.now ?? Date.now();
  const res = await env.DB.prepare(
    `INSERT INTO external_effects (
      effect_key, account_id, project_id, target_system, action_kind, payload_hash, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    ON CONFLICT(effect_key) DO NOTHING`,
  )
    .bind(effectKey, args.accountId, args.projectId ?? '', args.targetSystem, args.actionKind, args.payloadHash, now, now)
    .run();
  if (Number(res.meta?.changes ?? 0) === 1) return { claimed: true, effectKey };
  const existing = await env.DB.prepare(`SELECT status FROM external_effects WHERE effect_key = ? AND account_id = ?`)
    .bind(effectKey, args.accountId)
    .first<{ status: string }>();
  return { claimed: false, effectKey, status: existing?.status ?? null };
}

export async function finalizeExternalEffect(
  env: Env,
  effectKey: string,
  accountId: string,
  result: unknown,
  now = Date.now(),
): Promise<void> {
  if (!env.DB) return;
  await env.DB.prepare(
    `UPDATE external_effects SET status = 'completed', result_json = ?, updated_at = ?
     WHERE effect_key = ? AND account_id = ?`,
  )
    .bind(JSON.stringify(result), now, effectKey, accountId)
    .run();
}

/**
 * Records a non-success end state for an effect started with `noTakeover`: `failed` (the destination
 * refused it, safe to reopen) or `unknown` (it may have gone through, read back before any retry).
 * `onlyFrom` makes the change conditional, so a racing success is never overwritten.
 */
export async function markExternalEffect(
  env: Env,
  effectKey: string,
  accountId: string,
  status: 'failed' | 'unknown' | 'cancelled',
  detail: unknown,
  now = Date.now(),
  onlyFrom: 'pending' | 'completed' | null = 'pending',
): Promise<void> {
  if (!env.DB) return;
  await env.DB.prepare(
    `UPDATE external_effects SET status = ?, result_json = ?, updated_at = ?
     WHERE effect_key = ? AND account_id = ? AND (? IS NULL OR status = ?)`,
  )
    .bind(status, JSON.stringify(detail), now, effectKey, accountId, onlyFrom, onlyFrom)
    .run();
}
