/** Monday digest built only from stored runs, findings, and pending approvals. */

export type BriefingRun = { domain: string; outcome: string };
export type BriefingFinding = { domain: string; summary: string };

export function mondayKey(ms: number): string | null {
  const date = new Date(ms);
  if (date.getUTCDay() !== 1) return null;
  return date.toISOString().slice(0, 10);
}

export function buildMondayBriefing(input: {
  weekKey: string;
  runs: readonly BriefingRun[];
  findings: readonly BriefingFinding[];
  pending: number;
}): string {
  const counts = new Map<string, number>();
  for (const run of input.runs) {
    counts.set(run.outcome, (counts.get(run.outcome) ?? 0) + 1);
  }
  const lines = [
    `Visibility briefing ${input.weekKey}`,
    `Checks: ${input.runs.length}`,
    `Baseline: ${counts.get('baseline') ?? 0}`,
    `No change: ${counts.get('no_change') ?? 0}`,
    `Changed: ${(counts.get('changed') ?? 0) + (counts.get('changed_llm_blocked') ?? 0)}`,
    `Errors: ${counts.get('error') ?? 0}`,
    `Pending approvals: ${input.pending}`,
  ];
  const findings = input.findings.slice(0, 5);
  if (findings.length === 0) {
    lines.push('Findings: none this week.');
  } else {
    lines.push('Findings:');
    for (const finding of findings) lines.push(`- ${finding.domain}: ${finding.summary}`);
  }
  lines.push('Nothing is published from this briefing. Reply /watchinbox to see what is waiting.');
  return lines.join('\n').slice(0, 3500);
}
