/**
 * White paper copy. Numeric claims live inside a cited span so the page can
 * show Fact, Estimate, or Speculation plus a source link.
 */
import { PLAY_STORE_URL, TELEGRAM_BOT_URL, TELEGRAM_MINI_APP_PUBLIC_URL } from './platformSurfaces';
import { WHITE_PAPER_IMAGE_BY_FILE, WHITE_PAPER_OG_PATH } from './whitePaperImages.generated';
import { compareSourceIds, type SourceId } from './whitePaperSources';

export const WHITE_PAPER_PATH = '/white-paper';
export const WHITE_PAPER_PDF_PATH = '/white-paper.pdf';
export { WHITE_PAPER_OG_PATH };

/** Visible H1. The crawler H1 uses the same sentence. */
export const WHITE_PAPER_H1 = 'Product and methodology.';

/** Source-access date on the appendix, and the day this edition was revised. */
export const WHITE_PAPER_PUBLISHED = '2026-11-02';
export const WHITE_PAPER_MODIFIED = '2026-11-30';

export const WHITE_PAPER_DESCRIPTION =
  'Product and methodology paper for independent real estate agencies. Every number is tagged Fact, Estimate, or Speculation, with a source.';

export const WHITE_PAPER_SECTION_IDS = [
  'executive-summary',
  'how-measurement-works',
  'competitive-map',
  'problem',
  'evidence',
  'market-category',
  'product-surfaces-gtm',
  'monetization',
  'risks-open-questions',
  'glossary',
  'appendix',
  'stars-payout',
  'onchain-telegram-adjacency',
  'architecture',
  'sources',
] as const;

export type ClaimLabel = 'Fact' | 'Estimate' | 'Speculation';

export interface Cited {
  text: string;
  label: ClaimLabel;
  sources: readonly [SourceId, ...SourceId[]];
  note?: string;
}

export type Rich = string | Cited;

export const WHITE_PAPER_SHOTS = {
  'web-landing.png': {
    alt: 'Luminara Suite home page with the headline Be the answer AI gives and a domain field.',
    caption: 'Web Suite at luminarasuite.com. The free check reads a homepage, robots.txt, and llms.txt. Card passes are bought here.',
    illustrative: false,
    ...WHITE_PAPER_IMAGE_BY_FILE['web-landing.png'],
  },
  'web-product.png': {
    alt: 'Illustrative sample report for an example agency. Not a measurement.',
    caption: 'Illustrative example, not a measurement. The rows show the report shape on the sample report page.',
    illustrative: true,
    ...WHITE_PAPER_IMAGE_BY_FILE['web-product.png'],
  },
  'play-listing.png': {
    alt: 'Google Play listing page for the Luminara Suite companion app.',
    caption: 'Google Play listing for the free companion. The app does not sell passes. Traction: Unknown.',
    illustrative: false,
    ...WHITE_PAPER_IMAGE_BY_FILE['play-listing.png'],
  },
  'play-listing-screenshots.png': {
    alt: 'Google Play listing screenshots of the Luminara Suite companion.',
    caption: 'Store screenshots of the Play companion. These frames are the listing, not a client measurement.',
    illustrative: false,
    ...WHITE_PAPER_IMAGE_BY_FILE['play-listing-screenshots.png'],
  },
  'telegram-bot.png': {
    alt: 'Telegram bot @LuminaraSuiteBot with Open app and Open in web buttons.',
    caption: 'Telegram bot @LuminaraSuiteBot. It opens the Mini App. Paid passes in Telegram use Stars.',
    illustrative: false,
    ...WHITE_PAPER_IMAGE_BY_FILE['telegram-bot.png'],
  },
  'telegram-miniapp.png': {
    alt: 'Telegram Mini App Instant Audit screen with a Not measured checklist.',
    caption: 'Telegram Mini App, Instant Audit. Checklist rows stay Not measured until a live check records them.',
    illustrative: false,
    ...WHITE_PAPER_IMAGE_BY_FILE['telegram-miniapp.png'],
  },
  'telegram-miniapp-2.png': {
    alt: 'Telegram Mini App Ask screen.',
    caption: 'Telegram Mini App, Ask. Live answers from specific AI products stay Not measured unless the plan or a connected search login allows them.',
    illustrative: false,
    ...WHITE_PAPER_IMAGE_BY_FILE['telegram-miniapp-2.png'],
  },
} as const;

