/**
 * MCP Tool Definitions for Unified Agentic Memory (Mem0 + Letta), Bi-Temporal Knowledge Graph (Graphiti),
 * and Verifiable Encrypted Memory Vaults (Anamnesis + OriginTrail DKG).
 *
 * Extracted from `worker/mcpServer.ts` to keep `mcpServer.ts` below the 1,000-line ceiling.
 * No em dashes in copy.
 */
import type { McpToolContext, McpToolDef, McpToolResult } from './mcpServer';
import {
  forgetScopedFact,
  queryTemporalTimeline,
  recallUnifiedContext,
  rememberScopedFact,
  upsertTemporalEdge,
  type MemoryFactKind,
} from './unifiedMemoryRouter';
import {
  createMemoryVaultSnapshot,
  verifySnapshotLeaf,
} from './memoryVaultService';
import { normalizeMemoryDomain } from './scopedMemory';
import { stampForMcp, trustWritesEnabled } from './memoryTrust';

/**
 * Owner rules (constraint facts and never_bring_up edges) are saved by the owner in Luminara.
 * No MCP credential writes, replaces or deletes them, whatever its kind.
 */
const OWNER_RULE_REFUSAL = 'Owner rules are saved by the account owner in Luminara, not over MCP.';

function normalizePredicateKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

function resolveRememberScope(
  args: Record<string, unknown>,
  ctx: McpToolContext,
): { ok: true; projectId: string | null; domain: string | null } | { ok: false; error: McpToolResult } {
  const reqProjectId = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : null;
  const reqDomain = typeof args.domain === 'string' && args.domain.trim() ? args.domain.trim() : null;
  const isHabitat = ctx.credential?.kind === 'habitat' || Boolean(ctx.user?.id?.startsWith('hab:'));
  if (!isHabitat) {
    return { ok: true, projectId: reqProjectId, domain: reqDomain };
  }
  const boundProjectId =
    typeof ctx.credential?.projectId === 'string' && ctx.credential.projectId.trim()
      ? ctx.credential.projectId.trim()
      : null;
  const boundDomain = normalizeMemoryDomain(ctx.credential?.domain);
  if (!boundProjectId) {
    return {
      ok: false,
      error: toTextResult(
        'Habitat memory_remember writes require a project-bound Habitat token.',
        { code: 'HABITAT_PROJECT_SCOPE_VIOLATION' },
        true,
      ),
    };
  }
  if (reqProjectId && reqProjectId !== boundProjectId) {
    return {
      ok: false,
      error: toTextResult(
        `Habitat token is bound to project "${boundProjectId}" and cannot write to "${reqProjectId}".`,
        { code: 'HABITAT_PROJECT_SCOPE_VIOLATION', boundProjectId, requestedProjectId: reqProjectId },
        true,
      ),
    };
  }
  const normReqDomain = normalizeMemoryDomain(reqDomain);
  if (normReqDomain && (!boundDomain || normReqDomain !== boundDomain)) {
    return {
      ok: false,
      error: toTextResult(
        `Habitat token is bound to domain "${boundDomain || 'none'}" and cannot write to "${normReqDomain}".`,
        { code: 'HABITAT_PROJECT_SCOPE_VIOLATION', boundDomain, requestedDomain: normReqDomain },
        true,
      ),
    };
  }
  return { ok: true, projectId: boundProjectId, domain: boundDomain };
}

function toTextResult(
  text: string,
  structuredContent?: Record<string, unknown>,
  isError?: boolean,
): McpToolResult {
  const base: McpToolResult = { text };
  if (structuredContent !== undefined) base.structuredContent = structuredContent;
  if (isError) base.isError = true;
  return base;
}

