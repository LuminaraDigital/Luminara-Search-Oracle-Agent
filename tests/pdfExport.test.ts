import { inflateRawSync, inflateSync } from 'node:zlib';
import { describe, it, expect } from 'vitest';
import { createExecutiveTheme } from '../components/pdf/theme';
import { marked } from 'marked';
import React from 'react';
import { ExecutiveReportDocument } from '../components/pdf/ExecutiveReportDocument';
import { generateExecutiveReportPdfBytes } from '../components/pdf/pdfService';
import { briefSummary, shade } from '../components/pdf/briefSummary';

/** Pull text out of a PDF without a parser dependency. Streams are inflated when they are flate. */
function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString('latin1');
  const parts = [raw];
  const streams = raw.matchAll(/stream\r?\n([\s\S]*?)endstream/g);
  for (const match of streams) {
    const slice = Buffer.from(match[1], 'latin1');
    for (const inflate of [inflateSync, inflateRawSync]) {
      try {
        parts.push(inflate(slice).toString('latin1'));
      } catch {
        // The next inflater, or the raw bytes, may still hold the title.
      }
    }
  }
  return parts.join('\n');
}

describe('Executive PDF Export System', () => {
  it('creates executive theme with custom and default primary colors', () => {
    const defaultTheme = createExecutiveTheme();
    expect(defaultTheme.colors.primary).toBe('#BF953F');
    expect(defaultTheme.colors.background).toBe('#ffffff');
    expect(defaultTheme.spacing.pageMargin.top).toBe(48);

    const customTheme = createExecutiveTheme('#0284c7');
    expect(customTheme.colors.primary).toBe('#0284c7');
  });

  it('parses audit markdown content into tokens for the PDF renderer', () => {
    const sampleAuditMarkdown = `
# Executive Summary
Target domain has 72/100 readiness score.

## Key Recommendations
- Implement Organization schema with SameAs links.
- Optimize LLM citation anchors on pricing page.

| Priority | Finding | Impact |
| --- | --- | --- |
| High | Missing Author Bios | Severe |
| Med | Schema Misconfiguration | Moderate |

> Strategic Context: Critical deployment needed before Q3.
`;

    const tokens = marked.lexer(sampleAuditMarkdown);
    expect(tokens.length).toBeGreaterThan(0);

    const headings = tokens.filter((t) => t.type === 'heading');
    expect(headings.length).toBe(2);
    expect(headings[0].text).toBe('Executive Summary');

    const lists = tokens.filter((t) => t.type === 'list');
    expect(lists.length).toBe(1);

    const tables = tokens.filter((t) => t.type === 'table');
    expect(tables.length).toBe(1);

    const blockquotes = tokens.filter((t) => t.type === 'blockquote');
    expect(blockquotes.length).toBe(1);
  });

  it('instantiates ExecutiveReportDocument component without throwing', () => {
    const element = React.createElement(ExecutiveReportDocument, {
      agencyName: 'Apex Growth Partners',
      clientName: 'Acme Health Corp',
      targetDomain: 'acmehealth.com',
      preparedBy: 'Luminara AI Strategy Practice',
      executiveNotes: 'Immediate remediation advised.',
      primaryColor: '#BF953F',
      markdownText: '# Executive Audit\n\nAll metrics grounded.',
      auditDate: 'March 15, 2026',
    });

    expect(element).toBeDefined();
    expect(element.props.agencyName).toBe('Apex Growth Partners');
    expect(element.props.clientName).toBe('Acme Health Corp');
    expect(element.props.primaryColor).toBe('#BF953F');
  });

  it('renders the executive report to PDF bytes', async () => {
    const bytes = await generateExecutiveReportPdfBytes({
      agencyName: 'Apex Growth Partners',
      clientName: 'Acme Health Corp',
      targetDomain: 'acmehealth.com',
      preparedBy: 'Luminara AI Strategy Practice',
      executiveNotes: 'Immediate remediation advised.',
      primaryColor: '#BF953F',
      markdownText: '# Executive Audit\n\nAll metrics grounded.',
      auditDate: 'March 15, 2026',
    });

    expect(Buffer.from(bytes.subarray(0, 5)).toString('utf8')).toBe('%PDF-');
    expect(bytes.byteLength).toBeGreaterThan(500);
    const text = pdfText(bytes);
    expect(text).toContain('Visibility report');
    expect(text).toContain('Executive Audit');
    expect(text).toContain('Acme Health Corp');
    expect(text).toContain('Apex Growth Partners report for Acme Health Corp');
  });

  it('handles empty or malformed markdown gracefully', () => {
    const elementEmpty = React.createElement(ExecutiveReportDocument, {
      agencyName: 'Apex Growth',
      clientName: 'Client',
      preparedBy: 'Practice',
      markdownText: '',
    });

    expect(elementEmpty).toBeDefined();
  });

  it('reads the cover facts back out of the report lead, and invents none', () => {
    const md = [
      '# Brighton Bay Realty audit',
      '',
      'Score: 6 of 9 checks passed',
      '',
      'AI answers can find the agency but cannot quote its suburbs yet.',
      '',
      '## Fixes',
      '',
      '### Add LocalBusiness schema',
      '',
      'Severity: high',
      '',
      '### Allow OAI-SearchBot',
      '',
      'Severity: medium',
      '',
      '## Site checks',
      '',
      '## Next steps',
    ].join('\n');
    const summary = briefSummary(md);
    expect(summary.title).toBe('Brighton Bay Realty audit');
    expect(summary.score).toBe('6 of 9 checks passed');
    expect(summary.verdict).toBe('AI answers can find the agency but cannot quote its suburbs yet.');
    expect(summary.fixes).toEqual([
      { title: 'Add LocalBusiness schema', severity: 'high' },
      { title: 'Allow OAI-SearchBot', severity: 'medium' },
    ]);
    expect(summary.sections).toEqual(['Fixes', 'Site checks', 'Next steps']);

    const empty = briefSummary('');
    expect(empty.score).toBe('Not measured');
    expect(empty.fixes).toEqual([]);
    expect(shade('#BF953F', 0)).toBe('#bf953f');
    expect(shade('#ffffff', 0.5)).toBe('#808080');
    expect(shade('not a colour', 0.5)).toBe('#1b1912');
  });

  it('renders the brief with a cover, stat tiles, page numbers and the label key', async () => {
    const bytes = await generateExecutiveReportPdfBytes({
      agencyName: 'Harbourline Digital',
      clientName: 'Brighton Bay Realty',
      targetDomain: 'brightonbayrealty.com.au',
      preparedBy: 'Harbourline Digital',
      primaryColor: '#1d4ed8',
      markdownText: '# Audit\n\nScore: Not measured\n\nNo live evidence.\n\n## Fixes\n\n### Add schema\n\nSeverity: critical\n',
      auditDate: '30 November 2026',
    });
    const text = pdfText(bytes);
    for (const phrase of ['Visibility report', 'FIXES FOUND', 'FIX FIRST', 'HOW TO READ THIS REPORT', 'About this report', 'Not measured']) {
      expect(text, phrase).toContain(phrase);
    }
    expect(text).toContain('No live evidence in this run.');
    expect(text).toContain('1 Critical');
    expect(text).not.toContain('{{pageNumber}}');
  });
});
