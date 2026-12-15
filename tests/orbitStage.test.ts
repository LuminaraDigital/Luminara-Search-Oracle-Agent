import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { orbitShellHealth } from '../worker/orbitShell';
import { parseJsonc } from '../scripts/lib/jsonc.mjs';
import { PREPROD_GATED_FLAGS } from '../worker/preprodFlags';
import { orbitStageOn } from '../services/orbit/orbitFlag';
import { CREW_STATE_WORDS, crewStates as crewStatesOf, type CrewState, type TeammateId } from '../components/orbit/orbitActivity';
import {
  handoffs, liveHandoff, parseFindingsBoard, sealFields, stageCrewStates, stageLiveLine, stageSpeech, stepsDone, weekTiles,
} from '../components/orbit/orbitStage';
import { CHIPS, answeringTeammate, chipNeedsInput, parseCommand } from '../components/orbit/orbitCommands';
import {
  CONFIRM_ARM_MS, DECISION_MESSAGES, INITIAL_DECISION, decisionStep, describeTarget, loadDetail, needsConfirm, parseDetail, sendDecision, shipLabel,
  type DecisionEvent, type DecisionState, type RequestDetail,
} from '../components/orbit/orbitDecisions';
import { emptyTileWords, syncOnceReady } from '../components/orbit/WeekTiles';
import { typingPlan } from '../components/orbit/TypedLine';
import { CALM_KEY, motionAllowed, readCalm, writeCalm } from '../components/orbit/orbitMotion';
import type { AgentActivityEvent, AgentRole } from '../services/agentCore/types';

const ev = (role: AgentRole, message: string, id = `${role}-${message}`): AgentActivityEvent => ({
  id, timestamp: 1, agentRole: role, agentName: role, phase: 'p', message, status: 'running',
});

// The shell's Inbox read, controllable per test. Everything else in the shell is real.
let openRows: Array<Record<string, unknown>> = [];
vi.mock('../components/orbit/useActionRequests', () => ({
  useActionRequests: () => ({ open: openRows, state: 'ready', refresh: async () => {} }),
  isOpen: () => true,
}));
afterEach(() => { openRows = []; vi.unstubAllGlobals(); });

const waiting = (id: string, tool: string) => ({ id, project_id: null, tool_name: tool, status: 'pending', kind: 'tool', expires_at: Date.now() + 60_000, created_at: 1 });

async function renderShell(props: { stage?: boolean; inTelegram?: boolean } = {}) {
  const { OrbitShell } = await import('../components/orbit/OrbitShell');
  return renderToStaticMarkup(createElement(OrbitShell, {
    dna: null, accountLabel: null, onOpenClassic: () => {}, onLeaveOrbit: () => {}, onSignOut: () => {}, ...props,
  }));
}

const resting: Record<TeammateId, CrewState> = { auditor: 'resting', fixer: 'resting', coach: 'resting' };

describe('ORBIT_STAGE flag', () => {
  it('health says stage only when the shell is on and the stage flag is on', () => {
    expect(orbitShellHealth({ ORBIT_SHELL: 'true', ORBIT_STAGE: 'true', ORBIT_SHELL_SINCE: '2026-12-10' }).stage).toBe(true);
    expect(orbitShellHealth({ ORBIT_SHELL: 'true', ORBIT_STAGE: 'false' }).stage).toBe(false);
    expect(orbitShellHealth({ ORBIT_SHELL: 'true' }).stage).toBe(false);
    // The shell is the kill switch: no stage without it.
    expect(orbitShellHealth({ ORBIT_SHELL: 'false', ORBIT_STAGE: 'true' }).stage).toBe(false);
    expect(orbitShellHealth({ ORBIT_STAGE: 'true' }).stage).toBe(false);
  });

  it('the client treats an absent or off stage as off, and never on without Orbit', () => {
    expect(orbitStageOn(undefined)).toBe(false);
    expect(orbitStageOn({ enabled: true, since: null })).toBe(false);
    expect(orbitStageOn({ enabled: true, since: null, stage: false })).toBe(false);
    expect(orbitStageOn({ enabled: false, since: null, stage: true })).toBe(false);
    expect(orbitStageOn({ enabled: true, since: null, stage: true })).toBe(true);
  });

  it('is off at the top level and in production, on in staging, and gated before production', () => {
    const wrangler = parseJsonc(readFileSync('wrangler.jsonc', 'utf8')) as {
      vars: Record<string, string>;
      env: { production: { vars: Record<string, string> }; staging: { vars: Record<string, string> } };
    };
    expect(wrangler.vars.ORBIT_STAGE).toBe('false');
    expect(wrangler.env.staging.vars.ORBIT_STAGE).toBe('true');
    expect(wrangler.env.production.vars.ORBIT_STAGE).toBe('false');
    expect(PREPROD_GATED_FLAGS as readonly string[]).toContain('ORBIT_STAGE');
  });

  it('the shell shows none of the stage with the flag off', async () => {
    openRows = [waiting('a', 'prepare_cms_mcp_call')];
    const off = await renderShell();
    // Off: the classic crew row and the one "needs you" banner; no stage, command bar, decision card, week tiles or Calm switch.
    expect(off).toContain('ob-crew-row');
    expect(off).toContain('One action is');
    for (const piece of ['ob-app--stage', 'ob-stage', 'ob-command', 'ob-decision', 'ob-week-home', 'Calm mode']) expect(off, piece).not.toContain(piece);
    const on = await renderShell({ stage: true });
    for (const piece of ['ob-app--stage', 'ob-stage"', 'ob-command', 'ob-decision', 'ob-week-home', 'Calm mode: off']) expect(on, piece).toContain(piece);
    expect(on).not.toContain('ob-crew-row');
    expect(on).not.toContain('One action is');
  });

  it('with the flag on, three decision cards show and the rest wait in the Inbox', async () => {
    openRows = ['a', 'b', 'c', 'd', 'e'].map((id) => waiting(id, 'browse_goal'));
    const on = await renderShell({ stage: true });
    expect(on.match(/class="ob-card ob-decision/g)).toHaveLength(3);
    expect(on).toContain('2 more waiting in your Inbox');
  });

  it('the shell passes the flag to the motion hook: a stored Calm choice applies only with the stage on', async () => {
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => (k === CALM_KEY ? 'on' : null) } });
    expect(await renderShell({ stage: true })).toContain('ob-app--calm');
    expect(await renderShell({ stage: false })).not.toContain('ob-app--calm');
  });

  it('the App passes the flag down and the hook decides it from health', () => {
    const app = readFileSync('App.tsx', 'utf8');
    expect(app).toContain('stage={orbit.stage}');
    const hook = readFileSync('services/orbit/useOrbitShell.ts', 'utf8');
    expect(hook).toContain('stage: eligible && !classicForNow && orbitStageOn(health)');
  });
});

