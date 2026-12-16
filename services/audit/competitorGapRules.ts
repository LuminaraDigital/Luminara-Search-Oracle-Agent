/**
 * MK-2b: which questions AI answers settle with a rival and not with the business.
 * Pure rules over stored answer samples. Nothing here calls a model or a search engine.
 *
 * A topic is one buyer question. It becomes a gap when:
 *   1. the newest stored sample for that question did not cite the business, and
 *   2. enough samples cited a rival: a competitor saved in Business DNA (1 sample is enough,
 *      the owner named them), or a frequently cited site (a domain cited in the answers to at
 *      least 2 different questions that did not cite the business; 2 samples are needed).
 * Severity comes from how many samples back the gap: 1 is low, 2 to 3 is medium, 4 or more is high.
 */

export const MIN_SAMPLES_KNOWN_COMPETITOR = 1;
export const MIN_SAMPLES_FREQUENT_SITE = 2;
/** A site is "frequently cited" when it shows up under this many different questions. */
export const FREQUENT_SITE_MIN_QUESTIONS = 2;

export type GapSample = {
  id: string;
  query: string;
  citedDomains: string[];
  /** The answer cited the business's own site. */
  businessCited: boolean;
  answeredAt: number;
  provider: string;
};

export type CompetitorGap = {
  query: string;
  topicKey: string;
  sampleIds: string[];
  /** Competitors saved in Business DNA that were cited. */
  competitors: string[];
  /** Cited sites that repeat across questions but are not in Business DNA. */
  frequentSites: string[];
  evidenceCount: number;
  severity: 'low' | 'medium' | 'high';
  latestAt: number;
  provider: string;
};

export function gapHost(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .toLowerCase();
}

export function topicKey(query: string): string {
  return query.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function gapSeverity(evidenceCount: number): CompetitorGap['severity'] {
  if (evidenceCount >= 4) return 'high';
  if (evidenceCount >= 2) return 'medium';
  return 'low';
}

export function citesBusiness(sample: GapSample, own: string): boolean {
  return sample.businessCited || sample.citedDomains.some((domain) => gapHost(domain) === own);
}

export function deriveGaps(input: {
  samples: readonly GapSample[];
  ownDomain: string;
  /** Domains from saved Business DNA. */
  competitors: readonly string[];
}): CompetitorGap[] {
  const own = gapHost(input.ownDomain);
  const known = new Set(input.competitors.map(gapHost).filter((host) => host && host !== own));
  const topics = new Map<string, GapSample[]>();
  for (const sample of input.samples) {
    const key = topicKey(sample.query);
    if (key) topics.set(key, [...(topics.get(key) || []), sample]);
  }

  const questionsPerSite = new Map<string, Set<string>>();
  for (const [key, rows] of topics) {
    for (const row of rows) {
      if (citesBusiness(row, own)) continue;
      for (const raw of row.citedDomains) {
        const host = gapHost(raw);
        if (!host || host === own) continue;
        questionsPerSite.set(host, (questionsPerSite.get(host) || new Set()).add(key));
      }
    }
  }
  const frequent = new Set(
    [...questionsPerSite]
      .filter(([host, questions]) => !known.has(host) && questions.size >= FREQUENT_SITE_MIN_QUESTIONS)
      .map(([host]) => host),
  );

  const gaps: CompetitorGap[] = [];
  for (const [key, rows] of topics) {
    const newest = rows.reduce((a, b) => (b.answeredAt > a.answeredAt ? b : a));
    if (citesBusiness(newest, own)) continue;
    const counted = rows.filter((row) => !citesBusiness(row, own));
    const competitors = new Set<string>();
    const frequentSites = new Set<string>();
    const evidence: GapSample[] = [];
    for (const row of counted) {
      const hosts = row.citedDomains.map(gapHost);
      const rivals = hosts.filter((host) => known.has(host) || frequent.has(host));
      if (rivals.length === 0) continue;
      evidence.push(row);
      for (const host of rivals) (known.has(host) ? competitors : frequentSites).add(host);
    }
    const needed = competitors.size > 0 ? MIN_SAMPLES_KNOWN_COMPETITOR : MIN_SAMPLES_FREQUENT_SITE;
    if (evidence.length < needed) continue;
    evidence.sort((a, b) => b.answeredAt - a.answeredAt || a.id.localeCompare(b.id));
    gaps.push({
      query: newest.query,
      topicKey: key,
      sampleIds: evidence.map((row) => row.id),
      competitors: [...competitors].sort(),
      frequentSites: [...frequentSites].sort(),
      evidenceCount: evidence.length,
      severity: gapSeverity(evidence.length),
      latestAt: evidence[0].answeredAt,
      provider: evidence[0].provider,
    });
  }
  return gaps.sort((a, b) => b.evidenceCount - a.evidenceCount || a.topicKey.localeCompare(b.topicKey));
}

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The one line a finding shows: which AI answer cited whom, and when. */
export function gapSummary(gap: CompetitorGap, ownDomain: string): string {
  const who = [
    gap.competitors.length ? `${gap.competitors.length === 1 ? 'competitor' : 'competitors'} ${gap.competitors.join(', ')}` : '',
    gap.frequentSites.length ? `${gap.frequentSites.length === 1 ? 'frequently cited site' : 'frequently cited sites'} ${gap.frequentSites.join(', ')}` : '',
  ].filter(Boolean).join(' and ');
  const answers = gap.evidenceCount === 1 ? `A ${gap.provider} answer` : `${gap.evidenceCount} ${gap.provider} answers`;
  return `${answers} to "${gap.query}" cited ${who}, not ${gapHost(ownDomain)} (latest ${isoDay(gap.latestAt)}).`;
}

export function gapTitle(gap: CompetitorGap): string {
  const first = gap.competitors[0] || gap.frequentSites[0] || '';
  const rivals = gap.competitors.length + gap.frequentSites.length;
  const name = rivals > 1 ? `${first} and ${rivals - 1} more` : first;
  return `AI answers cite ${name} for "${gap.query}", not you`.slice(0, 240);
}
