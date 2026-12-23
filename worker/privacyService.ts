/**
 * Self-serve GDPR export / delete for Luminara accounts.
 * Flow patterns (processors, soft-delete window, async jobs) only - no third-party code.
 */
import type { Env } from './env';
import type { HostedIdentity } from './userTypes';
import type { DataPlaneDeps } from './dataPlane';
import { trackAndScheduleErase } from './accountMirror';
import { billingId, json } from './workerUtils';
import { auditOrgIdFor, recordAuditLogBestEffort } from './auditLog';
import { deleteHostedAccount } from './accountDeletion';
import { notifyCrmAccountDeletion } from './crmBridgeClient';
import {
  ERASED_ACCOUNT_PLACEHOLDER,
  ERASE_PSEUDONYMIZED,
  ERASED_TABLES,
  EXPORTED_TABLES,
  OWN_USER_IDS,
  TABLE_EXPORTS,
  accountBinds,
} from './privacyTables';

const EXPORT_TTL_MS = 48 * 60 * 60 * 1000;
const DELETE_CANCEL_MS = 24 * 60 * 60 * 1000;
const DAILY_JOB_CAP = 3;

export type PrivacyJobKind = 'export' | 'delete';
export type PrivacyJobStatus =
  | 'queued'
  | 'running'
  | 'ready'
  | 'failed'
  | 'cancelled'
  | 'soft_deleted'
  | 'purged';

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function countRecentJobs(env: Env, accountId: string, kind: PrivacyJobKind): Promise<number> {
  if (!env.DB) return 0;
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM privacy_jobs WHERE account_id = ? AND kind = ? AND created_at >= ?`,
  )
    .bind(accountId, kind, since)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** Collect account-linked JSON for Article 15/20 style export (Luminara processors). */
export async function collectExportPayload(env: Env, accountId: string): Promise<Record<string, unknown>> {
  const db = env.DB!;
  const q = async <T>(sql: string, ...binds: unknown[]) => {
    const res = await db.prepare(sql).bind(...binds).all<T>();
    return res.results ?? [];
  };
  const users = await q<Record<string, unknown>>(`SELECT id, source, account_id, telegram_id, firebase_uid FROM users WHERE account_id = ?`, accountId);
  const workspace = await q<{ payload: string; updated_at: number }>(
    `SELECT payload, updated_at FROM user_workspace WHERE account_id = ?`,
    accountId,
  );
  const projects = await q<Record<string, unknown>>(`SELECT * FROM projects WHERE account_id = ?`, accountId);
  const accountIndustry = await q<Record<string, unknown>>(
    `SELECT industry_id, updated_at FROM account_industries WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const workspaces = await q<Record<string, unknown>>(
    `SELECT id, name, display_name, logo_url, primary_colour, report_domain, created_at, updated_at
       FROM client_workspaces WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const reports = await q<Record<string, unknown>>(
    `SELECT id, project_id, title, summary, skill, created_at FROM agent_reports WHERE account_id = ?`,
    accountId,
  );
  const facts = await q<Record<string, unknown>>(
    `SELECT id, text, source, created_at, trust_tier, origin FROM memory_facts WHERE account_id = ?`,
    accountId,
  );
  const crewProfiles = await q<Record<string, unknown>>(
    'SELECT member,memory,task,cadence,cap,due FROM crew_profiles WHERE account_id=?', accountId,
  );
  const crewRuns = await q<Record<string, unknown>>(
    'SELECT member,state,result,started FROM crew_runs WHERE account_id=?', accountId,
  );
  const memoryVaultSnapshots = await q<Record<string, unknown>>(
    `SELECT id, project_id, domain, merkle_root, leaf_count, cid, storage_backend, chain, network, tx_hash, created_at
     FROM memory_vault_snapshots WHERE account_id = ? ORDER BY created_at DESC LIMIT 100`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const decisions = await q<Record<string, unknown>>(
    `SELECT id, domain, week_key, title, status, created_at, updated_at FROM weekly_decisions WHERE account_id = ?`,
    accountId,
  );
  const decisionChecks = await q<Record<string, unknown>>(
    // Codes and dates only: the table holds no fetched page text.
    `SELECT id, decision_id, domain, target_url, check_id, trigger_kind, trigger_id, baseline_status, baseline_code,
            baseline_at, due_at, expires_at, retest_status, retest_code, retest_at, outcome, state, created_at, updated_at
       FROM decision_checks WHERE account_id = ? ORDER BY created_at DESC LIMIT 500`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const findings = await q<Record<string, unknown>>(
    `SELECT id, domain, stable_key, category, severity, title, description, status, owner, due_at, created_at, updated_at
       FROM audit_findings WHERE account_id = ? ORDER BY updated_at DESC LIMIT 500`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const audits = await q<Record<string, unknown>>(
    `SELECT id, domain, created_at FROM audit_runs WHERE account_id = ? LIMIT 500`,
    accountId,
  );
  const auditHistory = await q<Record<string, unknown>>(
    // The report text is left out to keep the export small; the summary, scores and dates stay.
    `SELECT id, domain, measured_at, json_remove(entry_json, '$.reportExcerpt') AS entry_json, updated_at
       FROM audit_history WHERE account_id = ? ORDER BY measured_at DESC LIMIT 500`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const shareTeasers = await q<Record<string, unknown>>(
    `SELECT id, expires_at, revoked_at, created_at FROM share_teasers WHERE owner_account_id = ?`,
    accountId,
  );
  const ideaScouts = await q<Record<string, unknown>>(
    `SELECT id, idea_text, niche, status, linked_domain, created_at FROM idea_scouts WHERE account_id = ?`,
    accountId,
  );
  const nichePulse = await q<Record<string, unknown>>(`SELECT * FROM niche_pulse_subs WHERE account_id = ?`, accountId);
  const referralCodes = await q<Record<string, unknown>>(
    `SELECT code, created_at FROM referral_codes WHERE account_id = ?`,
    accountId,
  );
  // Counterparty account ids are not exported; only this account's side of each attribution.
  const referralAttributions = await q<Record<string, unknown>>(
    `SELECT CASE WHEN referred_account_id = ? THEN 'referred' ELSE 'referrer' END AS role, attributed_at, qualified_at
       FROM referral_attributions WHERE referred_account_id = ? OR referrer_account_id = ?`,
    accountId,
    accountId,
    accountId,
  );
  const referralRewards = await q<Record<string, unknown>>(
    `SELECT kind, amount, remaining, created_at FROM referral_rewards WHERE account_id = ?`,
    accountId,
  );
  const progression = await q<Record<string, unknown>>(`SELECT * FROM user_progression WHERE account_id = ?`, accountId);
  const missions = await q<Record<string, unknown>>(
    `SELECT mission_key, week_key, status, created_at, completed_at FROM user_missions WHERE account_id = ?`,
    accountId,
  );
  const trustReceipts = await q<Record<string, unknown>>(
    `SELECT id, subject_kind, subject_id, claim, level, payload_json, signature, kid, visibility, revoked_at, revoked_reason, created_at
       FROM trust_receipts WHERE account_id = ?`,
    accountId,
  );
  const domainVerifications = await q<Record<string, unknown>>(
    `SELECT domain, method, status, receipt_id, verified_at, last_checked_at, created_at FROM domain_verifications WHERE account_id = ?`,
    accountId,
  );
  // Payments made with Telegram Stars (0023). Kept as a financial record after deletion, without the account id.
  // Guarded: a database that does not have the table yet must not fail the whole export.
  const starsCharges = await q<Record<string, unknown>>(
    `SELECT charge_id, purpose, ref_id, stars, status, refund_reason, created_at, updated_at FROM stars_charges WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    // Only a database from before the table is let through. Any other failure fails the export.
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  // TON orders the Worker remembers (0025): open for 48 hours, kept 30 days more for support, deleted with the account.
  const tonPendingOrders = await q<Record<string, unknown>>(
    `SELECT order_id, plan_id, asset, amount_nano, network, status, created_at, expires_at FROM ton_pending_orders WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  // What the account wrote to payment support (0026), in its own words. Deleted with the account.
  const paymentSupportRequests = await q<Record<string, unknown>>(
    `SELECT id, charge_id, message, status, created_at, updated_at FROM payment_support_requests WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  // Community feed (0033): the cards this account shared, each with its vote count, and the votes it
  // cast. Who voted on its cards is not exported. Deleted with the account.
  const communityFeedCards = await q<Record<string, unknown>>(
    `SELECT c.id, c.idea_id, c.idea_text, c.niche, c.card_json, c.status, c.utc_day, c.shared_at,
            (SELECT COUNT(*) FROM community_feed_votes v WHERE v.card_id = c.id) AS upvotes
       FROM community_feed_cards c WHERE c.account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const communityFeedVotes = await q<Record<string, unknown>>(
    `SELECT card_id, created_at FROM community_feed_votes WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const citationWatches = await q<Record<string, unknown>>(
    `SELECT id, client_id, domain, engine, prompts_json, cadence, active, created_at FROM citation_watches WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const citationWatchRuns = await q<Record<string, unknown>>(
    `SELECT id, watch_id, engine, ran_at, measurement_status, verdict, cited_count, prompt_count, share, reason FROM citation_watch_runs WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const signedAuditReceipts = await q<Record<string, unknown>>(
    `SELECT id, domain, payload_json, signature, kid, created_at, revoked_at, revoked_reason FROM signed_audit_receipts WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const enquiries = await q<Record<string, unknown>>(
    `SELECT id, project_id, contact_id, property_id, source_channel, intent_type, status, assigned_agent_id, sla_due_at, automation_paused, qualification_brief_json, conversation_json, attribution_audit_id, created_at, updated_at FROM enquiries WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const crmContacts = await q<Record<string, unknown>>(
    `SELECT id, project_id, full_name, email, phone_e164, preferred_channel, consent_status, consent_source, consent_recorded_at, dncr_checked_at, dncr_status, state_timezone, external_crm_id, created_at, updated_at FROM crm_contacts WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const crmProperties = await q<Record<string, unknown>>(
    `SELECT id, project_id, address_full, suburb, state, postcode, property_type, bedrooms, bathrooms, estimated_range_note, external_property_id, created_at, updated_at FROM crm_properties WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const contactPropertyLinks = await q<Record<string, unknown>>(
    `SELECT id, project_id, contact_id, property_id, relationship_role, created_at FROM contact_property_links WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const appraisalAppointments = await q<Record<string, unknown>>(
    `SELECT id, project_id, enquiry_id, contact_id, property_id, assigned_agent_id, proposed_slots_json, confirmed_start_at, confirmed_end_at, approval_status, approved_by_user_id, approved_at, calendar_external_id, created_at, updated_at FROM appraisal_appointments WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const recoveryRuns = await q<Record<string, unknown>>(
    `SELECT id, project_id, enquiry_id, contact_id, playbook_id, status, step_index, last_effect_key, next_wake_at, stop_reason, run_history_json, created_at, updated_at FROM recovery_runs WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const outcomeStageEvents = await q<Record<string, unknown>>(
    `SELECT id, project_id, enquiry_id, stage, evidence_type, evidence_ref, notes, recorded_by, created_at FROM outcome_stage_events WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const memoryEdges = await q<Record<string, unknown>>(
    `SELECT id, project_id, domain, subject_entity, predicate, object_entity, valid_from, valid_to, created_at, trust_tier, origin FROM memory_edges WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const projectMeasurementSnapshots = await q<Record<string, unknown>>(
    `SELECT id, project_id, kind, measured_at, source_ref, signals_json
       FROM project_measurement_snapshots WHERE account_id = ? ORDER BY measured_at DESC LIMIT 1000`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const projectActionOutcomes = await q<Record<string, unknown>>(
    `SELECT id, project_id, action_key, title, kind, metric, subject, status, before_value, after_value, lift, data_label, recommended_at, resolved_at
       FROM project_action_outcomes WHERE account_id = ? ORDER BY recommended_at DESC LIMIT 500`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const projectOutcomeFollowUps = await q<Record<string, unknown>>(
    `SELECT id, project_id, outcome_id, horizon_days, due_at, status, attempts, before_value, after_value, delta,
            source_ref, baseline_measured_at, measured_at, judged_at, note
       FROM project_outcome_followups WHERE account_id = ? ORDER BY due_at DESC LIMIT 500`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const projectMonitors = await q<Record<string, unknown>>(
    `SELECT id, project_id, enabled, cadence, email_opt_in, query_list_json, last_run_at, next_run_at, created_at, updated_at
       FROM project_monitors WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const projectMonitorAlerts = await q<Record<string, unknown>>(
    `SELECT id, project_id, monitor_id, kind, summary, snapshot_id, created_at, read_at
       FROM project_monitor_alerts WHERE account_id = ? ORDER BY created_at DESC LIMIT 500`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const externalEffects = await q<Record<string, unknown>>(
    `SELECT effect_key, project_id, target_system, action_kind, payload_hash, status, result_json, created_at, updated_at FROM external_effects WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const crmLinks = await q<Record<string, unknown>>(
    `SELECT workspace_slug, crm_base_url, crm_mode, primary_external_crm, auto_promote_enquiries, status, last_synced_at, created_at, updated_at
       FROM suite_crm_links WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const crmPromotions = await q<Record<string, unknown>>(
    `SELECT enquiry_id, crm_lead_id, crm_person_id, crm_receipt_code, status, updated_at
       FROM enquiry_crm_promotions WHERE account_id = ?`,
    accountId,
  ).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    return [] as Record<string, unknown>[];
  });
  const tableRows: Record<string, unknown[]> = {};
  for (const { key, table, columns = '*', where = 'account_id = ?' } of TABLE_EXPORTS) {
    const sql = `SELECT ${columns} FROM ${table} WHERE ${where} LIMIT 500`;
    tableRows[key] = await q<Record<string, unknown>>(sql, ...accountBinds(sql, accountId)).catch((err) => {
      if (!/no such (?:table|column)/i.test(err instanceof Error ? err.message : String(err))) throw err;
      return [] as Record<string, unknown>[];
    });
  }
  return {
    exportedAt: new Date().toISOString(),
    accountId,
    processors: [
      'users',
      'user_workspace',
      'projects',
      'agent_reports',
      'memory_facts',
      'memory_edges',
      'weekly_decisions',
      'decision_checks',
      'audit_findings',
      'audit_runs',
      'share_teasers',
      'idea_scouts',
      'niche_pulse_subs',
      'referral_codes',
      'referral_attributions',
      'referral_rewards',
      'user_progression',
      'user_missions',
      'trust_receipts',
      'domain_verifications',
      'stars_charges',
      'ton_pending_orders',
      'payment_support_requests',
      'community_feed_cards',
      'community_feed_votes',
      'citation_watches',
      'citation_watch_runs',
      'signed_audit_receipts',
      'enquiries',
      'crm_contacts',
      'crm_properties',
      'contact_property_links',
      'appraisal_appointments',
      'recovery_runs',
      'outcome_stage_events',
      'external_effects',
      'project_measurement_snapshots',
      'project_action_outcomes',
      'project_outcome_followups',
      'project_monitors',
      'project_monitor_alerts',
      'account_industries',
      'client_workspaces',
      'memory_vault_snapshots',
      ...EXPORTED_TABLES,
    ],
    users,
    workspace: workspace.map((w) => ({
      updatedAt: w.updated_at,
      payloadBytes: w.payload?.length ?? 0,
      payload: (() => {
        try {
          return JSON.parse(w.payload);
        } catch {
          return null;
        }
      })(),
    })),
    projects,
    accountIndustry,
    workspaces,
    agentReports: reports,
    crewProfiles,
    crewRuns,
    memoryFacts: facts,
    memoryEdges,
    memoryVaultSnapshots,
    weeklyDecisions: decisions,
    decisionChecks,
    auditFindings: findings,
    auditRuns: audits,
    auditHistory,
    shareTeasers,
    ideaScouts,
    nichePulse,
    referralCodes,
    referralAttributions,
    referralRewards,
    userProgression: progression,
    userMissions: missions,
    trustReceipts,
    domainVerifications,
    starsCharges,
    tonPendingOrders,
    paymentSupportRequests,
    communityFeedCards,
    communityFeedVotes,
    citationWatches,
    citationWatchRuns,
    signedAuditReceipts,
    enquiries,
    crmContacts,
    crmProperties,
    contactPropertyLinks,
    appraisalAppointments,
    recoveryRuns,
    outcomeStageEvents,
    externalEffects,
    crmLinks,
    crmPromotions,
    projectMeasurementSnapshots,
    projectActionOutcomes,
    projectOutcomeFollowUps,
    projectMonitors,
    projectMonitorAlerts,
    ...tableRows,
    note: 'Financial ledger rows may be retained in minimized form for legal obligations.',
  };
}

/** Hands each organization to its next active member, and removes one with nobody left in it. */
async function releaseOrganizations(db: NonNullable<Env['DB']>, accountId: string, counts: Record<string, number>): Promise<void> {
  const left = await db.prepare(`SELECT DISTINCT org_id FROM organization_memberships WHERE ${OWN_USER_IDS}`).bind(...accountBinds(OWN_USER_IDS, accountId)).all<{ org_id: string }>();
  const removed = await db.prepare(`DELETE FROM organization_memberships WHERE ${OWN_USER_IDS}`).bind(...accountBinds(OWN_USER_IDS, accountId)).run();
  counts.organization_memberships = Number(removed.meta?.changes ?? 0);
  for (const { org_id: orgId } of left.results ?? []) {
    const heir = await db
      .prepare(
        `SELECT user_id, role FROM organization_memberships WHERE org_id = ? AND status = 'active'
          ORDER BY role = 'owner' DESC, joined_at ASC LIMIT 1`,
      )
      .bind(orgId)
      .first<{ user_id: string; role: string }>();
    if (!heir) {
      await db.batch([
        db.prepare(`DELETE FROM org_audit_logs WHERE org_id = ?`).bind(orgId),
        db.prepare(`DELETE FROM organizations WHERE id = ?`).bind(orgId),
      ]);
    } else if (heir.role !== 'owner') {
      await db.prepare(`UPDATE organization_memberships SET role = 'owner' WHERE org_id = ? AND user_id = ?`).bind(orgId, heir.user_id).run();
    }
  }
}

const DECIDED_BY_OWN = `decided_by = ? OR decided_by IN (SELECT id FROM users WHERE account_id = ?)`;

async function softDeleteAccount(env: Env, accountId: string, deps?: DataPlaneDeps): Promise<Record<string, number>> {
  const db = env.DB!;
  const listed = await db.prepare(`SELECT id FROM users WHERE account_id = ? OR id = ?`).bind(accountId, accountId).all<{ id: string }>();
  const userIds = (listed.results ?? []).map((row) => row.id).filter((id) => id);
  const counts: Record<string, number> = {};
  const run = async (label: string, sql: string, ...binds: unknown[]) => {
    const r = await db.prepare(sql).bind(...binds).run();
    counts[label] = Number(r.meta?.changes ?? 0);
  };
  // Fan-out: wipe remote vectors before dropping D1 fact rows (pattern brief invariant).
  const { deleteAccountMemoryVectors } = await import('./memoryRag');
  counts.memory_vectors = await deleteAccountMemoryVectors(env, accountId);
  if (typeof env.LUMINARA_KV?.list === 'function') {
    const { revokeAllHabitatTokens } = await import('./habitatTokenStore');
    counts.habitat_tokens = await revokeAllHabitatTokens(env, accountId);
  }
  await run('crew_profiles', 'DELETE FROM crew_profiles WHERE account_id = ?', accountId);
  await run('crew_runs', 'DELETE FROM crew_runs WHERE account_id = ?', accountId);
  await run('memory_facts', `DELETE FROM memory_facts WHERE account_id = ?`, accountId);
  await run('memory_chat_extractions', `DELETE FROM memory_chat_extractions WHERE account_id = ?`, accountId);
  await run('memory_history', `DELETE FROM memory_history WHERE account_id = ?`, accountId);
  await run('user_workspace', `DELETE FROM user_workspace WHERE account_id = ?`, accountId);
  await run('product_analytics_events', `DELETE FROM product_analytics_events WHERE account_id = ?`, accountId);
  await run('ai_answer_captures', `DELETE FROM ai_answer_captures WHERE account_id = ?`, accountId);
  await run('prepared_assets', `DELETE FROM prepared_assets WHERE account_id = ?`, accountId);
  await run('reputation_alerts', `DELETE FROM reputation_alerts WHERE account_id = ?`, accountId);
  await run('thin_stack_inventory', `DELETE FROM thin_stack_inventory WHERE account_id = ?`, accountId);
  // Checks before the decisions they belong to (Allora 2.3).
  await run('decision_checks', `DELETE FROM decision_checks WHERE account_id = ?`, accountId).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  });
  await run('weekly_decisions', `DELETE FROM weekly_decisions WHERE account_id = ?`, accountId);
  await run('share_teasers', `DELETE FROM share_teasers WHERE owner_account_id = ?`, accountId);
  await run('idea_scouts', `DELETE FROM idea_scouts WHERE account_id = ?`, accountId);
  await run('idea_scout_daily', `DELETE FROM idea_scout_daily WHERE account_id = ?`, accountId);
  await run('niche_pulse_subs', `DELETE FROM niche_pulse_subs WHERE account_id = ?`, accountId);
  // Community feed (0033), one batch in this order: every vote on this account's cards, then its own
  // votes, then its cards. Cards first would leave the votes on them with nothing to find them by.
  try {
    const [votesOnCards, ownVotes, cards] = await db.batch([
      db.prepare(`DELETE FROM community_feed_votes WHERE card_id IN (SELECT id FROM community_feed_cards WHERE account_id = ?)`).bind(accountId),
      db.prepare(`DELETE FROM community_feed_votes WHERE account_id = ?`).bind(accountId),
      db.prepare(`DELETE FROM community_feed_cards WHERE account_id = ?`).bind(accountId),
    ]);
    counts.community_feed_votes = Number(votesOnCards.meta?.changes ?? 0) + Number(ownVotes.meta?.changes ?? 0);
    counts.community_feed_cards = Number(cards.meta?.changes ?? 0);
  } catch (err) {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  }
  await run('user_missions', `DELETE FROM user_missions WHERE account_id = ?`, accountId);
  await run('user_progression', `DELETE FROM user_progression WHERE account_id = ?`, accountId);
  await run('scout_receipts', `DELETE FROM scout_receipts WHERE account_id = ?`, accountId);
  await run('referral_codes', `DELETE FROM referral_codes WHERE account_id = ?`, accountId);
  // Both sides of an attribution name this account; referrer_account_id is NOT NULL, so the row goes.
  await run(
    'referral_attributions',
    `DELETE FROM referral_attributions WHERE referred_account_id = ? OR referrer_account_id = ?`,
    accountId,
    accountId,
  );
  await run('referral_rewards', `DELETE FROM referral_rewards WHERE account_id = ?`, accountId);
  // Trust Network (0020). Deleting receipts makes their public /verify links 404.
  await run('trust_receipts', `DELETE FROM trust_receipts WHERE account_id = ?`, accountId);
  await run('domain_verifications', `DELETE FROM domain_verifications WHERE account_id = ?`, accountId);
  // Stars charges are a financial record: the row stays, the account id goes. The payer's
  // Telegram id stays too, because a refund can only be sent to it.
  // Guarded, so a database without the table yet cannot stop the deletion before the login rows are anonymized.
  await run('stars_charges_unlinked', `UPDATE stars_charges SET account_id = NULL WHERE account_id = ?`, accountId).catch((err) => {
    // Only a database from before the table is let through. Any other failure fails the job, so
    // it cannot report an account deleted while its charge rows still name it.
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  });
  await run('ton_pending_orders', `DELETE FROM ton_pending_orders WHERE account_id = ?`, accountId).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  });
  // Free text the buyer wrote, with their Telegram id: nothing here is a financial record, so the rows go.
  await run('payment_support_requests', `DELETE FROM payment_support_requests WHERE account_id = ?`, accountId).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  });
  await run('citation_watch_runs', `DELETE FROM citation_watch_runs WHERE account_id = ?`, accountId).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  });
  await run('citation_watches', `DELETE FROM citation_watches WHERE account_id = ?`, accountId).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  });
  await run('signed_audit_receipts', `DELETE FROM signed_audit_receipts WHERE account_id = ?`, accountId).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  });
  const drop = async (label: string, sql: string) => {
    await run(label, sql, ...accountBinds(sql, accountId)).catch((err) => {
      if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    });
  };
  await drop('audit_findings', `DELETE FROM audit_findings WHERE account_id = ?`);
  await drop('audit_runs', `DELETE FROM audit_runs WHERE account_id = ?`);
  await drop('audit_history', `DELETE FROM audit_history WHERE account_id = ?`);
  await drop('outcome_stage_events', `DELETE FROM outcome_stage_events WHERE account_id = ?`);
  await drop('recovery_runs', `DELETE FROM recovery_runs WHERE account_id = ?`);
  await drop('appraisal_appointments', `DELETE FROM appraisal_appointments WHERE account_id = ?`);
  await drop('enquiries', `DELETE FROM enquiries WHERE account_id = ?`);
  await drop('contact_property_links', `DELETE FROM contact_property_links WHERE account_id = ?`);
  await drop('crm_properties', `DELETE FROM crm_properties WHERE account_id = ?`);
  await drop('crm_contacts', `DELETE FROM crm_contacts WHERE account_id = ?`);
  await drop('external_effects', `DELETE FROM external_effects WHERE account_id = ?`);
  await notifyCrmAccountDeletion(env, accountId).catch(() => false);
  await drop('enquiry_crm_promotions', `DELETE FROM enquiry_crm_promotions WHERE account_id = ?`);
  await drop('suite_crm_links', `DELETE FROM suite_crm_links WHERE account_id = ?`);
  if (env.DESKTOP_RELEASES) {
    try {
      const r2VaultRows = await db
        .prepare(`SELECT cid FROM memory_vault_snapshots WHERE account_id = ? AND storage_backend = 'r2'`)
        .bind(accountId)
        .all<{ cid: string | null }>();
      for (const r of r2VaultRows.results ?? []) {
        if (r.cid) {
          await env.DESKTOP_RELEASES.delete(`memory-vault/${accountId}/${r.cid}.json`).catch(() => null);
        }
      }
    } catch {
      /* best effort R2 vault cleanup */
    }
  }
  await drop('memory_edges', `DELETE FROM memory_edges WHERE account_id = ?`);
  await drop('memory_vault_snapshots', `DELETE FROM memory_vault_snapshots WHERE account_id = ?`);
  await drop('agent_trace_spans', `DELETE FROM agent_trace_spans WHERE account_id = ?`);
  await drop('mcp_external_servers', `DELETE FROM mcp_external_servers WHERE account_id = ?`);
  await drop('project_context_sections', `DELETE FROM project_context_sections WHERE project_id IN (SELECT id FROM projects WHERE account_id = ?)`);
  await drop('project_competitors', `DELETE FROM project_competitors WHERE project_id IN (SELECT id FROM projects WHERE account_id = ?)`);
  await drop('project_key_pages', `DELETE FROM project_key_pages WHERE project_id IN (SELECT id FROM projects WHERE account_id = ?)`);
  await drop('project_research_log', `DELETE FROM project_research_log WHERE project_id IN (SELECT id FROM projects WHERE account_id = ?)`);
  await drop('project_measurement_snapshots', `DELETE FROM project_measurement_snapshots WHERE account_id = ?`);
  await drop('project_outcome_followups', `DELETE FROM project_outcome_followups WHERE account_id = ?`);
  await drop('project_action_outcomes', `DELETE FROM project_action_outcomes WHERE account_id = ?`);
  await drop('project_monitor_alerts', `DELETE FROM project_monitor_alerts WHERE account_id = ?`);
  await drop('project_monitors', `DELETE FROM project_monitors WHERE account_id = ?`);
  await drop('agent_reports', `DELETE FROM agent_reports WHERE account_id = ?`);
  // Revoke MCP OAuth KV access tokens and connection indexes before dropping refresh-family D1 rows.
  const { revokeAccountOAuthKvTokens, revokeSessionsForDeletedUser } = await import('./opaqueSession');
  counts.oauth_tokens_revoked = await revokeAccountOAuthKvTokens(env, accountId);
  // Connected assistants: approval requests hold tool inputs, and refresh families keep a connection alive.
  await drop(
    'mcp_oauth_refresh_access',
    `DELETE FROM mcp_oauth_refresh_access WHERE family_id IN (SELECT family_id FROM mcp_oauth_refresh_family WHERE account_id = ?)`,
  );
  await drop(
    'mcp_oauth_refresh_retired',
    `DELETE FROM mcp_oauth_refresh_retired WHERE family_id IN (SELECT family_id FROM mcp_oauth_refresh_family WHERE account_id = ?)`,
  );
  await drop('mcp_oauth_refresh_family', `DELETE FROM mcp_oauth_refresh_family WHERE account_id = ?`);
  await drop('project_industries', `DELETE FROM project_industries WHERE project_id IN (SELECT id FROM projects WHERE account_id = ?)`);
  // Approval rules go with their projects; a rule this person saved on any project is anonymised.
  await drop('project_action_rules', `DELETE FROM project_action_rules WHERE project_id IN (SELECT id FROM projects WHERE account_id = ?)`);
  await drop(
    'project_action_rules_actor',
    `UPDATE project_action_rules SET updated_by = '${ERASED_ACCOUNT_PLACEHOLDER}' WHERE updated_by = ? OR updated_by IN (SELECT id FROM users WHERE account_id = ?)`,
  );
  await drop('projects', `DELETE FROM projects WHERE account_id = ?`);
  await drop('account_industries', `DELETE FROM account_industries WHERE account_id = ?`);
  await drop(
    'client_workspace_members',
    `DELETE FROM client_workspace_members WHERE workspace_id IN (SELECT id FROM client_workspaces WHERE account_id = ?)`,
  );
  await drop('client_workspaces', `DELETE FROM client_workspaces WHERE account_id = ?`);
  // Seats this person holds in other agencies' workspaces, matched by login id or by invited email.
  await drop(
    'client_workspace_seats',
    `DELETE FROM client_workspace_members WHERE ${OWN_USER_IDS}
       OR email IN (SELECT lower(email) FROM users WHERE account_id = ? AND email IS NOT NULL)`,
  );
  await drop('win_shares', `DELETE FROM win_shares WHERE owner_id = ?`);
  await drop('shared_reports', `DELETE FROM shared_reports WHERE owner_account_id = ?`);
  await drop('mcp_action_requests', `DELETE FROM mcp_action_requests WHERE ${OWN_USER_IDS}`);
  // Approvals this person gave inside other agencies' accounts (MK-4): the agency keeps its record of
  // the step, but the name, the note and the id on the publication row are removed.
  await drop(
    'publish_approval_steps_decider',
    `UPDATE publish_approval_steps SET decided_by = 'erased', note = NULL WHERE ${DECIDED_BY_OWN}`,
  );
  for (const column of ['approved_by', 'staff_approved_by', 'client_approved_by']) {
    await drop(
      `asset_publications_${column}`,
      `UPDATE asset_publications SET ${column} = 'erased' WHERE ${column} = ? OR ${column} IN (SELECT id FROM users WHERE account_id = ?)`,
    );
  }
  await drop('sentinel_target_slots', `DELETE FROM sentinel_target_slots WHERE owner_id = ? OR owner_id IN (SELECT id FROM users WHERE account_id = ?)`);
  await releaseOrganizations(db, accountId, counts).catch((err) => {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
  });
  // Vouchers need a registered contract, so an off-chain campaign has none and goes whole.
  await drop('launchpad_campaigns', `DELETE FROM launchpad_campaigns WHERE account_id = ? AND contract_address IS NULL`);
  // A campaign on a public chain stays as a record. Only its merchant can redeem, so open vouchers are cancelled.
  await drop(
    'launchpad_vouchers_closed',
    `UPDATE launchpad_vouchers SET customer_ref = NULL, status = CASE status WHEN 'issued' THEN 'cancelled' ELSE status END
      WHERE campaign_id IN (SELECT id FROM launchpad_campaigns WHERE account_id = ?)`,
  );
  await drop('launchpad_subscriptions', `DELETE FROM launchpad_subscriptions WHERE campaign_id IN (SELECT id FROM launchpad_campaigns WHERE account_id = ?) OR account_id = ?`).catch(async (err) => {
    if (!/no such column/i.test(err instanceof Error ? err.message : String(err))) throw err;
    await drop('launchpad_subscriptions', `DELETE FROM launchpad_subscriptions WHERE campaign_id IN (SELECT id FROM launchpad_campaigns WHERE account_id = ?)`);
  });
  await drop(
    'launchpad_campaigns_minimized',
    `UPDATE launchpad_campaigns SET abn_nzbn = NULL, compliance_details = NULL, listed_at = NULL WHERE account_id = ?`,
  );
  // A child run in another account must not block this delete through its parent key.
  await drop(
    'run_provenance_unlinked',
    `UPDATE run_provenance SET parent_run_id = NULL WHERE parent_run_id IN (SELECT run_id FROM run_provenance WHERE account_id = ?)`,
  );
  // Connected publishing destinations: scheduled posts go back to draft while the credential still
  // exists, then the stored credential is deleted with the other ERASED_TABLES rows below. WordPress has
  // no remote revoke we can rely on, so the owner removes the application password on their own site.
  try {
    const { cancelScheduledPublications } = await import('./publishService');
    counts.scheduled_posts_returned_to_draft = (await cancelScheduledPublications(env, {}, accountId)).cancelled;
  } catch {
    // Best effort: erasure must not stall on a customer's site being down.
  }
  const { revokeAllApiKeys } = await import('./apiKeyService');
  counts.api_keys_revoked = await revokeAllApiKeys(env, accountId);
  const { deleteAccountTrainingTraces } = await import('./trainingFlywheel');
  counts.training_traces_deleted = await deleteAccountTrainingTraces(env, accountId);
  for (const table of ERASED_TABLES) await drop(table, `DELETE FROM ${table} WHERE account_id = ?`);
  for (const [table, sql] of Object.entries(ERASE_PSEUDONYMIZED)) {
    await run(`${table}_pseudonymized`, sql, ERASED_ACCOUNT_PLACEHOLDER, accountId).catch((err) => {
      if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) throw err;
    });
  }
  const sessionIds = new Set<string>([accountId, ...userIds]);
  for (const rawId of sessionIds) {
    const cleaned = rawId.startsWith('fb:') ? rawId.slice(3) : rawId;
    if (cleaned) await revokeSessionsForDeletedUser(env, cleaned).catch(() => undefined);
    if (/^\d+$/.test(rawId)) await revokeSessionsForDeletedUser(env, `tg:${rawId}`).catch(() => undefined);
  }
  // Workspaces and entitlement caches saved to KV.
  if (env.LUMINARA_KV) {
    for (const k of [`workspace:${accountId}`, `sub:${accountId}`, `user:${accountId}`]) {
      await env.LUMINARA_KV.delete(k).catch(() => undefined);
    }
  }
  // Anonymize login rows; keep account_id for ledger FK honesty (anonymize path when legal holds exist).
  await run(
    'users_anon',
    `UPDATE users SET telegram_id = NULL, firebase_uid = NULL, email = NULL, display_name = NULL WHERE account_id = ?`,
    accountId,
  );
  await trackAndScheduleErase(env, deps, { accountId, userIds });
  return counts;
}

