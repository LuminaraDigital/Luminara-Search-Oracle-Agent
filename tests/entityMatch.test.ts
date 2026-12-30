import { describe, expect, it } from 'vitest';
import { classifyMention } from '../services/audit/entityMatch';
import { empiricalCitationService } from '../services/audit/empiricalCitationService';
import { radarSearchQueries } from '../services/agentCore/agents/serpRadarAgent';
import { groundCustomerReport } from '../services/audit/reportBlocks';
import { formatCrewSerpForReport } from '../services/audit/reuseCrewEvidence';
import { scoutAuthoritySources } from '../services/visibility/authorityScoutService';
import { probeLlmAnswers } from '../services/visibility/llmAnswerProbeService';
import { competitorStrategistAgent, isExcludedCompetitorHost } from '../services/agentCore/agents/competitorStrategistAgent';
import type { EmpiricalEvidence } from '../services/audit/empiricalCitationService';
import type { SerpEvidenceItem } from '../services/agentCore/types';

function evidence(partial: Pick<EmpiricalEvidence, 'id' | 'query' | 'citedUrl' | 'brandCited'>): EmpiricalEvidence {
  return {
    intent: 'informational',
    targetDomain: 'luminara.digital',
    brandRank: null,
    snippet: '',
    competitorsCited: [],
    citationConfidence: 20,
    timestamp: 1,
    ...partial,
  };
}

function row(partial: Pick<SerpEvidenceItem, 'title' | 'url' | 'snippet'>): SerpEvidenceItem {
  return {
    query: 'luminara',
    engine: 'tavily',
    brandMentioned: false,
    ...partial,
  };
}

