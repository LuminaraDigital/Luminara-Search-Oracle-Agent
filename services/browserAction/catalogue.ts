/**
 * MCP/Oracle catalogue meta for browse_* tools (Wave B2; wiring in B3).
 */
import type { ToolDefinitionMeta } from '../tools/types';

export const BROWSE_OBSERVE_TOOL: ToolDefinitionMeta = {
  name: 'browse_observe',
  description:
    'Open or reuse a crawler session and return an indexed DOM element table plus visible text. No mutation. Free for Growth+ MCP when crawler is configured; otherwise not_measured / BROWSER_UNAVAILABLE.',
  creditClass: 'free',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Start or navigate URL when opening a session.' },
      sessionId: { type: 'string', description: 'Reuse an existing session when set.' },
      projectId: { type: 'string' },
    },
    additionalProperties: false,
  },
};

export const BROWSE_ACT_TOOL: ToolDefinitionMeta = {
  name: 'browse_act',
  description:
    'Paid or Agency apiAccess / hosted crawler quota. Execute one indexed act with fingerprint check. Model supplies action id and optional text, never selectors.',
  creditClass: 'paid',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string' },
      fingerprint: { type: 'string' },
      actionId: { type: 'string' },
      text: { type: 'string', description: 'Required for fill/TYPE_TEXT actions.' },
      projectId: { type: 'string' },
    },
    required: ['sessionId', 'fingerprint', 'actionId'],
    additionalProperties: false,
  },
};

export const BROWSE_GOAL_TOOL: ToolDefinitionMeta = {
  name: 'browse_goal',
  description:
    'Paid (same gate as browse_act). Run a bounded indexed DOM loop for a natural-language goal. Requires independent verifier checks (urlIncludes / textIncludes / titleIncludes). Agent DONE is never proof.',
  creditClass: 'paid',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      goal: { type: 'string' },
      sessionId: { type: 'string' },
      projectId: { type: 'string' },
      maxSteps: { type: 'number' },
      checks: {
        type: 'object',
        description: 'Mandatory independent DONE checks. At least one include list required.',
        properties: {
          urlIncludes: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
          textIncludes: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
          titleIncludes: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
        },
        additionalProperties: false,
      },
    },
    required: ['goal', 'checks'],
    additionalProperties: false,
  },
};

export const BROWSE_CLOSE_TOOL: ToolDefinitionMeta = {
  name: 'browse_close',
  description: 'Close one crawler browse session by sessionId. Uses no credits. Does not delete the project or its reports.',
  creditClass: 'free',
  inputSchema: {
    type: 'object',
    properties: {
      sessionId: { type: 'string' },
    },
    required: ['sessionId'],
    additionalProperties: false,
  },
};

export const BROWSER_EXTRACT_RECIPE_TOOL: ToolDefinitionMeta = {
  name: 'browser_extract_recipe',
  description:
    'Extract schema-validated structured records from a shared Luminara Browser tab, replay saved column recipes, or request bounded Pi repair on drifted columns.',
  creditClass: 'free',
  inputSchema: {
    type: 'object',
    properties: {
      target_id: { type: 'string' },
      schema: { type: 'object' },
      recipe: { type: 'object' },
      save_recipe: { type: 'boolean' },
      repair: { type: 'boolean' },
      evidence: { type: 'array' },
      projectId: { type: 'string' },
    },
    additionalProperties: false,
  },
};

export const BROWSER_SITE_BATCH_TOOL: ToolDefinitionMeta = {
  name: 'browser_site_batch',
  description:
    'Run a bounded, origin-limited multi-page extraction batch across same-origin URLs using the paired Luminara Browser VM node.',
  creditClass: 'paid',
  inputSchema: {
    type: 'object',
    properties: {
      urls: { type: 'array', items: { type: 'string' } },
      schema: { type: 'object' },
      recipe: { type: 'object' },
      concurrency: { type: 'number' },
      projectId: { type: 'string' },
    },
    required: ['urls'],
    additionalProperties: false,
  },
};

export const BROWSER_ACTION_CATALOGUE: ToolDefinitionMeta[] = [
  BROWSE_OBSERVE_TOOL,
  BROWSE_ACT_TOOL,
  BROWSE_GOAL_TOOL,
  BROWSE_CLOSE_TOOL,
  BROWSER_EXTRACT_RECIPE_TOOL,
  BROWSER_SITE_BATCH_TOOL,
];
