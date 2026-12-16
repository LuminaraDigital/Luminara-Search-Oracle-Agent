/**
 * Client proof report (MK-P, the WDL8 monthly report).
 * Pure assembly from stored rows. Every number carries the id of the row it came from.
 * No row means "not_measured". Nothing here estimates, rounds up, or turns a change into a percentage.
 * Wording is "observed change", never "caused".
 */

export type ProofLabel = 'measured' | 'not_measured';

export type ProofReading = {
  value: number;
  /** Null only when the stored snapshot row is gone (history keeps the latest 200 per kind). */
  measuredAt: number | null;
  rowId: string;
};

export type ProofFollowUp = {
  id: string;
  horizonDays: number;
  status: 'pending' | 'measured' | 'not_measured';
  dueAt: number;
  before: ProofReading | null;
  after: ProofReading | null;
  observedChange: number | null;
  source: string;
};

export type ProofOutcome = {
  id: string;
  title: string;
  kind: string;
  metric: string;
  status: string;
  label: ProofLabel;
  before: ProofReading | null;
  after: ProofReading | null;
  observedChange: number | null;
  followUps: ProofFollowUp[];
};

export type ProofDecision = {
  id: string;
  title: string;
  weekKey: string;
  status: string;
  createdAt: number;
};

export type ProofAsset = {
  id: string;
  decisionId: string | null;
  kind: string;
  title: string;
  status: string;
};

