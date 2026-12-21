/**
 * MCP Tool Definitions for the 4-Module Conversion Spine & CMS Fixer MCP Relay (0042).
 * Extracted from `worker/mcpServer.ts` to keep `mcpServer.ts` well below the 1,000-line ceiling.
 */

import type { Env } from './env';
import type { McpToolDef, McpToolResult } from './mcpServer';
import { hashToolArgs } from './mcpGovernance';
import { MCP_PAGE_PROPERTIES, pageList } from './mcpToolMeta';
import {
  ingestInboundEnquiry,
  listProjectEnquiries,
} from './enquiryDeskService';
import {
  createBookingProposal,
  decideBookingAppointment,
  type ProposedBookingSlot,
} from './bookingApprovalService';
import { getProjectConversionFunnelSummary } from './outcomesLedgerService';
import {
  classifyRemediationTier,
  type RemediationFindingInput,
} from '../services/deployment/remediationTierRouter';
import {
  CMS_MCP_CONNECTOR_CATALOG,
  prepareCmsMcpRemediationCall,
  type CmsMcpConnectorId,
} from './cmsMcpRelay';
import type {
  EnquiryIntentType,
  EnquirySourceChannel,
} from '../services/enquiries/playbookQualificationService';

const VALID_FINDING_CATEGORIES = new Set<RemediationFindingInput['findingCategory']>([
  'schema_jsonld',
  'meta_tags',
  'llms_txt',
  'page_builder_layout',
  'cwv_performance',
  'ssr_hydration',
  'custom_crm_automation',
  'security_headers',
]);