/** Same row wipe as a privacy delete. Settings calls this, then removes the login rows. */
export async function eraseAccountRows(env: Env, accountId: string, deps?: DataPlaneDeps): Promise<Record<string, number>> {
  return softDeleteAccount(env, accountId, deps);
}

export async function createPrivacyJob(
  env: Env,
  user: HostedIdentity,
  kind: PrivacyJobKind,
): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable', code: 'DB_UNBOUND' }, 503);
  const accountId = billingId(user);
  const recent = await countRecentJobs(env, accountId, kind);
  if (recent >= DAILY_JOB_CAP) {
    return json({ ok: false, error: `Daily ${kind} limit of ${DAILY_JOB_CAP} reached.`, code: 'RATE_LIMIT' }, 429);
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const downloadToken = kind === 'export' ? randomToken() : null;
  const confirmToken = kind === 'delete' ? randomToken() : null;
  const downloadHash = downloadToken ? await sha256Hex(downloadToken) : null;
  const confirmHash = confirmToken ? await sha256Hex(confirmToken) : null;

  await env.DB.prepare(
    `INSERT INTO privacy_jobs
      (id, account_id, kind, status, confirm_token_hash, download_token_hash, cancel_until, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      accountId,
      kind,
      confirmHash,
      downloadHash,
      kind === 'delete' ? now + DELETE_CANCEL_MS : null,
      kind === 'export' ? now + EXPORT_TTL_MS : null,
      now,
      now,
    )
    .run();

  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(accountId),
    actor_id: user.id,
    action: kind === 'export' ? 'privacy_export_requested' : 'privacy_delete_requested',
    target_id: id,
    details: { kind },
  });

  // Process inline for Workers (no separate queue required for v1).
  try {
    if (kind === 'export') {
      await env.DB.prepare(`UPDATE privacy_jobs SET status = 'running', updated_at = ? WHERE id = ?`)
        .bind(now, id)
        .run();
      const payload = await collectExportPayload(env, accountId);
      const body = JSON.stringify(payload, null, 2);
      let r2Key: string | null = null;
      if (env.DESKTOP_RELEASES) {
        r2Key = `privacy-exports/${accountId}/${id}.json`;
        await env.DESKTOP_RELEASES.put(r2Key, body, {
          httpMetadata: { contentType: 'application/json' },
          customMetadata: { accountId, jobId: id },
        });
      }
      // Always keep a KV fallback for download when R2 unset.
      if (env.LUMINARA_KV) {
        await env.LUMINARA_KV.put(`privacy:export:${id}`, body, { expirationTtl: Math.floor(EXPORT_TTL_MS / 1000) });
      }
      await env.DB.prepare(
        `UPDATE privacy_jobs SET status = 'ready', r2_object_key = ?, result_summary_json = ?, updated_at = ?, completed_at = ? WHERE id = ?`,
      )
        .bind(
          r2Key,
          JSON.stringify({ bytes: body.length, processors: payload.processors }),
          Date.now(),
          Date.now(),
          id,
        )
        .run();
      return json({
        ok: true,
        jobId: id,
        status: 'ready',
        downloadToken,
        expiresAt: now + EXPORT_TTL_MS,
        message: 'Export ready. Use downloadToken within 48 hours. Store it now; it is shown once.',
      });
    }

    // Delete: soft-delete immediately; hard purge after cancel window via cron/process.
    await softDeleteAccount(env, accountId);
    await env.DB.prepare(
      `UPDATE privacy_jobs SET status = 'soft_deleted', result_summary_json = ?, updated_at = ?, completed_at = ? WHERE id = ?`,
    )
      .bind(JSON.stringify({ phase: 'soft_deleted' }), Date.now(), Date.now(), id)
      .run();
    return json({
      ok: true,
      jobId: id,
      status: 'soft_deleted',
      confirmToken,
      cancelUntil: now + DELETE_CANCEL_MS,
      message:
        'Personal workspace data soft-deleted. Contact support with confirmToken within 24h to cancel; after that the job is purged.',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'privacy_job_failed';
    await env.DB.prepare(`UPDATE privacy_jobs SET status = 'failed', error_text = ?, updated_at = ? WHERE id = ?`)
      .bind(msg.slice(0, 500), Date.now(), id)
      .run();
    return json({ ok: false, error: 'Privacy job failed', code: 'PRIVACY_JOB_FAILED' }, 500);
  }
}

export async function getPrivacyJob(env: Env, user: HostedIdentity, jobId: string): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const accountId = billingId(user);
  const row = await env.DB.prepare(
    `SELECT id, kind, status, expires_at, cancel_until, result_summary_json, error_text, created_at, updated_at, completed_at
     FROM privacy_jobs WHERE id = ? AND account_id = ?`,
  )
    .bind(jobId, accountId)
    .first<Record<string, unknown>>();
  if (!row) return json({ ok: false, error: 'Not found' }, 404);
  return json({ ok: true, job: row });
}

export async function downloadPrivacyExport(
  env: Env,
  user: HostedIdentity,
  jobId: string,
  downloadToken: string,
): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const accountId = billingId(user);
  const row = await env.DB.prepare(
    `SELECT id, status, download_token_hash, expires_at, r2_object_key FROM privacy_jobs
     WHERE id = ? AND account_id = ? AND kind = 'export'`,
  )
    .bind(jobId, accountId)
    .first<{
      id: string;
      status: string;
      download_token_hash: string | null;
      expires_at: number | null;
      r2_object_key: string | null;
    }>();
  if (!row || row.status !== 'ready') return json({ ok: false, error: 'Export not ready' }, 404);
  if (row.expires_at && row.expires_at < Date.now()) {
    return json({ ok: false, error: 'Export expired', code: 'EXPIRED' }, 410);
  }
  const hash = await sha256Hex(downloadToken);
  if (!row.download_token_hash || hash !== row.download_token_hash) {
    return json({ ok: false, error: 'Invalid download token' }, 403);
  }
  let body: string | null = null;
  if (row.r2_object_key && env.DESKTOP_RELEASES) {
    const obj = await env.DESKTOP_RELEASES.get(row.r2_object_key);
    if (obj) body = await obj.text();
  }
  if (!body && env.LUMINARA_KV) {
    body = await env.LUMINARA_KV.get(`privacy:export:${jobId}`);
  }
  if (!body) return json({ ok: false, error: 'Export payload missing' }, 404);
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="luminara-export-${jobId}.json"`,
      'cache-control': 'no-store',
    },
  });
}

