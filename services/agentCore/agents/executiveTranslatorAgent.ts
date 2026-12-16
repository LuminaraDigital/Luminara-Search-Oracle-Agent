/**
 * Executive Translator Agent: Plain-English & ROI Specialist
 * 
 * CrewAI Role: Executive Communicator
 * Goal: Translate technical findings and schema gaps into an 8th-grade
 * reading level plain-English briefing for non-developers.
 *
 * The brief states counts this run collected and the steps it suggests. It does not
 * print a score out of 100, name a platform the run did not query, or say what the
 * steps will cause.
 */

import { readableStem } from '../../audit/brandName';
import { MIN_WORDS } from '../../audit/ruleDefinitions';
import { AgentActivityEvent, AuditFinding, CodeRemediationPatch } from '../types';
import { BusinessDNA } from '../../../types';
import { HEALTH_CHECKS, measuredCheckLine, resolveCheckCounts } from '../auditEvidenceGate';
import { crawlerFixes, crawlerFixNote, type CrawlerCheckRow } from '../../audit/crawlerFixes';

/**
 * Counts of the live web search rows this run collected.
 * The brief quotes the two counts. It never turns them into a share of AI answers.
 */
export interface WebMentionCounts {
  mentioned: number;
  total: number;
}

/** How many of the site checks passed, failed, or were not measured. */
export interface SiteCheckCounts {
  passed: number;
  total: number;
  failed?: number;
  unmeasured?: number;
}

/**
 * The step the brief lists for each site check, shown only when that check failed.
 * A step says what the check found and what to do. It does not say what will follow.
 */
const STEP_FOR_FAILED_CHECK: Record<(typeof HEALTH_CHECKS)[number]['findingId'], string> = {
  'finding-zero-citations':
    '**Say plainly what you offer:** None of the web results this run collected mention your brand. Publish one page under your brand name that states what you offer and who it is for.',
  'finding-schema-org':
    '**Add a business identity tag:** No business identity tag was found on the pages this run read. Add the generated business identity tag to your website header. It states who you are and what you do in a form machines read.',
  'finding-deprecated-howto':
    '**Remove the HowTo markup:** Your pages carry HowTo schema, which the playbook marks as deprecated.',
  'finding-thin-content':
    `**Write fuller answers on thin pages:** At least one page this run read has fewer than ${MIN_WORDS} words. Add clear, 2-to-3 sentence answers to the questions your buyers ask before buying.`,
};

/** Two whole numbers that can be "count of total". Anything else is treated as not measured. */
function validCount(count: number, total: number): boolean {
  return Number.isInteger(count) && Number.isInteger(total) && total > 0 && count >= 0 && count <= total;
}

/** " 1 check was not measured." style tail, or nothing when every check ran. */
function notMeasuredNote(count: number): string {
  return count > 0 ? ` ${count} ${count === 1 ? 'check was' : 'checks were'} not measured.` : '';
}

/**
 * Counts the AI crawler rows on the card. It stays a separate sentence: shares and reports
 * parse the "N of M checks passed" site-check sentence, so this one must not match it.
 */
function crawlerCountLine(rows: readonly CrawlerCheckRow[]): string {
  if (rows.length === 0) return '';
  const passed = rows.filter((row) => row.status === 'pass').length;
  const failed = rows.filter((row) => row.status === 'fail').length;
  const unmeasured = rows.length - passed - failed;
  if (unmeasured === rows.length) return ' AI crawler checks were not measured.';
  const tail = `${failed > 0 ? `, ${failed} failed` : ''}${unmeasured > 0 ? `, ${unmeasured} not measured` : ''}`;
  return ` AI crawler checks: ${passed} of ${rows.length} passed${tail}.`;
}

export class ExecutiveTranslatorAgent {
  public readonly name = 'Executive Translator';
  public readonly role = 'executive_translator';