export type ShotFile = keyof typeof WHITE_PAPER_SHOTS;

export const WHITE_PAPER_PRODUCT_LINKS = [
  { label: 'Web Suite', href: 'https://luminarasuite.com' },
  { label: 'Telegram Mini App', href: TELEGRAM_MINI_APP_PUBLIC_URL },
  { label: 'Telegram bot', href: TELEGRAM_BOT_URL },
  { label: 'Google Play', href: PLAY_STORE_URL },
  { label: 'Windows', href: '/desktop' },
] as const;

export type WhitePaperBlock =
  | { kind: 'p'; parts: readonly Rich[] }
  | { kind: 'ul'; items: readonly (readonly Rich[])[] }
  | { kind: 'table'; caption: string; columns: readonly string[]; rows: readonly (readonly Rich[])[] }
  | { kind: 'shots'; files: readonly ShotFile[] }
  | { kind: 'links' }
  | ChartBlock;

/** A dated point. t is YYYY-MM. secondary marks a figure that rests on a secondary source. */
export interface LinePoint {
  t: string;
  value: number;
  display: string;
  secondary?: boolean;
}

export interface BarRow {
  label: string;
  value: number;
  display: string;
  emphasis?: boolean;
}

export interface PairedRow {
  label: string;
  before: { value: number; display: string };
  after: { value: number; display: string };
}

export interface StatTile {
  value: string;
  label: string;
  cited: Cited;
}

export type ChartSpec =
  | {
      form: 'line';
      unit: string;
      max: number;
      ticks: readonly { value: number; label: string }[];
      xTicks: readonly { t: string; label: string }[];
      series: readonly { name: string; points: readonly LinePoint[] }[];
    }
  | { form: 'bars'; unit: string; max: number; rows: readonly BarRow[] }
  | { form: 'paired'; unit: string; max: number; before: string; after: string; rows: readonly PairedRow[] }
  | { form: 'tiles'; tiles: readonly StatTile[] };

/** Every label and value inside a chart is covered by its cited span. */
export interface ChartBlock {
  kind: 'chart';
  id: string;
  title: string;
  takeaway: string;
  cited: Cited;
  caveat?: string;
  spec: ChartSpec;
}

/** The left-hand page of each chapter in the book. */
export interface ChapterOpener {
  kicker: string;
  figure?: { value: string; label: string; cited: Cited };
}

export interface WhitePaperSection {
  id: (typeof WHITE_PAPER_SECTION_IDS)[number];
  nav: string;
  title: string;
  opener?: ChapterOpener;
  blocks: readonly WhitePaperBlock[];
}

export function fact(text: string, sources: readonly [SourceId, ...SourceId[]], note?: string): Cited {
  return { text, label: 'Fact', sources, note };
}

export function estimate(text: string, sources: readonly [SourceId, ...SourceId[]], note?: string): Cited {
  return { text, label: 'Estimate', sources, note };
}

export function speculation(text: string, sources: readonly [SourceId, ...SourceId[]], note?: string): Cited {
  return { text, label: 'Speculation', sources, note };
}


export function isCited(part: Rich): part is Cited {
  return typeof part !== 'string';
}

export function collectSourceIds(section: WhitePaperSection): SourceId[] {
  const seen = new Set<SourceId>();
  const ids: SourceId[] = [];
  const add = (part: Rich) => {
    if (!isCited(part)) return;
    for (const id of part.sources) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  };
  for (const block of section.blocks) {
    if (block.kind === 'p') block.parts.forEach(add);
    if (block.kind === 'ul') block.items.forEach((item) => item.forEach(add));
    if (block.kind === 'table') block.rows.forEach((row) => row.forEach(add));
    if (block.kind === 'chart') {
      add(block.cited);
      if (block.spec.form === 'tiles') block.spec.tiles.forEach((tile) => add(tile.cited));
    }
  }
  if (section.opener?.figure) add(section.opener.figure.cited);
  return ids.sort(compareSourceIds);
}
