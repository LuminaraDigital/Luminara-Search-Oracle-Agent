/**
 * Free MCP tools for a project's check schedule and the alerts that schedule raised.
 */
import type { McpToolDef, McpToolResult } from './mcpServer';
import { MCP_PROJECT_ID_RE, requireProjectId } from './mcpProjectArgs';
import { getProject } from './projectService';
import {
  ackProjectAlert,
  getProjectMonitor,
  listProjectAlerts,
  saveProjectMonitor,
} from './projectMonitor';

function textResult(text: string, structured?: Record<string, unknown>, isError = false): McpToolResult {
  return { text, structuredContent: structured, isError };
}

function requireProject(args: Record<string, unknown>, ctx: { credential: { projectId?: string | null } }): string | null {
  return requireProjectId(args, ctx);
}

export const PROJECT_MONITOR_MCP_TOOLS: McpToolDef[] = [
  {
    name: 'get_project_monitor',
    description:
      'Uses no credits. Returns the check schedule for one project: cadence, whether email is on, and the answer prompts built from the last page read. Prompts are not a measurement of AI answers.',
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
      const project = await getProject(ctx.env, ctx.accountId, projectId);
      if (!project) return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      const monitor = await getProjectMonitor(ctx.env, ctx.accountId, projectId);
      if (!monitor) return textResult('No check schedule yet.', { monitor: null });
      const prompts = monitor.prompts.length ? monitor.prompts.join('; ') : 'none built from the last page read';
      return textResult(
        `${monitor.enabled ? 'On' : 'Off'}, ${monitor.cadence}. Email ${monitor.emailOptIn ? 'on' : 'off'}. Prompts: ${prompts}.`,
        { monitor },
      );
    },
  },
  {
    name: 'set_project_monitor',
    description:
      'Uses no credits. Turns the project check schedule on or off. Cadence cannot be faster than the plan. emailOptIn must be true before any email is sent. Free and Starter stay on monthly.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        enabled: { type: 'boolean', description: 'True to turn scheduled checks on, false to turn them off.' },
        cadence: { type: 'string', enum: ['monthly', 'weekly', 'daily'], description: 'How often checks run. The plan can refuse a cadence that is too frequent.' },
        emailOptIn: { type: 'boolean', description: 'True to allow email digests. Email is sent only when this is true.' },
      },
      required: ['projectId', 'enabled', 'cadence', 'emailOptIn'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = requireProject(args, ctx);
      if (!projectId || typeof args.enabled !== 'boolean' || typeof args.emailOptIn !== 'boolean' || typeof args.cadence !== 'string') {
        return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      }
      const saved = await saveProjectMonitor(ctx.env, ctx.accountId, projectId, {
        enabled: args.enabled,
        cadence: args.cadence,
        emailOptIn: args.emailOptIn,
      });
      if (!saved.ok) return textResult(saved.error, undefined, true);
      return textResult(
        `${saved.monitor.enabled ? 'On' : 'Off'}, ${saved.monitor.cadence}. Email ${saved.monitor.emailOptIn ? 'on' : 'off'}.`,
        { monitor: saved.monitor },
      );
    },
  },
  {
    name: 'list_project_alerts',
    description:
      'Uses no credits. Lists check alerts for one project. A lift or a drop is included only when two stored snapshots share the same check series.',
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
      const alerts = await listProjectAlerts(ctx.env, ctx.accountId, projectId);
      if (!alerts) return textResult('Project not found', { code: 'NOT_FOUND' }, true);
      if (!alerts.length) return textResult('No check alerts yet.', { alerts });
      return textResult(alerts.map((alert) => `${alert.kind}: ${alert.summary}`).join('\n'), { alerts });
    },
  },
  {
    name: 'ack_project_alert',
    description: 'Uses no credits. Marks one project check alert as read.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        alertId: { type: 'string', description: 'Alert id from list_project_alerts.' },
      },
      required: ['projectId', 'alertId'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = requireProject(args, ctx);
      const alertId = typeof args.alertId === 'string' ? args.alertId.trim() : '';
      if (!projectId || !MCP_PROJECT_ID_RE.test(alertId)) return textResult('Alert not found', { code: 'NOT_FOUND' }, true);
      const alert = await ackProjectAlert(ctx.env, ctx.accountId, projectId, alertId);
      if (!alert) return textResult('Alert not found', { code: 'NOT_FOUND' }, true);
      return textResult(`Read. ${alert.summary}`, { alert });
    },
  },
];