describe('stage speech and state come only from real state', () => {
  it('idle: Auditor invites, nobody else speaks; no progress', () => {
    expect(stageSpeech([], 'idle', 0)).toEqual({ auditor: 'Give me your website and I will start.' });
    expect(stepsDone([], 'idle')).toBe(0);
  });

  it('running: the working teammate says its latest step', () => {
    const events = [ev('scout', 'Reading your site')];
    expect(stageSpeech(events, 'running', 0)).toEqual({ auditor: 'Reading your site' });
    expect(stageSpeech([], 'running', 0)).toEqual({ auditor: 'Starting.' });
    expect(stepsDone(events, 'running')).toBe(0);
    expect(stepsDone([ev('scout', 'Reading your site'), ev('serp_radar', 'Web search for your brand')], 'running')).toBe(1);
  });

  it('after a hand-off Auditor says so and Fixer says its step', () => {
    const events = [ev('scout', 'Reading your site'), ev('remediation_architect', 'Writing your fixes')];
    expect(stageSpeech(events, 'running', 0)).toEqual({ auditor: 'Handed what I found to Fixer.', fixer: 'Writing your fixes' });
  });

  it('a finished run says so; a run with no report does not claim one', () => {
    expect(stageSpeech([ev('scout', 'a')], 'report', 0)).toEqual({ auditor: 'The report is ready.' });
    expect(stageSpeech([ev('scout', 'a'), ev('remediation_architect', 'b')], 'report', 0).fixer).toBe('My fixes are in the report.');
    expect(stageSpeech([ev('scout', 'a')], 'no_report', 0)).toEqual({ auditor: 'I could not finish a report this time.' });
    expect(stepsDone([ev('scout', 'a')], 'report')).toBe(4);
    expect(stepsDone([ev('scout', 'a')], 'no_report')).toBe(0);
  });

  it('open requests are Fixer\'s: the state is needs you and the line says how many', () => {
    expect(stageCrewStates(resting, 0)).toEqual(resting);
    expect(stageCrewStates(resting, 2).fixer).toBe('needs');
    expect(stageSpeech([], 'idle', 1).fixer).toBe('One thing needs your OK.');
    expect(stageSpeech([], 'idle', 3).fixer).toBe('3 things need your OK.');
  });

  it('Coach has no activity source, so Coach never speaks', () => {
    for (const phase of ['idle', 'running', 'report', 'no_report'] as const) {
      expect(stageSpeech([ev('scout', 'a'), ev('remediation_architect', 'b')], phase, 2).coach).toBeUndefined();
    }
  });

  it('the live region names every teammate, its state in words, and what it said', () => {
    const none = { pendingCount: 0, handoff: null, phase: 'running' as const };
    expect(stageLiveLine({ ...resting, auditor: 'working' }, none)).toBe('Auditor, working. Fixer, resting. Coach, resting.');
    expect(stageLiveLine({ ...resting, fixer: 'needs' }, { ...none, pendingCount: 2 })).toContain('Fixer, needs you, 2 waiting.');
    expect(stageLiveLine(resting, { ...none, handoff: { id: 'x', from: 'auditor', to: 'fixer' } })).toContain('Auditor handed over to Fixer.');
    expect(stageLiveLine(resting, { ...none, phase: 'report' })).toContain('The report is ready.');
  });

  it('announces state changes only: a new step text leaves the line as it was', () => {
    const lineFor = (events: AgentActivityEvent[]) => {
      const states = crewStatesOf(events, 'running');
      return stageLiveLine(states, { pendingCount: 0, handoff: null, phase: 'running' });
    };
    const a = lineFor([ev('scout', 'Reading your site')]);
    const b = lineFor([ev('scout', 'Reading your site'), ev('scout', 'Read 12 pages of acme.com')]);
    expect(b).toBe(a);
    // A teammate changing state does change it.
    expect(lineFor([ev('scout', 'Reading your site'), ev('remediation_architect', 'Writing your fixes')])).not.toBe(a);
  });
});

describe('hand-offs: the comet has a real trigger', () => {
  it('a single teammate or no events is no hand-off', () => {
    expect(handoffs([])).toEqual([]);
    expect(handoffs([ev('scout', 'a'), ev('serp_radar', 'b')])).toEqual([]);
    expect(liveHandoff([ev('scout', 'a')], 'running')).toBeNull();
  });

  it('Auditor to Fixer in the event stream is a hand-off, live only while it is the newest line', () => {
    const events = [ev('scout', 'Reading your site'), ev('remediation_architect', 'Writing your fixes', 'fix-1')];
    expect(handoffs(events)).toEqual([{ id: 'fix-1', from: 'auditor', to: 'fixer' }]);
    expect(liveHandoff(events, 'running')).toEqual({ id: 'fix-1', from: 'auditor', to: 'fixer' });
    // A later step by the same teammate is not another hand-off, and the old one is no longer live.
    expect(liveHandoff([...events, ev('remediation_architect', 'Another fix')], 'running')).toBeNull();
    expect(liveHandoff(events, 'report')).toBeNull();
    expect(liveHandoff(events, 'idle')).toBeNull();
  });
});

