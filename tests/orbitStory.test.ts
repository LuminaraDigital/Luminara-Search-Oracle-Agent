/**
 * The Work panel as a story (stage only): the audit's events grouped under its four steps, each
 * with a sentence built from those events, one relative time, and the raw lines behind
 * "Show detail". Log rows never loop an animation, and no Orbit screen has more than one.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentActivityEvent, AgentRole } from '../services/agentCore/types';
import { STEP_LABELS, workLines } from '../components/orbit/orbitActivity';
import { chapterSummary, chapters, relativeTime } from '../components/orbit/orbitStory';

afterEach(() => { vi.useRealTimers(); });

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
let seq = 0;
function ev(agentRole: AgentRole, message: string, over: Partial<AgentActivityEvent> = {}): AgentActivityEvent {
  seq += 1;
  return { id: `e${seq}`, timestamp: T0 + seq * 1000, agentRole, agentName: agentRole, phase: 'executing', message, status: 'completed', ...over };
}

/** A run that reaches every step: reading, web search, crawler files, writing fixes. */
function run(): AgentActivityEvent[] {
  return [
    ev('scout', 'Opening acme.com'),
    ev('scout', 'Read 3 pages', { evidenceSnippet: 'Home, About, Contact' }),
    ev('serp_radar', 'Web search for your brand'),
    ev('serp_radar', 'One search provider did not answer', { status: 'failed' }),
    ev('playbook_auditor', 'Checking robots.txt and llms.txt'),
    ev('remediation_architect', 'Writing your fixes'),
  ];
}

