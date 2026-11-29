/**
 * Crew Orchestrator: Autonomous Multi-Agent Search Crew
 * 
 * Synthesizes:
 * - CrewAI: Specialized roles and autonomous task delegation
 * - AutoGen: Adversarial critic reflection loops
 * - LangGraph: Cyclic StateGraph edge execution
 * - Mem0: 4-tier memory and delta updates
 * - Audit digest: self-reported SHA-256 summary digest (no chain write)
 */

import { StateGraph, END_NODE } from './stateGraph';
import {
  AuditStateGraphContext,
  AgentActivityEvent,
  AgentRole,
  AgentProfile,
} from './types';
import { scoutAgent } from './agents/scoutAgent';
import { serpRadarAgent } from './agents/serpRadarAgent';
import { playbookAuditorAgent } from './agents/playbookAuditorAgent';
import { competitorStrategistAgent } from './agents/competitorStrategistAgent';
import { remediationArchitectAgent } from './agents/remediationArchitectAgent';
import { executiveTranslatorAgent } from './agents/executiveTranslatorAgent';
import { criticReflectionEngine } from './criticReflectionEngine';
import { mem0MemoryEngine } from './mem0MemoryEngine';
import { tonAttestationService } from './tonAttestationService';
import { postAuditReflectionService } from '../audit/postAuditReflectionService';
import { brandMemoryVaultService } from '../memory/brandMemoryVaultService';
import { ReportFocus, BusinessDNA } from '../../types';
import { unevaluatedLlmCrawlerReport } from '../audit/llmCrawlerReadiness';
import { probeLlmCrawlerReadiness } from '../audit/llmCrawlerProbe';
import { hostedAuthBlocked, resetHostedAuthCircuit } from '../resilience/hostedAuthCircuit';
import {
  ensureHostedProviderReady,
  formatInstantAuditProviderSummary,
  PROVIDER_DECISIONS_RECORD_PREFIX,
  providerDecisionsErrorRecord,
} from '../apiClient';
import { healthChecklist, liveSearchRows, pageSupportsHealthScore, siteChecksRan } from './auditEvidenceGate';
import { gateFixSnippet, reviewFindingsWithJev } from '../audit/jevVerifier';
import { brandFromEvidence } from '../audit/brandName';
import { countPhrase } from '../audit/reportSentence';

const MEMORY_SYNC_SKIPPED = 'Memory sync skipped: no evidence-backed facts to store. Brand memory was not measured.';

export function memorySyncPlan(input: {
  deltaCount: number | null;
  measurementStatus: 'measured' | 'not_measured';
  hasEvidence: boolean;
  authBlocked: boolean;
}): { skipExtract: boolean; claimSync: boolean; message: string } {
  const measured = input.measurementStatus === 'measured';
  const degraded = input.authBlocked || (!measured && !input.hasEvidence);
  if (degraded) {
    return { skipExtract: true, claimSync: false, message: MEMORY_SYNC_SKIPPED };
  }
  if (input.deltaCount == null) {
    return { skipExtract: false, claimSync: false, message: MEMORY_SYNC_SKIPPED };
  }
  if (input.deltaCount > 0 && (measured || input.hasEvidence)) {
    return {
      skipExtract: false,
      claimSync: true,
      message: `Saved ${countPhrase(input.deltaCount, 'note')} about your brand.`,
    };
  }
  return { skipExtract: false, claimSync: false, message: MEMORY_SYNC_SKIPPED };
}

