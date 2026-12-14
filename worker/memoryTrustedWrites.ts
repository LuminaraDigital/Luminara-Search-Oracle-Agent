/**
 * The write rules shared by memory facts and memory edges (docs/plans/memory-trust-tiers.md,
 * section 2.3, T2 to T4). One code path serves both switch states: with MEMORY_TRUST_WRITES off,
 * every check allows and the SQL guard is empty, so retiring the switch means deleting
 * `UNGUARDED` and the `enforced` branch below.
 */
import type { Env } from './env';
import {
  mayOverwrite,
  tierListSql,
  toTrustTier,
  trustWritesEnabled,
  type TrustStamp,
  type TrustTier,
} from './memoryTrust';

/** Refusal sentence when a lower-trust writer targets a fact the owner saved. */
export const NEEDS_OWNER_MESSAGE = 'The owner saved this. Ask the owner to change it in Luminara.';

export interface WritePolicy {
  /** True with MEMORY_TRUST_WRITES on. */
  enforced: boolean;
  writer: TrustStamp;
  /** The writer may change or remove a row at this tier. */
  mayChange(tier: TrustTier): boolean;
  /** This write raises the row to the writer's tier: only the owner's own statement does. */
  raises(tier: TrustTier): boolean;
  /** ` AND trust_tier IN (...)` for the writer's tier and below, or '' with the switch off. */
  guardSql: string;
}

export function writePolicy(env: Pick<Env, 'MEMORY_TRUST_WRITES'>, writer: TrustStamp): WritePolicy {
  if (!trustWritesEnabled(env)) return { ...UNGUARDED, writer };
  return {
    enforced: true,
    writer,
    mayChange: (tier) => mayOverwrite(writer.tier, tier),
    raises: (tier) => writer.tier === 'owner_stated' && tier !== 'owner_stated',
    guardSql: ` AND trust_tier IN (${tierListSql(writer.tier)})`,
  };
}

const UNGUARDED: Omit<WritePolicy, 'writer'> = {
  enforced: false,
  mayChange: () => true,
  raises: () => false,
  guardSql: '',
};

export type ReplaceError = {
  ok: false;
  error: string;
  code: 'SUPERSEDE_NEEDS_OWNER' | 'SUPERSEDE_TARGET_NOT_ACTIVE' | 'SAVED_AT_SAME_MOMENT';
};

/**
 * Condition for a new fact's INSERT: no active fact in the account has the same content key. Binds:
 * account id, content key. Checking inside the INSERT makes check and save one step, so two saves of
 * the same text at the same moment leave one row (MT3b).
 */
export const NO_ACTIVE_FACT_TWIN = `NOT EXISTS (SELECT 1 FROM memory_facts
  WHERE account_id = ? AND content_sha256 = ? AND status = 'active')`;

/** Returned when a matching row was saved between the duplicate check and this INSERT. */
export const SAVED_AT_SAME_MOMENT: ReplaceError = {
  ok: false,
  error: 'A matching memory was saved at the same moment.',
  code: 'SAVED_AT_SAME_MOMENT',
};

type ReplaceTable = {
  table: 'memory_facts' | 'memory_edges';
  /** SET clause that retires the old row; its binds come first, `superseded_by = ?` last. */
  retireSet: string;
  /** Condition that the old row is still current. */
  stillCurrent: string;
  /** Reads a fetched row as current or not. */
  isCurrent(row: Record<string, unknown>): boolean;
  notActiveMessage: string;
};

export const FACT_TABLE: ReplaceTable = {
  table: 'memory_facts',
  retireSet: `status = 'superseded', updated_at = ?, superseded_by = ?`,
  stillCurrent: `status = 'active' AND superseded_by IS NULL`,
  isCurrent: (row) => row.status === 'active',
  notActiveMessage: 'The fact to replace was not found or is no longer active.',
};

export const EDGE_TABLE: ReplaceTable = {
  table: 'memory_edges',
  retireSet: `valid_to = ?, superseded_by = ?`,
  stillCurrent: `valid_to IS NULL`,
  isCurrent: (row) => row.valid_to === null || row.valid_to === undefined,
  notActiveMessage: 'The relationship to replace is no longer active.',
};

/**
 * Inserts a new row and, when `oldId` is given, retires the old one in the same batch. The tier
 * guard sits inside the UPDATE, and the INSERT runs only if that UPDATE retired the old row, so a
 * check and its write cannot be separated (T4). A new row with no `oldId` is inserted only if no
 * twin is current (MT3b). Returns null on success, otherwise why it failed.
 */
export async function insertReplacing(
  env: Env,
  spec: ReplaceTable,
  policy: WritePolicy,
  args: {
    accountId: string;
    newId: string;
    oldId: string | null;
    retireBinds: unknown[];
    columns: string;
    placeholders: string;
    values: unknown[];
    /** For a new row (no `oldId`): a NOT EXISTS condition and its binds; the row is skipped if a twin is there. */
    unlessExists: { sql: string; binds: unknown[] };
  },
): Promise<ReplaceError | null> {
  const db = env.DB!;
  const { accountId, newId, oldId } = args;
  if (!oldId) {
    const inserted = await db
      .prepare(`INSERT INTO ${spec.table} (${args.columns}) SELECT ${args.placeholders} WHERE ${args.unlessExists.sql}`)
      .bind(...args.values, ...args.unlessExists.binds)
      .run();
    return Number(inserted.meta?.changes ?? 0) > 0 ? null : SAVED_AT_SAME_MOMENT;
  }
  const results = await db.batch([
    db
      .prepare(
        `UPDATE ${spec.table} SET ${spec.retireSet}
         WHERE id = ? AND account_id = ? AND ${spec.stillCurrent}${policy.guardSql}`,
      )
      .bind(...args.retireBinds, newId, oldId, accountId),
    db
      .prepare(
        `INSERT INTO ${spec.table} (${args.columns})
         SELECT ${args.placeholders}
         WHERE EXISTS (SELECT 1 FROM ${spec.table} WHERE id = ? AND account_id = ? AND superseded_by = ?)`,
      )
      .bind(...args.values, oldId, accountId, newId),
  ]);
  if (Number(results[1]?.meta?.changes ?? 0) > 0) return null;

  // Nothing was written: say whether the row moved above the writer or stopped being current.
  const row = await db
    .prepare(`SELECT * FROM ${spec.table} WHERE id = ? AND account_id = ?`)
    .bind(oldId, accountId)
    .first<Record<string, unknown>>();
  return row && spec.isCurrent(row) && !policy.mayChange(toTrustTier(row.trust_tier))
    ? needsOwner()
    : { ok: false, error: spec.notActiveMessage, code: 'SUPERSEDE_TARGET_NOT_ACTIVE' };
}

export function needsOwner(): ReplaceError {
  return { ok: false, error: NEEDS_OWNER_MESSAGE, code: 'SUPERSEDE_NEEDS_OWNER' };
}