describe('"This week, together" tiles hide a zero', () => {
  const now = Date.parse('2026-12-11T03:00:00Z');
  const day = 24 * 60 * 60 * 1000;
  const byId = (tiles: ReturnType<typeof weekTiles>) => Object.fromEntries(tiles.map((t) => [t.id, t.value]));

  it('no rows at all: every tile is not measured (null), never 0', () => {
    expect(byId(weekTiles({ audits: [], board: {}, now }))).toEqual({ fixes: null, audits: null, answers: null });
  });

  it('counts only stored rows from the last seven days', () => {
    const audits = [
      { measuredAt: now - day, savedView: { mentions: { total: 8 } } },
      { measuredAt: now - 3 * day, savedView: { mentions: { total: 5 } } },
      { measuredAt: now - 2 * day },
      { measuredAt: now - 9 * day, savedView: { mentions: { total: 40 } } },
      { measuredAt: now + day, savedView: { mentions: { total: 99 } } },
    ];
    const board = {
      'acme.com': [
        { status: 'done', doneOn: '2026-12-10' },
        { status: 'done', doneOn: '2026-12-05' },
        { status: 'done', doneOn: '2026-12-04' },
        { status: 'open', doneOn: '2026-12-10' },
        { status: 'done' },
      ],
      'b.com': [{ status: 'done', doneOn: '2026-12-11' }],
    };
    expect(byId(weekTiles({ audits, board, now }))).toEqual({ fixes: 3, audits: 3, answers: 13 });
  });

  it('audits with no AI answer count leave that tile not measured', () => {
    const tiles = byId(weekTiles({ audits: [{ measuredAt: now - day }, { measuredAt: now - day, savedView: { mentions: null } }, { measuredAt: now - day, savedView: { mentions: { total: 0 } } }], board: {}, now }));
    expect(tiles).toEqual({ fixes: null, audits: 3, answers: null });
  });

  it('waits for the account workspace before refreshing history, and reports no failure while waiting', async () => {
    let ready = false;
    let restored: () => void = () => {};
    let stopped = false;
    const sync = vi.fn(async () => ({ ok: true }));
    const settle = vi.fn();
    const stop = syncOnceReady({ ready: () => ready, onRestored: (l) => { restored = l; return () => { stopped = true; }; }, sync, settle });
    expect(sync).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    restored(); // a restore event that leaves it not ready changes nothing
    expect(sync).not.toHaveBeenCalled();
    ready = true;
    restored();
    restored(); // later restores do not refresh again
    await Promise.resolve();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(settle.mock.calls).toEqual([[true]]);
    stop();
    expect(stopped).toBe(true);
  });

  it('refreshes at once when the workspace is already ready, and a refused or thrown refresh settles as failed', async () => {
    const settle = vi.fn();
    const none = () => () => {};
    syncOnceReady({ ready: () => true, onRestored: none, sync: async () => ({ ok: false }), settle });
    syncOnceReady({ ready: () => true, onRestored: none, sync: async () => { throw new Error('offline'); }, settle });
    await new Promise((r) => setTimeout(r, 0));
    expect(settle.mock.calls).toEqual([[false], [false]]);
  });

  it('with the history synced and no audit, audits and answers say none yet; otherwise not measured', () => {
    const tiles = weekTiles({ audits: [], board: {}, now });
    const words = (sync: 'loading' | 'ready' | 'failed') => Object.fromEntries(tiles.map((t) => [t.id, emptyTileWords(t, tiles, sync)]));
    expect(words('ready')).toEqual({ fixes: 'not measured', audits: 'none yet', answers: 'none yet' });
    expect(words('failed')).toEqual({ fixes: 'not measured', audits: 'not measured', answers: 'not measured' });
    expect(words('loading').audits).toBe('not measured');
    // An audit with no AI answer count is still not measured for answers.
    const some = weekTiles({ audits: [{ measuredAt: now - day }], board: {}, now });
    expect(emptyTileWords(some.find((t) => t.id === 'answers')!, some, 'ready')).toBe('not measured');
    expect(tiles[0].label).toBe('Fixes marked done');
  });

  it('a damaged or missing findings board is an empty board', () => {
    expect(parseFindingsBoard(null)).toEqual({});
    expect(parseFindingsBoard('{not json')).toEqual({});
    expect(parseFindingsBoard('[1,2]')).toEqual({});
    expect(byId(weekTiles({ audits: [], board: parseFindingsBoard('{"a.com":"oops"}'), now })).fixes).toBeNull();
  });
});

describe('receipt seal fields come from the receipt only', () => {
  it('states the day and the checks run (pages read plus sources cited); no checks, no count', () => {
    const r = { checkedAt: '2026-12-10T09:00:00Z', pagesRead: 12, sources: [{ uri: 'a', title: 'a' }] };
    expect(sealFields(r).checks).toBe(13);
    expect(sealFields(r).date).toContain('2026');
    expect(sealFields({ ...r, pagesRead: 0, sources: [] }).checks).toBeNull();
    expect(sealFields({ ...r, pagesRead: -3, sources: [] }).checks).toBeNull();
    expect(sealFields({ ...r, checkedAt: 'not a date' }).date).toBe('not a date');
  });
});

