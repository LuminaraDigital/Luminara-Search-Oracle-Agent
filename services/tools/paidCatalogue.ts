/**
 * Paid tool catalogue metadata (isomorphic; no Worker imports).
 */
import type { ToolDefinitionMeta } from './types';

export const PAID_TOOL_CATALOGUE: ToolDefinitionMeta[] = [
  {
    name: 'research_keywords',
    description:
      'Uses paid DataForSEO credits unless BYOK. Discover keyword ideas from up to 5 seed topics. Returns at most 20 rows. This is a sample, not a full export.',
    creditClass: 'paid',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        seeds: { type: 'array', description: 'Up to 5 seed topics to expand into keyword ideas.', items: { type: 'string', description: 'One seed topic or keyword.' } },
      },
      required: ['projectId', 'seeds'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_domain_overview',
    description:
      'Uses paid DataForSEO credits unless BYOK. Returns a high-level rank overview for one domain.',
    creditClass: 'paid',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        domain: { type: 'string', description: 'Optional domain to look up. Omit to use the project domain.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_serp_results',
    description:
      'Uses paid DataForSEO credits unless BYOK. SERP snapshot for one query. Returns at most 10 rows. This is a sample, not a ranked export.',
    creditClass: 'paid',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        query: { type: 'string', description: 'Search query to snapshot.' },
      },
      required: ['projectId', 'query'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_backlinks_overview',
    description:
      'Uses paid DataForSEO credits unless BYOK. Returns a backlink profile overview for one domain.',
    creditClass: 'paid',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        domain: { type: 'string', description: 'Optional domain to look up. Omit to use the project domain.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_visibility_snapshot',
    description:
      'Uses paid credits when live. AI visibility snapshot (ChatGPT / AIO / Perplexity) with competitor missing-source discovery.',
    creditClass: 'paid',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects.' },
        domain: { type: 'string', description: 'Optional domain to check. Omit to use the project domain.' },
        brand: { type: 'string', description: 'Optional brand name to look for in AI answers.' },
        queries: { type: 'array', description: 'Optional questions to check in AI answers.', items: { type: 'string', description: 'One question or query.' } },
        competitors: { type: 'array', description: 'Optional competitor domains to compare.', items: { type: 'string', description: 'One competitor domain.' } },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_pagespeed_summary',
    description:
      'Uses paid credits. Returns Google PageSpeed Insights scores and Core Web Vitals (LCP, CLS, INP) for one URL, mobile by default. Says not_measured when PageSpeed returns no data.',
    creditClass: 'paid',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project id from list_projects.' },
        url: { type: 'string', description: 'Page URL to measure with PageSpeed Insights.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
];
