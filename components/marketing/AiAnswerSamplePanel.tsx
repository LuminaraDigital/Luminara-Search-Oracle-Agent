import React from 'react';
import type { AiAnswerSample, AiSamplePrompt } from '../../services/audit/aiAnswerSample';
import { EvidenceGlyph } from './EvidenceGlyph';

function sampleHeadline(sample: Extract<AiAnswerSample, { status: 'measured' }>): string {
  if (sample.named) return 'The agency name or domain appears in this sample.';
  if (sample.namesake) return 'This sample found a different business that shares the name, not this one.';
  if (sample.siteIsSource) return 'Your site was a source. The sample does not name this business.';
  return 'The agency name and domain do not appear in this sample.';
}

function rowLine(row: AiSamplePrompt): string {
  if (row.named) return 'Named in this answer.';
  if (row.namesake && row.siteIsSource) {
    return 'This answer is about a different business that shares the name. Your site was a source.';
  }
  if (row.namesake) return 'This answer is about a different business that shares the name.';
  if (row.siteIsSource) return 'Your site was a source.';
  return 'Not named in this answer.';
}

/** An answer about another business is not shown, so its text and sources are never read as yours. */
function rowEvidence(row: AiSamplePrompt): string {
  if (!row.answer) return 'Its text and sources are left out because they are not about this site.';
  return `Other domains cited: ${row.citedDomains.length > 0 ? row.citedDomains.join(', ') : 'none'}`;
}

/**
 * The free check's one live sample: answers from live web search, which is what the Search
 * results chip reports. The label is the measurement. Chips for specific AI products stay
 * Not measured beside this, because the free check never asks them.
 */
export const AiAnswerSamplePanel: React.FC<{
  sample: AiAnswerSample;
  tone?: 'ink' | 'night';
}> = ({ sample, tone = 'ink' }) => {
  const night = tone === 'night';
  const ink = night ? 'text-white' : 'text-[var(--color-ink)]';
  const muted = night ? 'text-gray-300' : 'text-[var(--color-ink-2)]';
  const shell = night
    ? 'glass-morphism rounded-xl border border-gold/30 p-4 space-y-3'
    : 'space-y-3 border-b border-[var(--color-rule)] pb-4';
  const measured = sample.status === 'measured';

  return (
    <section className={shell} aria-label="AI answer sample">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={night ? 'text-sm font-bold text-gold-light' : 'lx-eyebrow'}>Does live web search name this agency?</p>
        <p className={`inline-flex items-center gap-1.5 text-[12px] ${measured ? 'text-gold-light' : muted}`}>
          <EvidenceGlyph state={measured ? 'Measured' : 'Not measured'} />
          {sample.label}
        </p>
      </div>
      {measured ? (
        <>
          <p className={`text-sm ${ink}`}>{sampleHeadline(sample)}</p>
          <ul className="m-0 list-none space-y-3 p-0">
            {sample.prompts.map((row) => (
              <li key={row.prompt} className="space-y-1">
                <p className={`text-xs ${muted}`}>Asked: {row.prompt}</p>
                {row.answer && <p className={`text-sm whitespace-pre-wrap ${ink}`}>{row.answer}</p>}
                <p className={`text-xs ${muted}`}>
                  {rowLine(row)} {rowEvidence(row)}
                </p>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className={`text-sm ${muted}`}>{sample.reason}</p>
      )}
      <p className={`text-xs ${muted}`}>{sample.nextStep}</p>
    </section>
  );
};