export async function applyMemorySync(
  ctx: AuditStateGraphContext,
  emit: (event: AgentActivityEvent) => void,
): Promise<void> {
  const hasEvidence = contextHasLiveEvidence(ctx);
  const authBlocked = hostedAuthBlocked();
  const gate = memorySyncPlan({
    deltaCount: null,
    measurementStatus: ctx.measurementStatus,
    hasEvidence,
    authBlocked,
  });
  if (gate.skipExtract) {
    emit({
      id: `mem0-skip-${Date.now()}`,
      timestamp: Date.now(),
      agentRole: 'executive_translator',
      agentName: 'Brand Memory Vault',
      phase: 'memory_skipped',
      message: gate.message,
      status: 'completed',
    });
    return;
  }

  const deltas = mem0MemoryEngine.extractAndSyncAuditContext(ctx);
  const decided = memorySyncPlan({
    deltaCount: deltas.length,
    measurementStatus: ctx.measurementStatus,
    hasEvidence,
    authBlocked,
  });
  if (decided.claimSync) {
    const cleanDomain = ctx.targetUrl.replace(/^https?:\/\//i, '').split('/')[0];
    try {
      const experience = postAuditReflectionService.reflectOnAudit({
        domain: cleanDomain,
        focus: String(ctx.focus),
        auditId: `crew-audit-${Date.now()}`,
        healthScore: ctx.healthScore,
        scrapedEvidence: {
          scrapedUrl: ctx.scrapedPages[0]?.url || ctx.targetUrl,
          hasContent: ctx.scrapedPages.length > 0,
          schemasFound: ctx.scrapedPages[0]?.schemasFound.map((s) => s.type) || [],
          title: ctx.scrapedPages[0]?.title || cleanDomain,
          wordCount: ctx.scrapedPages[0]?.wordCount || 0,
          rawTextSnippet: ctx.scrapedPages[0]?.rawTextSnippet || '',
        },
        findings: ctx.findings.map((f) => ({
          title: f.title,
          category: f.category,
          severity: f.severity,
          description: f.description,
        })),
        citationRatePercent: ctx.citationRatePercent,
        topCompetitor: ctx.topCompetitors[0] || null,
        dna: ctx.dna,
      });
      brandMemoryVaultService.ingestAuditExperience(experience);
    } catch (err) {
      console.warn('[Crew Orchestrator] Reflection sync error', err);
    }
  }

  emit({
    id: `mem0-sync-${Date.now()}`,
    timestamp: Date.now(),
    agentRole: 'executive_translator',
    agentName: 'Brand Memory Vault',
    phase: decided.claimSync ? 'memory_synced' : 'memory_skipped',
    message: decided.message,
    status: 'completed',
  });
}

export function deriveAuditMeasurement(metrics: {
  citationRatePercent: number | null;
  shareOfVoiceScore: number | null;
  healthScore: number | null;
}): { measurementStatus: 'measured' | 'not_measured'; measurementReason?: string } {
  const missing: string[] = [];
  if (typeof metrics.citationRatePercent !== 'number') missing.push('citation rate');
  if (typeof metrics.shareOfVoiceScore !== 'number') missing.push('share of voice');
  if (typeof metrics.healthScore !== 'number') missing.push('health score');
  if (missing.length === 0) return { measurementStatus: 'measured' };
  return {
    measurementStatus: 'not_measured',
    measurementReason: `${missing.join(', ')} not measured`,
  };
}

export function criticStartMessage(hasLiveEvidence: boolean): string {
  if (!hasLiveEvidence) {
    return 'No page or search evidence to verify. Findings were not measured against live data.';
  }
  return 'Cross-examining candidate findings against pages read and search results…';
}

export function criticCheckedMessage(count: number): string {
  return `Checked ${countPhrase(count, 'finding')} against pages read and search results.`;
}

function contextHasLiveEvidence(ctx: AuditStateGraphContext): boolean {
  const pageEvidence = ctx.scrapedPages.some(pageSupportsHealthScore);
  return pageEvidence || liveSearchRows(ctx.serpEvidence).length > 0;
}

export function createInitialAuditContext(
  targetUrl: string,
  focus: ReportFocus = 'AEO',
  dna?: BusinessDNA | null,
): AuditStateGraphContext {
  const formattedUrl = targetUrl.includes('://') ? targetUrl : `https://${targetUrl}`;
  return {
    targetUrl: formattedUrl,
    focus,
    dna,
    scrapedPages: [],
    serpEvidence: [],
    citationRatePercent: null,
    shareOfVoiceScore: null,
    healthScore: null,
    measurementStatus: 'not_measured',
    measurementReason: 'Audit has not measured search or page evidence yet.',
    llmCrawlerReadiness: unevaluatedLlmCrawlerReport(),
    findings: [],
    topCompetitors: [],
    competitorGaps: [],
    patches: [],
    plainEnglishBrief: '',
    criticRejections: 0,
    criticPass: false,
    errors: [],
  };
}

export const CREW_PROFILES: Record<AgentRole, AgentProfile> = {
  scout: {
    role: 'scout',
    name: 'Scout Agent',
    avatar: '🔍',
    tagline: 'Reads your pages',
    goal: 'Scrape and extract raw HTML, headings, and schema entities.',
    backstory: 'Expert web crawler trained to extract structured data and assess DOM hygiene.',
    preferredModelRole: 'efficient',
  },
  serp_radar: {
    role: 'serp_radar',
    name: 'Search results',
    avatar: '📡',
    tagline: 'Live web search',
    goal: 'Probe search engines and measure empirical citation rates.',
    backstory: 'Runs web searches through Tavily or the local search sidecar and counts the results that mention the brand.',
    preferredModelRole: 'efficient',
  },
  playbook_auditor: {
    role: 'playbook_auditor',
    name: 'Playbook Auditor',
    avatar: '⚖️',
    tagline: 'Checks your pages against the rules',
    goal: 'Audit against claude-seo playbooks and calculate health scores.',
    backstory: 'Strict compliance auditor verifying Schema.org rules and E-E-A-T signals.',
    preferredModelRole: 'capable',
  },
  competitor_strategist: {
    role: 'competitor_strategist',
    name: 'Competitor Strategist',
    avatar: '🎯',
    tagline: 'Compares other sites in your market',
    goal: 'Detect competitors and uncover high-converting search intent gaps.',
    backstory: 'Market analyst mapping search landscape share-of-voice.',
    preferredModelRole: 'capable',
  },
  adversarial_critic: {
    role: 'adversarial_critic',
    name: 'Adversarial Critic',
    avatar: '🛡️',
    tagline: 'Checks claims against the evidence',
    goal: 'Cross-examine findings against raw evidence and eliminate false claims.',
    backstory: 'Impartial verifier ensuring zero false claims reach the non-developer.',
    preferredModelRole: 'advisor',
  },
  remediation_architect: {
    role: 'remediation_architect',
    name: 'Remediation Architect',
    avatar: '🛠️',
    tagline: 'Writes the fix you can paste',
    goal: 'Formulate valid Schema.org patches and CMS deployment diffs.',
    backstory: 'Full-stack engineer crafting copy-paste ready code remediations.',
    preferredModelRole: 'capable',
  },
  executive_translator: {
    role: 'executive_translator',
    name: 'Executive Translator',
    avatar: '✍️',
    tagline: 'Turns findings into a plain next step',
    goal: 'Translate technical findings into an 8th-grade executive summary.',
    backstory: 'Business communicator translating engineering jargon into clear business value.',
    preferredModelRole: 'efficient',
  },
};

export class CrewOrchestrator {
  /**
   * Builds the StateGraph pipeline with cyclic critic reflection
   */
  private buildGraph(): StateGraph<AuditStateGraphContext> {
    const graph = new StateGraph<AuditStateGraphContext>({ maxIterations: 12, name: 'LuminaraAuditCrew' });

    // Node 1: Scout Crawl
    graph.addNode('scout_node', 'Scout Site Crawl', async (ctx, emit) => {
      emit({
        id: `provider-decisions-${Date.now()}`,
        timestamp: Date.now(),
        agentRole: 'scout',
        agentName: CREW_PROFILES.scout.name,
        phase: 'provider_decisions',
        message: formatInstantAuditProviderSummary(),
        status: 'running',
      });
      const scrapedPages = await scoutAgent.execute(ctx.targetUrl, emit);
      const record = providerDecisionsErrorRecord();
      const errors = ctx.errors.some((err) => err.startsWith(PROVIDER_DECISIONS_RECORD_PREFIX))
        ? ctx.errors
        : [...ctx.errors, record];
      return { scrapedPages, errors };
    });

    // Node 2: SERP Radar Probe
    graph.addNode('serp_node', 'SERP Radar Search', async (ctx, emit) => {
      const cleanDomain = ctx.targetUrl.replace(/^https?:\/\//i, '').split('/')[0];
      const page = ctx.scrapedPages[0];
      const legalName = ctx.dna?.name || brandFromEvidence({
        siteName: page?.siteName,
        organizationName: page?.organizationName,
        title: page?.title,
      });
      const { serpEvidence, citationRatePercent, shareOfVoiceScore } = await serpRadarAgent.execute(
        cleanDomain,
        ctx.dna,
        emit,
        legalName,
      );
      const errors = hostedAuthBlocked()
        ? [...ctx.errors, 'provider_auth_failed']
        : ctx.errors;
      return {
        serpEvidence,
        citationRatePercent,
        shareOfVoiceScore,
        errors,
        ...deriveAuditMeasurement({
          citationRatePercent,
          shareOfVoiceScore,
          healthScore: ctx.healthScore,
        }),
      };
    });

    // Node 3: Playbook Compliance Audit
    graph.addNode('auditor_node', 'Playbook Auditor', async (ctx, emit) => {
      const llmCrawlerReadiness = await probeLlmCrawlerReadiness(ctx.targetUrl);
      const { findings, healthScore } = await playbookAuditorAgent.execute(
        ctx.focus,
        ctx.scrapedPages,
        ctx.serpEvidence,
        ctx.dna,
        emit,
        llmCrawlerReadiness,
      );
      return {
        findings,
        healthScore,
        llmCrawlerReadiness,
        ...deriveAuditMeasurement({
          citationRatePercent: ctx.citationRatePercent,
          shareOfVoiceScore: ctx.shareOfVoiceScore,
          healthScore,
        }),
      };
    });

    // Node 4: Competitor Intelligence
    graph.addNode('competitor_node', 'Competitor Strategist', async (ctx, emit) => {
      const { topCompetitors, competitorGaps } = await competitorStrategistAgent.execute(
        ctx.targetUrl,
        ctx.dna,
        ctx.serpEvidence,
        emit
      );
      return { topCompetitors, competitorGaps };
    });

    // Node 5: Adversarial Critic Verification Gate (AutoGen reflection)
    graph.addNode('critic_gate_node', 'Adversarial Critic Gate', async (ctx, emit) => {
      const liveEvidence = contextHasLiveEvidence(ctx);
      emit({
        id: `critic-start-${Date.now()}`,
        timestamp: Date.now(),
        agentRole: 'adversarial_critic',
        agentName: 'Adversarial Critic',
        phase: 'adversarial_verification',
        message: criticStartMessage(liveEvidence),
        status: 'reflecting',
      });

      const { verifiedFindings, rejectedCount, criticConfidence } =
        criticReflectionEngine.verify(ctx.findings, ctx.patches, ctx.scrapedPages, ctx.serpEvidence);

      emit({
        id: `critic-done-${Date.now()}`,
        timestamp: Date.now(),
        agentRole: 'adversarial_critic',
        agentName: 'Adversarial Critic',
        phase: 'verification_complete',
        message: !liveEvidence
          ? criticStartMessage(false)
          : rejectedCount > 0
            ? `Checked the findings: corrected ${countPhrase(rejectedCount, 'false claim')}. ${countPhrase(verifiedFindings.length, 'finding')} still ${verifiedFindings.length === 1 ? 'stands' : 'stand'}.`
            : criticCheckedMessage(verifiedFindings.length),
        status: 'completed',
        confidenceScore: liveEvidence ? criticConfidence : undefined,
      });

      const reviewed = await reviewFindingsWithJev({
        pages: ctx.scrapedPages,
        checks: ctx.llmCrawlerReadiness?.checks,
        findings: verifiedFindings,
        healthScore: ctx.healthScore,
        searchTitles: ctx.serpEvidence.map((row) => row.title),
      });

      return {
        findings: reviewed.findings,
        healthScore: reviewed.healthScore,
        siteType: reviewed.siteType,
        brandSupported: reviewed.brandSupported,
        displayName: reviewed.displayName,
        criticRejections: (ctx.criticRejections || 0) + rejectedCount,
        criticPass: liveEvidence,
      };
    });

    // Node 6: Code Remediation Generation
    graph.addNode('remediation_node', 'Remediation Architect', async (ctx, emit) => {
      const degraded = hostedAuthBlocked() || ctx.measurementStatus !== 'measured' || !contextHasLiveEvidence(ctx);
      if (degraded) {
        emit({
          id: `coder-skip-${Date.now()}`,
          timestamp: Date.now(),
          agentRole: 'remediation_architect',
          agentName: 'Remediation Architect',
          phase: 'code_generation_skipped',
          message: 'Remediation skipped. Live evidence was not measured, so no patches were generated.',
          status: 'completed',
        });
        return { patches: [] };
      }
      const drafted = await remediationArchitectAgent.execute(
        ctx.targetUrl,
        ctx.findings,
        ctx.dna,
        emit,
        ctx.displayName,
        ctx.llmCrawlerReadiness?.checks,
      );
      const patches = ctx.brandSupported === false
        ? drafted.map((patch) => ({
          ...patch,
          proposedSnippet: gateFixSnippet(patch.targetType, patch.proposedSnippet, ctx.targetUrl, ctx.displayName),
        }))
        : drafted;
      const { verifiedPatches } = criticReflectionEngine.verify([], patches, ctx.scrapedPages, ctx.serpEvidence);
      return { patches: verifiedPatches };
    });

    // Node 7: Plain English Executive Briefing
    graph.addNode('executive_translator_node', 'Executive Translator', async (ctx, emit) => {
      // The brief quotes counts of live search rows, never a percentage of AI answers.
      const liveRows = liveSearchRows(ctx.serpEvidence);
      const webMentions = typeof ctx.citationRatePercent === 'number' && liveRows.length > 0
        ? { mentioned: liveRows.filter((row) => row.brandMentioned).length, total: liveRows.length }
        : null;
      // The brief says how many of the site checks passed. It does not print the checklist number.
      const healthChecks = siteChecksRan(ctx.healthScore, ctx.findings)
        ? healthChecklist(ctx.findings, { citationRateKnown: typeof ctx.citationRatePercent === 'number' })
        : null;
      const plainEnglishBrief = await executiveTranslatorAgent.execute(
        ctx.targetUrl,
        healthChecks,
        webMentions,
        ctx.findings,
        ctx.patches,
        ctx.dna,
        emit,
        ctx.displayName,
        ctx.llmCrawlerReadiness?.checks,
      );
      return { plainEnglishBrief };
    });

    // Node 8: Audit digest (self-reported, nothing is sent to a chain)
    graph.addNode('attestation_node', 'Audit Digest Generator', async (ctx, emit) => {
      const cleanDomain = ctx.targetUrl.replace(/^https?:\/\//i, '').split('/')[0];
      if (typeof ctx.healthScore !== 'number' || typeof ctx.citationRatePercent !== 'number') {
        const missing = [
          typeof ctx.healthScore !== 'number' ? 'the checklist score' : '',
          typeof ctx.citationRatePercent !== 'number' ? 'the citation rate' : '',
        ].filter(Boolean);
        emit({
          id: `ton-attest-skip-${Date.now()}`,
          timestamp: Date.now(),
          agentRole: 'adversarial_critic',
          agentName: 'Audit Digest',
          phase: 'attestation_skipped',
          message: `Audit digest skipped. ${missing.join(' and ')} ${missing.length === 1 ? 'was' : 'were'} not stored for this run.`,
          status: 'completed',
        });
        return {};
      }
      const attestation = await tonAttestationService.createAttestation({
        domain: cleanDomain,
        healthScore: ctx.healthScore,
        citationRatePercent: ctx.citationRatePercent,
        findings: ctx.findings,
      });

      emit({
        id: `ton-attest-${Date.now()}`,
        timestamp: Date.now(),
        agentRole: 'adversarial_critic',
        agentName: 'Audit Digest',
        phase: 'attestation_generated',
        message: `Computed SHA-256 audit digest: ${attestation.digestHex.slice(0, 16)}… Self-reported audit, not independently checked.`,
        status: 'completed',
      });

      return { attestation };
    });

    // Node 9: Mem0 4-Tier Memory Extraction & Sync + MUSE Reflection
    graph.addNode('memory_sync_node', 'Mem0 Memory Delta Sync', async (ctx, emit) => {
      await applyMemorySync(ctx, emit);
      return {};
    });

    // Set graph edges
    graph.setEntryPoint('scout_node');
    graph.addEdge('scout_node', 'serp_node');
    graph.addEdge('serp_node', 'auditor_node');
    graph.addEdge('auditor_node', 'competitor_node');
    graph.addEdge('competitor_node', 'critic_gate_node');
    graph.addEdge('critic_gate_node', 'remediation_node');
    graph.addEdge('remediation_node', 'executive_translator_node');
    graph.addEdge('executive_translator_node', 'attestation_node');
    graph.addEdge('attestation_node', 'memory_sync_node');
    graph.addEdge('memory_sync_node', END_NODE);

    return graph;
  }

  /**
   * Run the full autonomous search crew for a target URL
   */
  public async runAuditCrew(
    targetUrl: string,
    focus: ReportFocus = 'AEO',
    dna?: BusinessDNA | null,
    onEvent?: (event: AgentActivityEvent) => void
  ): Promise<AuditStateGraphContext> {
    resetHostedAuthCircuit();
    // Boot loads /api/health once. Recheck it and await the Firebase ID token
    // before this run resolves Firecrawl, Tavily, or Groq.
    await ensureHostedProviderReady();
    const initialContext = createInitialAuditContext(targetUrl, focus, dna);

    const graph = this.buildGraph();
    try {
      const { finalContext } = await graph.run(initialContext, onEvent);
      return finalContext;
    } finally {
      resetHostedAuthCircuit();
    }
  }
}

export const crewOrchestrator = new CrewOrchestrator();