describe('chapters come from the audit\'s own events', () => {
  it('every line carries the step the run had reached when it arrived', () => {
    expect(workLines(run()).map((l) => l.step)).toEqual([0, 0, 1, 1, 2, 3]);
  });

  it('the four steps, in order, each holding the lines that arrived on it', () => {
    const story = chapters(run(), 'running');
    expect(story.map((c) => c.label)).toEqual([...STEP_LABELS]);
    expect(story.map((c) => c.lines.map((l) => l.text))).toEqual([
      ['Opening acme.com', 'Read 3 pages'],
      ['Web search for your brand', 'One search provider did not answer'],
      ['Checking robots.txt and llms.txt'],
      ['Writing your fixes'],
    ]);
    expect(story.map((c) => c.state)).toEqual(['done', 'done', 'done', 'now']);
    // One time per chapter: when its latest event arrived.
    expect(story.map((c) => c.at)).toEqual(story.map((c) => c.lines[c.lines.length - 1].at));
  });

  it('a summary is counted and quoted from the events: who, how many, failures, evidence, the latest message', () => {
    const story = chapters(run(), 'running');
    expect(story[0].summary).toBe('Auditor sent 2 updates (1 with evidence), the latest "Read 3 pages"');
    expect(story[1].summary).toBe('Auditor sent 2 updates (1 failed), the latest "One search provider did not answer"');
    expect(story[2].summary).toBe('Auditor sent one update: "Checking robots.txt and llms.txt"');
    expect(story[3].summary).toBe('Fixer sent one update: "Writing your fixes"');
    // Change the events and the sentence follows; nothing in it comes from anywhere else.
    const lines = workLines([ev('scout', 'First'), ev('remediation_architect', 'Second', { status: 'failed', evidenceSnippet: 'x' }), ev('scout', 'Third')]);
    expect(chapterSummary(lines)).toBe('Auditor and Fixer sent 3 updates (1 failed, 1 with evidence), the latest "Third"');
    // A long message is quoted from its start and cut at a word; the whole line is behind "Show detail".
    const long = `Read the page ${'and another page '.repeat(20)}`.trim();
    const cut = chapterSummary(workLines([ev('scout', long)]));
    expect(cut).toMatch(/^Auditor sent one update: "Read the page and another page .*…"$/);
    expect(cut.length).toBeLessThan(180);
    expect(long.startsWith(cut.slice(cut.indexOf('"') + 1, -2))).toBe(true);
    const words = chapterSummary(lines).replace(/"[^"]*"/, '').match(/[A-Za-z]+/g) ?? [];
    expect(words.filter((w) => !['Auditor', 'and', 'Fixer', 'sent', 'updates', 'failed', 'with', 'evidence', 'the', 'latest'].includes(w))).toEqual([]);
  });

  it('a step with no events says so and never borrows a sentence; an unreached step has none', () => {
    const start = chapters([], 'running');
    expect(start.map((c) => c.state)).toEqual(['now', 'todo', 'todo', 'todo']);
    expect(start.map((c) => c.summary)).toEqual(['No update has arrived for this step yet.', null, null, null]);
    expect(start.every((c) => c.at === null)).toBe(true);
    // The run jumped from reading straight to the crawler files: the search step has no lines.
    const skipped = chapters([ev('scout', 'Opening acme.com'), ev('playbook_auditor', 'Checking robots.txt')], 'running');
    expect(skipped.map((c) => c.state)).toEqual(['done', 'done', 'now', 'todo']);
    expect(skipped[1].summary).toBe('No updates arrived for this step.');
    // A report whose events never named the last step: every step is done, and the silent ones say so.
    const short = chapters([ev('scout', 'Opening acme.com')], 'report');
    expect(short.map((c) => c.state)).toEqual(['done', 'done', 'done', 'done']);
    expect(short.slice(1).map((c) => c.summary)).toEqual(Array(3).fill('No updates arrived for this step.'));
    // A run that ended without a report stopped on the step it had reached.
    const stopped = chapters([ev('scout', 'Opening acme.com'), ev('serp_radar', 'Web search for your brand')], 'no_report');
    expect(stopped.map((c) => c.state)).toEqual(['done', 'stopped', 'todo', 'todo']);
    expect(chapters(run(), 'report').map((c) => c.state)).toEqual(['done', 'done', 'done', 'done']);
  });

  it('relative time: one phrase, never a clock time', () => {
    expect(relativeTime(T0, T0 + 5_000)).toBe('just now');
    expect(relativeTime(T0, T0 - 5_000)).toBe('just now');
    expect(relativeTime(T0, T0 + 50_000)).toBe('1 min ago');
    expect(relativeTime(T0, T0 + 12 * 60_000)).toBe('12 min ago');
    expect(relativeTime(T0, T0 + 3 * 3_600_000)).toBe('3 hr ago');
    expect(relativeTime(T0, T0 + 3 * 86_400_000)).not.toMatch(/ago|:/);
  });
});

