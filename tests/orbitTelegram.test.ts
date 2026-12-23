/**
 * Orbit inside the Telegram Mini App (Track TM2): the flag and /api/health, who gets Orbit there,
 * "never mix designs", motion and safe areas, and the Stars-only rule.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import type { Env } from '../worker/env';
import { orbitShellHealth } from '../worker/orbitShell';
import { PREPROD_GATED_FLAGS } from '../worker/preprodFlags';
import { parseJsonc } from '../scripts/lib/jsonc.mjs';
import { orbitEligible, orbitPending } from '../services/orbit/orbitFlag';
import { orbitLaunchFromSearch, telegramMotionFocus } from '../services/orbit/orbitTelegram';
import { isStripeCheckoutAvailable } from '../components/paywall/paymentOptions';

// The shell's Inbox read, empty: the shell renders for real around it.
vi.mock('../components/orbit/useActionRequests', () => ({
  useActionRequests: () => ({ open: [], state: 'ready', refresh: async () => {} }),
  isOpen: () => true,
}));

async function renderShell(props: { stage?: boolean; inTelegram?: boolean }) {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { OrbitShell } = await import('../components/orbit/OrbitShell');
  return renderToStaticMarkup(createElement(OrbitShell, {
    dna: null, accountLabel: null, onOpenClassic: () => {}, onLeaveOrbit: () => {}, onSignOut: () => {}, ...props,
  }));
}

const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

describe('ORBIT_TELEGRAM and /api/health', () => {
  it('orbit.telegram is true only with the shell on and the Telegram flag on', () => {
    expect(orbitShellHealth({}).telegram).toBe(false);
    expect(orbitShellHealth({ ORBIT_SHELL: 'true' }).telegram).toBe(false);
    expect(orbitShellHealth({ ORBIT_SHELL: 'true', ORBIT_TELEGRAM: 'false' }).telegram).toBe(false);
    expect(orbitShellHealth({ ORBIT_SHELL: 'true', ORBIT_TELEGRAM: 'true' })).toEqual({ enabled: true, since: null, stage: false, telegram: true, android: false, rules: false });
    // The shell is the kill switch: with it off, Telegram is off too.
    expect(orbitShellHealth({ ORBIT_SHELL: 'false', ORBIT_TELEGRAM: 'true' }).telegram).toBe(false);
    expect(orbitShellHealth({ ORBIT_TELEGRAM: 'true' }).telegram).toBe(false);
  });

  it('orbit.android needs ORBIT_ANDROID and ORBIT_ACTIVITY, and nothing else', () => {
    const on = 'true';
    // Both on: true, with or without the web shell and its account-age day.
    expect(orbitShellHealth({ ORBIT_ANDROID: on, ORBIT_ACTIVITY: on }).android).toBe(true);
    expect(orbitShellHealth({ ORBIT_ANDROID: on, ORBIT_ACTIVITY: on, ORBIT_SHELL: 'true', ORBIT_SHELL_SINCE: '2026-12-10' }).android).toBe(true);
    expect(orbitShellHealth({ ORBIT_ANDROID: on, ORBIT_ACTIVITY: on, ORBIT_SHELL: 'false' }).android).toBe(true);
    // Either one missing or off: false.
    expect(orbitShellHealth({ ORBIT_ANDROID: on }).android).toBe(false);
    expect(orbitShellHealth({ ORBIT_ACTIVITY: on }).android).toBe(false);
    expect(orbitShellHealth({ ORBIT_ANDROID: 'false', ORBIT_ACTIVITY: on }).android).toBe(false);
    expect(orbitShellHealth({ ORBIT_ANDROID: on, ORBIT_ACTIVITY: 'false' }).android).toBe(false);
    expect(orbitShellHealth({ ORBIT_ANDROID: 'maybe', ORBIT_ACTIVITY: on }).android).toBe(false);
    expect(orbitShellHealth({}).android).toBe(false);
    // The other fields do not move with it.
    expect(orbitShellHealth({ ORBIT_ANDROID: on, ORBIT_ACTIVITY: on })).toEqual({ enabled: false, since: null, stage: false, telegram: false, android: true, rules: false });
  });

  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const health = async (vars: Partial<Env>) => {
    const env = { ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher, ALLOWED_ORIGINS: 'https://luminarasuite.com', WEBAPP_URL: 'https://luminarasuite.com/', ...vars } as Env;
    const res = await worker.fetch(new Request('https://luminarasuite.com/api/health'), env, ctx);
    return ((await res.json()) as { orbit: unknown }).orbit;
  };

  it('the public health route carries the shape', async () => {
    expect(await health({})).toEqual({ enabled: false, since: null, stage: false, telegram: false, android: false, rules: false });
    expect(await health({ ORBIT_SHELL: 'true', ORBIT_SHELL_SINCE: '2026-12-10', ORBIT_TELEGRAM: 'true' })).toEqual({ enabled: true, since: '2026-12-10', stage: false, telegram: true, android: false, rules: false });
    expect(await health({ ORBIT_ANDROID: 'true', ORBIT_ACTIVITY: 'true' })).toEqual({ enabled: false, since: null, stage: false, telegram: false, android: true, rules: false });
    expect(await health({ ORBIT_ANDROID: 'true' })).toEqual({ enabled: false, since: null, stage: false, telegram: false, android: false, rules: false });
    expect(await health({ ORBIT_SHELL: 'false', ORBIT_TELEGRAM: 'true' })).toEqual({ enabled: false, since: null, stage: false, telegram: false, android: false, rules: false });
  });

  const wrangler = parseJsonc(read('wrangler.jsonc')) as {
    vars: Record<string, string>;
    env: { production: { vars: Record<string, string> }; staging: { vars: Record<string, string> } };
  };
  it('top level and production are "false", staging is "true", and the flag is on the gated list', () => {
    expect(wrangler.vars.ORBIT_TELEGRAM).toBe('false');
    expect(wrangler.env.production.vars.ORBIT_TELEGRAM).toBe('false');
    expect(wrangler.env.staging.vars.ORBIT_TELEGRAM).toBe('true');
    // ORBIT_ANDROID: staging on, top level and production off, and gated like the others.
    expect(wrangler.vars.ORBIT_ANDROID).toBe('false');
    expect(wrangler.env.production.vars.ORBIT_ANDROID).toBe('false');
    expect(wrangler.env.staging.vars.ORBIT_ANDROID).toBe('true');
    expect(PREPROD_GATED_FLAGS as readonly string[]).toContain('ORBIT_ANDROID');
    expect(orbitShellHealth(wrangler.env.production.vars).android).toBe(false);
    expect(orbitShellHealth(wrangler.env.staging.vars).android).toBe(true);
    for (const file of ['.dev.vars.example', '.env.staging.example', '.env.production.example']) {
      expect(read(file)).toMatch(/ORBIT_ANDROID=false/);
      expect(read(file)).toMatch(/ORBIT_TELEGRAM=false/);
    }
    expect(orbitShellHealth(wrangler.env.production.vars).telegram).toBe(false);
    expect(orbitShellHealth(wrangler.env.staging.vars).telegram).toBe(true);
    expect(PREPROD_GATED_FLAGS as readonly string[]).toContain('ORBIT_TELEGRAM');
  });
});

describe('who gets Orbit inside Telegram', () => {
  const day = { enabled: true, since: '2026-12-10' };
  const base = { inTelegram: true, signedIn: true, accountCreatedMs: null, choice: null } as const;

  it('needs the shell flag, the Telegram flag and a signed-in user', () => {
    expect(orbitEligible({ ...base, health: { ...day, telegram: true } })).toBe(true);
    expect(orbitEligible({ ...base, health: { ...day, telegram: false } })).toBe(false);
    expect(orbitEligible({ ...base, health: day })).toBe(false);
    expect(orbitEligible({ ...base, health: undefined })).toBe(false);
    expect(orbitEligible({ ...base, health: { enabled: false, since: null, telegram: true } })).toBe(false);
    expect(orbitEligible({ ...base, health: { ...day, telegram: true }, signedIn: false })).toBe(false);
  });

  it('account age does not apply: a Telegram session carries no creation time, so the flags decide', () => {
    const on = { ...base, health: { ...day, telegram: true } };
    expect(orbitEligible({ ...on, accountCreatedMs: Date.parse('2020-01-01T00:00:00Z') })).toBe(true);
    expect(orbitEligible({ ...on, accountCreatedMs: null })).toBe(true);
  });

  it('?orbit=0 opts out and ?orbit=1 opts in, but never past the flags', () => {
    const on = { ...base, health: { ...day, telegram: true } };
    expect(orbitEligible({ ...on, choice: 'off' })).toBe(false);
    expect(orbitEligible({ ...on, choice: 'on' })).toBe(true);
    expect(orbitEligible({ ...base, health: { ...day, telegram: false }, choice: 'on' })).toBe(false);
    expect(orbitEligible({ ...base, health: { enabled: false, since: null, telegram: true }, choice: 'on' })).toBe(false);
  });

  it('the web rule is unchanged', () => {
    const web = { health: { ...day, telegram: true }, inTelegram: false, signedIn: true, choice: null } as const;
    expect(orbitEligible({ ...web, accountCreatedMs: Date.parse('2026-12-10T08:00:00Z') })).toBe(true);
    expect(orbitEligible({ ...web, accountCreatedMs: Date.parse('2026-12-09T08:00:00Z') })).toBe(false);
    expect(orbitEligible({ ...web, accountCreatedMs: null })).toBe(false);
  });

  it('never holds the Mini App on a loader for an account age it cannot have, but waits for health', () => {
    const p = { authLoading: false, signedIn: true, inTelegram: true, choice: null, health: { ...day, telegram: true }, healthReady: true, ageReady: false } as const;
    expect(orbitPending(p)).toBe(false);
    // Health not answered yet: the loader shows, so the classic shell never flashes before Orbit.
    expect(orbitPending({ ...p, health: undefined, healthReady: false })).toBe(true);
    // Signed out or still loading the sign-in: nothing to wait for.
    expect(orbitPending({ ...p, health: undefined, healthReady: false, signedIn: false })).toBe(false);
    expect(orbitPending({ ...p, health: undefined, healthReady: false, authLoading: true })).toBe(false);
    expect(orbitPending({ ...p, health: undefined, healthReady: false, choice: 'off' })).toBe(false);
    // The web does not wait for health without an opt-in (production is unchanged).
    expect(orbitPending({ ...p, inTelegram: false, health: undefined, healthReady: false })).toBe(false);
    // An explicit opt-in still waits for health, as on the web.
    expect(orbitPending({ ...p, choice: 'on', healthReady: false })).toBe(true);
    expect(orbitPending({ ...p, choice: 'on' })).toBe(false);
    expect(orbitPending({ ...p, choice: 'off', healthReady: false })).toBe(false);
  });
});

describe('where a bot button opens the Mini App', () => {
  it('reads ?orbit_open= and ignores anything else', () => {
    expect(orbitLaunchFromSearch('?orbit_open=work')).toBe('work');
    expect(orbitLaunchFromSearch('?x=1&orbit_open=inbox')).toBe('inbox');
    expect(orbitLaunchFromSearch('?orbit_open=home')).toBe('home');
    expect(orbitLaunchFromSearch('?startapp=dashboard&orbit_open=classic')).toBe('classic');
    expect(orbitLaunchFromSearch('?orbit_open=../admin')).toBeNull();
    expect(orbitLaunchFromSearch('')).toBeNull();
  });

  it('only opens a place inside Telegram', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { useOrbitShell } = await import('../services/orbit/useOrbitShell');
    vi.stubGlobal('window', { location: { search: '?orbit_open=inbox' }, localStorage: { getItem: () => null, setItem: () => {} } });
    try {
      const launchOf = (inTelegram: boolean) => {
        const Probe = () => createElement('i', { 'data-launch': String(useOrbitShell({ loading: false, authenticated: false, source: null }, inTelegram).launch) });
        return renderToStaticMarkup(createElement(Probe));
      };
      expect(launchOf(true)).toContain('data-launch="inbox"');
      expect(launchOf(false)).toContain('data-launch="null"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('never mix designs: no classic Telegram chrome inside Orbit', () => {
  const app = read('App.tsx');
  const orbitBranch = app.slice(app.indexOf('if (orbit.active) {'), app.indexOf('// Main App Shell'));

  it('keeps the return to Orbit inside the header, clear of Tools and Plan', () => {
    const header = app.slice(app.indexOf('<header data-testid="app-header"'), app.indexOf('</header>'));
    expect(header).toContain('if (showOrbitReturn) return orbit.backToOrbit()');
    expect(header).toContain("aria-label={showOrbitReturn ? 'Back to Orbit'");
    expect(app).not.toContain('onClick={orbit.backToOrbit}');
  });

  it('the Orbit branch of App returns before the classic shell, and holds no TelegramBottomNav or classic header', () => {
    expect(orbitBranch.length).toBeGreaterThan(200);
    expect(orbitBranch).not.toContain('TelegramBottomNav');
    expect(orbitBranch).not.toContain('app-header');
    expect(orbitBranch).toContain('<OrbitShell');
    expect(app.indexOf('if (orbit.active) {')).toBeLessThan(app.indexOf('<TelegramBottomNav'));
    // The bottom nav is drawn only by the classic shell, after Orbit has had its turn.
    expect(app.indexOf('<TelegramBottomNav')).toBeGreaterThan(app.indexOf('// Main App Shell'));
  });

  it('the shell itself draws no classic Telegram navigation inside Telegram', async () => {
    const html = await renderShell({ inTelegram: true, stage: true });
    expect(html).toContain('ob-app--tg');
    expect(html).not.toContain('Telegram navigation');
  });

  it('nothing under components/orbit imports the classic Telegram nav or header', () => {
    for (const file of readdirSync('components/orbit').filter((f) => /\.tsx?$/.test(f))) {
      const src = read(`components/orbit/${file}`);
      expect(src, file).not.toMatch(/TelegramBottomNav|components\/telegram/);
    }
  });

  it('outside Orbit nothing changed: the classic shell still draws the bottom nav in Telegram', () => {
    expect(app).toMatch(/\{inTelegram && \(\s*<TelegramBottomNav/);
  });

  it('Orbit hands a Telegram bot link\'s site to its audit box, and a "Switch to classic" tap lands on the classic shell', () => {
    expect(orbitBranch).toContain('initialAuditUrl={inTelegram ? telegramAuditUrl : undefined}');
    expect(orbitBranch).toContain('orbit.leave()');
  });
});

describe('safe areas, theme and motion in the Mini App', () => {
  const css = read('components/orbit/orbitTelegram.css');

  it('clears the top, sides and the home indicator with Telegram\'s insets, falling back to env()', () => {
    for (const name of ['safe-area-inset-top', 'safe-area-inset-bottom', 'safe-area-inset-left', 'safe-area-inset-right']) {
      expect(css).toContain(`--tg-viewport-${name}`);
      expect(css).toContain(`--tg-viewport-content-${name}`);
      expect(css).toContain(`env(${name}`);
    }
    expect(css).toMatch(/\.ob-app\.ob-app--tg \.ob-tabbar \{\s*padding-bottom: calc\(6px \+ var\(--tg-viewport-safe-area-inset-bottom/);
    expect(css).toContain('var(--tg-viewport-stable-height');
  });

  it('stays black and gold: no Telegram theme colour is read', () => {
    expect(css).not.toContain('var(--tg-theme');
    for (const file of readdirSync('components/orbit').filter((f) => /\.(css|tsx?)$/.test(f))) {
      expect(read(`components/orbit/${file}`), file).not.toContain('var(--tg-theme');
    }
  });

  it('the Mini App chrome colours come from the shared tokens', () => {
    const tma = read('services/telegram/tma.ts');
    expect(tma).toContain("from '../../shared/tokens/telegramTheme.generated'");
    expect(tma).toContain('TELEGRAM_THEME_FALLBACK.bg_color');
    expect(tma).not.toMatch(/setHeaderColor\('#/);
    expect(tma).not.toMatch(/setBackgroundColor\('#/);
    expect(tma).not.toMatch(/setBottomBarColor\('#/);
  });

  it('only one character moves: the working one, else the one that needs you; everyone else is still', async () => {
    const rest = { auditor: 'resting', fixer: 'resting', coach: 'resting' } as const;
    expect(telegramMotionFocus(rest)).toBeNull();
    expect(telegramMotionFocus({ ...rest, fixer: 'working' })).toBe('fixer');
    expect(telegramMotionFocus({ ...rest, coach: 'needs' })).toBe('coach');
    expect(telegramMotionFocus({ auditor: 'needs', fixer: 'working', coach: 'working' })).toBe('fixer');
    expect(telegramMotionFocus({ ...rest, auditor: 'done' })).toBeNull();
    // The shell reports it (inside Telegram only), and the CSS stills the others.
    expect(await renderShell({ inTelegram: true })).toContain('data-tg-focus="none"');
    expect(await renderShell({ inTelegram: false })).not.toContain('data-tg-focus');
    expect(css).toContain(":not([data-tg-focus='auditor']) .ob-crew--auditor");
    expect(css).toContain(":not([data-tg-focus='fixer']) .ob-crew--fixer");
    expect(css).toContain(":not([data-tg-focus='coach']) .ob-crew--coach");
    expect(css).toContain('.ob-crew--resting svg');
  });

  it('Calm mode stays in the top bar on a phone: a real switch behind the Account button', async () => {
    const html = await renderShell({ stage: true, inTelegram: true });
    const actions = html.slice(html.indexOf('id="ob-account-actions"'), html.indexOf('</aside>'));
    expect(actions).toMatch(/role="switch" aria-checked="false"[^>]*>Calm mode: off</);
    expect(html).toContain('aria-controls="ob-account-actions">Account</button>');
    // The rail foot (where the button and its list are) is the phone's top bar and is not hidden in Telegram.
    expect(css).not.toMatch(/ob-(rail-foot|account-menu|account-btn)[^}]*display:\s*none/);
    expect(read('components/orbit/orbit.css')).toMatch(/\.ob-rail-foot \{ margin: 0 0 0 auto; flex-direction: row/);
  });
});

describe('Stars only: nothing in Orbit leads to an external payment page', () => {
  const orbitSources = readdirSync('components/orbit')
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => ({ f, src: read(`components/orbit/${f}`) }));

  it('no Orbit file opens a checkout, a card page or a pricing link', () => {
    for (const { f, src } of orbitSources) {
      expect(src, f).not.toMatch(/stripe|checkout|window\.open|location\.href|pricing/i);
    }
  });

  it('the only external links in Orbit are the receipt\'s public report and the audit\'s own sources, opened through the SDK in Telegram', () => {
    const anchors = orbitSources.flatMap(({ f, src }) => (src.match(/<a\b[^>]*href=\{?[^>]*>/g) ?? []).map((a) => `${f}: ${a.replace(/\s+/g, ' ')}`));
    const external = anchors.filter((a) => !a.includes('href="#ob-main"'));
    expect(external).toHaveLength(2);
    expect(external.map((a) => a.split(':')[0]).sort()).toEqual(['ReceiptCard.tsx', 'ReportView.tsx']);
    const receipt = read('components/orbit/ReceiptCard.tsx');
    expect(receipt).toContain('openExternalLink(link.url)');
    expect(receipt).toContain('inTelegram');
    // The report screen lists the sources the audit cited: the same rule, and no other link.
    const report = read('components/orbit/ReportView.tsx');
    expect(report).toContain('href={source.uri}');
    expect(report).toContain('openExternalLink(source.uri)');
    expect(report).toContain('inTelegram');
    expect(read('services/telegram/tma.ts')).toMatch(/export function openExternalLink[\s\S]*openLink\(url\)/);
  });

  it('upgrade prompts inside Orbit open the Stars-only paywall in Telegram, and only there', () => {
    const app = read('App.tsx');
    const branch = app.slice(app.indexOf('if (orbit.active) {'), app.indexOf('// Main App Shell'));
    expect(branch).toContain('{inTelegram && <PaywallSlot />}');
    // That paywall never offers a card rail inside Telegram.
    expect(isStripeCheckoutAvailable({ ok: true, stripeCheckout: true }, true)).toBe(false);
    expect(read('components/paywall/PaywallModal.tsx')).toContain('resolvePaymentOptions({ inTelegram: inTg');
  });

  it('"All tools" and "Switch to classic" lead to the classic Mini App, whose paywall is the same Stars-only one', () => {
    const app = read('App.tsx');
    expect(app).toContain('{inTelegram && (\n        <TelegramBottomNav');
    expect(app).toMatch(/onOpenPaywall=\{\(\) => window\.dispatchEvent\(new CustomEvent\('luminara-open-paywall'\)\)\}/);
  });

  it('the pricing button of the audit view is not wired inside Orbit', () => {
    const shell = read('components/orbit/OrbitShell.tsx');
    expect(shell.slice(shell.indexOf('<InstantAuditView'), shell.indexOf('/>', shell.indexOf('<InstantAuditView')))).not.toContain('onSeePricing');
  });
});