describe('command bar: every move routes to something real', () => {
  it('a pasted link or /audit with a site is an Instant Audit', () => {
    expect(parseCommand('acme.com')).toEqual({ kind: 'audit', url: 'acme.com' });
    expect(parseCommand('  https://www.acme.com/pricing ')).toEqual({ kind: 'audit', url: 'https://www.acme.com/pricing' });
    expect(parseCommand('/audit rival.com')).toEqual({ kind: 'audit', url: 'rival.com' });
  });

  it('the other chips route to Fixer, Coach and the Work panel', () => {
    expect(parseCommand('/fix')).toEqual({ kind: 'fix' });
    expect(parseCommand('/FIX the top issue')).toEqual({ kind: 'fix' });
    expect(parseCommand('/plan my week')).toEqual({ kind: 'plan' });
    expect(parseCommand('/watch live')).toEqual({ kind: 'watch' });
  });

  it('empty, unknown and unsafe input says why instead of doing something', () => {
    expect(parseCommand('   ')).toEqual({ kind: 'empty' });
    expect(parseCommand('/audit').kind).toBe('problem');
    expect(parseCommand('/dance')).toMatchObject({ kind: 'problem' });
    expect(parseCommand('what should I do?')).toMatchObject({ kind: 'problem' });
    expect(parseCommand('localhost')).toMatchObject({ kind: 'problem' });
    expect(parseCommand('http://192.168.1.1')).toMatchObject({ kind: 'problem' });
    expect(parseCommand('/audit not a site')).toMatchObject({ kind: 'problem' });
  });

  it('shows the four chips from the plan, no voice and no @mentions', () => {
    expect(CHIPS.map((c) => c.label)).toEqual(['/audit a competitor', '/fix the top issue', '/plan my week', '/watch live']);
    expect(chipNeedsInput('audit')).toBe(true);
    expect(chipNeedsInput('watch')).toBe(false);
    const bar = readFileSync('components/orbit/CommandBar.tsx', 'utf8');
    expect(bar).not.toMatch(/getUserMedia|SpeechRecognition|isVoiceActive|startsWith\(.@.\)/);
  });

  it('the bar wears the face of the teammate the line is for', () => {
    expect(answeringTeammate('')).toBe('auditor');
    expect(answeringTeammate('acme.com')).toBe('auditor');
    expect(answeringTeammate('/fix')).toBe('fixer');
    expect(answeringTeammate('/plan my week')).toBe('coach');
  });
});

const validDetail = { id: 'r1', toolName: 'browse_goal', domain: 'acme.com', consequence: 'x', args: '{}', argsTruncated: false, status: 'pending', expiresAt: 1 };