export async function cancelPrivacyDelete(
  env: Env,
  user: HostedIdentity,
  jobId: string,
  confirmToken: string,
): Promise<Response> {
  if (!env.DB) return json({ ok: false, error: 'Database unavailable' }, 503);
  const accountId = billingId(user);
  const row = await env.DB.prepare(
    `SELECT id, status, confirm_token_hash, cancel_until FROM privacy_jobs
     WHERE id = ? AND account_id = ? AND kind = 'delete'`,
  )
    .bind(jobId, accountId)
    .first<{ id: string; status: string; confirm_token_hash: string | null; cancel_until: number | null }>();
  if (!row) return json({ ok: false, error: 'Not found' }, 404);
  if (row.status !== 'soft_deleted') {
    return json({ ok: false, error: 'Job is not cancellable' }, 409);
  }
  if (row.cancel_until && row.cancel_until < Date.now()) {
    return json({ ok: false, error: 'Cancellation window closed', code: 'WINDOW_CLOSED' }, 410);
  }
  const hash = await sha256Hex(confirmToken);
  if (!row.confirm_token_hash || hash !== row.confirm_token_hash) {
    return json({ ok: false, error: 'Invalid confirm token' }, 403);
  }
  await env.DB.prepare(`UPDATE privacy_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?`)
    .bind(Date.now(), jobId)
    .run();
  await recordAuditLogBestEffort(env, {
    org_id: auditOrgIdFor(accountId),
    actor_id: user.id,
    action: 'privacy_delete_cancelled',
    target_id: jobId,
    details: {},
  });
  return json({
    ok: true,
    status: 'cancelled',
    message: 'Deletion cancelled. Re-sign-in and re-sync workspace from a device backup if needed.',
  });
}

