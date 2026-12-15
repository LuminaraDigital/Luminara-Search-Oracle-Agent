/**
 * SERP Radar Agent: Live Search & Empirical Citation Specialist
 * 
 * CrewAI Role: Radar Scout
 * Goal: Run a few web searches through Tavily, or through the local search sidecar
 * when no Tavily key is set, and count the results that mention the brand.
 * It queries no other engine and no AI answer product.
 */

import { tavilyService } from '../../search/tavilyService';
import { localSerpService } from '../../search/localSerpService';
import { configService } from '../../configService';
import { clientHasHostedIdentity, formatSearchSkipReason, hostedProviderDecisionReason } from '../../apiClient';
import { hostedAuthBlocked } from '../../resilience/hostedAuthCircuit';
import { hostedAuthRecoveryHint } from '../../audit/hostedScoutRail';
import { isSampleSearchRow } from '../auditEvidenceGate';
import { AgentActivityEvent, SerpEvidenceItem } from '../types';
import { readableStem } from '../../audit/brandName';
import { classifyMention, hostCountry } from '../../audit/entityMatch';
import { BusinessDNA } from '../../../types';
import { countPhrase } from '../../audit/reportSentence';

/** Domain, place, and industry the profile already has. Nothing is guessed. */
export function radarSearchQueries(input: {
  domain: string;
  brandName: string;
  suburb?: string | null;
  state?: string | null;
  industry?: string | null;
}): string[] {
  const cleanDomain = input.domain.replace(/^https?:\/\//i, '').split('/')[0].replace(/^www\./, '');
  const brandName = input.brandName.trim() || cleanDomain.split('.')[0] || cleanDomain;
  const place = [input.suburb, input.state].map((part) => (part || '').trim()).filter(Boolean).join(' ');
  const industry = (input.industry || '').trim();
  const country = hostCountry(cleanDomain);
  const hint = [industry, place, country].filter(Boolean).join(' ');
  const commercial = hint
    ? `best ${brandName} alternative reviews ${cleanDomain} ${hint}`
    : `best ${brandName} alternative reviews ${cleanDomain}`;
  return [
    `"${brandName}" ${cleanDomain}`,
    commercial,
    `what is ${cleanDomain}`,
  ];
}

export class SerpRadarAgent {
  public readonly name = 'Search results';
  public readonly role = 'serp_radar';

  public async execute(
    domain: string,
    dna: BusinessDNA | null | undefined,
    emit: (event: AgentActivityEvent) => void,
    legalName?: string | null,
  ): Promise<{
    serpEvidence: SerpEvidenceItem[];
    citationRatePercent: number | null;
    /** Count of returned serpEvidence rows that mention the brand. Not a 0-100 score. */
    shareOfVoiceScore: number | null;
  }> {
    const cleanDomain = domain.replace(/^https?:\/\//i, '').split('/')[0];
    const brandForMatch = (legalName || dna?.name || '').trim();
    const brandName = brandForMatch || cleanDomain.split('.')[0];
    const shownName = brandForMatch || readableStem(cleanDomain);
    const mentionsAudited = (row: { url: string; title: string; content: string; query: string }) =>
      classifyMention(
        { domain: cleanDomain, brandName: brandForMatch },
        { url: row.url, title: row.title, text: row.content, query: row.query },
      ) === 'same';

    const queries = radarSearchQueries({
      domain: cleanDomain,
      brandName,
      suburb: dna?.suburb,
      state: dna?.state,
      industry: dna?.industry,
    });

    const tavilyKey = configService.getTavilyKey();
    const localSerpEnabled = configService.isLocalSerpEnabled();
    const serpEvidence: SerpEvidenceItem[] = [];
    // Name the one search source this run can use, and nothing it does not query.
    const searchSource = tavilyKey ? '' : localSerpEnabled ? 'a saved search sample' : '';

    emit({
      id: `serp-start-${Date.now()}`,
      timestamp: Date.now(),
      agentRole: 'serp_radar',
      agentName: this.name,
      phase: 'probing_engines',
      message: searchSource
        ? `Checking web search results for "${shownName}" through ${searchSource}.`
        : `Checking web search results for "${shownName}".`,
      status: 'running',
    });

    if (hostedAuthBlocked()) {
      emit({
        id: `serp-auth-skip-${Date.now()}`,
        timestamp: Date.now(),
        agentRole: 'serp_radar',
        agentName: this.name,
        phase: 'radar_complete',
        message: `Search providers skipped after an authentication failure. Citation rate and share of voice were not measured. ${hostedAuthRecoveryHint({ signedIn: clientHasHostedIdentity() })}`,
        status: 'completed',
        evidenceSnippet: 'No live search snippets. Citation rate is not measured.',
      });
      return { serpEvidence, citationRatePercent: null, shareOfVoiceScore: null };
    }

    if (tavilyKey) {
      const responses = await Promise.all(
        queries.map((q) =>
          tavilyService.search(q, { maxResults: 3, includeAnswer: true }).catch(() => ({
            query: q,
            results: [] as any[],
            answer: undefined,
          }))
        )
      );

      for (const res of responses) {
        const isDegraded = Boolean((res as any).degraded || (res as any).searchDegraded);
        for (const item of res.results) {
          const mentioned = mentionsAudited({ url: item.url, title: item.title, content: item.content, query: res.query });

          serpEvidence.push({
            query: res.query,
            engine: item.source === 'exa' ? 'exa' : 'tavily',
            title: item.title,
            url: item.url,
            snippet: item.content,
            score: item.score,
            aiOverviewText: res.answer,
            brandMentioned: mentioned,
            sample: isDegraded || Boolean((item as any).sample),
          });
        }
      }
    } else if (localSerpEnabled) {
      const responses = await Promise.all(
        queries.map((q) => localSerpService.search(q, { num: 3 }).catch(() => null))
      );

      for (let i = 0; i < responses.length; i++) {
        const sr = responses[i];
        if (!sr || !sr.results) continue;
        for (const item of sr.results) {
          const mentioned = mentionsAudited({ url: item.url, title: item.title, content: item.snippet, query: queries[i] });

          serpEvidence.push({
            query: queries[i],
            engine: 'local_serp',
            title: item.title,
            url: item.url,
            snippet: item.snippet,
            score: 0.85,
            aiOverviewText: sr.aiOverview?.text || sr.featuredSnippet?.snippet,
            brandMentioned: mentioned,
          });
        }
      }
    }

    const sawSample = serpEvidence.some((row) => isSampleSearchRow(row));
    const searchSkipped = !tavilyKey && !localSerpEnabled;
    const searchSkipReason = searchSkipped
      ? formatSearchSkipReason(hostedProviderDecisionReason('tavily'))
      : '';
    const liveEvidence = serpEvidence.filter((row) => !isSampleSearchRow(row));
    const totalItems = liveEvidence.length;
    const mentionedItems = liveEvidence.filter((e) => e.brandMentioned).length;
    const citationRatePercent = totalItems > 0 ? Math.round((mentionedItems / totalItems) * 100) : null;
    // A count of live rows that mention the brand. No weighting and no added constant.
    const shareOfVoiceScore = totalItems > 0 ? mentionedItems : null;

    emit({
      id: `serp-done-${Date.now()}`,
      timestamp: Date.now(),
      agentRole: 'serp_radar',
      agentName: this.name,
      phase: 'radar_complete',
      message:
        citationRatePercent == null
          ? sawSample
            ? 'Analyzed 0 search results. Citation rate and share of voice were not measured. Search evidence was a sample.'
            : searchSkipReason
              ? `Analyzed 0 search results. Citation rate and share of voice were not measured. ${searchSkipReason}`
              : 'Analyzed 0 search results. Citation rate and share of voice were not measured.'
          : `Analyzed ${countPhrase(totalItems, 'search result')}. Brand mentioned in ${mentionedItems} of ${totalItems}.`,
      status: 'completed',
      evidenceSnippet:
        citationRatePercent == null
          ? 'No live search snippets. Citation rate is not measured.'
          : `Live mentions found in ${mentionedItems}/${totalItems} search snippets.`,
      confidenceScore: citationRatePercent == null ? undefined : 0.9,
    });

    return {
      serpEvidence: liveEvidence,
      citationRatePercent,
      shareOfVoiceScore,
    };
  }
}

export const serpRadarAgent = new SerpRadarAgent();