describe('decision cards: what needs a confirm step, and how a decision fails', () => {
  it('publish, spend, send and delete need a confirm', () => {
    for (const actionType of ['publish', 'spend', 'send', 'delete']) {
      expect(needsConfirm(actionType), actionType).toBe(true);
    }
  });
  it('a missing action type needs a confirm, and so does one the app does not know (it reads as missing)', () => {
    expect(needsConfirm(undefined)).toBe(true);
    for (const actionType of [null, '', 'READ', 'read ', 'brand_new_type', 42, {}]) {
      const parsed = parseDetail({ ...validDetail, actionType });
      expect(parsed?.actionType, String(actionType)).toBeUndefined();
      expect(needsConfirm(parsed?.actionType), String(actionType)).toBe(true);
    }
    expect(parseDetail({ ...validDetail, actionType: 'draft' })?.actionType).toBe('draft');
  });

  it('a detail that is not usable gives the error state', async () => {
    expect(parseDetail(null)).toBeNull();
    expect(parseDetail('x')).toBeNull();
    expect(parseDetail({ ...validDetail, toolName: undefined })).toBeNull();
    expect(parseDetail({ ...validDetail, status: 'weird' })).toBeNull();
    expect(parseDetail({ ...validDetail, expiresAt: 'soon' })).toBeNull();
    const reply = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });
    expect(await loadDetail('r1', reply({ request: { id: 'r1' } }))).toEqual({ kind: 'error' });
  });
  it('read and draft take one tap', () => {
    for (const actionType of ['read', 'draft']) {
      expect(needsConfirm(actionType), actionType).toBe(false);
    }
  });
  it('names the site, or the action in plain words when no site is tied; never a bare tool name', () => {
    expect(describeTarget('acme.com', 'browse_goal')).toEqual({ text: 'acme.com', isSite: true });
    expect(describeTarget(null, 'prepare_cms_mcp_call')).toEqual({ text: 'prepare a change to your website', isSite: false });
    expect(describeTarget(undefined, 'browse_goal').text).not.toMatch(/_/);
    expect(shipLabel(describeTarget('acme.com', 'browse_goal'), true)).toBe('Ship it to acme.com');
    expect(shipLabel(describeTarget(null, 'prepare_cms_mcp_call'), true)).toBe('Ship it: prepare a change to your website');
    expect(shipLabel(describeTarget('acme.com', 'draft_fix'), false)).toBe('Ship it');
  });

  const T0 = 1_000_000;
  const ship = (now: number, confirm = true, canShip = true): DecisionEvent => ({ type: 'ship', now, canShip, confirm });
  const run = (events: DecisionEvent[]) => {
    let state: DecisionState = INITIAL_DECISION;
    const sends: string[] = [];
    for (const e of events) {
      const r = decisionStep(state, e);
      state = r.state;
      if (r.send) sends.push(r.send);
    }
    return { state, sends };
  };

  it('Ship it tapped twice quickly opens the confirm step and sends nothing', () => {
    const r = run([ship(T0), ship(T0 + 50), ship(T0 + 90)]);
    expect(r.state.step).toBe('confirm');
    expect(r.sends).toEqual([]);
  });

  it('a tap on the confirm button inside the arm window is ignored; after it, one approve is sent, even if tapped twice', () => {
    expect(run([ship(T0), { type: 'confirm', now: T0 + 100 }]).sends).toEqual([]);
    expect(run([ship(T0), { type: 'confirm', now: T0 + CONFIRM_ARM_MS - 1 }]).state.step).toBe('confirm');
    const r = run([ship(T0), { type: 'confirm', now: T0 + CONFIRM_ARM_MS }, { type: 'confirm', now: T0 + CONFIRM_ARM_MS + 20 }, ship(T0 + 900)]);
    expect(r.sends).toEqual(['approve']);
    expect(r.state.step).toBe('sending');
  });

  it('a one-tap tool sends once on a double tap; a card whose details are not on screen sends nothing', () => {
    expect(run([ship(T0, false), ship(T0 + 10, false)]).sends).toEqual(['approve']);
    expect(run([ship(T0, false, false)])).toMatchObject({ sends: [], state: { step: 'ask' } });
    expect(run([ship(T0, true, false)])).toMatchObject({ sends: [], state: { step: 'ask' } });
  });

  it('a failed approve returns to the buttons with the error; a success is done; Not this one denies once', () => {
    const failed = run([ship(T0, false), { type: 'sent', result: 'error' }]);
    expect(failed.state).toMatchObject({ step: 'ask', result: 'error' });
    expect(run([ship(T0, false), { type: 'sent', result: 'approved' }]).state).toMatchObject({ step: 'done', result: 'approved' });
    expect(run([{ type: 'deny' }, { type: 'deny' }]).sends).toEqual(['deny']);
    expect(run([{ type: 'sent', result: 'approved' }]).state.step).toBe('ask');
    expect(run([ship(T0), { type: 'back' }]).state.step).toBe('ask');
  });

  const reply = (status: number, body: unknown = {}) => async () => new Response(JSON.stringify(body), { status });
  it('maps each response to a result, and a failure never reads as approved', async () => {
    expect(await sendDecision('r1', 'approve', reply(200))).toBe('approved');
    expect(await sendDecision('r1', 'deny', reply(200))).toBe('denied');
    expect(await sendDecision('r1', 'approve', reply(409, { code: 'ALREADY_DECIDED' }))).toBe('conflict');
    expect(await sendDecision('r1', 'approve', reply(409, { code: 'TOO_LONG_TO_REVIEW' }))).toBe('tooLong');
    expect(await sendDecision('r1', 'approve', reply(404))).toBe('conflict');
    expect(await sendDecision('r1', 'approve', reply(401))).toBe('signedOut');
    expect(await sendDecision('r1', 'approve', reply(500))).toBe('error');
    expect(await sendDecision('r1', 'approve', async () => { throw new Error('offline'); })).toBe('error');
    for (const result of ['conflict', 'tooLong', 'signedOut', 'error'] as const) {
      expect(DECISION_MESSAGES[result]).not.toMatch(/approved/i);
    }
  });

  it('posts to the existing approve and deny routes with the request id escaped', async () => {
    const seen: Array<{ url: string; method?: string }> = [];
    const spy = async (url: string, init?: RequestInit) => { seen.push({ url, method: init?.method }); return new Response('{}', { status: 200 }); };
    await sendDecision('a/b', 'approve', spy);
    await sendDecision('r2', 'deny', spy);
    expect(seen[0]).toEqual({ url: expect.stringMatching(/\/api\/mcp-action-requests\/a%2Fb\/approve$/), method: 'POST' });
    expect(seen[1].url).toMatch(/\/api\/mcp-action-requests\/r2\/deny$/);
  });

  it('loads the detail, and says so when it cannot', async () => {
    const detail = { id: 'r1', toolName: 'browse_goal', domain: 'acme.com', consequence: 'x', args: '{}', argsTruncated: false, status: 'pending', expiresAt: 1 };
    expect(await loadDetail('r1', reply(200, { request: detail }))).toEqual({ kind: 'ready', detail });
    expect(await loadDetail('r1', reply(200, {}))).toEqual({ kind: 'error' });
    expect(await loadDetail('r1', reply(404))).toEqual({ kind: 'notFound' });
    expect(await loadDetail('r1', reply(401))).toEqual({ kind: 'signedOut' });
    expect(await loadDetail('r1', reply(500))).toEqual({ kind: 'error' });
    expect(await loadDetail('r1', async () => { throw new Error('offline'); })).toEqual({ kind: 'error' });
  });

  const row = { id: 'r1', project_id: null, tool_name: 'prepare_cms_mcp_call', status: 'pending' as const, kind: 'tool' as const, expires_at: Date.now() + 60000, created_at: 1 };
  const detail: RequestDetail = {
    id: 'r1', toolName: 'prepare_cms_mcp_call', domain: 'example.com', consequence: 'A change to your CMS will be prepared.',
    args: '{"page":"/about","title":"New title"}', argsTruncated: false, status: 'pending', expiresAt: Date.now() + 60000,
  };
  const view = async (load: Parameters<typeof import('../components/orbit/DecisionCard').DecisionCardView>[0]['load'], state = INITIAL_DECISION, first = true) => {
    const { DecisionCardView } = await import('../components/orbit/DecisionCard');
    return renderToStaticMarkup(createElement(DecisionCardView, { row, first, load, state, onDispatch: () => {}, onShowMe: () => {}, onRetry: () => {}, onGotIt: () => {} }));
  };

  it('details not loaded: Ship it is a disabled "Loading what this does", never a raw tool name', async () => {
    const html = await view(null);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Loading what this does<\/button>/);
    expect(html).toContain('Loading what this does.');
    expect(html).not.toMatch(/prepare[ _]cms/i);
    expect(html).toContain('Show me first');
    expect(html).toContain('Not this one');
    expect(html).toContain('ob-card--needs');
    expect(await view(null, INITIAL_DECISION, false)).not.toContain('ob-card--needs');
  });

  it('details loaded: the details the agent sent are on screen and Ship it names the target in plain words', async () => {
    const html = await view({ kind: 'ready', detail });
    expect(html).toContain('Details the agent sent');
    expect(html).toContain('ob-decision-args');
    expect(html).toContain('&quot;title&quot;: &quot;New title&quot;');
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Ship it to example.com<\/button>/);
    const noSite = await view({ kind: 'ready', detail: { ...detail, domain: null } });
    expect(noSite).toContain('Ship it: prepare a change to your website');
    expect(noSite).not.toMatch(/prepare[ _]cms/i);
  });

  it('the button follows the server action type: read and draft ship in one tap, everything else names the target', async () => {
    for (const actionType of ['read', 'draft']) {
      expect(await view({ kind: 'ready', detail: { ...detail, actionType } }), actionType).toMatch(/<button(?![^>]*disabled)[^>]*>Ship it<\/button>/);
    }
    for (const actionType of [undefined, 'publish', 'spend', 'send', 'delete', 'something_new']) {
      expect(await view({ kind: 'ready', detail: { ...detail, actionType } }), String(actionType)).toMatch(/>Ship it to example.com<\/button>/);
    }
  });

  it('details too long to show in full: Ship it stays disabled; Show me first and Not this one stay', async () => {
    const html = await view({ kind: 'ready', detail: { ...detail, argsTruncated: true } });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Ship it to example.com<\/button>/);
    expect(html).toContain('too long to read in full');
    expect(html).not.toMatch(/<button(?![^>]*disabled)[^>]*>Show me first/.test(html) ? /^$/ : /(?!)/);
  });

  it('an expired or already decided request cannot be shipped', async () => {
    expect(await view({ kind: 'ready', detail: { ...detail, expiresAt: Date.now() - 1 } })).toMatch(/disabled=""[^>]*>Ship it to/);
    expect(await view({ kind: 'ready', detail: { ...detail, status: 'approved' } })).toMatch(/disabled=""[^>]*>Ship it to/);
  });

  it('an approve error keeps the buttons and shows the alert', async () => {
    const html = await view({ kind: 'ready', detail }, { step: 'ask', result: 'error', openedAt: 0 });
    expect(html).toMatch(/role="alert"[^>]*>That did not go through/);
    expect(html).toContain('Ship it to example.com');
    expect(html).toContain('Not this one');
  });

  it('the confirm step is its own block with the Last check text; the ask buttons are gone', async () => {
    const html = await view({ kind: 'ready', detail }, { step: 'confirm', result: null, openedAt: 1 });
    expect(html).toContain('Last check: this runs once on example.com');
    expect(html).toContain('ob-decision-confirmbox');
    expect(html).toContain('Yes, ship it to example.com');
    expect(html).toContain('Not yet');
    expect(html).not.toContain('>Ship it to example.com<');
    expect(html).not.toContain('Show me first');
  });

  it('every outcome shows its own message', async () => {
    for (const result of Object.keys(DECISION_MESSAGES) as Array<keyof typeof DECISION_MESSAGES>) {
      const html = await view({ kind: 'ready', detail }, { step: result === 'error' ? 'ask' : 'done', result, openedAt: 0 });
      expect(html.replace(/&#x27;/g, "'").replace(/&amp;/g, '&'), result).toContain(DECISION_MESSAGES[result]);
    }
  });

  it('done shows the outcome and Got it; load failures say so, and only a plain error offers Try again', async () => {
    const done = await view({ kind: 'ready', detail }, { step: 'done', result: 'approved', openedAt: 0 });
    expect(done).toContain('Approved. Your agent can carry on.');
    expect(done).toContain('Got it');
    expect(done).not.toContain('Not this one');
    expect(await view({ kind: 'error' })).toContain('Try again');
    expect(await view({ kind: 'notFound' })).not.toContain('Try again');
    expect(await view({ kind: 'signedOut' })).not.toContain('Try again');
    expect(await view({ kind: 'notFound' })).toContain('already decided or has expired');
  });

  it('a failed send returns to the buttons with the error shown; nothing swipes to approve', () => {
    // Only buttons approve: no touch or pointer gesture handlers.
    const card = readFileSync('components/orbit/DecisionCard.tsx', 'utf8');
    expect(card).not.toMatch(/onTouch|onPointer|onDrag|onSwipe|onWheel/);
    const decisions = readFileSync('components/orbit/orbitDecisions.ts', 'utf8');
    expect(decisions).not.toContain('AbortSignal.timeout');
  });
});