export const AGENTIC_MEMORY_MCP_TOOLS: McpToolDef[] = [
  {
    name: 'memory_remember',
    description:
      'Uses no credits. Stores or replaces a project-scoped memory fact, or records a relationship between two named entities. Owner rules are not written here: the account owner saves them in Luminara.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Memory text to store. Required unless subjectEntity, predicate, and objectEntity are all set.' },
        projectId: { type: 'string', description: 'Optional project id from list_projects.' },
        domain: { type: 'string', description: 'Optional project domain.' },
        kind: {
          type: 'string',
          enum: ['preference', 'brand_fact', 'decision', 'finding_outcome', 'episode', 'fact'],
          description: 'Memory kind. Defaults to fact.',
        },
        importance: { type: 'number', description: 'Optional importance score used when recalling memories.' },
        confidence: { type: 'number', description: 'Optional confidence score for this memory.' },
        supersedesFactId: { type: 'string', description: 'Optional id of an earlier fact this memory replaces.' },
        subjectEntity: { type: 'string', description: 'Optional subject of a relationship, such as a brand or competitor name.' },
        predicate: { type: 'string', description: 'Optional relationship type, such as competes_with.' },
        objectEntity: { type: 'string', description: 'Optional object of a relationship.' },
        saidByOwner: {
          type: 'boolean',
          description: 'True when the account owner told you this. It is shown as not confirmed until the owner confirms it in Luminara.',
        },
      },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const scope = resolveRememberScope(args, ctx);
      if (!scope.ok) return scope.error;
      // The agent sets saidByOwner itself, so it changes only the label, never the tier.
      const trust = stampForMcp(ctx.credential?.kind, args.saidByOwner === true);

      const subjectEntity = typeof args.subjectEntity === 'string' ? args.subjectEntity.trim() : '';
      const predicate = typeof args.predicate === 'string' ? args.predicate.trim() : '';
      const objectEntity = typeof args.objectEntity === 'string' ? args.objectEntity.trim() : '';

      if (subjectEntity && predicate && objectEntity) {
        if (normalizePredicateKey(predicate) === 'never_bring_up') {
          return toTextResult(OWNER_RULE_REFUSAL, { code: 'OWNER_RULE_WRITE_FORBIDDEN' }, true);
        }
        const edgeRes = await upsertTemporalEdge(ctx.env, {
          accountId: ctx.accountId,
          projectId: scope.projectId,
          domain: scope.domain,
          subjectEntity,
          predicate,
          objectEntity,
          confidence: typeof args.confidence === 'number' ? args.confidence : 0.85,
          derivation: trustWritesEnabled(ctx.env) ? 'model' : 'user',
          sourceRef: 'mcp',
          trust,
        });
        if (!edgeRes.ok) return toTextResult(edgeRes.error, undefined, true);
        return toTextResult(
          `Recorded temporal edge ${edgeRes.edge.id}: ${subjectEntity} -> ${edgeRes.edge.predicate} -> ${objectEntity}${
            edgeRes.supersededEdgeId ? ` (superseded ${edgeRes.supersededEdgeId})` : ''
          }`,
          {
            edge: edgeRes.edge,
            deduplicated: edgeRes.deduplicated,
            supersededEdgeId: edgeRes.supersededEdgeId,
          },
        );
      }

      const text = typeof args.text === 'string' ? args.text.trim() : '';
      if (!text) {
        return toTextResult(
          'Provide either text for a memory fact or (subjectEntity, predicate, objectEntity) for a temporal edge.',
          undefined,
          true,
        );
      }
      const normalizedKind = typeof args.kind === 'string' ? args.kind.trim().toLowerCase() : 'fact';
      if (normalizedKind === 'constraint') {
        return toTextResult(OWNER_RULE_REFUSAL, { code: 'OWNER_RULE_WRITE_FORBIDDEN' }, true);
      }
      const isHabitat = ctx.credential?.kind === 'habitat' || Boolean(ctx.user?.id?.startsWith('hab:'));
      const res = await rememberScopedFact(ctx.env, {
        accountId: ctx.accountId,
        text,
        projectId: scope.projectId,
        domain: scope.domain,
        kind: normalizedKind as MemoryFactKind,
        importance: typeof args.importance === 'number' ? args.importance : undefined,
        confidence: typeof args.confidence === 'number' ? args.confidence : undefined,
        supersedesFactId: typeof args.supersedesFactId === 'string' ? args.supersedesFactId : null,
        source: 'mcp',
        trust,
        allowConstraintMutation: false,
        restrictSupersedeProjectId: isHabitat ? scope.projectId : undefined,
      });
      if (!res.ok) return toTextResult(res.error, { code: res.code }, true);
      return toTextResult(
        `Stored memory ${res.fact.id} [${res.fact.kind}]${res.deduplicated ? ' (deduplicated)' : ''}${
          res.supersededFactId ? ` (superseded ${res.supersededFactId})` : ''
        }`,
        {
          fact: res.fact,
          deduplicated: res.deduplicated,
          supersededFactId: res.supersededFactId,
        },
      );
    },
  },
  {
    name: 'memory_recall',
    description:
      'Uses no credits. Searches stored project context, findings, relationships, and memory facts for one query.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text to match against stored memory.' },
        projectId: { type: 'string', description: 'Optional project id from list_projects.' },
        domain: { type: 'string', description: 'Optional project domain.' },
        topK: { type: 'number', description: 'Maximum facts to return. Defaults to 8.' },
      },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const recalled = await recallUnifiedContext(ctx.env, {
        accountId: ctx.accountId,
        query: typeof args.query === 'string' ? args.query : '',
        projectId: typeof args.projectId === 'string' ? args.projectId : null,
        domain: typeof args.domain === 'string' ? args.domain : null,
        topK: typeof args.topK === 'number' ? args.topK : 8,
      });
      const summary =
        recalled.promptBlock ||
        'No matching project context, temporal edges, or memory facts found.';
      return toTextResult(summary, {
        projectId: recalled.projectId,
        domain: recalled.domain,
        weeklyDecision: recalled.weeklyDecision,
        openFindingsCount: recalled.openFindings.length,
        businessMemoriesCount: recalled.businessMemories.length,
        activeEdgesCount: recalled.activeEdges.length,
        factsCount: recalled.facts.length,
        facts: recalled.facts,
        activeEdges: recalled.activeEdges,
      });
    },
  },
  {
    name: 'memory_forget',
    description:
      'Uses no credits. Deletes one saved memory fact and records the deletion in memory history. The account owner must approve this action first.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        factId: { type: 'string', description: 'Memory fact id from memory_recall.' },
        reason: { type: 'string', description: 'Optional reason recorded with the deletion.' },
      },
      required: ['factId'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const factId = typeof args.factId === 'string' ? args.factId.trim() : '';
      if (!factId) return toTextResult('factId required', undefined, true);
      const isHabitat = ctx.credential?.kind === 'habitat' || Boolean(ctx.user?.id?.startsWith('hab:'));
      const boundProjectId =
        typeof ctx.credential?.projectId === 'string' && ctx.credential.projectId.trim()
          ? ctx.credential.projectId.trim()
          : null;
      if (isHabitat && !boundProjectId) {
        return toTextResult(
          'Habitat memory_forget requires a project-bound Habitat token.',
          { code: 'HABITAT_PROJECT_SCOPE_VIOLATION' },
          true,
        );
      }
      const reason = typeof args.reason === 'string' ? args.reason.trim() : 'mcp_forget';
      const res = await forgetScopedFact(
        ctx.env,
        ctx.accountId,
        factId,
        reason,
        false,
        isHabitat ? boundProjectId : undefined,
        stampForMcp(ctx.credential?.kind),
      );
      if (!res.ok) {
        return toTextResult(
          res.error || 'Memory fact not found',
          res.code ? { code: res.code } : undefined,
          true,
        );
      }
      return toTextResult(`Deleted memory fact ${factId}.`, { factId, deleted: true });
    },
  },
  {
    name: 'memory_timeline',
    description:
      'Uses no credits. Lists stored relationships for a project or domain, optionally filtered to those active at a given time.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project id from list_projects.' },
        domain: { type: 'string', description: 'Optional project domain.' },
        subjectEntity: { type: 'string', description: 'Optional subject name to filter relationships.' },
        predicate: { type: 'string', description: 'Optional relationship type to filter on.' },
        activeOnly: { type: 'boolean', description: 'Set true to return only relationships that are still active.' },
        asOfTimestamp: { type: 'number', description: 'Optional Unix timestamp in milliseconds. Returns relationships that were valid at that time.' },
        limit: { type: 'number', description: 'Maximum relationships to return. Defaults to 25.' },
      },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const edges = await queryTemporalTimeline(ctx.env, {
        accountId: ctx.accountId,
        projectId: typeof args.projectId === 'string' ? args.projectId : null,
        domain: typeof args.domain === 'string' ? args.domain : null,
        subjectEntity: typeof args.subjectEntity === 'string' ? args.subjectEntity : null,
        predicate: typeof args.predicate === 'string' ? args.predicate : null,
        activeOnly: Boolean(args.activeOnly),
        asOfTimestamp: typeof args.asOfTimestamp === 'number' ? args.asOfTimestamp : null,
        limit: typeof args.limit === 'number' ? args.limit : 25,
      });
      const lines = edges.length
        ? edges
            .map(
              (e) =>
                `- [${e.id}] ${e.subjectEntity} -> ${e.predicate} -> ${e.objectEntity} (valid ${new Date(
                  e.validFrom,
                )
                  .toISOString()
                  .slice(0, 10)} .. ${
                  e.validTo ? new Date(e.validTo).toISOString().slice(0, 10) : 'present'
                })`,
            )
            .join('\n')
        : 'No temporal edges matched.';
      return toTextResult(lines, { count: edges.length, edges });
    },
  },
  {
    name: 'memory_vault_snapshot',
    description:
      'Uses no credits. Builds a hashed memory snapshot for one project or domain. Pass a passphrase to encrypt the snapshot.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project id from list_projects.' },
        domain: { type: 'string', description: 'Optional project domain.' },
        passphrase: { type: 'string', description: 'Optional passphrase used to encrypt the snapshot.' },
      },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const res = await createMemoryVaultSnapshot(ctx.env, {
        accountId: ctx.accountId,
        projectId: typeof args.projectId === 'string' ? args.projectId : null,
        domain: typeof args.domain === 'string' ? args.domain : null,
        passphrase: typeof args.passphrase === 'string' ? args.passphrase : null,
      });
      if (!res.ok) return toTextResult(res.error, undefined, true);
      return toTextResult(
        [
          `Created Memory Vault Snapshot ${res.snapshotId}`,
          `- Merkle Root: ${res.merkleRoot}`,
          `- Content CID: ${res.cid}`,
          `- Leaves: ${res.leafCount} (Encrypted: ${res.encrypted ? 'yes' : 'no'})`,
          `- TON Memo Draft: ${res.tonAnchorDraft.memo}`,
          `- On-Chain Status: unanchored_draft (submit txHash to /api/memory/vault/anchor-tx to verify on-chain)`,
        ].join('\n'),
        { ...(res as unknown as Record<string, unknown>), onChainStatus: 'unanchored_draft' },
      );
    },
  },
  {
    name: 'memory_vault_verify_leaf',
    description:
      'Uses no credits. Checks whether one memory record hash is included in a saved snapshot.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        snapshotId: { type: 'string', description: 'Snapshot id from memory_vault_snapshot.' },
        leafHash: { type: 'string', description: 'Hash of the memory record to check.' },
      },
      required: ['snapshotId', 'leafHash'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const snapshotId = typeof args.snapshotId === 'string' ? args.snapshotId.trim() : '';
      const leafHash = typeof args.leafHash === 'string' ? args.leafHash.trim() : '';
      if (!snapshotId || !leafHash) {
        return toTextResult('snapshotId and leafHash are required', undefined, true);
      }
      const check = await verifySnapshotLeaf(ctx.env, ctx.accountId, snapshotId, leafHash);
      if (!check.ok) return toTextResult(check.error, undefined, true);
      return toTextResult(
        check.verified
          ? `Verified leaf ${leafHash.slice(0, 16)}... in Merkle root ${check.merkleRoot.slice(0, 16)}... (index ${check.index})`
          : `Leaf ${leafHash} is NOT present in snapshot ${snapshotId}`,
        {
          verified: check.verified,
          merkleRoot: check.merkleRoot,
          index: check.index,
          proof: check.proof,
        },
        !check.verified,
      );
    },
  },
];
