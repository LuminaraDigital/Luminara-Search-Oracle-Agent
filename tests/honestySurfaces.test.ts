import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GuestScoutSummaryPanel } from '../components/audit/GuestScoutSummaryPanel';
import { unmeasuredScoutSummary } from '../services/audit/guestScoutSummary';
import { sampleAiSaidFixtures } from '../services/audit/sampleAiSaidFixtures';
import { LLMS_SUMMARY_GAP, llmsTxtDraft } from '../services/audit/fixPackCopy';
import { nextFixNote } from '../services/audit/reportBlocks';
import { buildVerifiedRemediationPrBundle } from '../services/deployment/remediationTierRouter';
import { isListingIndexUrl, playbookAuditorAgent } from '../services/agentCore/agents/playbookAuditorAgent';
import type { ScrapedPageEvidence, SerpEvidenceItem } from '../services/agentCore/types';
import { engineRowsForProbe } from '../components/marketing/demo/demoFixtures';
import { webMentionFromReport } from '../components/audit/VisibilityRadar';
import { MindshareRadarCard } from '../components/visibility/MindshareRadarCard';
import { executiveTranslatorAgent } from '../services/agentCore/agents/executiveTranslatorAgent';
import { CHECKLIST_POINTS_NOTE } from '../services/audit/auditDiffService';

function page(url: string, words: number): ScrapedPageEvidence {
  return {
    url,
    title: 'Page',
    h1s: ['Page'],
    schemasFound: [],
    wordCount: words,
    rawTextSnippet: 'Enough text to count as a fetched page for the thin-page check.',
    source: 'direct',
  };
}

function serp(): SerpEvidenceItem {
  return {
    query: 'example',
    engine: 'tavily',
    title: 'Other',
    url: 'https://other.example/page',
    snippet: 'A different site.',
    brandMentioned: false,
  };
}

