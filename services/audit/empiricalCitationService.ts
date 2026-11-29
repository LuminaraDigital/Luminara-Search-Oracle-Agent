import { configService } from '../configService';
import { tavilyService } from '../search/tavilyService';
import { localSerpService } from '../search/localSerpService';
import { extractDomain } from '../search/searchPlanner';
import { classifyMention } from './entityMatch';

export type QueryIntent = 'informational' | 'commercial' | 'comparative';

export interface EmpiricalEvidence {
  id: string;
  query: string;
  intent: QueryIntent;
  targetDomain: string;
  brandCited: boolean;
  brandRank: number | null;
  citedUrl: string | null;
  snippet: string;
  competitorsCited: string[];
  citationConfidence: number; // 0-100
  timestamp: number;
}

export interface EmpiricalCitationSummary {
  targetDomain: string;
  brandName: string;
  totalQueriesTested: number;
  queriesCitedCount: number;
  citationRatePercent: number | null;
  topCitedCompetitor: string | null;
  evidenceList: EmpiricalEvidence[];
  entityClarityScore: number | null;
  lastAudited: number;
  /** Omitted on older fixtures. not_measured means scores must stay null. */
  measurementStatus?: 'measured' | 'not_measured';
  /** Search rows that name the brand, and the rows collected. Same count the scout prints. */
  webResultsMentioned?: number;
  webResultsTotal?: number;
}

/** Search rows already in hand. Scoring them does not call a search provider. */
export interface PrefetchedCitationGroup {
  query: string;
  intent: QueryIntent;
  results: Array<{ url: string; title: string; content: string }>;
}

export class EmpiricalCitationService {
  private static instance: EmpiricalCitationService;

  private constructor() {}

  public static getInstance(): EmpiricalCitationService {
    if (!EmpiricalCitationService.instance) {
      EmpiricalCitationService.instance = new EmpiricalCitationService();
    }
    return EmpiricalCitationService.instance;
  }

  /**
   * Generates high-impact test queries across 3 key intent categories
   */
  public generateTestQueries(domain: string, brandName?: string, primaryTopic?: string): Array<{ query: string; intent: QueryIntent }> {
    const cleanDomain = domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/^www\./, '');
    const cleanBrand = (brandName && brandName.trim()) || cleanDomain.split('.')[0];
    const topic = (primaryTopic && primaryTopic.trim()) || 'best solutions in this market';