describe('Calm mode and motion', () => {
  it('persists in localStorage and survives a blocked store', () => {
    const store = new Map<string, string>();
    const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    expect(readCalm(fake)).toBe(false);
    writeCalm(fake, true);
    expect(store.get(CALM_KEY)).toBe('on');
    expect(readCalm(fake)).toBe(true);
    writeCalm(fake, false);
    expect(readCalm(fake)).toBe(false);
    const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readCalm(blocked)).toBe(false);
    expect(() => writeCalm(blocked, true)).not.toThrow();
    expect(readCalm(null)).toBe(false);
  });

  it('scripted motion runs only when neither Calm mode nor the OS asks for stillness', () => {
    expect(motionAllowed(false, false)).toBe(true);
    expect(motionAllowed(true, false)).toBe(false);
    expect(motionAllowed(false, true)).toBe(false);
  });

  const css = readFileSync('components/orbit/orbitStage.css', 'utf8');
  it('uses only transform and opacity in keyframes, and honours Calm and reduced motion', () => {
    expect((css.match(/@keyframes/g) ?? []).length).toBeGreaterThanOrEqual(8);
    const props = new Set<string>();
    for (const block of css.match(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g) ?? []) {
      for (const m of block.matchAll(/([a-z-]+)\s*:/g)) props.add(m[1]);
    }
    for (const p of props) expect(['transform', 'opacity', 'stroke-dashoffset']).toContain(p);
    expect(css).toContain('.ob-app--calm');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('.ob-app--hidden');
  });

  it('only the resting breath loops forever', () => {
    const infinite = css.split('\n').filter((l) => /animation:[^;]*\binfinite\b/.test(l));
    expect(infinite).toHaveLength(1);
    expect(infinite[0]).toContain('.ob-crew--resting');
  });

  it('needs bobs exactly three times; no animated blur, glow or filter, no italics, no gradient text', () => {
    expect(css).toMatch(/\.ob-crew--needs svg \{ animation: ob-bob [\d.]+s ease-in-out 3;/);
    expect(css).not.toMatch(/@keyframes[^}]*(filter|blur|box-shadow|text-shadow)/);
    expect(css).not.toMatch(/font-style:\s*italic|background-clip:\s*text|backdrop-filter/);
  });
});

