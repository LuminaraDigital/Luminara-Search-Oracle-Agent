import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LLM_CRAWLER_BOTS } from '../services/audit/llmCrawlerReadiness';
import { LLMS_TXT, ROBOTS_TXT } from '../worker/crawlDocuments';

/** Named in some product copy, and not in the audit list. A mention is drift. */
const OUTSIDE_THE_AUDIT = ['CCBot', 'Bytespider', 'Claude-User', 'Meta-ExternalAgent', 'Amazonbot', 'FacebookBot'];

function firstAgentGroup(robots: string): string[] {
  const agents: string[] = [];
  for (const rawLine of robots.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const match = /^User-agent:\s*(\S+)/i.exec(line);
    if (!match) break;
    agents.push(match[1]);
  }
  return agents;
}

function kotlinCanonicalBots(source: string): string[] {
  const block = /val CANONICAL_AI_BOTS[\s\S]*?listOf\(([\s\S]*?)\)/.exec(source);
  if (!block) return [];
  return [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

function mentionedBots(text: string): string[] {
  const known = [...LLM_CRAWLER_BOTS, ...OUTSIDE_THE_AUDIT];
  return known.filter((name) => text.includes(name));
}

describe('AI crawler list stays one list', () => {
  it('names the audit crawlers in robots.txt and nowhere else in that group', () => {
    const expected = [...LLM_CRAWLER_BOTS];
    expect(firstAgentGroup(ROBOTS_TXT)).toEqual(expected);
    expect(firstAgentGroup(readFileSync('public/robots.txt', 'utf8'))).toEqual(expected);
    for (const extra of OUTSIDE_THE_AUDIT) {
      expect(ROBOTS_TXT, extra).not.toContain(extra);
      expect(LLMS_TXT, extra).not.toContain(extra);
    }
  });

  it('keeps the Android matrix and the published names on the audit list', () => {
    const expected = [...LLM_CRAWLER_BOTS];
    const kotlin = readFileSync(
      'apps/android/app/src/main/kotlin/com/luminarasuite/app/core/model/EvaluationEngine.kt',
      'utf8',
    );
    expect(kotlinCanonicalBots(kotlin)).toEqual(expected);

    const listing = readFileSync('docs/play-store/STORE_LISTING.md', 'utf8');
    const paper = readFileSync('services/marketing/whitePaperSections.ts', 'utf8');
    expect(mentionedBots(listing)).toEqual(expected);
    expect(mentionedBots(paper)).toEqual(expected);
    expect(readFileSync('services/marketing/whitePaperSources.ts', 'utf8')).not.toContain('10-bot');
    expect(readFileSync('docs/ANDROID_IMPLEMENTATION_PLAN.md', 'utf8')).not.toContain('10-bot');
  });
});