  public async execute(
    domain: string,
    healthChecks: SiteCheckCounts | null,
    webMentions: WebMentionCounts | null,
    findings: AuditFinding[],
    patches: CodeRemediationPatch[],
    dna: BusinessDNA | null | undefined,
    emit: (event: AgentActivityEvent) => void,
    displayName?: string | null,
    crawlerChecks?: readonly CrawlerCheckRow[] | null,
  ): Promise<string> {
    emit({
      id: `exec-start-${Date.now()}`,
      timestamp: Date.now(),
      agentRole: 'executive_translator',
      agentName: this.name,
      phase: 'synthesizing_brief',
      message: 'Translating technical findings into an 8th-grade plain English executive summary…',
      status: 'running',
    });

    const brandName = displayName || dna?.name || readableStem(domain);
    const critical = findings.filter((f) => f.severity === 'critical');
    const criticalCount = critical.length;
    // Counts that cannot be a count are treated as not measured.
    const checks = healthChecks != null && validCount(healthChecks.passed, healthChecks.total) ? healthChecks : null;
    const buckets = checks ? resolveCheckCounts(checks) : null;
    const healthKnown = buckets != null;
    const failed = buckets?.failed ?? 0;
    const unchecked = buckets?.unmeasured ?? 0;
    const mentions = webMentions != null && validCount(webMentions.mentioned, webMentions.total) ? webMentions : null;
    const citationKnown = mentions != null;
    const checksPhrase = buckets ? `**${measuredCheckLine(buckets)}**` : '';
    const mentionPhrase = mentions
      ? `**mentioned in ${mentions.mentioned} of ${mentions.total} web results**`
      : '';
    const scoreLine = healthKnown && citationKnown
      ? `Right now, ${checksPhrase} this run, and your brand is ${mentionPhrase} this run collected.`
      : healthKnown
        ? `Right now, ${checksPhrase} this run. Citation rate was not measured.`
        : citationKnown
          ? `Right now, your brand is ${mentionPhrase} this run collected. The site checks were not measured.`
          : 'Right now, the site checks and citation rate were not measured. Search or page providers did not return evidence for this run.';
    // Failed AI crawler rows get a step and a takeaway, so "4 of 4 checks passed" never sits
    // above a FAIL row with nothing to fix. Optional ai.txt gets a step but is never "needed".
    const crawlerFixList = crawlerFixes(crawlerChecks);
    const crawlerNote = crawlerFixNote(crawlerFixList);
    const failedTakeaway = `${failed} ${failed === 1 ? 'check failed' : 'checks failed'}.${notMeasuredNote(unchecked)}`;
    const takeaway = criticalCount > 0
      ? `⚠️ **The Big Takeaway:** This run found ${criticalCount} critical ${criticalCount === 1 ? 'gap' : 'gaps'}: ${critical.map((f) => f.title).join('; ')}.`
      : healthKnown && failed > 0
        ? `**The takeaway:** ${failedTakeaway}${crawlerNote}`
        : crawlerNote
          ? `**The takeaway:**${crawlerNote}${notMeasuredNote(unchecked)}`
          : healthKnown && unchecked === 0
            ? `✅ **The Big Takeaway:** None of the checks this run made found a critical gap.`
            : healthKnown
              ? `**The takeaway:**${notMeasuredNote(unchecked)}`
              : '**The takeaway:** This run did not measure enough page or search evidence to judge the site.';

    // Page-check steps and crawler fixes are counted apart, matching the two sentences above.
    const pageSteps = HEALTH_CHECKS
      .filter((check) => findings.some((f) => f.id === check.findingId))
      .map((check) => {
        const finding = findings.find((item) => item.id === check.findingId);
        const evidence = finding?.howWeKnowItFailed?.trim();
        const step = STEP_FOR_FAILED_CHECK[check.findingId];
        return evidence ? `${step} ${evidence}` : step;
      });
    const crawlerSteps = crawlerFixList.map((fix) => `**${fix.title}:** ${fix.detail}`);
    const steps = pageSteps.concat(crawlerSteps);
    const pageHeading = pageSteps.length === 1
      ? '1 step for the page check that failed'
      : `${pageSteps.length} steps for the page checks that failed`;
    const crawlerHeading = crawlerSteps.length === 1 ? '1 crawler fix' : `${crawlerSteps.length} crawler fixes`;
    const stepHeading = pageSteps.length > 0 && crawlerSteps.length > 0
      ? `#### ${pageHeading}, plus ${crawlerHeading}:`
      : pageSteps.length > 0
        ? `#### ${pageHeading}:`
        : `#### ${crawlerHeading}:`;
    const listedFix = findings.some((finding) => !finding.id.endsWith('-unmeasured'));
    const stepLines = steps.length > 0
      ? [
          stepHeading,
          ...steps.map((step, index) => `${index + 1}. ${step}`),
          '',
          '*Bottom Line:* These are the steps the failed checks point to. This run did not measure what they will change.',
        ]
      : [
          !buckets
            ? 'The site checks were not measured, so there are no steps to list.'
            : buckets.passed === buckets.total && failed === 0 && unchecked === 0
              ? `All ${buckets.total} checks this run made passed, so there are no steps to list.`
              : listedFix
                ? ''
                : unchecked > 0 && failed === 0
                  ? 'The checks that were not measured have no steps to list.'
                  : 'There are no steps to list for this run.',
        ].filter((line) => line.length > 0);

    const sections = [
      `### What This Means For ${brandName}`,
      '',
      `${scoreLine}${crawlerCountLine(crawlerChecks || [])}`,
      '',
      takeaway,
      '',
      ...stepLines,
    ];

    const brief = sections.join('\n');

    const measuredBrief = healthKnown || citationKnown;
    emit({
      id: `exec-done-${Date.now()}`,
      timestamp: Date.now(),
      agentRole: 'executive_translator',
      agentName: this.name,
      phase: 'synthesis_complete',
      message: measuredBrief
        ? 'Executive brief compiled from the counts this run measured.'
        : 'Executive brief compiled. Counts were not measured.',
      status: 'completed',
      confidenceScore: measuredBrief ? 0.98 : undefined,
    });

    return brief;
  }
}

export const executiveTranslatorAgent = new ExecutiveTranslatorAgent();
