# Design system: Luminara Suite

Locked system for marketing and app chrome. Pages share tokens and voice; they
vary only within the macrostructure family below. Do not rotate themes per page.

## Genre

Atmospheric dark visibility tool (Night Foundry register).

## Macrostructure family

- Marketing pages: Workbench base
  - Landing: space story (sunrise globe hero with the inline live crawl check, statement, four-chapter globe story, report, value props, FAQ, closing horizon)
  - Pricing: Catalogue-within-Workbench
  - Why / How / AI: Narrative Workflow or Split Studio variants
- App pages: util Workbench (tool chrome; atmosphere subtle only)
  - Orbit app shell (Track TM1, behind `ORBIT_SHELL`): see "Orbit" below. Where it and this file disagree, Orbit wins inside the app only.
- Content pages (Privacy/Terms): Long Document (no blooms)

## Theme (custom, brand-mapped)

Paper band: dark. Display: classical-serif roman (Instrument Serif). Accent: warm amber-gold.

Colour and radius tokens live in `shared/tokens/tokens.json` (source of truth; `npm run tokens:generate` writes `tokens.generated.css`, which `tokens.css` imports, and the Android and Telegram copies). Other tokens stay in `tokens.css`. Tailwind `gold` / `surface` / `ink` map to the same brand.

Accent budget: at most 5% of viewport chromatic area. No second accent hue.
Ban on marketing: gradient wordmarks (`.gold-text`); glassmorphism panels; fake browser chrome.

## Typography

- Display: Instrument Serif, weight 400, style normal (never italic headers)
- Body: Outfit 300-500
- Mono: JetBrains Mono 400-500
- Display tracking: -0.02em
- Type scale anchor: `--text-display` = clamp(2.5rem, 8vw + 1rem, 4.5rem)
- Hero headline: at most 7 words preferred; brand name is hero-level

## Spacing

4-pt named scale in `tokens.css`. Section break minimum `--space-3xl`. No card grid in heroes.

## Motion

- Stance: CSS + rAF only (no framer/gsap/three on critical path)
- Easings: `--ease-out`, `--ease-in-out`, `--ease-in`
- Ship 2-3 intentional motions on visually led surfaces; avoid decorative noise

## Craft gates (shipping checklist)

- The claim is the hero headline at display size. Brand sits in the nav and one eyebrow above the claim
- Landing hero is the SpaceStage sunrise horizon + serif claim + one domain input (see components/marketing/earth/README.md)
- Menu pages share MarketingAtmosphere (starfield) + MarketingPageShell
- One nav link set and one footer on every marketing page (MarketingChromeContext, built in App.tsx)
- Opacity modifiers need theme colors (`bg-gold/10`, `text-ink/75`). `bg-[var(--token)]/10` compiles to nothing in Tailwind 3
- Font sizes from tokens use `text-[length:var(--token)]`. A bare `text-[var(--token)]` is parsed as a color and silently drops the size
- Marketing body copy is `.mkt-body` (17px). No 14px light gray paragraphs
- Section surfaces alternate paper / paper-2. Eyebrows are the only accent text
- Honest sell points only: dual surface, evidence labels, operator loop / MCP. No invented customer counts or ROI
- Marketing pages address operators and owners. No investor-addressed copy on customer pages
- Marketing and app use the same names: Instant Audit, Ask, Dashboard
- No default Inter/Roboto/Arial stacks on marketing
- No purple-on-white / cream-terracotta / broadsheet default clusters
- Labs and simulated metrics are labeled in UI
- Prefer edit over inventing new visual systems
- Ban on marketing: gradient wordmarks; glassmorphism; fake browser chrome; Blender glow underlays behind the Probe; third-party video hotlinks without owned assets

## Orbit (the app, Track TM1)

The plan is `docs/plans/teammate-redesign.md` section 5; code in `components/orbit/`.

- Places, not tools: Home, Teammates and Inbox, with the Work panel beside them. These names replace Ask and Dashboard inside Orbit.
- Same palette and type. Serif (roman, never italic) for questions and numerals; Outfit for everything else. Radii 16 to 24px; pills for buttons and fields.
- Gold stays for live things and the one action. The gold gradient border marks only the card that needs the owner. Still no gradient text and no glass panels.
- The crew (Auditor lens, Fixer diamond, Coach four-point star) are gold shapes, never human faces or round eyes. TM1 draws them static with bar eyes; each state (resting, working, needs you, done) is a ring style and always words too.
- Every crew state, step and Work panel line comes from a real audit event. A count with no measurement is hidden, never shown as 0.
- No looping motion in TM1; `prefers-reduced-motion` turns transitions off.
- TM1.5 (`ORBIT_STAGE`): Home opens on a mission-control stage (a CSS and SVG planet horizon with the crew in orbit), with a pill command bar, week tiles in the Work panel, a seal that draws once on the receipt and decision cards. Eyes are their own per character (Auditor slits, Fixer slanted slits, Coach small crescents). Motion is transforms and opacity only (the seal draws with a one-time stroke offset): resting breathes (the only endless loop, paused while the tab is hidden), working plays one gesture a few times (Auditor sweeps, Fixer taps, Coach nods), needs you bobs three times then holds a still ring and the count, done glows twice. The Calm mode switch (stored on the device) and `prefers-reduced-motion` still all of it. The gold gradient border stays on the one card that needs the owner.
- The marketing bans in this file (card grids in heroes, glass, gradient wordmarks) stay for marketing pages; Orbit's cards inside the app are allowed.