describe('the Work panel tells it as chapters with the stage on', () => {
  async function panel(stage: boolean, events = run(), phase: 'running' | 'report' = 'running') {
    vi.useFakeTimers();
    // Five minutes after the run's last event (its events are seconds apart).
    vi.setSystemTime(Math.max(T0, ...events.map((e) => e.timestamp)) + 5 * 60_000);
    const { WorkBody } = await import('../components/orbit/WorkPanel');
    return renderToStaticMarkup(createElement(WorkBody, { events, phase, url: 'acme.com', stage: stage ? { animate: false } : undefined }));
  }

  it('four chapters, each with its sentence, and the raw lines behind "Show detail"', async () => {
    const html = await panel(true);
    expect(html.match(/<li class="ob-chapter ob-chapter--/g)).toHaveLength(4);
    for (const label of STEP_LABELS) expect(html).toContain(`<h3 class="ob-chapter-title">${label}<span class="ob-sr"> (`);
    expect(html).toContain('<p class="ob-chapter-sum">Auditor sent 2 updates (1 with evidence), the latest &quot;Read 3 pages&quot;</p>');
    expect(html.match(/<details class="ob-chapter-detail"><summary><span class="ob-when-closed">Show detail<\/span>/g)).toHaveLength(4);
    // Every raw line is inside a closed "Show detail", not loose in the panel.
    const outside = html.replace(/<details[\s\S]*?<\/details>/g, '');
    expect(outside).not.toContain('ob-line');
    expect(outside).not.toContain('Opening acme.com');
    expect(html).not.toContain('<details class="ob-chapter-detail" open');
    // The old steps list is the chapters now.
    expect(html).not.toContain('ob-steps');
  });

  it('one relative time per chapter, and no clock time on any line', async () => {
    const html = await panel(true);
    expect(html.match(/<time /g)).toHaveLength(4);
    expect(html.match(/<time class="ob-chapter-time" dateTime="[^"]+">5 min ago<\/time>/gi)).toHaveLength(4);
    expect(html).not.toContain('ob-time"');
    expect(html.replace(/dateTime="[^"]*"/gi, '')).not.toMatch(/\d{1,2}:\d{2}/);
    // A step with no events has no time at all.
    expect((await panel(true, [])).match(/<time /g)).toBeNull();
  });

  it('lines carry a small still mark, not a crew character, and a failed line says so in words', async () => {
    const html = await panel(true);
    expect(html.match(/<span class="ob-line-mark ob-line-mark--(auditor|fixer)" aria-hidden="true"><\/span>/g)).toHaveLength(6);
    expect(html).toContain('ob-line-mark--fixer');
    expect(html).not.toContain('ob-crew');
    expect(html).not.toContain('<svg');
    expect(html).toContain('One search provider did not answer<span class="ob-sr"> (failed)</span>');
  });

  it('with the stage off the ledger is the flat TM1 list, with its clock times', async () => {
    const html = await panel(false);
    expect(html).not.toContain('ob-chapter');
    expect(html).not.toContain('Show detail');
    expect(html).toContain('<ol class="ob-steps" aria-label="Audit steps">');
    expect(html.match(/<time class="ob-time"/g)).toHaveLength(6);
    expect(html).toContain('ob-crew');
  });
});

describe('animation: log rows never loop, and a screen has at most one endless animation', () => {
  const sheets = readdirSync('components/orbit').filter((f) => f.endsWith('.css'));
  const rules = sheets.flatMap((f) => [...readFileSync(`components/orbit/${f}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ file: f, selector: m[1].trim(), body: m[2] })));

  it('no animation or transition rule targets a log row, a chapter or anything inside them', () => {
    expect(rules.length).toBeGreaterThan(100);
    const moving = rules.filter((r) => /\b(animation|transition)\s*:/.test(r.body) && !/:\s*none\b/.test(r.body));
    const onRows = moving.filter((r) => /\.ob-(line|ledger|chapter|evidence|work)\b/.test(r.selector));
    expect(onRows.map((r) => `${r.file}: ${r.selector}`)).toEqual([]);
  });

  it('the one endless animation is Auditor at rest on the stage: a single element, never a log row', async () => {
    const endless = rules.filter((r) => /\binfinite\b/.test(r.body));
    expect(endless.map((r) => r.selector)).toEqual(['.ob-app--stage .ob-stage-cell--auditor .ob-crew--resting svg']);
    // The stage draws that cell once, and nothing else in Orbit uses the class.
    const { Stage } = await import('../components/orbit/Stage');
    const stage = renderToStaticMarkup(createElement(Stage, {
      states: { auditor: 'resting', fixer: 'resting', coach: 'resting' }, speech: {}, phase: 'idle', pendingCount: 0, handoff: null, businessName: 'Acme', animate: true,
    }));
    expect(stage.match(/ob-stage-cell--auditor/g)).toHaveLength(1);
    const users = readdirSync('components/orbit').filter((f) => /\.tsx?$/.test(f) && readFileSync(`components/orbit/${f}`, 'utf8').includes('ob-stage-cell'));
    expect(users).toEqual(['Stage.tsx']);
  });
});
