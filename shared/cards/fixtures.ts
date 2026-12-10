// Example cards for tests. Names and numbers here are example data, not product data.

import type { ApprovalCard, OrbitCard, ProgressCard, QuestionCard, ResultCard, SuggestionCard } from './types';

export const VALID_CARDS = {
  progress: {
    version: 1,
    kind: 'progress',
    teammate: 'Auditor',
    project: 'example.com',
    step: 'Reading /services',
    done: 3,
    total: 7,
    started: '2026-12-10T09:30:00Z',
  } satisfies ProgressCard,
  approval: {
    version: 1,
    kind: 'approval',
    teammate: 'Fixer',
    action: 'publish a title change',
    target: 'example.com/services',
    why: 'the current title is missing the service name',
    cost: 0.12,
    risk: 'medium',
    expires: '2026-12-12',
  } satisfies ApprovalCard,
  result: {
    version: 1,
    kind: 'result',
    teammate: 'Auditor',
    verdict: 'Two of five checked answers named the business',
    evidence: [{ label: 'Audit report', url: 'https://luminarasuite.com/report/example' }],
    checked: '2026-12-10',
  } satisfies ResultCard,
  suggestion: {
    version: 1,
    kind: 'suggestion',
    teammate: 'Coach',
    action: 'add opening hours to the contact page',
    reason: 'two checked answers got the hours wrong',
  } satisfies SuggestionCard,
  question: {
    version: 1,
    kind: 'question',
    teammate: 'Coach',
    question: 'Which service should we promote first',
    options: ['Implants', 'Whitening', 'Check-ups'],
  } satisfies QuestionCard,
} as const;

/** Valid cards whose numbers and dates were not measured: they must say so, never 0. */
export const NOT_MEASURED_CARDS: OrbitCard[] = [
  { ...VALID_CARDS.progress, done: null, total: null, started: null },
  { ...VALID_CARDS.approval, cost: null, expires: null },
  { ...VALID_CARDS.result, evidence: [], checked: null },
];

const base = VALID_CARDS;

/** Each entry must be rejected; `reason` is a fragment the rejection message must contain. */
export const INVALID_CARDS: Array<{ name: string; card: unknown; code: string; reason: string }> = [
  { name: 'not an object', card: 'progress', code: 'not_object', reason: 'JSON object' },
  { name: 'null', card: null, code: 'not_object', reason: 'JSON object' },
  { name: 'array', card: [], code: 'not_object', reason: 'JSON object' },
  { name: 'future version', card: { ...base.progress, version: 2 }, code: 'unknown_version', reason: 'version 2' },
  { name: 'missing version', card: { kind: 'progress' }, code: 'unknown_version', reason: 'version' },
  { name: 'unknown kind', card: { ...base.progress, kind: 'banner' }, code: 'unknown_kind', reason: 'banner' },
  { name: 'missing field', card: { ...base.suggestion, reason: undefined }, code: 'invalid', reason: 'reason' },
  { name: 'extra field', card: { ...base.suggestion, secret: 'x' }, code: 'invalid', reason: 'secret' },
  { name: 'empty text', card: { ...base.suggestion, action: '   ' }, code: 'invalid', reason: 'empty' },
  { name: 'too long', card: { ...base.suggestion, action: 'a'.repeat(401) }, code: 'invalid', reason: 'longer than' },
  { name: 'number as string', card: { ...base.progress, done: '3' }, code: 'invalid', reason: 'expected integer' },
  { name: 'negative count', card: { ...base.progress, done: -1 }, code: 'invalid', reason: 'at least 0' },
  { name: 'done over total', card: { ...base.progress, done: 9, total: 7 }, code: 'invalid', reason: 'more than total' },
  { name: 'done without total', card: { ...base.progress, done: 2, total: null }, code: 'invalid', reason: 'total' },
  { name: 'negative cost', card: { ...base.approval, cost: -1 }, code: 'invalid', reason: 'at least 0' },
  { name: 'cost NaN', card: { ...base.approval, cost: Number.NaN }, code: 'invalid', reason: 'expected number' },
  { name: 'unknown risk', card: { ...base.approval, risk: 'extreme' }, code: 'invalid', reason: 'one of low' },
  { name: 'bad date format', card: { ...base.approval, expires: 'tomorrow' }, code: 'invalid', reason: 'wrong format' },
  { name: 'impossible date', card: { ...base.approval, expires: '2026-13-45' }, code: 'invalid', reason: 'real date' },
  {
    name: 'http evidence link',
    card: { ...base.result, evidence: [{ label: 'x', url: 'http://example.com' }] },
    code: 'invalid',
    reason: 'wrong format',
  },
  {
    name: 'javascript evidence link',
    card: { ...base.result, evidence: [{ label: 'x', url: 'javascript:alert(1)' }] },
    code: 'invalid',
    reason: 'wrong format',
  },
  {
    name: 'evidence extra field',
    card: { ...base.result, evidence: [{ label: 'x', url: 'https://luminarasuite.com', note: 'y' }] },
    code: 'invalid',
    reason: 'note',
  },
  { name: 'one option', card: { ...base.question, options: ['Only'] }, code: 'invalid', reason: 'at least 2' },
  { name: 'seven options', card: { ...base.question, options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, code: 'invalid', reason: 'more than 6' },
  { name: 'duplicate options', card: { ...base.question, options: ['Yes', 'yes'] }, code: 'invalid', reason: 'different' },
  { name: 'options not strings', card: { ...base.question, options: ['a', 2] }, code: 'invalid', reason: 'expected string' },
];