    return [
      {
        query: `what is ${cleanBrand} ${cleanDomain} overview and offerings`,
        intent: 'informational',
      },
      {
        query: `best ${topic} top alternatives for ${cleanDomain}`,
        intent: 'commercial',
      },
      {
        query: `${cleanBrand} vs top competitors comparison reviews`,
        intent: 'comparative',
      },
    ];
  }

  /**
   * Scores search rows already collected (for example SERP Radar).
   * Same substring estimate as the live probe: no page is re-fetched and nothing is verified.
   * Does not call Tavily or the local SERP sidecar. Empty input stays not_measured.
   */
  public summarizePrefetchedCitations(
    targetUrl: string,
    brandName: string | undefined,
    knownCompetitors: string[] = [],
    groups: PrefetchedCitationGroup[] = [],
  ): EmpiricalCitationSummary {
    const targetDomain = extractDomain(targetUrl) || targetUrl.replace(/^https?:\/\//i, '').split('/')[0];
    const brand = (brandName && brandName.trim()) || targetDomain.split('.')[0];
    const evidenceList: EmpiricalEvidence[] = [];
    const competitorCounts: Record<string, number> = {};
    let webResultsMentioned = 0;
    let webResultsTotal = 0;

    for (const item of groups) {
      const results = item.results || [];
      if (results.length === 0) continue;

      let brandCited = false;
      let brandRank: number | null = null;
      let citedUrl: string | null = null;
      let snippet = '';
      const competitorsFound: string[] = [];

      results.forEach((res, idx) => {
        const contentLower = (res.content + ' ' + res.title).toLowerCase();
        const kind = classifyMention(
          { domain: targetDomain, brandName: brandName },
          { url: res.url, title: res.title, text: res.content, query: item.query },
        );
        const isMatch = kind === 'same';
        webResultsTotal += 1;
        if (isMatch) webResultsMentioned += 1;

        if (isMatch && !brandCited) {
          brandCited = true;
          brandRank = idx + 1;
          citedUrl = res.url;
          snippet = res.content ? res.content.slice(0, 240) + '...' : res.title;
        }

        knownCompetitors.forEach(comp => {
          if (comp && contentLower.includes(comp.toLowerCase())) {
            if (!competitorsFound.includes(comp)) {
              competitorsFound.push(comp);
              competitorCounts[comp] = (competitorCounts[comp] || 0) + 1;
            }
          }
        });
      });

      if (!brandCited) {
        const lead = results[0];
        const leadKind = classifyMention(
          { domain: targetDomain, brandName: brandName },
          { url: lead.url, title: lead.title, text: lead.content, query: item.query },
        );
        snippet = leadKind === 'namesake'
          ? `Not cited in top ${results.length} search results. The first result is a different business that shares the name.`
          : `Not cited in top ${results.length} search results. Leading result: "${lead.title}" (${lead.url})`;
      }

      evidenceList.push({
        id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        query: item.query,
        intent: item.intent,
        targetDomain,
        brandCited,
        brandRank,
        citedUrl,
        snippet,
        competitorsCited: competitorsFound,
        citationConfidence: brandCited ? (brandRank === 1 ? 95 : Math.max(60, 90 - (brandRank || 5) * 5)) : 20,
        timestamp: Date.now(),
      });
    }

    const queriesCitedCount = evidenceList.filter(e => e.brandCited).length;
    if (evidenceList.length === 0) {
      return {
        targetDomain,
        brandName: brand,
        totalQueriesTested: 0,
        queriesCitedCount: 0,
        citationRatePercent: null,
        topCitedCompetitor: null,
        evidenceList,
        entityClarityScore: null,
        lastAudited: Date.now(),
        measurementStatus: 'not_measured',
        webResultsMentioned,
        webResultsTotal,
      };
    }
    const citationRatePercent = Math.round((queriesCitedCount / evidenceList.length) * 100);

    let topCitedCompetitor: string | null = null;
    let maxCompCount = 0;
    Object.entries(competitorCounts).forEach(([comp, count]) => {
      if (count > maxCompCount) {
        maxCompCount = count;
        topCitedCompetitor = comp;
      }
    });

    const entityClarityScore = Math.min(100, Math.max(25, citationRatePercent + (queriesCitedCount > 0 ? 20 : 5)));

    return {
      targetDomain,
      brandName: brand,
      totalQueriesTested: evidenceList.length,
      queriesCitedCount,
      citationRatePercent,
      topCitedCompetitor,
      evidenceList,
      entityClarityScore,
      lastAudited: Date.now(),
      measurementStatus: 'measured',
      webResultsMentioned,
      webResultsTotal,
    };
  }

  /**
   * Samples live search results and substring-matches the brand or domain.
   * The result is an estimate: no page is re-fetched and nothing is verified.
   */
  public async probeDomainCitations(
    targetUrl: string,
    brandName?: string,
    knownCompetitors: string[] = [],
    customQueries?: Array<{ query: string; intent: QueryIntent }>
  ): Promise<EmpiricalCitationSummary> {
    const targetDomain = extractDomain(targetUrl) || targetUrl.replace(/^https?:\/\//i, '').split('/')[0];
    const brand = (brandName && brandName.trim()) || targetDomain.split('.')[0];
    const queriesToTest = customQueries && customQueries.length > 0
      ? customQueries
      : this.generateTestQueries(targetDomain, brand);

    const groups: PrefetchedCitationGroup[] = [];

    for (const item of queriesToTest) {
      try {
        const tavilyKey = configService.getTavilyKey();
        let results: Array<{ url: string; title: string; content: string }> = [];

        if (tavilyKey) {
          const searchRes = await tavilyService.search(item.query, { maxResults: 6 });
          results = searchRes.results || [];
        }

        // Additive zero-key / quota fallback: Local SERP scraper
        if (results.length === 0 && configService.isLocalSerpEnabled()) {
          try {
            const serpRes = await localSerpService.search(item.query, { num: 6 });
            if (serpRes.results?.length) {
              results = serpRes.results.map(r => ({ url: r.url, title: r.title, content: r.snippet }));
            }
          } catch {
            // Non-blocking fallback
          }
        }

        if (results.length === 0) continue;
        groups.push({ query: item.query, intent: item.intent, results });
      } catch (err) {
        console.warn(`[EmpiricalCitationService] Failed probe for query: ${item.query}`, err);
      }
    }

    return this.summarizePrefetchedCitations(targetUrl, brandName, knownCompetitors, groups);
  }
}

export const empiricalCitationService = EmpiricalCitationService.getInstance();