/** Cron helper: mark expired soft deletes as purged (financial rows intentionally retained). */
/**
 * Export files are kept only until their download link expires (EXPORT_TTL_MS). The KV copy expires on its
 * own TTL; the R2 copy has no lifecycle rule, so the daily privacy job deletes it here and marks the job purged.
 */
export async function purgeExpiredPrivacyExports(env: Env, now: number = Date.now()): Promise<number> {
  if (!env.DB) return 0;
  const rows = await env.DB.prepare(
    `SELECT id, r2_object_key FROM privacy_jobs
      WHERE kind = 'export' AND status = 'ready' AND expires_at IS NOT NULL AND expires_at < ?
      LIMIT 500`,
  )
    .bind(now)
    .all<{ id: string; r2_object_key: string | null }>();
  let n = 0;
  for (const row of rows.results ?? []) {
    if (row.r2_object_key && env.DESKTOP_RELEASES) {
      // A failed delete leaves the job ready, so the next run tries again.
      const gone = await env.DESKTOP_RELEASES.delete(row.r2_object_key).then(() => true, () => false);
      if (!gone) continue;
    }
    if (env.LUMINARA_KV) await env.LUMINARA_KV.delete(`privacy:export:${row.id}`).catch(() => undefined);
    await env.DB.prepare(`UPDATE privacy_jobs SET status = 'purged', r2_object_key = NULL, updated_at = ? WHERE id = ?`)
      .bind(now, row.id)
      .run();
    n += 1;
  }
  return n;
}