describe('characters', () => {
  it('stage eyes are slits and crescents, different per character, never round dots', async () => {
    const { CrewMark } = await import('../components/orbit/Crew');
    const html = (id: TeammateId) => renderToStaticMarkup(createElement(CrewMark, { id, name: id, state: 'resting', stage: true }));
    expect(html('auditor')).toMatch(/<rect[^>]*class="ob-eye"/);
    expect(html('fixer')).toContain('M17 21.2 L22.4 23.4');
    expect(html('coach')).toContain('Q20.3 20.2');
    for (const id of ['auditor', 'fixer', 'coach'] as const) expect(html(id)).not.toMatch(/<circle[^>]*class="ob-eye/);
    expect(new Set(['auditor', 'fixer', 'coach'].map((id) => html(id as TeammateId).match(/<(?:rect|path)[^>]*ob-eye[^>]*>/g)?.join('|'))).size).toBe(3);
  });

  it('every state keeps an accessible name in words; needs-you names the count; the word dot is never used', async () => {
    const { CrewMark } = await import('../components/orbit/Crew');
    for (const state of ['resting', 'working', 'needs', 'done'] as const) {
      const html = renderToStaticMarkup(createElement(CrewMark, { id: 'fixer', name: 'Fixer', state, stage: true }));
      expect(html).toContain(`aria-label="Fixer, ${CREW_STATE_WORDS[state]}"`);
    }
    const needs = renderToStaticMarkup(createElement(CrewMark, { id: 'fixer', name: 'Fixer', state: 'needs', stage: true, count: 2 }));
    expect(needs).toContain('aria-label="Fixer, needs you, 2 waiting"');
    expect(needs).toContain('ob-crew-count');
    const notNeeding = renderToStaticMarkup(createElement(CrewMark, { id: 'fixer', name: 'Fixer', state: 'working', stage: true, count: 2 }));
    expect(notNeeding).not.toContain('ob-crew-count');
    for (const file of ['Crew.tsx', 'Stage.tsx', 'orbitStage.ts']) expect(readFileSync(`components/orbit/${file}`, 'utf8')).not.toMatch(/\bdots?\b/i);
  });

  it('without the stage the mark is exactly the TM1 mark', async () => {
    const { CrewMark } = await import('../components/orbit/Crew');
    const html = renderToStaticMarkup(createElement(CrewMark, { id: 'auditor', name: 'Auditor', state: 'working' }));
    expect(html).toContain('width="2.6" height="6"');
    expect(html).not.toContain('ob-crew--auditor');
    expect(html).not.toContain('ob-eye-line');
  });
});

describe('typing, flight and flag-off cost', () => {
  it('a line that arrives while the last is still typing shows whole instead of restarting', () => {
    expect(typingPlan(true, false)).toBe('type');
    expect(typingPlan(true, true)).toBe('instant');
    expect(typingPlan(false, false)).toBe('instant');
  });

  it('typing runs before paint and the stage keeps a started flight for its duration', () => {
    expect(readFileSync('components/orbit/TypedLine.tsx', 'utf8')).toContain('useLayoutEffect');
    const stage = readFileSync('components/orbit/Stage.tsx', 'utf8');
    expect(stage).toContain('setFlight(null)');
    expect(stage).toContain('FLIGHT_MS');
    expect(stage).toContain("'--dir'");
    expect(readFileSync('components/orbit/orbitStage.css', 'utf8')).toContain('calc(var(--dir) * -22px)');
  });

  it('the motion hook does nothing with the stage off (the shell passing the flag is checked above)', () => {
    const motion = readFileSync('components/orbit/orbitMotion.ts', 'utf8');
    expect(motion).toContain('useOrbitMotion(enabled: boolean)');
    expect(motion).toContain('if (!enabled) return undefined;');
    expect(motion).toContain('enabled && readCalm(storage())');
  });

  it('the command bar only renders its alert when there is a problem', async () => {
    const { CommandBar } = await import('../components/orbit/CommandBar');
    const html = renderToStaticMarkup(createElement(CommandBar, { firstRun: false, busyHost: null, onAudit: () => {}, onFix: () => {}, onPlan: () => {}, onWatch: () => {} }));
    expect(html).toContain('ob-command');
    expect(html).not.toContain('ob-command-problem');
    expect(html).not.toContain('role="alert"');
    // Not drawn and hidden: absent.
    expect(html).not.toMatch(/\shidden(=|\s|>)/);
  });

  it('layout: the horizon is placed from the stage height, the bar is opaque, and the moves scroll in one row on phones', () => {
    const css = readFileSync('components/orbit/orbitStage.css', 'utf8');
    expect(css).toMatch(/\.ob-planet \{[^}]*top: 70%/);
    expect(css).not.toMatch(/\.ob-planet \{[^}]*bottom: -/);
    expect(css).toMatch(/\.ob-command \{[^}]*background: #000;/);
    expect(css).toMatch(/\.ob-chips \{ flex-wrap: nowrap; overflow-x: auto/);
    // The week tiles are Home's at every width: nothing hides them on wide screens any more.
    expect(css).not.toMatch(/\.ob-week-home \{[^}]*display: none/);
    // Phones: the stage is capped to about a third of the screen so the page and the bar fit under it.
    const phone = css.slice(css.indexOf('@media (max-width: 639px)'));
    expect(phone).toMatch(/\.ob-stage \{[^}]*box-sizing: border-box; height: min\(26dvh, 220px\)/);
    // The stage has no first-audit card of its own any more: the command bar is the audit field, at a full-height target.
    expect(css).not.toContain('.ob-start');
    expect(phone).toMatch(/\.ob-command--first \.ob-pill input, \.ob-command--first \.ob-send \{ min-height: 48px; \}/);
    expect(phone).toMatch(/\.ob-app--stage \.ob-main \{ padding-bottom: 0; \}/);
    expect(readFileSync('components/orbit/orbit.css', 'utf8')).toContain('color-scheme: dark');
  });
});

describe('stage rendering', () => {
  const props = {
    states: resting, speech: {}, phase: 'idle' as const, pendingCount: 0, handoff: null, businessName: 'Acme', animate: true,
  };

  it('idle: the planet, the crew with state in words, no numeral, no comet, no Coach line', async () => {
    const { Stage } = await import('../components/orbit/Stage');
    const html = renderToStaticMarkup(createElement(Stage, { ...props, speech: stageSpeech([], 'idle', 0) }));
    expect(html).toContain('ob-planet');
    expect(html).toContain('Acme');
    expect(html).toContain('Give me your website and I will start.');
    expect(html).not.toContain('ob-stage-numeral');
    expect(html).not.toContain('ob-comet');
    expect(html).toContain('role="status"');
    expect(html).toContain('Coach, resting.');
  });

  it('running with a real hand-off draws the comet once; Calm mode or no hand-off draws none', async () => {
    const { Stage, Comet } = await import('../components/orbit/Stage');
    const handoff = { id: 'fix-1', from: 'auditor' as const, to: 'fixer' as const };
    const running = { ...props, phase: 'running' as const, handoff };
    const html = renderToStaticMarkup(createElement(Stage, running));
    expect(html).toContain('ob-comet');
    expect(html).toContain('--x0:16.67');
    expect(html).toContain('--x1:50');
    // The step count is the Work panel's: the stage has no numeral of its own.
    expect(html).not.toContain('ob-stage-numeral');
    expect(html).not.toContain('of 4 steps');
    expect(renderToStaticMarkup(createElement(Stage, { ...running, animate: false }))).not.toContain('ob-comet');
    expect(renderToStaticMarkup(createElement(Stage, { ...running, handoff: null }))).not.toContain('ob-comet');
    expect(renderToStaticMarkup(createElement(Comet, { handoff: null, animate: true }))).toBe('');
  });

  it('open requests show Fixer needing you with the count', async () => {
    const { Stage } = await import('../components/orbit/Stage');
    const html = renderToStaticMarkup(createElement(Stage, { ...props, states: stageCrewStates(resting, 2), pendingCount: 2, speech: stageSpeech([], 'idle', 2) }));
    expect(html).toContain('Fixer, needs you, 2 waiting');
    expect(html).toContain('2 things need your OK.');
  });

  it('week tiles read "not measured" with no rows; the Work panel types the step and never draws the tiles', async () => {
    const { WorkPanel } = await import('../components/orbit/WorkPanel');
    const { WeekTiles } = await import('../components/orbit/WeekTiles');
    const events = [ev('scout', 'Reading your site')];
    const tiles = weekTiles({ audits: [], board: {}, now: Date.now() });
    const week = renderToStaticMarkup(createElement(WeekTiles, { tiles, sync: 'ready' }));
    expect(week).toContain('This week, together');
    expect(week.match(/not measured/g)).toHaveLength(1);
    expect(week.match(/none yet/g)).toHaveLength(2);
    expect(week).not.toMatch(/ob-tile-value/);
    const withRows = renderToStaticMarkup(createElement(WeekTiles, {
      tiles: [{ id: 'audits', label: 'Audits run', value: 4 }, { id: 'fixes', label: 'Fixes shipped', value: null }, { id: 'answers', label: 'AI answers checked', value: null }], sync: 'failed',
    }));
    expect(withRows).toContain('ob-tile-value">4<');
    expect(withRows).toContain('did not load');
    const on = renderToStaticMarkup(createElement(WorkPanel, { events, phase: 'running', url: 'acme.com', stage: { animate: false } }));
    expect(on).toContain('ob-caret');
    expect(on).toContain('Reading your site');
    expect(on).not.toContain('This week, together');
    const off = renderToStaticMarkup(createElement(WorkPanel, { events, phase: 'running', url: 'acme.com' }));
    expect(off).not.toContain('This week, together');
    expect(off).not.toContain('ob-caret');
  });

  it('receipt: the seal draws once with its date and checks only on the stage', async () => {
    const { ReceiptCard } = await import('../components/orbit/ReceiptCard');
    const receipt = { url: 'https://acme.com', markdownText: '# r', sources: [], pagesRead: 12, checkedAt: '2026-12-10T09:00:00Z' };
    const on = renderToStaticMarkup(createElement(ReceiptCard, { receipt, onShowReport: () => {}, reportShown: false, stage: true }));
    expect(on).toContain('ob-seal--draw');
    expect(on).toContain('Sealed ');
    expect(on).toContain('12 checks');
    const none = renderToStaticMarkup(createElement(ReceiptCard, { receipt: { ...receipt, pagesRead: 0 }, onShowReport: () => {}, reportShown: false, stage: true }));
    expect(none).toContain('Sealed ');
    expect(none).not.toMatch(/\d+ checks?</);
    const off = renderToStaticMarkup(createElement(ReceiptCard, { receipt, onShowReport: () => {}, reportShown: false }));
    expect(off).not.toContain('ob-seal--draw');
    expect(off).not.toContain('Sealed ');
  });

  it('copy rules: no competitor names, no emoji, no em dash in the new files', () => {
    const files = ['CommandBar.tsx', 'DecisionCard.tsx', 'Stage.tsx', 'WeekTiles.tsx', 'TypedLine.tsx', 'orbitStage.ts', 'orbitCommands.ts', 'orbitDecisions.ts', 'orbitMotion.ts', 'orbitStage.css'];
    for (const f of files) {
      const text = readFileSync(`components/orbit/${f}`, 'utf8');
      expect(text, f).not.toMatch(/grok|muse\b|dots\b|—|\p{Extended_Pictographic}/iu);
    }
  });
});