describe('honesty surfaces', () => {
  it('keeps example AI rows from naming a brand or claiming a status', () => {
    const rows = sampleAiSaidFixtures('https://www.luminara.digital', 'Luminara Digital');
    const text = rows.map((row) => `${row.prompt} ${row.excerpt} ${row.note}`).join('\n');
    expect(text).not.toContain('Luminara');
    expect(text).not.toContain('luminara.digital');
    expect(rows.every((row) => row.label === 'Example' && row.presence === 'example' && row.measurementStatus === 'not_measured')).toBe(true);
    expect(text).not.toMatch(/\babsent\b|\brecommended\b/i);
  });

  it('says what an llms.txt draft is missing and lists pages that were read', () => {
    const bare = llmsTxtDraft('luminara.digital');
    expect(bare).toContain(LLMS_SUMMARY_GAP);
    const filled = llmsTxtDraft('luminara.digital', {
      siteName: 'Luminara Digital',
      description: 'Software for site checks.',
      pages: [
        { title: 'Pricing', url: 'https://luminara.digital/pricing' },
        { title: 'Skip', url: 'not a url' },
      ],
    });
    expect(filled).toContain('> Software for site checks.');
    expect(filled).toContain('- Pricing: https://luminara.digital/pricing');
    expect(filled).not.toContain('not a url');
    expect(filled).not.toContain(LLMS_SUMMARY_GAP);
  });

  it('does not call a placeholder draft ready', () => {
    const bundle = buildVerifiedRemediationPrBundle({
      domain: 'luminara.digital',
      llmsTxtContent: '# <Your agency name>\n\n## Pages\n- Official website: https://luminara.digital\n',
      jsonLdContent: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Organization',
        url: 'https://luminara.digital',
      }),
    });
    expect(bundle.validationReceipt.allPassed).toBe(false);
    expect(bundle.validationReceipt.checks.find((check) => check.id === 'llms_txt_structure')?.detail)
      .toContain('<Your agency name>');
    expect(bundle.prBodyMarkdown).not.toContain('PASSED');
    expect(bundle.cursorDeepLinkPrompt).not.toContain('pre-validated');
  });

  it('does not flag a collection index as a thin page, and still flags a short case study', async () => {
    expect(isListingIndexUrl('https://shop.example/collections/all-products')).toBe(true);
    expect(isListingIndexUrl('https://shop.example/case-studies/harbour')).toBe(false);
    const collection = await playbookAuditorAgent.execute(
      'AEO',
      [page('https://shop.example/collections/all-products', 32)],
      [serp()],
      null,
      () => {},
    );
    expect(collection.findings.some((finding) => finding.id === 'finding-thin-content')).toBe(false);
    const study = await playbookAuditorAgent.execute(
      'AEO',
      [page('https://shop.example/case-studies/harbour', 32)],
      [serp()],
      null,
      () => {},
    );
    expect(study.findings.some((finding) => finding.id === 'finding-thin-content')).toBe(true);
    expect(nextFixNote('finding-thin-content')).toContain('partial schema note');
    expect(nextFixNote('finding-schema-org')).toBeNull();
  });

  it('labels the free-check search row with the measured Tavily sample', () => {
    const idle = engineRowsForProbe('example.com', { status: 'not_measured', label: 'Not measured' });
    expect(idle.find((row) => row.id === 'web_serp')?.status).toBe('not_measured');
    const measured = engineRowsForProbe('example.com', {
      status: 'measured',
      label: 'Measured: three live web-search answers on 1 Jan 2026 (source: Tavily)',
    });
    expect(measured.find((row) => row.id === 'web_serp')).toEqual({
      id: 'web_serp',
      label: 'Search results',
      status: 'measured',
      note: 'Measured: three live web-search answers on 1 Jan 2026 (source: Tavily)',
    });
    expect(measured.find((row) => row.id === 'chatgpt')?.status).toBe('not_measured');
  });

  it('uses this brand mention, not an earlier rival count, when the card has no evidence rows', () => {
    const markdown = [
      'A rival is mentioned in 9 of 9 web results.',
      'Right now, your brand is **mentioned in 1 of 9 web results** this run collected.',
    ].join('\n');
    expect(webMentionFromReport(markdown)).toEqual({ mentioned: 1, total: 9 });
    expect(webMentionFromReport('mentioned in 7 of 9 web results')).toEqual({ mentioned: 7, total: 9 });
    const html = renderToStaticMarkup(createElement(MindshareRadarCard, {
      domain: 'example.com',
      evidence: [],
      reportMarkdown: markdown,
    }));
    expect(html).toContain('Mentioned in 1 of 9 web results');
    expect(html).not.toContain('Mentioned in 9 of 9 web results');
  });

  it('shows the draft form on the report when the saved audit has no scout, and only one form', () => {
    const summary = unmeasuredScoutSummary('example.com');
    const onScout = renderToStaticMarkup(createElement(GuestScoutSummaryPanel, { summary, showDraft: true }));
    const hidden = renderToStaticMarkup(createElement(GuestScoutSummaryPanel, { summary, showDraft: false }));
    expect(onScout.match(/Draft a fix/g)).toEqual(['Draft a fix']);
    expect(hidden).not.toContain('Draft a fix');
    const view = readFileSync('components/audit/InstantAuditView.tsx', 'utf8');
    expect(view).toContain('showDraft={scoutSummary != null}');
    expect(view.match(/<FixDraftPanel/g)).toEqual(['<FixDraftPanel']);
  });

  it('counts page-check steps and crawler fixes in separate words', async () => {
    const brief = await executiveTranslatorAgent.execute(
      'https://example.com',
      { passed: 3, total: 4, failed: 1, unmeasured: 0 },
      { mentioned: 7, total: 9 },
      [{
        id: 'finding-thin-content',
        category: 'content_quality',
        severity: 'high',
        title: 'This page is too short',
        description: '32 words.',
        evidenceSource: 'Word count',
        howWeKnowItFailed: '32 words.',
        leadingIndicator: 'Not measured.',
        criticVerified: true,
        criticConfidence: 0.9,
      }],
      [],
      null,
      () => {},
      null,
      [
        { id: 'llms_txt', status: 'fail' },
        { id: 'llms_structure', status: 'not_measured' },
        { id: 'ai_bot_directives', status: 'pass' },
        { id: 'cite_paths', status: 'pass' },
        { id: 'ai_txt', status: 'fail' },
      ],
    );
    expect(brief).toContain('3 of 4 checks passed, 1 failed');
    expect(brief).toContain('mentioned in 7 of 9 web results');
    expect(brief).toContain('1 step for the page check that failed, plus 2 crawler fixes');
    expect(brief).not.toContain('3 steps for the checks that failed');
    expect(CHECKLIST_POINTS_NOTE).toContain('not a blended score');
  });
});