export type ProofGscReading = {
  rowId: string;
  siteUrl: string;
  startDate: string;
  /** Last day Google reported. The data lags the fetch by 2 to 3 days. */
  endDate: string;
  measuredAt: number;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

export type ProofGsc =
  | { state: 'off' }
  | { state: 'not_measured'; reason: string }
  | {
      state: 'measured';
      latest: ProofGscReading;
      previous: ProofGscReading | null;
      clicksChange: number | null;
      impressionsChange: number | null;
    };

export type ProofReport = {
  version: 1;
  project: { id: string; name: string; domain: string };
  periodStart: number;
  periodEnd: number;
  generatedAt: number;
  decisions: ProofDecision[];
  assets: ProofAsset[];
  outcomes: ProofOutcome[];
  gsc: ProofGsc;
  /** Every stored row id any number in this report came from. */
  traceIds: string[];
};

export type OutcomeInput = {
  id: string;
  title: string;
  kind: string;
  metric: string;
  status: string;
  beforeSnapshotId: string | null;
  afterSnapshotId: string | null;
  beforeValue: number | null;
  afterValue: number | null;
  lift: number | null;
  dataLabel: string;
};

export type FollowUpInput = {
  id: string;
  outcomeId: string;
  horizonDays: number;
  status: string;
  dueAt: number;
  beforeValue: number | null;
  afterValue: number | null;
  delta: number | null;
  baselineSnapshotId: string | null;
  followupSnapshotId: string | null;
  baselineMeasuredAt: number | null;
  measuredAt: number | null;
  sourceRef: string;
};

export type ProofReportInput = {
  project: { id: string; name: string; domain: string };
  periodStart: number;
  periodEnd: number;
  generatedAt: number;
  decisions: ProofDecision[];
  assets: ProofAsset[];
  outcomes: OutcomeInput[];
  followUps: FollowUpInput[];
  /** Snapshot id to measured_at, for the snapshots the outcomes point at. */
  snapshotTimes: Record<string, number>;
  gscEnabled: boolean;
  /** Newest first. */
  gscRows: ProofGscReading[];
};

function finite(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function reading(value: number | null, rowId: string | null, measuredAt: number | null | undefined): ProofReading | null {
  if (!finite(value) || !rowId) return null;
  return { value, rowId, measuredAt: finite(measuredAt) ? measuredAt : null };
}

function followUpView(row: FollowUpInput): ProofFollowUp {
  const measured = row.status === 'measured';
  const before = measured ? reading(row.beforeValue, row.baselineSnapshotId, row.baselineMeasuredAt) : null;
  const after = measured ? reading(row.afterValue, row.followupSnapshotId, row.measuredAt) : null;
  const ok = before !== null && after !== null && finite(row.delta);
  const status = row.status === 'measured' && !ok ? 'not_measured' : row.status;
  return {
    id: row.id,
    horizonDays: row.horizonDays,
    status: status === 'pending' || status === 'measured' ? status : 'not_measured',
    dueAt: row.dueAt,
    before: ok ? before : null,
    after: ok ? after : null,
    observedChange: ok ? row.delta : null,
    source: ok ? row.sourceRef : '',
  };
}

function outcomeView(row: OutcomeInput, snapshotTimes: Record<string, number>, followUps: FollowUpInput[]): ProofOutcome {
  const before = reading(row.beforeValue, row.beforeSnapshotId, row.beforeSnapshotId ? snapshotTimes[row.beforeSnapshotId] : null);
  const after = reading(row.afterValue, row.afterSnapshotId, row.afterSnapshotId ? snapshotTimes[row.afterSnapshotId] : null);
  const measured = row.dataLabel === 'measured' && before !== null && after !== null && finite(row.lift);
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    metric: row.metric,
    status: row.status,
    label: measured ? 'measured' : 'not_measured',
    before: measured ? before : null,
    after: measured ? after : null,
    observedChange: measured ? row.lift : null,
    followUps: followUps.filter((item) => item.outcomeId === row.id).map(followUpView),
  };
}

function gscSection(input: ProofReportInput): ProofGsc {
  if (!input.gscEnabled) return { state: 'off' };
  const [latest, previous] = input.gscRows;
  if (!latest) return { state: 'not_measured', reason: 'No Search Console reading is stored for this project yet.' };
  const prior = previous && previous.siteUrl === latest.siteUrl && previous.endDate < latest.startDate ? previous : null;
  return {
    state: 'measured',
    latest,
    previous: prior,
    clicksChange: prior ? latest.clicks - prior.clicks : null,
    impressionsChange: prior ? latest.impressions - prior.impressions : null,
  };
}

export function assembleProofReport(input: ProofReportInput): ProofReport {
  const outcomes = input.outcomes.map((row) => outcomeView(row, input.snapshotTimes, input.followUps));
  const gsc = gscSection(input);
  const trace = new Set<string>();
  for (const outcome of outcomes) {
    for (const item of [outcome.before, outcome.after]) if (item) trace.add(item.rowId);
    for (const followUp of outcome.followUps) {
      trace.add(followUp.id);
      for (const item of [followUp.before, followUp.after]) if (item) trace.add(item.rowId);
    }
    trace.add(outcome.id);
  }
  if (gsc.state === 'measured') {
    trace.add(gsc.latest.rowId);
    if (gsc.previous) trace.add(gsc.previous.rowId);
  }
  return {
    version: 1,
    project: input.project,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    generatedAt: input.generatedAt,
    decisions: input.decisions,
    assets: input.assets,
    outcomes,
    gsc,
    traceIds: [...trace].sort(),
  };
}

function day(ts: number | null): string {
  return ts !== null && Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : 'date not stored';
}

function signed(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return rounded > 0 ? `+${text}` : text;
}

function clean(text: string): string {
  return text.replace(/[\r\n|]+/g, ' ').replace(/\u2014/g, '-').trim();
}

function readingText(item: ProofReading): string {
  return `${item.value} (measured ${day(item.measuredAt)})`;
}

/** Markdown for the existing share link and print path. Same facts as the JSON report. */
export function renderProofReportMarkdown(report: ProofReport, brandName: string): string {
  const lines: string[] = [];
  lines.push(`# Progress report: ${clean(report.project.name)}`);
  lines.push('');
  lines.push(`Prepared by ${clean(brandName)} for ${clean(report.project.domain)}. Period ${day(report.periodStart)} to ${day(report.periodEnd)}. Generated ${day(report.generatedAt)}.`);
  lines.push('');
  lines.push('Every number below comes from a stored reading and shows the date it was measured. "Observed change" means the reading moved between two checks. It does not say what caused the move. A line that says not measured had no reading.');
  lines.push('');
  lines.push('## Decision taken');
  if (report.decisions.length === 0) lines.push('No decision was recorded in this period.');
  for (const item of report.decisions) lines.push(`- ${clean(item.title)} (week ${item.weekKey}, ${item.status}, saved ${day(item.createdAt)})`);
  lines.push('');
  lines.push('## Prepared assets');
  if (report.assets.length === 0) lines.push('No prepared asset was recorded in this period.');
  for (const item of report.assets) lines.push(`- ${clean(item.title)} (${item.kind}, ${item.status})`);
  lines.push('');
  lines.push('## Readings before and after');
  if (report.outcomes.length === 0) lines.push('No action was tracked in this period.');
  for (const outcome of report.outcomes) {
    lines.push(`### ${clean(outcome.title)}`);
    if (outcome.label === 'measured' && outcome.before && outcome.after && outcome.observedChange !== null) {
      lines.push(`- Before: ${readingText(outcome.before)}`);
      lines.push(`- After: ${readingText(outcome.after)}`);
      lines.push(`- Observed change: ${signed(outcome.observedChange)}`);
    } else {
      lines.push('- Not measured: there is no pair of readings for this action yet.');
    }
    for (const followUp of outcome.followUps) {
      if (followUp.status === 'measured' && followUp.before && followUp.after && followUp.observedChange !== null) {
        lines.push(`- ${followUp.horizonDays}-day follow-up: ${followUp.before.value} to ${followUp.after.value}. Observed change ${signed(followUp.observedChange)}. Baseline ${day(followUp.before.measuredAt)}, follow-up ${day(followUp.after.measuredAt)}.`);
      } else if (followUp.status === 'pending') {
        lines.push(`- ${followUp.horizonDays}-day follow-up: pending, due ${day(followUp.dueAt)}.`);
      } else {
        lines.push(`- ${followUp.horizonDays}-day follow-up: not measured.`);
      }
    }
  }
  if (report.gsc.state !== 'off') {
    lines.push('');
    lines.push('## Google Search Console');
    if (report.gsc.state === 'not_measured') {
      lines.push(`Not measured. ${report.gsc.reason}`);
    } else {
      const { latest, previous } = report.gsc;
      lines.push(`Latest reading covers ${latest.startDate} to ${latest.endDate} and was fetched ${day(latest.measuredAt)}. Google reports this data 2 to 3 days late.`);
      lines.push(`- Clicks: ${latest.clicks}`);
      lines.push(`- Impressions: ${latest.impressions}`);
      lines.push(`- Average position: ${Math.round(latest.position * 10) / 10}`);
      if (previous && report.gsc.clicksChange !== null && report.gsc.impressionsChange !== null) {
        lines.push(`- Earlier reading ${previous.startDate} to ${previous.endDate}: ${previous.clicks} clicks, ${previous.impressions} impressions.`);
        lines.push(`- Observed change in clicks: ${signed(report.gsc.clicksChange)}. Observed change in impressions: ${signed(report.gsc.impressionsChange)}.`);
      } else {
        lines.push('- Earlier reading: not measured.');
      }
    }
  }
  return lines.join('\n');
}
