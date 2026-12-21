/**
 * Free MCP reads for per-project history and measured recommendation outcomes.
 */
import type { McpToolDef, McpToolResult } from './mcpServer';
import { MCP_PROJECT_ID_RE, requireProjectId } from './mcpProjectArgs';
import { followUpSentence, type OutcomeFollowUpView } from '../services/history/outcomeFollowUp';
import {
  compareProjectSnapshots,
  getProjectHistory,
  listProjectOutcomes,
  markActionDone,
  type ProjectOutcome,
} from './projectHistoryService';
import { attachOutcomeFollowUps } from './outcomeFollowups';

function textResult(text: string, structured?: Record<string, unknown>, isError = false): McpToolResult {
  return { text, structuredContent: structured, isError };
}

function requireProject(args: Record<string, unknown>, ctx: { credential: { projectId?: string | null } }): string | null {
  return requireProjectId(args, ctx);
}

function formatLift(outcome: ProjectOutcome): string {
  if (outcome.dataLabel !== 'measured' || outcome.lift === null) {
    return `${outcome.title}: ${outcome.status}. Too little data to measure lift.`;
  }
  const rounded = Math.round(outcome.lift * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  const signed = rounded > 0 ? `+${text}` : text;
  return `${outcome.title}: ${outcome.status}. Measured lift ${signed} on ${outcome.kind} ${outcome.metric} (${outcome.beforeValue} to ${outcome.afterValue}).`;
}

function formatOutcomeBlock(outcome: ProjectOutcome & { followUps?: OutcomeFollowUpView[] }): string {
  const lines = [formatLift(outcome)];
  for (const row of outcome.followUps ?? []) lines.push(followUpSentence(row));
  return lines.join('\n');
}

export const PROJECT_HISTORY_MCP_TOOLS: McpToolDef[] = [
  {
    name: 'get_project_history',
    description:
      'Uses no credits. Returns timestamped audit, keyword, AI visibility, and Instant Audit snapshots for one project, plus the delta versus the previous check of the same kind.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        limit: { type: 'number', description: 'Maximum snapshots to return. Defaults to 50.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = requireProject(args, ctx);
      if (!projectId) return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      const limit = typeof args.limit === 'number' ? args.limit : 50;
      const history = await getProjectHistory(ctx.env, ctx.accountId, projectId, limit);
      if (!history) return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      if (!history.snapshots.length) {
        return textResult('No measurements yet.', { history });
      }
      const lines = history.trends.map((trend) => {
        const name = [trend.kind, trend.metric !== 'none' ? trend.metric : '', trend.subject].filter(Boolean).join(' ');
        const scoreText = trend.latestScore === null ? 'not measured' : String(trend.latestScore);
        const delta = trend.latestDelta;
        if (!delta || delta.label !== 'measured' || delta.scoreDelta === null) {
          return `${name}: ${scoreText}. Too little data to measure lift.`;
        }
        const rounded = Math.round(delta.scoreDelta * 10) / 10;
        const signed = rounded > 0 ? `+${rounded}` : String(rounded);
        const dropped = delta.droppedEngines.length
          ? ` Dropped out of AI answers: ${delta.droppedEngines.join(', ')}.`
          : '';
        return `${name}: ${scoreText} (${signed} vs previous).${dropped}`;
      });
      return textResult(lines.join('\n'), { history });
    },
  },
  {
    name: 'compare_snapshots',
    description:
      'Uses no credits. Compares two snapshots from the same project. Lift is omitted when either check has no measured score.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        earlierId: { type: 'string', description: 'Snapshot id of the earlier check, from get_project_history.' },
        laterId: { type: 'string', description: 'Snapshot id of the later check, from get_project_history.' },
      },
      required: ['projectId', 'earlierId', 'laterId'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = requireProject(args, ctx);
      const earlierId = typeof args.earlierId === 'string' ? args.earlierId.trim() : '';
      const laterId = typeof args.laterId === 'string' ? args.laterId.trim() : '';
      if (!projectId || !MCP_PROJECT_ID_RE.test(earlierId) || !MCP_PROJECT_ID_RE.test(laterId)) {
        return textResult('Snapshot not found', { code: 'NOT_FOUND' }, true);
      }
      const delta = await compareProjectSnapshots(ctx.env, ctx.accountId, projectId, earlierId, laterId);
      if (!delta) return textResult('Snapshot not found', { code: 'NOT_FOUND' }, true);
      const line =
        delta.label === 'measured' && delta.scoreDelta !== null
          ? `Score change ${delta.scoreDelta}.`
          : 'Too little data to measure lift.';
      const dropped = delta.droppedEngines.length
        ? ` Dropped out of AI answers: ${delta.droppedEngines.join(', ')}.`
        : '';
      return textResult(`${line}${dropped}`, { delta });
    },
  },
  {
    name: 'get_project_outcomes',
    description:
      'Uses no credits. Lists recommended actions for one project. Measured lift is included only when a before and after score both come from stored snapshots.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: 'Project id from list_projects.' } },
      required: ['projectId'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = requireProject(args, ctx);
      if (!projectId) return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      const outcomes = await listProjectOutcomes(ctx.env, ctx.accountId, projectId);
      if (!outcomes) return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      const withFollowUps = await attachOutcomeFollowUps(ctx.env, ctx.accountId, projectId, outcomes);
      if (!withFollowUps.length) return textResult('No recommended actions yet.', { outcomes: withFollowUps });
      return textResult(withFollowUps.map(formatOutcomeBlock).join('\n'), { outcomes: withFollowUps });
    },
  },
  {
    name: 'get_outcome_report',
    description:
      'Uses no credits. Reports each recorded action with its 30, 60 and 90 day follow-ups. A change is included only when both scores were measured. Otherwise the row says Not measured.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: { projectId: { type: 'string', description: 'Project id from list_projects.' } },
      required: ['projectId'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = requireProject(args, ctx);
      if (!projectId) return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      const outcomes = await listProjectOutcomes(ctx.env, ctx.accountId, projectId);
      if (!outcomes) return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      const withFollowUps = await attachOutcomeFollowUps(ctx.env, ctx.accountId, projectId, outcomes);
      const report = { projectId, outcomes: withFollowUps };
      if (!withFollowUps.length) return textResult('No recommended actions yet.', { report });
      return textResult(withFollowUps.map(formatOutcomeBlock).join('\n'), { report });
    },
  },
  {
    name: 'mark_project_action_done',
    description:
      'Uses no credits. Marks a recommended action done and records before/after from stored snapshots. Lift stays empty when a later measured score is missing.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        actionId: { type: 'string', description: 'Recommended action id from get_project_outcomes.' },
      },
      required: ['projectId', 'actionId'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = requireProject(args, ctx);
      const actionId = typeof args.actionId === 'string' ? args.actionId.trim() : '';
      if (!projectId || !MCP_PROJECT_ID_RE.test(actionId)) return textResult('Action not found', { code: 'NOT_FOUND' }, true);
      const outcome = await markActionDone(ctx.env, ctx.accountId, projectId, actionId);
      if (!outcome) return textResult('Action not found', { code: 'NOT_FOUND' }, true);
      const [withFollowUps] = await attachOutcomeFollowUps(ctx.env, ctx.accountId, projectId, [outcome]);
      const saved = withFollowUps ?? outcome;
      return textResult(formatOutcomeBlock(saved), { outcome: saved });
    },
  },
];
