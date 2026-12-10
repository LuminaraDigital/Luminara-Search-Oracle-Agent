/**
 * The Inbox Rules panel (Track TM3): which options are offered, what a bad server answer shows,
 * and that a failed save puts the control back.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  beginChange,
  defaultRulesMap,
  failureMessage,
  parseRules,
  revertChange,
  ruleRows,
} from '../components/orbit/orbitRules';
import { ACTION_TYPES, NEVER_ALLOW } from '../services/orbit/actionRules';

const hookState = vi.hoisted(() => ({
  value: null as null | Record<string, unknown>,
}));
vi.mock('../components/orbit/useActionRules', () => ({
  useActionRules: () => hookState.value,
}));

import { RulesPanel } from '../components/orbit/RulesPanel';

/** The <input> for one radio, whatever order its attributes are written in. */
function radio(html: string, type: string, mode: string): string | undefined {
  return html.match(/<input [^>]*>/g)?.find((tag) => tag.includes(`name="ob-rule-${type}"`) && tag.includes(`value="${mode}"`));
}

function base(over: Record<string, unknown> = {}) {
  return {
    state: 'ready',
    projects: [{ id: 'p1', domain: 'acme.io' }],
    projectId: 'p1',
    setProjectId: () => {},
    rules: defaultRulesMap(),
    saving: null,
    message: null,
    choose: async () => {},
    ...over,
  };
}
const render = (over: Record<string, unknown> = {}) => {
  hookState.value = base(over);
  return renderToStaticMarkup(React.createElement(RulesPanel));
};

describe('which options a row offers', () => {
  it('offers Allow, Ask and Block for read and draft only', () => {
    const rows = ruleRows(defaultRulesMap());
    expect(rows.map((r) => r.type)).toEqual([...ACTION_TYPES]);
    for (const row of rows) {
      const modes = row.options.map((o) => o.mode);
      if (NEVER_ALLOW.includes(row.type)) expect(modes, row.type).toEqual(['ask', 'block']);
      else expect(modes, row.type).toEqual(['allow', 'ask', 'block']);
    }
  });

  it('labels each row in plain English', () => {
    const labels = Object.fromEntries(ruleRows(defaultRulesMap()).map((r) => [r.type, r.label]));
    expect(labels.publish).toBe('Publish to your website');
    expect(labels.spend).toBe('Spend paid credits or ad money');
    expect(labels.send).toBe('Send email or messages');
    expect(labels.delete).toBe('Delete anything');
  });

  it('starts at the defaults: read and draft allow, the rest ask', () => {
    const modes = Object.fromEntries(ruleRows(defaultRulesMap()).map((r) => [r.type, r.mode]));
    expect(modes).toEqual({ read: 'allow', draft: 'allow', publish: 'ask', spend: 'ask', send: 'ask', delete: 'ask' });
  });
});

describe('a server answer is made safe before it is shown', () => {
  it('shows Allow for a risky type as Ask, drops unknown types, and rejects a body with no rules', () => {
    const parsed = parseRules({ rules: { publish: 'allow', send: 'block', teleport: 'allow', read: 'ask', draft: 'nonsense' } });
    expect(parsed).toMatchObject({ publish: 'ask', send: 'block', read: 'ask', draft: 'allow', spend: 'ask', delete: 'ask' });
    expect(parsed).not.toHaveProperty('teleport');
    expect(parseRules(null)).toBeNull();
    expect(parseRules({})).toBeNull();
    expect(parseRules({ rules: 'x' })).toBeNull();
  });
});

describe('changing and reverting', () => {
  it('moves one rule and remembers where it came from', () => {
    const start = defaultRulesMap();
    const change = beginChange(start, 'publish', 'block');
    expect(change).toMatchObject({ ok: true, previous: 'ask' });
    if (change.ok) expect(change.next).toEqual({ ...start, publish: 'block' });
  });

  it('refuses Allow for publish, spend, send and delete, and a no-op', () => {
    for (const type of NEVER_ALLOW) {
      expect(beginChange(defaultRulesMap(), type, 'allow')).toEqual({ ok: false, reason: 'not_offered' });
    }
    expect(beginChange(defaultRulesMap(), 'read', 'allow')).toEqual({ ok: false, reason: 'unchanged' });
    expect(beginChange(defaultRulesMap(), 'read', 'block')).toMatchObject({ ok: true });
  });

  it('a failed save puts the control back and says so in words', () => {
    const start = defaultRulesMap();
    const change = beginChange(start, 'send', 'block');
    if (!change.ok) throw new Error('setup');
    const reverted = revertChange({ ...change.next, read: 'ask' }, 'send', change.previous);
    // Only the failed row goes back; a change made meanwhile to another row stays.
    expect(reverted).toEqual({ ...start, read: 'ask' });
    const message = failureMessage('send', 'ask');
    expect(message).toContain('Send email or messages');
    expect(message).toContain('back to');
  });
});

describe('RulesPanel markup', () => {
  it('draws nothing when rules are off', () => {
    expect(render({ state: 'off' })).toBe('');
  });

  it('draws six labelled radio groups and never an Allow radio for the four risky types', () => {
    const html = render();
    expect(html.match(/<fieldset/g)).toHaveLength(6);
    expect(html.match(/<legend>/g)).toHaveLength(6);
    for (const type of ACTION_TYPES) {
      expect(radio(html, type, 'allow') !== undefined, type).toBe(!NEVER_ALLOW.includes(type));
      expect(radio(html, type, 'ask'), type).toBeDefined();
      expect(radio(html, type, 'block'), type).toBeDefined();
    }
    // Real radios, each inside a label, so the name is read aloud and the arrow keys work.
    expect(html).toContain('type="radio"');
    expect(html.match(/<label class="ob-rule-option">/g)).toHaveLength(2 * 4 + 3 * 2);
    expect(html).toContain('Publish to your website');
    expect(html).toContain('class="ob-serif"');
    expect(html).toMatch(/<h2[^>]*class="ob-serif"/);
  });

  it('checks the radio of the current mode', () => {
    const html = render({ rules: { ...defaultRulesMap(), publish: 'block' } });
    expect(radio(html, 'publish', 'block')).toContain('checked');
    expect(radio(html, 'publish', 'ask')).not.toContain('checked');
  });

  it('says so when there is no project, while loading, and on an error', () => {
    expect(render({ state: 'empty', projects: [], projectId: null })).toContain('Add a site first');
    expect(render({ state: 'loading' })).toContain('Loading your rules');
    const err = render({ state: 'error' });
    expect(err).toContain('could not load');
    expect(err).toContain('role="alert"');
    expect(err).not.toContain('<fieldset');
  });

  it('shows saving and a failed-save message in live regions', () => {
    const html = render({ saving: 'publish', message: failureMessage('publish', 'ask') });
    expect(html).toContain('Saving…');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('It is back to');
    expect(html).toMatch(/<fieldset[^>]*aria-disabled="true"/);
    // Not the disabled attribute, which would drop keyboard focus mid-save.
    expect(html).not.toMatch(/<fieldset[^>]* disabled/);
  });

  it('offers a project picker only with more than one project', () => {
    expect(render()).not.toContain('<select');
    const many = render({ projects: [{ id: 'p1', domain: 'acme.io' }, { id: 'p2', domain: 'second.io' }] });
    expect(many).toContain('<select');
    expect(many).toContain('second.io');
  });

  it('uses no emoji', () => {
    expect(render()).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