export async function purgeExpiredPrivacyDeletes(env: Env): Promise<number> {
  if (!env.DB) return 0;
  const now = Date.now();
  const rows = await env.DB.prepare(
    `SELECT id FROM privacy_jobs WHERE kind = 'delete' AND status = 'soft_deleted' AND cancel_until IS NOT NULL AND cancel_until < ?`,
  )
    .bind(now)
    .all<{ id: string }>();
  let n = 0;
  for (const row of rows.results ?? []) {
    await env.DB.prepare(`UPDATE privacy_jobs SET status = 'purged', updated_at = ? WHERE id = ?`)
      .bind(now, row.id)
      .run();
    n += 1;
  }
  return n;
}

export async function handlePrivacyRoute(
  request: Request,
  env: Env,
  user: HostedIdentity,
  path: string,
): Promise<Response | null> {
  if (path === '/privacy/export' && request.method === 'POST') {
    return createPrivacyJob(env, user, 'export');
  }
  if (path === '/privacy/delete' && request.method === 'POST') {
    return createPrivacyJob(env, user, 'delete');
  }
  if (path === '/privacy/account' && request.method === 'POST') {
    return deleteHostedAccount(request, env, user);
  }
  const jobMatch = path.match(/^\/privacy\/jobs\/([^/]+)$/);
  if (jobMatch && request.method === 'GET') {
    return getPrivacyJob(env, user, jobMatch[1]);
  }
  const dlMatch = path.match(/^\/privacy\/export\/([^/]+)\/download$/);
  if (dlMatch && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { downloadToken?: string };
    if (!body.downloadToken) return json({ ok: false, error: 'downloadToken required' }, 400);
    return downloadPrivacyExport(env, user, dlMatch[1], body.downloadToken);
  }
  const cancelMatch = path.match(/^\/privacy\/delete\/([^/]+)\/cancel$/);
  if (cancelMatch && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { confirmToken?: string };
    if (!body.confirmToken) return json({ ok: false, error: 'confirmToken required' }, 400);
    return cancelPrivacyDelete(env, user, cancelMatch[1], body.confirmToken);
  }
  return null;
}