describe('audited entity matching', () => {
  it('does not count candle pages or Luminara Digital Store as luminara.digital', () => {
    const entity = { domain: 'luminara.digital', brandName: 'Luminara Digital' };
    expect(classifyMention(entity, { text: 'Luminara battery-operated candles are popular.' })).toBe('namesake');
    expect(classifyMention(entity, { url: 'https://luminara.pissedconsumer.com/review.html', title: 'Luminara Reviews', text: 'Flameless candles.' })).toBe('namesake');
    expect(classifyMention(entity, { url: 'https://raveandreview.com/luminara', title: 'Amazing battery operated candles from Luminara', text: 'Battery operated candles.' })).toBe('namesake');
    expect(classifyMention(entity, { url: 'https://luminaradigitalstore.com/', title: 'Luminara Digital Store', text: 'MedSpa Canva templates.' })).toBe('namesake');
    expect(classifyMention(entity, { text: 'Luminara Digital helps agencies in Melbourne.' })).toBe('same');
    expect(classifyMention(entity, { text: 'The agency site is luminara.digital.' })).toBe('same');
    expect(classifyMention({ domain: 'luminarasuite.com', brandName: 'Luminara Suite' }, { text: 'Luminara battery-operated candles are popular.' })).toBe('namesake');
    expect(classifyMention({ domain: 'luminarasuite.com', brandName: 'Luminara Suite' }, { text: 'The check is published at luminarasuite.com.' })).toBe('same');
  });

  it('cites luminara.digital and the legal name, and drops candle and institute namesakes', () => {
    const summary = empiricalCitationService.summarizePrefetchedCitations(
      'https://luminara.digital',
      'Luminara Digital',
      [],
      [
        {
          query: 'what is luminara digital',
          intent: 'informational',
          results: [
            { url: 'https://www.bonappetit.com/candles', title: 'Flameless candles', content: 'Luminara candles glow at dinner.' },
            { url: 'https://luminara.institute/', title: 'Luminara, Institute of Light', content: 'A living institute.' },
            { url: 'https://luminara.digital/about', title: 'About', content: 'Real-estate agency growth.' },
          ],
        },
        {
          query: 'best luminara alternative',
          intent: 'commercial',
          results: [
            { url: 'https://shop.luminara.com/pillars', title: 'Luminara candles', content: 'Buy flameless candles.' },
          ],
        },
        {
          query: 'luminara digital agency',
          intent: 'informational',
          results: [
            { url: 'https://news.example/story', title: 'Agency profile', content: 'Luminara Digital helps real-estate agencies.' },
          ],
        },
      ],
    );

    expect(summary.queriesCitedCount).toBe(1);
    expect(summary.evidenceList[0].brandCited).toBe(false);
    expect(summary.evidenceList[0].citedUrl).toBeNull();
    expect(summary.evidenceList[1].brandCited).toBe(false);
    expect(summary.evidenceList[1].citedUrl).toBeNull();
    expect(summary.evidenceList[2].brandCited).toBe(true);
    expect(summary.evidenceList[2].citedUrl).toBe('https://news.example/story');
  });

  it('does not treat a bare stem as Acme Robotics, and does cite the full name', () => {
    const summary = empiricalCitationService.summarizePrefetchedCitations(
      'https://acmerobotics.com',
      'Acme Robotics',
      [],
      [
        {
          query: 'acme robotics reviews',
          intent: 'commercial',
          results: [
            { url: 'https://news.example/acme', title: 'Acme Robotics reviews', content: 'Acme Robotics ships warehouse bots.' },
          ],
        },
        {
          query: 'acme candles',
          intent: 'commercial',
          results: [
            { url: 'https://candles.example/acme', title: 'Acme candles', content: 'Acme candles for the table.' },
          ],
        },
      ],
    );

    expect(summary.queriesCitedCount).toBe(1);
    expect(summary.citationRatePercent).toBe(50);
    expect(summary.evidenceList[0].citedUrl).toBe('https://news.example/acme');
    expect(summary.evidenceList[1].brandCited).toBe(false);
  });

  it('omits namesake rows from report sources and does not tell the model to cite them', () => {
    const serp = formatCrewSerpForReport(
      [
        row({ title: 'Luminara Digital', url: 'https://luminara.digital/', snippet: 'Agency site.' }),
        row({ title: 'Luminara, Institute of Light', url: 'https://luminara.institute/', snippet: 'Institute of Light.' }),
        row({ title: 'These Are The Most Realistic Flameless Candles', url: 'https://www.bonappetit.com/candles', snippet: 'Luminara flameless candles.' }),
        row({ title: 'Rival agency', url: 'https://rival-agency.com/seo', snippet: 'Real-estate marketing.' }),
      ],
      { domain: 'luminara.digital', brandName: 'Luminara Digital' },
    );

    expect(serp?.sources.map((source) => source.uri)).toEqual([
      'https://luminara.digital/',
      'https://rival-agency.com/seo',
    ]);
    expect(serp?.contextText).toContain('They are not this business');
    expect(serp?.contextText).not.toContain('luminara.institute');
    expect(serp?.contextText).not.toContain('bonappetit.com');
  });

  it('does not recommend a citation on luminara.institute', () => {
    const institute: EmpiricalEvidence = evidence({
      id: '1',
      query: 'what is luminara',
      citedUrl: 'https://luminara.institute/',
      brandCited: false,
    });
    const reddit: EmpiricalEvidence = evidence({
      id: '2',
      query: 'agency tools',
      citedUrl: 'https://reddit.com/r/marketing',
      brandCited: false,
    });
    const scout = scoutAuthoritySources({
      targetDomain: 'luminara.digital',
      evidence: [institute, reddit],
      rawSources: [
        { uri: 'https://luminara.institute/', title: 'Luminara, Institute of Light' },
        { uri: 'https://reddit.com/r/marketing', title: 'Marketing thread' },
      ],
    });

    expect(scout.sources.map((source) => source.domain)).toEqual(['reddit.com']);
    expect(scout.topUntappedHub?.domain).toBe('reddit.com');
    expect(scout.topUntappedHub?.actionRecommendation).toBe(
      'Establish verified community presence or documentation thread on reddit.com.',
    );
    expect(JSON.stringify(scout)).not.toContain('luminara.institute');

    const onlyInstitute = scoutAuthoritySources({
      targetDomain: 'luminara.digital',
      evidence: [institute],
      rawSources: [{ uri: 'https://luminara.institute/', title: 'Luminara, Institute of Light' }],
    });
    expect(onlyInstitute.sources).toEqual([]);
    expect(onlyInstitute.topUntappedHub).toBeUndefined();
  });

  it('keeps a namesake host out of the competitor list', async () => {
    expect(isExcludedCompetitorHost('luminara.institute', 'luminara.digital')).toBe(true);
    expect(isExcludedCompetitorHost('bonappetit.com', 'luminara.digital')).toBe(false);

    const messages: string[] = [];
    const found = await competitorStrategistAgent.execute(
      'https://luminara.digital',
      null,
      [
        row({ title: 'Luminara candles', url: 'https://www.bonappetit.com/story/candles', snippet: 'Luminara flameless candles' }),
        row({ title: 'Agency rival', url: 'https://rival-agency.com/seo', snippet: 'Real estate marketing' }),
        row({ title: 'Institute', url: 'https://luminara.institute/', snippet: 'Institute of Light' }),
      ],
      (event) => { messages.push(event.message); },
    );
    expect(found.topCompetitors).toEqual([]);
    expect(found.competitorGaps).toEqual([]);
    expect(messages.join(' ')).toContain('Search returned 3 results. This step does not name competitors from them.');
    expect(messages.join(' ')).not.toContain('rival-agency.com');
    expect(messages.join(' ')).not.toContain('keyword gap');
    expect(messages.join(' ')).not.toContain('competitor(s)');
    expect(messages.join(' ')).not.toContain('SERP');
  });

  it('does not cite a namesake answer for luminara.digital or a hostname-only atlas.com.au hit', () => {
    const luminara = empiricalCitationService.summarizePrefetchedCitations(
      'https://luminara.digital',
      'Luminara Digital',
      [],
      [{
        query: 'Luminara Digital reviews',
        intent: 'commercial',
        results: [
          {
            url: 'https://www.pissedconsumer.com/luminara.html',
            title: 'Luminara Digital reviews',
            content: 'Shoppers discuss Luminara candles. Sold on QVC.',
          },
          {
            url: 'https://www.qvc.com/search?q=luminara.digital',
            title: 'Search',
            content: 'Listed beside Luminara candles.',
          },
          {
            url: 'https://luminara.digital/about',
            title: 'About',
            content: 'Real-estate agency growth.',
          },
        ],
      }],
    );
    expect(luminara.queriesCitedCount).toBe(0);
    expect(luminara.webResultsMentioned).toBe(0);
    expect(luminara.evidenceList[0].brandCited).toBe(false);
    expect(luminara.evidenceList[0].citedUrl).toBeNull();
    expect(luminara.citationRatePercent).toBe(0);

    const atlas = empiricalCitationService.summarizePrefetchedCitations(
      'https://atlas.com.au',
      'Atlas',
      [],
      [
        {
          query: 'Atlas',
          intent: 'informational',
          results: [
            { url: 'https://www.g2.com/products/atlas', title: 'Atlas CRM', content: 'Atlas is a CRM used in the United States.' },
            { url: 'https://atlas.com.au/', title: 'Atlas', content: 'Home' },
          ],
        },
        {
          query: 'best Atlas alternative reviews',
          intent: 'commercial',
          results: [
            { url: 'https://www.trustradius.com/products/atlas/reviews', title: 'Atlas reviews', content: 'Reviews of the Atlas product.' },
          ],
        },
      ],
    );
    expect(atlas.evidenceList.map((row) => row.brandCited)).toEqual([false, false]);
    expect(atlas.webResultsMentioned).toBe(0);
    expect(atlas.citationRatePercent).toBe(0);

    const shown = groundCustomerReport(
      [
        '## AI & Search Visibility Radar',
        '| Query | Intent | Brand Cited (Yes/No) | Key Competitors | Citation Status (Cited/Not Cited/Not Measured) |',
        '| --- | --- | --- | --- | --- |',
        '| Atlas | informational | Yes | None | Cited |',
        '| best Atlas alternative reviews | commercial | Yes | None | Cited |',
      ].join('\n'),
      {
        domain: 'atlas.com.au',
        brand: 'Atlas',
        evidence: atlas.evidenceList,
      },
    );
    expect(shown).toContain('| Not Cited |');
    expect(shown).not.toMatch(/\| Cited \|/);
    expect(radarSearchQueries({
      domain: 'atlas.com.au',
      brandName: 'Atlas',
      suburb: 'Melbourne',
      state: 'VIC',
    })).toEqual([
      '"Atlas" atlas.com.au',
      'best Atlas alternative reviews atlas.com.au Melbourne VIC Australia',
      'what is atlas.com.au',
    ]);
  });

  it('counts the full name when a later stem is still this business', () => {
    const summary = empiricalCitationService.summarizePrefetchedCitations(
      'https://luminara.digital',
      'Luminara Digital',
      [],
      [{
        query: 'Luminara Digital',
        intent: 'informational',
        results: [{
          url: 'https://news.example/note',
          title: 'Weekly note',
          content: 'Luminara Digital publishes the Luminara weekly note.',
        }],
      }],
    );
    expect(summary.queriesCitedCount).toBe(1);
    expect(summary.webResultsMentioned).toBe(1);
    expect(summary.evidenceList[0].brandCited).toBe(true);
  });

  it('keeps a sentence that starts with the search question and ignores an echoed question', () => {
    const real = empiricalCitationService.summarizePrefetchedCitations(
      'https://luminara.digital',
      'Luminara Digital',
      [],
      [{
        query: 'Luminara Digital reviews',
        intent: 'commercial',
        results: [{
          url: 'https://news.example/sellers',
          title: 'Seller guide',
          content: 'Luminara Digital reviews are excellent for sellers in Melbourne.',
        }],
      }],
    );
    expect(real.evidenceList[0].brandCited).toBe(true);
    expect(real.webResultsMentioned).toBe(1);

    const echo = empiricalCitationService.summarizePrefetchedCitations(
      'https://luminara.digital',
      'Luminara Digital',
      [],
      [{
        query: 'Luminara Digital reviews',
        intent: 'commercial',
        results: [{
          url: 'https://news.example/echo',
          title: 'Luminara Digital reviews',
          content: 'Luminara Digital reviews',
        }],
      }],
    );
    expect(echo.evidenceList[0].brandCited).toBe(false);
    expect(echo.webResultsMentioned).toBe(0);
    expect(echo.queriesCitedCount).toBe(0);
  });

  it('does not count a candle or institute answer as an engine citation', async () => {
    const missed = await probeLlmAnswers({
      generate: async () => 'Luminara candles and the Luminara Institute of Light are unrelated products.',
      domain: 'luminara.digital',
      brand: 'Luminara Digital',
      queries: ['who is Luminara Digital'],
    });
    expect(missed.map((row) => row.cited)).toEqual([false, false, false]);

    const hit = await probeLlmAnswers({
      generate: async () => 'Luminara Digital publishes at luminara.digital.',
      domain: 'luminara.digital',
      brand: 'Luminara Digital',
      queries: ['who is Luminara Digital'],
    });
    expect(hit.map((row) => row.cited)).toEqual([true, true, true]);

    const robotics = await probeLlmAnswers({
      generate: async () => 'Acme Robotics publishes warehouse case studies.',
      domain: 'acmerobotics.com',
      brand: 'Acme Robotics',
      queries: ['acme robotics reviews'],
    });
    expect(robotics.map((row) => row.cited)).toEqual([true, true, true]);
  });
});