function requireStr(args: Record<string, unknown>, key: string): string | null {
  const v = args[key];
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length ? trimmed : null;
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

/** Verifies server-side Sign-off Desk approval for this exact prepare_cms_mcp_call invocation. */
async function hasServerApprovedCmsCall(
  env: Env,
  accountId: string,
  projectId: string | null,
  args: Record<string, unknown>,
): Promise<boolean> {
  if (!env.DB) return false;
  const argsHash = await hashToolArgs(args);
  if (!argsHash) return false;
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT id FROM mcp_action_requests
     WHERE user_id = ? AND tool_name = 'prepare_cms_mcp_call' AND kind = 'tool'
       AND status IN ('approved', 'consumed') AND decided_by IS NOT NULL
       AND expires_at > ?
       AND (project_id IS ? OR project_id = ?)
       AND args_hash = ?
     ORDER BY decided_at DESC LIMIT 1`,
  )
    .bind(accountId, now, projectId, projectId, argsHash)
    .first<{ id: string }>();
  return Boolean(row?.id);
}

/** Verifies server-side before-image snapshot state in external_effects (never trusts client booleans). */
async function hasServerCmsSnapshot(
  env: Env,
  accountId: string,
  projectId: string,
  connectorId: CmsMcpConnectorId,
): Promise<boolean> {
  if (!env.DB) return false;
  const row = await env.DB.prepare(
    `SELECT effect_key FROM external_effects
     WHERE account_id = ? AND project_id = ? AND target_system = ?
       AND action_kind IN ('respira_create_snapshot', 'cms_before_snapshot')
       AND status = 'completed'
     ORDER BY updated_at DESC LIMIT 1`,
  )
    .bind(accountId, projectId, connectorId)
    .first<{ effect_key: string }>();
  return Boolean(row?.effect_key);
}

export const CONVERSION_SPINE_MCP_TOOLS: McpToolDef[] = [
  {
    name: 'list_enquiries',
    description:
      'Lists enquiries for one project, at most 50 per page, with SLA status and qualification briefs. Uses no credits. Pass cursor when nextCursor is set.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects. Omit to use the default project.' },
        ...MCP_PAGE_PROPERTIES,
      },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : 'default';
      const enquiries = await listProjectEnquiries(ctx.env, ctx.accountId, projectId);
      const page = pageList(enquiries, args);
      const lines = page.items.length
        ? page.items.map((e) => `- ${e.id}: ${e.contactName} [${e.intentType}] status=${e.status} paused=${Boolean(e.automationPaused)}`).join('\n')
        : 'No enquiries recorded yet.';
      return toTextResult(lines, {
        projectId,
        count: page.items.length,
        limit: page.limit,
        truncated: page.truncated,
        nextCursor: page.nextCursor,
        enquiries: page.items,
      });
    },
  },
  {
    name: 'ingest_enquiry',
    description: 'Uses no credits. Records an inbound real-estate or small-business enquiry for one project and returns a qualification brief. Requests for a price valuation or legal advice are marked for a licensed person to answer.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects. Omit to use the default project.' },
        fullName: { type: 'string', description: 'Name of the person who sent the enquiry.' },
        email: { type: 'string', description: 'Optional email address for the enquiry.' },
        phoneE164: { type: 'string', description: 'Optional phone number in E.164 form, such as +61400000000.' },
        propertyAddress: { type: 'string', description: 'Optional street address named in the enquiry.' },
        suburb: { type: 'string', description: 'Optional suburb or locality named in the enquiry.' },
        state: { type: 'string', description: 'Optional state or region named in the enquiry.' },
        intentType: { type: 'string', enum: ['seller_appraisal', 'buyer_enquiry', 'landlord_management', 'general_sme'], description: 'What the enquiry is asking for. Defaults to seller_appraisal.' },
        sourceChannel: { type: 'string', enum: ['web_widget', 'form_webhook', 'missed_call', 'meta_lead', 'portal_email', 'manual'], description: 'Where the enquiry came from. Defaults to web_widget.' },
        initialMessage: { type: 'string', description: 'The enquiry text as received.' },
      },
      required: ['fullName', 'initialMessage'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const fullName = requireStr(args, 'fullName');
      const initialMessage = requireStr(args, 'initialMessage');
      if (!fullName || !initialMessage) {
        return toTextResult('fullName and initialMessage are required', { code: 'BAD_INPUT' }, true);
      }
      const res = await ingestInboundEnquiry(ctx.env, {
        accountId: ctx.accountId,
        projectId: typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : 'default',
        fullName,
        email: typeof args.email === 'string' ? args.email : undefined,
        phoneE164: typeof args.phoneE164 === 'string' ? args.phoneE164 : undefined,
        propertyAddress: typeof args.propertyAddress === 'string' ? args.propertyAddress : undefined,
        suburb: typeof args.suburb === 'string' ? args.suburb : undefined,
        state: typeof args.state === 'string' ? args.state : undefined,
        intentType: typeof args.intentType === 'string' ? (args.intentType as EnquiryIntentType) : 'seller_appraisal',
        sourceChannel: typeof args.sourceChannel === 'string' ? (args.sourceChannel as EnquirySourceChannel) : 'web_widget',
        initialMessage,
      });
      if (!res.ok) return toTextResult(res.error, undefined, true);
      const replyLine =
        res.evaluation.action === 'continue_playbook'
          ? `Suggested reply: ${res.evaluation.suggestedReply}`
          : `Escalation: ${res.evaluation.reason} (${res.evaluation.suggestedReply})`;
      return toTextResult(
        [
          `Enquiry ${res.enquiry.id}: status=${res.enquiry.status} (automationPaused=${Boolean(res.enquiry.automationPaused)})`,
          replyLine,
        ].join('\n'),
        { ...res },
      );
    },
  },
  {
    name: 'propose_booking_slots',
    description: 'Uses no credits. Proposes candidate appraisal or consultation slots requiring human agent sign-off.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects. Omit to use the default project.' },
        enquiryId: { type: 'string', description: 'Enquiry id from list_enquiries or ingest_enquiry.' },
        contactId: { type: 'string', description: 'Contact id linked to the enquiry.' },
        assignedAgentId: { type: 'string', description: 'Optional staff id who should take the appointment. Defaults to agent_default.' },
        proposedSlots: { type: 'array', description: 'Candidate appointment times. Each item includes a slot id and start time.', items: { type: 'object' } },
      },
      required: ['enquiryId', 'contactId', 'proposedSlots'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const enquiryId = requireStr(args, 'enquiryId');
      const contactId = requireStr(args, 'contactId');
      const proposedSlots = Array.isArray(args.proposedSlots)
        ? (args.proposedSlots as ProposedBookingSlot[])
        : [];
      if (!enquiryId || !contactId || proposedSlots.length === 0) {
        return toTextResult('enquiryId, contactId, and non-empty proposedSlots are required', { code: 'BAD_INPUT' }, true);
      }
      const res = await createBookingProposal(ctx.env, {
        accountId: ctx.accountId,
        projectId: typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : 'default',
        enquiryId,
        contactId,
        assignedAgentId: typeof args.assignedAgentId === 'string' ? args.assignedAgentId : 'agent_default',
        proposedSlots,
      });
      if (!res.ok) return toTextResult(res.error, undefined, true);
      return toTextResult(
        `Created appointment proposal ${res.appointment.id} (status=${res.appointment.approvalStatus}). Requires human sign-off.`,
        { appointment: res.appointment },
      );
    },
  },
  {
    name: 'decide_booking_signoff',
    description: 'Uses no credits. Approves or declines a proposed appraisal appointment. The account owner must approve this action first.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects. Omit to use the default project.' },
        appointmentId: { type: 'string', description: 'Appointment proposal id from propose_booking_slots.' },
        decision: { type: 'string', enum: ['approve', 'decline'], description: 'approve to confirm the appointment, or decline to reject it.' },
        selectedSlotId: { type: 'string', description: 'Slot id to confirm when approving. Required if more than one slot was proposed.' },
        selectedSlotIso: { type: 'string', description: 'Optional ISO 8601 start time for the chosen slot.' },
      },
      required: ['appointmentId', 'decision'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const appointmentId = requireStr(args, 'appointmentId');
      const decision = requireStr(args, 'decision');
      if (!appointmentId || (decision !== 'approve' && decision !== 'decline')) {
        return toTextResult('appointmentId and decision ("approve" | "decline") required', { code: 'BAD_INPUT' }, true);
      }
      const res = await decideBookingAppointment(ctx.env, {
        accountId: ctx.accountId,
        appointmentId,
        decision,
        actorUserId: ctx.user.id || ctx.accountId,
        selectedSlotId: typeof args.selectedSlotId === 'string' ? args.selectedSlotId : undefined,
        selectedSlotIso: typeof args.selectedSlotIso === 'string' ? args.selectedSlotIso : undefined,
      });
      if (!res.ok) return toTextResult(res.error, undefined, true);
      return toTextResult(
        `Appointment ${appointmentId} ${res.appointment.approvalStatus} (receipt: ${res.signoffReceiptId || 'declined'}).`,
        { appointment: res.appointment, signoffReceiptId: res.signoffReceiptId },
      );
    },
  },
  {
    name: 'get_outcomes_funnel',
    description: 'Uses no credits. Returns the 6-stage evidence-bound conversion funnel summary (measurementStatus: measured, revenueAttributionStatus: not_measured).',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects. Omit to use the default project.' },
      },
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const projectId = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : 'default';
      const funnel = await getProjectConversionFunnelSummary(ctx.env, ctx.accountId, projectId);
      return toTextResult(
        `Conversion funnel for ${projectId}: enquiries=${funnel.countsByStage.enquiry_received}, qualified=${funnel.countsByStage.qualified_opportunity}, booked=${funnel.countsByStage.agent_approved_booking}, signed=${funnel.countsByStage.signed_listing} (revenueAttributionStatus=${funnel.revenueAttributionStatus})`,
        { funnel },
      );
    },
  },
  {
    name: 'classify_cms_remediation',
    description: 'Uses no credits. Sorts an audit finding by how it can be fixed: Tier 1, a change a CMS connector can make; Tier 2, a guided change in the site builder (for example Squarespace code injection); Tier 3, a written brief for a developer.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        domain: { type: 'string', description: 'Website domain the finding belongs to.' },
        pageUrl: { type: 'string', description: 'Optional page URL where the finding was seen.' },
        summary: { type: 'string', description: 'Optional short summary of the finding.' },
        findingTitle: { type: 'string', description: 'Optional finding title. Used when summary is omitted.' },
        findingCategory: {
          type: 'string',
          enum: [
            'schema_jsonld',
            'meta_tags',
            'llms_txt',
            'page_builder_layout',
            'cwv_performance',
            'ssr_hydration',
            'custom_crm_automation',
            'security_headers',
          ],
          description: 'Finding category used to choose the fix path.',
        },
        cmsPlatform: { type: 'string', description: 'Optional CMS name, such as wordpress or squarespace.' },
        pageBuilderDetected: { type: 'string', description: 'Optional page builder name if one was detected.' },
        previousDeployBlocked: { type: 'boolean', description: 'Set true if an earlier automated deploy was blocked.' },
      },
      required: ['domain', 'findingCategory'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const domain = requireStr(args, 'domain');
      const findingCategory = requireStr(args, 'findingCategory');
      if (!domain || !findingCategory) {
        return toTextResult('domain and findingCategory are required', { code: 'BAD_INPUT' }, true);
      }
      const summary =
        requireStr(args, 'summary') ||
        requireStr(args, 'findingTitle') ||
        `${findingCategory} remediation on ${domain}`;
      const typedCategory: RemediationFindingInput['findingCategory'] = VALID_FINDING_CATEGORIES.has(
        findingCategory as RemediationFindingInput['findingCategory'],
      )
        ? (findingCategory as RemediationFindingInput['findingCategory'])
        : 'schema_jsonld';
      const decision = classifyRemediationTier({
        domain,
        summary,
        findingCategory: typedCategory,
        cmsPlatform: typeof args.cmsPlatform === 'string' ? args.cmsPlatform : 'unknown',
        pageBuilderDetected: typeof args.pageBuilderDetected === 'string' ? args.pageBuilderDetected : null,
        previousDeployBlocked: Boolean(args.previousDeployBlocked),
      });
      return toTextResult(
        `Tier: ${decision.badgeLabel} (${decision.recommendedConnectors.join(', ') || 'Luminara Digital'}). ${decision.safetyRails.join(' ')}`,
        { decision },
      );
    },
  },
  {
    name: 'prepare_cms_mcp_call',
    description: 'Uses no credits. Validates and prepares a WordPress.com, GoBuildWP, Respira, InstaWP, Wix, or Squarespace site change. The account owner must approve this action first.',
    creditClass: 'free',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Project id from list_projects. Omit to use the default project.' },
        connectorId: { type: 'string', description: 'CMS connector id, such as wordpress_com, wix, or squarespace.' },
        toolName: { type: 'string', description: 'CMS tool to prepare. Defaults to update_seo_metadata.' },
        domain: { type: 'string', description: 'Website domain the change applies to.' },
        title: { type: 'string', description: 'Optional short title for the prepared change.' },
        snapshotCreated: { type: 'boolean', description: 'Set false to skip using a stored before-image snapshot.' },
        userConfirmed: { type: 'boolean', description: 'Set false to force the owner approval check to fail closed.' },
        pageMetaKeys: { type: 'array', description: 'Optional page metadata keys the change will update.', items: { type: 'string', description: 'One metadata key, such as title or description.' } },
        schemaJsonLd: { type: 'string', description: 'Optional JSON-LD markup to include in the prepared change.' },
        parameters: { type: 'object', description: 'Optional CMS tool arguments. Used when payload is omitted.' },
        payload: { type: 'object', description: 'Optional CMS tool arguments. Used when parameters is omitted.' },
      },
      required: ['connectorId', 'domain'],
      additionalProperties: false,
    },
    handler: async (args, ctx) => {
      const connectorId = requireStr(args, 'connectorId');
      const domain = requireStr(args, 'domain');
      if (!connectorId || !Object.hasOwn(CMS_MCP_CONNECTOR_CATALOG, connectorId) || !domain) {
        return toTextResult('Valid connectorId and domain are required', { code: 'BAD_INPUT' }, true);
      }
      const typedConnector = connectorId as CmsMcpConnectorId;
      const rawProjectId = typeof args.projectId === 'string' && args.projectId.trim() ? args.projectId.trim() : null;
      const projectId = rawProjectId || 'default';
      const rawParams =
        args.parameters && typeof args.parameters === 'object'
          ? (args.parameters as Record<string, unknown>)
          : args.payload && typeof args.payload === 'object'
            ? (args.payload as Record<string, unknown>)
            : {};
      const toolName = requireStr(args, 'toolName') || 'update_seo_metadata';
      const serverApproved =
        args.userConfirmed === false
          ? false
          : await hasServerApprovedCmsCall(ctx.env, ctx.accountId, rawProjectId, args);
      const serverSnapshot =
        args.snapshotCreated === false
          ? false
          : await hasServerCmsSnapshot(ctx.env, ctx.accountId, projectId, typedConnector);
      const res = await prepareCmsMcpRemediationCall(ctx.env, {
        accountId: ctx.accountId,
        projectId,
        connectorId: typedConnector,
        domain,
        title: requireStr(args, 'title') || undefined,
        toolName,
        userConfirmed: serverApproved,
        snapshotCreated: serverSnapshot,
        pageMetaKeys: Array.isArray(args.pageMetaKeys)
          ? args.pageMetaKeys.filter((k): k is string => typeof k === 'string')
          : undefined,
        schemaJsonLd: typeof args.schemaJsonLd === 'string' ? args.schemaJsonLd : undefined,
        parameters: rawParams,
      });
      if (!res.body.ok) {
        return toTextResult(String(res.body.error || 'CMS MCP validation failed'), res.body, true);
      }
      return toTextResult(`Prepared verified MCP envelope for ${typedConnector}:${toolName}`, res.body);
    },
  },
];
