/**
 * The downloadable white paper as a 16:9 presentation deck, rendered at build time with Forme.
 * Every slide reads the same cited data as the web page, so the deck and the site cannot drift.
 * Charts are vector drawings with their labels set as real text, so the PDF stays searchable
 * and machine-readable. The full text and the sources follow as a light "reading edition".
 */
import { readFileSync } from 'node:fs';
import React from 'react';
import { Document, Fixed, Image, Page, QrCode, Svg, Text, View } from '@formepdf/react';
import type { Style } from '@formepdf/react';
import { PAID_PLAN_PRICES } from '../../components/paywall/planPrices';
import { PLAN_ENTITLEMENTS } from '../plans/planEntitlements';
import {
  isCited,
  WHITE_PAPER_H1,
  WHITE_PAPER_PRODUCT_LINKS,
  WHITE_PAPER_SHOTS,
  type BarRow,
  type ChartBlock,
  type ChartSpec,
  type Cited,
  type Rich,
  type WhitePaperSection,
} from './whitePaper';
import { chartTable, monthIndex } from './whitePaperCharts';
import { WHITE_PAPER_AGENCY_BRIEF, WHITE_PAPER_SECTIONS } from './whitePaperSections';
import { accessedLabel, compareSourceIds, WHITE_PAPER_SOURCES } from './whitePaperSources';

const h = React.createElement;

/* ------------------------------------------------------------------ tokens */

const W = 960;
const H = 540;
const PAD = 56;
const C = {
  night: '#07060a',
  panel: '#14110b',
  panelEdge: '#3a3121',
  gold: '#bf953f',
  goldLight: '#fcf6ba',
  goldDeep: '#aa771c',
  ink: '#f1f1f1',
  ink2: '#b9b3a6',
  ink3: '#837d71',
  grid: '#2a2720',
  series: ['#b48c2c', '#3987e5', '#d55181'] as const,
  goldSoft: '#6e5a2a',
  paper: '#fbfaf6',
  paperInk: '#1b1912',
  paperInk2: '#5a5446',
  paperRule: '#e4ddc9',
};
const SERIF = 'Instrument Serif';
const SANS = 'Outfit';
const APP_URL = 'https://www.luminarasuite.com/';
const EDITION = 'November 2026 edition';

/* ------------------------------------------------------------ text record */

/** Every string the deck sets, slide by slide. Tests read this instead of decoding the PDF. */
export interface DeckSlideRecord {
  id: string;
  title: string;
  texts: string[];
}

let record: DeckSlideRecord[] = [];
/** Slide contents are built before the slide itself, so text waits here until its slide claims it. */
let pending: string[] = [];
function note(text: string): string {
  pending.push(text);
  return text;
}

function claim(id: string, title: string, earlier: string[]): void {
  record.push({ id, title, texts: [...earlier, ...pending] });
  pending = [];
}

/** Tracking above about 0.11em makes PDF text extractors split capitals into single letters. */
function tx(text: string, style: Style = {}): React.ReactElement {
  const size = typeof style.fontSize === 'number' ? style.fontSize : 12;
  const tracked = typeof style.letterSpacing === 'number' ? { letterSpacing: Math.min(style.letterSpacing, size * 0.11) } : {};
  return h(Text, { style: { ...style, ...tracked } }, note(text));
}

function abs(left: number, top: number, width: number, child: React.ReactElement, height?: number): React.ReactElement {
  return h(View, { style: { position: 'absolute', left, top, width, ...(height ? { height } : {}) } }, child);
}

/* ------------------------------------------------------------- citations */

function chipText(cited: Cited): string {
  return `${cited.label.toUpperCase()}${cited.note ? `  |  ${cited.note}` : ''}`;
}

function Chip({ cited, light = false }: { cited: Cited; light?: boolean }): React.ReactElement {
  return h(
    View,
    { style: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
    h(
      View,
      {
        style: {
          borderWidth: 1,
          borderColor: light ? C.goldDeep : C.gold,
          borderRadius: 9,
          paddingHorizontal: 7,
          paddingVertical: 2,
        },
      },
      tx(chipText(cited), { fontSize: 7.5, fontWeight: 600, letterSpacing: 0.6, color: light ? C.goldDeep : C.goldLight }),
    ),
    tx(cited.sources.join(', '), { fontSize: 8, color: light ? C.paperInk2 : C.ink2 }),
  );
}

function plainRich(parts: readonly Rich[]): string {
  return parts
    .map((part) => {
      if (!isCited(part)) return part;
      const label = `[${part.label}${part.note ? `, ${part.note}` : ''}; ${part.sources.join(' ')}]`;
      return part.text ? `${part.text} ${label}` : label;
    })
    .join('');
}

/* ----------------------------------------------------------------- frame */

interface SlideProps {
  id: string;
  title: string;
  section: string;
  sources?: string;
  cover?: boolean;
  children?: React.ReactNode;
}

function background(cover: boolean): string {
  const file = cover ? 'cover-bg.jpg' : 'slide-bg.jpg';
  return `data:image/jpeg;base64,${readFileSync(`assets/marketing/white-paper/deck/${file}`).toString('base64')}`;
}

let slideCount = 0;
let slideTotal = 0;

function Slide({ id, title, section, sources, cover = false, children }: SlideProps): React.ReactElement {
  slideCount += 1;
  const earlier = pending;
  pending = [];
  const n = slideCount;
  const page = h(
    Page,
    { size: { width: W, height: H }, margin: 0, backgroundImage: background(cover), backgroundSize: 'cover' },
    h(
      View,
      { bookmark: title, style: { width: W, height: H, position: 'relative' } },
      cover
        ? null
        : h(
            View,
            {
              style: {
                position: 'absolute',
                left: PAD,
                right: PAD,
                top: 26,
                flexDirection: 'row',
                justifyContent: 'space-between',
                borderBottomWidth: 0.6,
                borderColor: C.panelEdge,
                paddingBottom: 8,
              },
            },
            tx('LUMINARA SUITE  |  WHITE PAPER', { fontSize: 8, fontWeight: 600, letterSpacing: 1.6, color: C.gold }),
            tx(section.toUpperCase(), { fontSize: 8, fontWeight: 600, letterSpacing: 1.6, color: C.ink3 }),
          ),
      children,
      cover
        ? null
        : h(
            View,
            {
              style: {
                position: 'absolute',
                left: PAD,
                right: PAD,
                bottom: 18,
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'flex-end',
              },
            },
            tx(sources ?? EDITION, { fontSize: 7.5, color: C.ink3, maxWidth: 700 }),
            tx(`${String(n).padStart(2, '0')} / ${String(slideTotal).padStart(2, '0')}`, {
              fontSize: 8,
              fontWeight: 600,
              letterSpacing: 1.2,
              color: C.ink2,
            }),
          ),
    ),
  );
  claim(id, title, earlier);
  return page;
}

function sourceLine(ids: readonly string[]): string {
  const unique = [...new Set(ids)].sort((a, b) => compareSourceIds(a as never, b as never));
  const dates = new Set(unique.map((id) => WHITE_PAPER_SOURCES.find((s) => s.id === id)?.accessed).filter(Boolean) as string[]);
  const when = [...dates].sort().map(accessedLabel).join(' and ');
  return `Sources: ${unique.join(', ')}. Accessed ${when}. Full references in the appendix.`;
}

function Kicker({ children }: { children: string }): React.ReactElement {
  return tx(children.toUpperCase(), { fontSize: 9, fontWeight: 700, letterSpacing: 2.2, color: C.gold });
}

function Headline({ children, size = 34, width = 560 }: { children: string; size?: number; width?: number }): React.ReactElement {
  return tx(children, { fontFamily: SERIF, fontSize: size, lineHeight: 1.05, color: C.ink, marginTop: 8, maxWidth: width });
}

function Body({ children, size = 12.5, color = C.ink2, width }: { children: string; size?: number; color?: string; width?: number }) {
  return tx(children, { fontSize: size, lineHeight: 1.45, color, marginTop: 10, ...(width ? { maxWidth: width } : {}) });
}

function Card({ children, style = {} }: { children: React.ReactNode; style?: Style }): React.ReactElement {
  return h(
    View,
    {
      style: {
        backgroundColor: C.panel,
        borderWidth: 0.8,
        borderColor: C.panelEdge,
        borderRadius: 14,
        padding: 16,
        ...style,
      },
    },
    children,
  );
}

/* ---------------------------------------------------------------- charts */

function roundedBar(x: number, y: number, w: number, hgt: number, r: number, fill: string): string {
  const rr = Math.min(r, w / 2, hgt / 2);
  if (w <= 0) return '';
  return `<path d="M${x},${y} h${(w - rr).toFixed(1)} a${rr},${rr} 0 0 1 ${rr},${rr} v${(hgt - 2 * rr).toFixed(1)} a${rr},${rr} 0 0 1 -${rr},${rr} h-${(w - rr).toFixed(1)} z" fill="${fill}"/>`;
}

function LineChartPdf({ spec, width, height }: { spec: Extract<ChartSpec, { form: 'line' }>; width: number; height: number }) {
  const pad = { top: 14, right: 46, bottom: 26, left: 38 };
  const times = spec.series.flatMap((s) => s.points.map((p) => p.t)).concat(spec.xTicks.map((t) => t.t)).map(monthIndex);
  const t0 = Math.min(...times);
  const t1 = Math.max(...times);
  const x = (t: string) => pad.left + ((monthIndex(t) - t0) / Math.max(1, t1 - t0)) * (width - pad.left - pad.right);
  const y = (v: number) => pad.top + (1 - v / spec.max) * (height - pad.top - pad.bottom);
  let svg = '';
  for (const tick of spec.ticks) svg += `<line x1="${pad.left}" y1="${y(tick.value)}" x2="${width - pad.right}" y2="${y(tick.value)}" stroke="${C.grid}" stroke-width="0.8"/>`;
  spec.series.forEach((series, i) => {
    const d = series.points.map((p, k) => `${k ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
    svg += `<path d="${d}" stroke="${C.series[i]}" stroke-width="2.2" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`;
    for (const p of series.points) {
      svg += p.secondary
        ? `<circle cx="${x(p.t)}" cy="${y(p.value)}" r="3.6" fill="${C.night}" stroke="${C.series[i]}" stroke-width="1.6"/>`
        : `<circle cx="${x(p.t)}" cy="${y(p.value)}" r="3.8" fill="${C.series[i]}" stroke="${C.night}" stroke-width="1.4"/>`;
    }
  });
  const labels: React.ReactElement[] = [];
  for (const tick of spec.ticks) labels.push(abs(0, y(tick.value) - 6, pad.left - 6, tx(tick.label, { fontSize: 8, color: C.ink3, textAlign: 'right' })));
  for (const tick of spec.xTicks) labels.push(abs(x(tick.t) - 40, height - 16, 80, tx(tick.label, { fontSize: 8, color: C.ink3, textAlign: 'center' })));
  const ends = spec.series.map((series, i) => {
    const last = series.points[series.points.length - 1];
    return { i, last, ly: y(last.value) - 5, lx: x(last.t) };
  });
  ends.forEach((end, k) => {
    for (let j = 0; j < k; j += 1) if (Math.abs(ends[j].ly - end.ly) < 12 && Math.abs(ends[j].lx - end.lx) < 60) end.ly += 13;
  });
  for (const end of ends) {
    // A series that stops early gets its label above its last point, clear of the lines that continue.
    const atEdge = end.lx >= width - pad.right - 1;
    labels.push(
      atEdge
        ? abs(end.lx + 6, end.ly, 60, tx(end.last.display, { fontSize: 9, fontWeight: 700, color: C.ink }))
        : abs(end.lx - 30, y(end.last.value) - 20, 60, tx(end.last.display, { fontSize: 9, fontWeight: 700, color: C.ink, textAlign: 'center' })),
    );
  }
  const legend = h(
    View,
    { style: { flexDirection: 'row', gap: 14, marginTop: 8, flexWrap: 'wrap' } },
    ...spec.series.map((series, i) =>
      h(
        View,
        { key: series.name, style: { flexDirection: 'row', alignItems: 'center', gap: 5 } },
        h(View, { style: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.series[i] } }),
        tx(series.name, { fontSize: 8.5, color: C.ink2 }),
      ),
    ),
    spec.series.some((s) => s.points.some((p) => p.secondary))
      ? h(
          View,
          { style: { flexDirection: 'row', alignItems: 'center', gap: 5 } },
          h(View, { style: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.4, borderColor: C.ink2 } }),
          tx('Secondary report', { fontSize: 8.5, color: C.ink2 }),
        )
      : null,
  );
  return h(
    View,
    null,
    h(View, { style: { width, height, position: 'relative' } }, h(Svg, { width, height, viewBox: `0 0 ${width} ${height}`, content: svg }), ...labels),
    legend,
  );
}

function BarChartPdf({ rows, max, width }: { rows: readonly BarRow[]; max: number; width: number }) {
  const labelW = 120;
  const valueW = 56;
  const rowH = Math.min(30, Math.max(19, 250 / rows.length));
  const barH = Math.min(14, rowH - 7);
  const plotW = width - labelW - valueW;
  const height = rows.length * rowH;
  let svg = `<line x1="${labelW}" y1="0" x2="${labelW}" y2="${height}" stroke="${C.grid}" stroke-width="0.8"/>`;
  const labels: React.ReactElement[] = [];
  rows.forEach((row, i) => {
    const top = i * rowH + (rowH - barH) / 2;
    const w = Math.max(2, (row.value / max) * plotW);
    svg += roundedBar(labelW, top, w, barH, 4, row.emphasis ? C.series[0] : C.goldSoft);
    labels.push(abs(0, top + barH / 2 - 6, labelW - 10, tx(row.label, { fontSize: 9, color: C.ink2, textAlign: 'right' })));
    labels.push(abs(labelW + w + 7, top + barH / 2 - 6.5, valueW + 30, tx(row.display, { fontSize: 9.5, fontWeight: row.emphasis ? 700 : 600, color: C.ink })));
  });
  return h(View, { style: { width, height, position: 'relative' } }, h(Svg, { width, height, viewBox: `0 0 ${width} ${height}`, content: svg }), ...labels);
}

function PairedChartPdf({ spec, width }: { spec: Extract<ChartSpec, { form: 'paired' }>; width: number }) {
  const labelW = 90;
  const side = 70;
  const rowH = 54;
  const plotW = width - labelW - side * 2;
  const height = spec.rows.length * rowH + 22;
  const x = (v: number) => labelW + side + (v / spec.max) * plotW;
  let svg = '';
  const labels: React.ReactElement[] = [];
  for (const v of [0, spec.max / 2, spec.max]) {
    svg += `<line x1="${x(v)}" y1="0" x2="${x(v)}" y2="${height - 20}" stroke="${C.grid}" stroke-width="0.8"/>`;
    labels.push(abs(x(v) - 20, height - 14, 40, tx(`${v}%`, { fontSize: 8, color: C.ink3, textAlign: 'center' })));
  }
  spec.rows.forEach((row, i) => {
    const cy = i * rowH + rowH / 2;
    const bx = x(row.before.value);
    const ax = x(row.after.value);
    const rising = row.after.value >= row.before.value;
    svg += `<line x1="${bx}" y1="${cy}" x2="${ax}" y2="${cy}" stroke="${C.goldSoft}" stroke-width="3" stroke-linecap="round"/>`;
    svg += `<circle cx="${bx}" cy="${cy}" r="4.5" fill="${C.night}" stroke="${C.ink2}" stroke-width="1.6"/>`;
    svg += `<circle cx="${ax}" cy="${cy}" r="5.5" fill="${C.series[0]}" stroke="${C.night}" stroke-width="1.4"/>`;
    labels.push(abs(0, cy - 6, labelW - 8, tx(row.label, { fontSize: 10, color: C.ink2, textAlign: 'right' })));
    labels.push(abs(rising ? bx - 74 : bx + 9, cy - 6, 66, tx(row.before.display, { fontSize: 8.5, color: C.ink3, textAlign: rising ? 'right' : 'left' })));
    labels.push(abs(rising ? ax + 10 : ax - 84, cy - 6.5, 76, tx(row.after.display, { fontSize: 9.5, fontWeight: 700, color: C.ink, textAlign: rising ? 'left' : 'right' })));
  });
  const legend = h(
    View,
    { style: { flexDirection: 'row', gap: 14, marginTop: 6 } },
    h(View, { style: { flexDirection: 'row', alignItems: 'center', gap: 5 } }, h(View, { style: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.4, borderColor: C.ink2 } }), tx(spec.before, { fontSize: 8.5, color: C.ink2 })),
    h(View, { style: { flexDirection: 'row', alignItems: 'center', gap: 5 } }, h(View, { style: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.series[0] } }), tx(spec.after, { fontSize: 8.5, color: C.ink2 })),
  );
  return h(View, null, h(View, { style: { width, height, position: 'relative' } }, h(Svg, { width, height, viewBox: `0 0 ${width} ${height}`, content: svg }), ...labels), legend);
}

function ChartBody({ block, width, height }: { block: ChartBlock; width: number; height: number }): React.ReactElement {
  const { spec } = block;
  if (spec.form === 'line') return LineChartPdf({ spec, width, height });
  if (spec.form === 'bars') return BarChartPdf({ rows: spec.rows, max: spec.max, width });
  if (spec.form === 'paired') return PairedChartPdf({ spec, width });
  return h(View, null);
}

/* ---------------------------------------------------------------- slides */

function chartById(id: string): ChartBlock {
  for (const section of WHITE_PAPER_SECTIONS) {
    for (const block of section.blocks) if (block.kind === 'chart' && block.id === id) return block;
  }
  throw new Error(`White paper deck: chart ${id} missing`);
}

function section(id: WhitePaperSection['id']): WhitePaperSection {
  const found = WHITE_PAPER_SECTIONS.find((s) => s.id === id);
  if (!found) throw new Error(`White paper deck: section ${id} missing`);
  return found;
}

function ChartSlide(kicker: string, chartId: string): React.ReactElement {
  const block = chartById(chartId);
  return Slide({
    id: `chart-${chartId}`,
    title: block.title,
    section: 'The numbers',
    sources: sourceLine(block.cited.sources),
    children: [
      h(
        View,
        { key: 'l', style: { position: 'absolute', left: PAD, top: 66, width: 300 } },
        Kicker({ children: kicker }),
        Headline({ children: block.title, size: 27, width: 300 }),
        Body({ children: block.takeaway, size: 12.5, color: C.ink, width: 300 }),
        h(View, { style: { marginTop: 12 } }, Chip({ cited: block.cited })),
        block.caveat ? Body({ children: block.caveat, size: 9, color: C.ink3, width: 300 }) : null,
      ),
      h(
        View,
        { key: 'r', style: { position: 'absolute', left: 392, top: 74, width: 512 } },
        Card({ style: { padding: 18, ...(block.spec.form === 'line' ? { minHeight: 360 } : {}) }, children: ChartBody({ block, width: 476, height: 280 }) }),
      ),
    ],
  });
}

function TileSlide(kicker: string, chartId: string): React.ReactElement {
  const block = chartById(chartId);
  if (block.spec.form !== 'tiles') throw new Error(`${chartId} is not a tile panel`);
  const tiles = block.spec.tiles;
  const columns = tiles.length === 3 ? 3 : 2;
  const tileW = (W - PAD * 2 - (columns - 1) * 14) / columns;
  return Slide({
    id: `chart-${chartId}`,
    title: block.title,
    section: 'The numbers',
    sources: sourceLine(tiles.flatMap((tile) => tile.cited.sources)),
    children: h(
      View,
      { style: { position: 'absolute', left: PAD, top: 66, width: W - PAD * 2 } },
      Kicker({ children: kicker }),
      Headline({ children: block.title, size: 30, width: 760 }),
      Body({ children: block.takeaway, size: 12.5, color: C.ink, width: 760 }),
      h(
        View,
        { style: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 20 } },
        ...tiles.map((tile) =>
          Card({
            style: { width: tileW, minHeight: tiles.length === 3 ? 230 : 108, padding: 18 },
            children: [
              tx(tile.value, { fontFamily: SERIF, fontSize: tiles.length === 3 ? 56 : 40, lineHeight: 1, color: C.goldLight }),
              tx(tile.label, { fontSize: 11, lineHeight: 1.4, color: C.ink2, marginTop: 8 }),
              h(View, { style: { marginTop: 8 } }, Chip({ cited: tile.cited })),
            ],
          }),
        ),
      ),
    ),
  });
}

function Divider(n: string, title: string, line: string): React.ReactElement {
  return Slide({
    id: `divider-${n}`,
    title,
    section: title,
    children: h(
      View,
      { style: { position: 'absolute', left: PAD, top: 150, width: 760 } },
      tx(n, { fontFamily: SERIF, fontSize: 120, lineHeight: 0.9, color: C.gold }),
      tx(title, { fontFamily: SERIF, fontSize: 54, lineHeight: 1, color: C.ink, marginTop: 10 }),
      Body({ children: line, size: 15, width: 600 }),
    ),
  });
}

function CoverSlide(): React.ReactElement {
  const figures = (['executive-summary', 'problem', 'evidence'] as const).flatMap((id) => {
    const f = section(id).opener?.figure;
    return f ? [f] : [];
  });
  return Slide({
    id: 'cover',
    title: 'Cover',
    section: 'Cover',
    cover: true,
    children: [
      h(
        View,
        { key: 'top', style: { position: 'absolute', left: PAD, top: 40, right: PAD, flexDirection: 'row', justifyContent: 'space-between' } },
        tx('LUMINARA SUITE', { fontSize: 10, fontWeight: 700, letterSpacing: 3, color: C.goldLight }),
        tx(EDITION.toUpperCase(), { fontSize: 9, fontWeight: 600, letterSpacing: 2, color: C.ink2 }),
      ),
      h(
        View,
        { key: 'title', style: { position: 'absolute', left: PAD, top: 92, width: 640 } },
        tx('WHITE PAPER', { fontSize: 10, fontWeight: 700, letterSpacing: 3.2, color: C.gold }),
        h(
          Text,
          { style: { fontFamily: SERIF, fontSize: 74, lineHeight: 0.98, color: C.ink, marginTop: 10 } },
          note('Product and '),
          h(Text, { style: { fontStyle: 'italic', color: C.goldLight } }, note('methodology.')),
        ),
        Body({
          children: 'Being the answer AI gives, for independent real estate agencies in Australia, Oceania and South-East Asia. Every number is labelled Fact, Estimate or Speculation, and sourced.',
          size: 14,
          color: C.ink2,
          width: 560,
        }),
      ),
      h(
        View,
        { key: 'figs', style: { position: 'absolute', left: PAD, top: 348, flexDirection: 'row', gap: 12 } },
        ...figures.map((figure) =>
          Card({
            style: { width: 196, padding: 14, backgroundColor: '#0f0d09' },
            children: [
              tx(figure.value, { fontFamily: SERIF, fontSize: 34, lineHeight: 1, color: C.goldLight }),
              tx(figure.label, { fontSize: 8.5, lineHeight: 1.35, color: C.ink2, marginTop: 6 }),
              h(View, { style: { marginTop: 6 } }, Chip({ cited: figure.cited })),
            ],
          }),
        ),
      ),
      h(
        View,
        { key: 'qr', style: { position: 'absolute', right: PAD, top: 348, width: 150, alignItems: 'center' } },
        Card({
          style: { padding: 12, backgroundColor: '#0f0d09', alignItems: 'center' },
          children: [
            h(QrCode, { data: APP_URL, size: 96, color: C.goldLight }),
            tx('Free domain check', { fontSize: 9, fontWeight: 600, color: C.ink, marginTop: 8 }),
            tx('luminarasuite.com', { fontSize: 8, color: C.ink2 }),
          ],
        }),
      ),
      h(
        View,
        { key: 'foot', style: { position: 'absolute', left: PAD, right: PAD, bottom: 20, flexDirection: 'row', justifyContent: 'space-between' } },
        tx('LUMINARA DIGITAL PTY LTD. Not legal, financial, or investment advice.', { fontSize: 8, color: C.ink3 }),
        tx('Measure when we can. Label when we cannot.', { fontSize: 8, fontStyle: 'italic', color: C.ink2 }),
      ),
    ],
  });
}

function BriefSlide(): React.ReactElement {
  return Slide({
    id: 'brief',
    title: WHITE_PAPER_AGENCY_BRIEF.title,
    section: 'Short read',
    sources: sourceLine(WHITE_PAPER_AGENCY_BRIEF.items.flatMap((item) => item.flatMap((part) => (isCited(part) ? part.sources : [])))),
    children: [
      h(
        View,
        { key: 'l', style: { position: 'absolute', left: PAD, top: 66, width: 520 } },
        Kicker({ children: 'If you read one page' }),
        Headline({ children: WHITE_PAPER_AGENCY_BRIEF.title, size: 36, width: 520 }),
        h(
          View,
          { style: { marginTop: 14, gap: 10 } },
          ...WHITE_PAPER_AGENCY_BRIEF.items.map((item, i) =>
            h(
              View,
              { key: i, style: { flexDirection: 'row', gap: 10 } },
              h(View, { style: { width: 5, height: 5, borderRadius: 3, backgroundColor: C.gold, marginTop: 6 } }),
              h(
                View,
                { style: { width: 500 } },
                tx(item.map((part) => (isCited(part) ? part.text : part)).join(' ').trim(), { fontSize: 11.5, lineHeight: 1.45, color: C.ink }),
                ...item.filter(isCited).map((cited, k) => h(View, { key: k, style: { marginTop: 4 } }, Chip({ cited }))),
              ),
            ),
          ),
        ),
      ),
      h(
        View,
        { key: 'r', style: { position: 'absolute', left: 612, top: 80, width: 292 } },
        Card({
          style: { padding: 18 },
          children: [
            Kicker({ children: 'How to read the labels' }),
            ...[
              ['FACT', 'Stated or measured by the named source.'],
              ['ESTIMATE', 'A published model or projection. Directional.'],
              ['SPECULATION', 'Reasoning in this paper. Not a measurement.'],
            ].map(([term, meaning]) =>
              h(
                View,
                { key: term, style: { marginTop: 14 } },
                h(
                  View,
                  { style: { flexDirection: 'row' } },
                  h(
                    View,
                    { style: { borderWidth: 1, borderColor: C.gold, borderRadius: 9, paddingHorizontal: 8, paddingVertical: 2 } },
                    tx(term, { fontSize: 8, fontWeight: 700, letterSpacing: 0.8, color: C.goldLight }),
                  ),
                ),
                tx(meaning, { fontSize: 11, lineHeight: 1.4, color: C.ink2, marginTop: 5 }),
              ),
            ),
            tx('Not measured is never filled in.', { fontSize: 11, fontStyle: 'italic', color: C.ink, marginTop: 16 }),
          ],
        }),
      ),
    ],
  });
}

function ContentsSlide(chapters: readonly { n: string; title: string; line: string }[]): React.ReactElement {
  return Slide({
    id: 'contents',
    title: 'Contents',
    section: 'Contents',
    children: h(
      View,
      { style: { position: 'absolute', left: PAD, top: 66, width: W - PAD * 2 } },
      Kicker({ children: 'Contents' }),
      Headline({ children: 'Three questions, answered with evidence.', size: 36, width: 720 }),
      h(
        View,
        { style: { flexDirection: 'row', gap: 16, marginTop: 30 } },
        ...chapters.map((chapter) =>
          Card({
            style: { width: (W - PAD * 2 - 32) / 3, minHeight: 230, padding: 20 },
            children: [
              tx(chapter.n, { fontFamily: SERIF, fontSize: 56, lineHeight: 1, color: C.gold }),
              tx(chapter.title, { fontFamily: SERIF, fontSize: 24, lineHeight: 1.1, color: C.ink, marginTop: 10 }),
              tx(chapter.line, { fontSize: 11, lineHeight: 1.45, color: C.ink2, marginTop: 10 }),
            ],
          }),
        ),
      ),
    ),
  });
}

function GapSlide(): React.ReactElement {
  const evidence = section('evidence');
  const last = evidence.blocks[evidence.blocks.length - 1];
  const parts = last.kind === 'p' ? last.parts : [];
  const cited = parts.filter(isCited);
  return Slide({
    id: 'gap',
    title: 'What nobody has measured yet',
    section: 'The numbers',
    sources: sourceLine(cited.flatMap((c) => c.sources)),
    children: h(
      View,
      { style: { position: 'absolute', left: PAD, top: 96, width: 720 } },
      Kicker({ children: 'The honest gap' }),
      Headline({ children: 'What nobody has measured yet.', size: 40, width: 720 }),
      Body({ children: parts.map((p) => (isCited(p) ? p.text : p)).join('').trim(), size: 15, color: C.ink, width: 700 }),
      h(View, { style: { marginTop: 14, gap: 6 } }, ...cited.map((c, i) => h(View, { key: i }, Chip({ cited: c })))),
      Body({
        children: 'That gap is why Luminara measures each agency directly, and labels what it could not measure.',
        size: 13,
        color: C.goldLight,
        width: 640,
      }),
    ),
  });
}

function MeasurementSlide(): React.ReactElement {
  const opener = section('how-measurement-works').opener?.figure;
  const steps = [
    ['01', 'Free check', 'Homepage title and description, robots.txt, llms.txt and ai.txt. No account, no card.'],
    ['02', 'Instant Audit', 'The live site plus a live web search sample, a plain-English verdict and one ranked fix.'],
    ['03', 'Ship the fix', 'Ready-to-paste schema, with an optional WordPress, Webflow or GitHub push.'],
  ];
  return Slide({
    id: 'measurement',
    title: 'How measurement works',
    section: 'The product',
    sources: sourceLine(['S20', 'S22', 'S25', 'S26']),
    children: [
      h(
        View,
        { key: 'l', style: { position: 'absolute', left: PAD, top: 66, width: 380 } },
        Kicker({ children: 'Method' }),
        Headline({ children: 'Measured, Estimated, or Not measured. Never a blended score.', size: 28, width: 380 }),
        opener
          ? h(
              View,
              { style: { marginTop: 18 } },
              tx(opener.value, { fontFamily: SERIF, fontSize: 64, lineHeight: 1, color: C.goldLight }),
              tx(opener.label, { fontSize: 11, lineHeight: 1.4, color: C.ink2, marginTop: 6, maxWidth: 360 }),
              h(View, { style: { marginTop: 6 } }, Chip({ cited: opener.cited })),
            )
          : null,
      ),
      h(
        View,
        { key: 'r', style: { position: 'absolute', left: 476, top: 74, width: 428, gap: 12 } },
        ...steps.map(([n, title, body]) =>
          Card({
            style: { flexDirection: 'row', gap: 14, padding: 16 },
            children: [
              tx(n, { fontFamily: SERIF, fontSize: 32, lineHeight: 1, color: C.gold, width: 40 }),
              h(View, { style: { width: 330 } }, tx(title, { fontSize: 13, fontWeight: 700, color: C.ink }), tx(body, { fontSize: 10.5, lineHeight: 1.45, color: C.ink2, marginTop: 4 })),
            ],
          }),
        ),
        tx('Live answers from specific AI products stay Not measured unless you are on Agency or connect your own search login.', {
          fontSize: 9.5,
          lineHeight: 1.4,
          color: C.ink3,
        }),
      ),
    ],
  });
}

function shot(file: string): string {
  return `data:image/jpeg;base64,${readFileSync(`assets/marketing/white-paper/deck/${file}.jpg`).toString('base64')}`;
}

function SurfacesSlide(): React.ReactElement {
  const cards = [
    { img: 'web-landing', title: 'Web Suite', line: 'Free check, Instant Audit, share links, MCP. Card checkout.' },
    { img: 'telegram-miniapp', title: 'Telegram Mini App', line: 'Audit and Ask inside Telegram. Paid in Stars.' },
    { img: 'play-listing', title: 'Google Play companion', line: 'Audit away from the desk. Free, sells no passes.' },
    { img: 'web-product', title: 'Sample report', line: 'Illustrative example, not a measurement.' },
  ];
  const cardW = (W - PAD * 2 - 36) / 4;
  return Slide({
    id: 'surfaces',
    title: 'Product surfaces',
    section: 'The product',
    sources: sourceLine(['S20', 'S23', 'S24', 'S27', 'S28']),
    children: h(
      View,
      { style: { position: 'absolute', left: PAD, top: 66, width: W - PAD * 2 } },
      Kicker({ children: 'Product surfaces' }),
      Headline({ children: 'One product, wherever the agency works.', size: 32, width: 760 }),
      h(
        View,
        { style: { flexDirection: 'row', gap: 12, marginTop: 22 } },
        ...cards.map((card) =>
          Card({
            style: { width: cardW, padding: 10 },
            children: [
              h(Image, { src: shot(card.img), width: cardW - 20, height: (cardW - 20) * 0.625, style: { borderRadius: 8 }, alt: card.title }),
              tx(card.title, { fontSize: 12, fontWeight: 700, color: C.ink, marginTop: 10 }),
              tx(card.line, { fontSize: 9.5, lineHeight: 1.4, color: C.ink2, marginTop: 4 }),
            ],
          }),
        ),
      ),
    ),
  });
}

function CompetitionSlide(): React.ReactElement {
  const s = section('competitive-map');
  const table = s.blocks.find((b) => b.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('competitive map table missing');
  const sources = table.rows.flatMap((row) => row.flatMap((cell) => (isCited(cell) ? cell.sources : [])));
  const widths = [150, 320, 378];
  return Slide({
    id: 'competition',
    title: s.title,
    section: 'The product',
    sources: sourceLine(sources),
    children: h(
      View,
      { style: { position: 'absolute', left: PAD, top: 66, width: W - PAD * 2 } },
      Kicker({ children: 'Competitive map' }),
      Headline({ children: 'Subscriptions elsewhere. A one-off pass here.', size: 30, width: 800 }),
      h(
        View,
        { style: { marginTop: 16, borderTopWidth: 0.8, borderColor: C.panelEdge } },
        ...table.rows.map((row, i) => {
          const us = typeof row[0] === 'string' && row[0].startsWith('Luminara');
          return h(
            View,
            {
              key: i,
              style: {
                flexDirection: 'row',
                paddingVertical: 7,
                paddingHorizontal: 8,
                borderBottomWidth: 0.8,
                borderColor: C.panelEdge,
                ...(us ? { backgroundColor: '#1f1a0f', borderRadius: 8 } : {}),
              },
            },
            ...row.slice(0, 3).map((cell, k) =>
              h(
                View,
                { key: k, style: { width: widths[k], paddingRight: 10 } },
                tx(isCited(cell) ? cell.text : cell, {
                  fontSize: k === 0 ? 10.5 : 9.5,
                  fontWeight: k === 0 ? 700 : 400,
                  lineHeight: 1.35,
                  color: k === 0 ? (us ? C.goldLight : C.ink) : C.ink2,
                }),
                isCited(cell) ? h(View, { style: { marginTop: 3 } }, Chip({ cited: cell })) : null,
              ),
            ),
          );
        }),
      ),
    ),
  });
}

function PricingSlide(): React.ReactElement {
  const line = (id: 'starter' | 'growth' | 'agency') => {
    const e = PLAN_ENTITLEMENTS[id];
    const parts = [
      `${e.domainLimit} monitored domains`,
      e.mcpDailyCallLimit > 0 ? `${e.mcpDailyCallLimit} MCP calls a day` : 'no daily MCP cap',
      `${e.scheduledReaudit} re-audit reminders`,
    ];
    if (e.apiAccess) parts.push('API access');
    if (e.agencyClientLimit > 0) parts.push(`${e.agencyClientLimit} client workspaces`);
    if (e.whiteLabelRemovePoweredBy) parts.push('white-label PDF');
    return `${parts.join(', ')}.`;
  };
  const plans = [
    { name: 'Starter', p: PAID_PLAN_PRICES.starter, line: line('starter') },
    { name: 'Growth', p: PAID_PLAN_PRICES.growth, line: line('growth') },
    { name: 'Agency', p: PAID_PLAN_PRICES.agency, line: line('agency') },
  ];
  const cited: Cited = { text: '', label: 'Fact', sources: ['S21'] };
  const cardW = (W - PAD * 2 - 24 - 220) / 3;
  return Slide({
    id: 'pricing',
    title: 'Pricing',
    section: 'The product',
    sources: sourceLine(['S21', 'S26', 'S27']),
    children: h(
      View,
      { style: { position: 'absolute', left: PAD, top: 66, width: W - PAD * 2 } },
      Kicker({ children: 'Pricing' }),
      Headline({ children: 'Pay once for 30 days. Nothing renews.', size: 34, width: 760 }),
      h(View, { style: { marginTop: 8 } }, Chip({ cited })),
      h(
        View,
        { style: { flexDirection: 'row', gap: 12, marginTop: 18 } },
        Card({
          style: { width: 208, minHeight: 230, padding: 18 },
          children: [
            tx('FREE', { fontSize: 9, fontWeight: 700, letterSpacing: 2, color: C.gold }),
            tx('A$0', { fontFamily: SERIF, fontSize: 48, lineHeight: 1, color: C.ink, marginTop: 10 }),
            tx('Free check with no card. A free account adds 3 checks a day and MCP access.', { fontSize: 10.5, lineHeight: 1.45, color: C.ink2, marginTop: 10 }),
          ],
        }),
        ...plans.map((plan) =>
          Card({
            style: {
              width: cardW,
              minHeight: 230,
              padding: 18,
              ...(plan.name === 'Growth' ? { borderColor: C.gold, borderWidth: 1.2, backgroundColor: '#1c170d' } : {}),
            },
            children: [
              tx(plan.name.toUpperCase(), { fontSize: 9, fontWeight: 700, letterSpacing: 2, color: C.gold }),
              tx(plan.p.audLabel, { fontFamily: SERIF, fontSize: 48, lineHeight: 1, color: C.goldLight, marginTop: 10 }),
              tx(`or ${plan.p.starsLabel} in Telegram`, { fontSize: 9.5, color: C.ink2, marginTop: 4 }),
              tx(plan.line, { fontSize: 10.5, lineHeight: 1.45, color: C.ink, marginTop: 12 }),
              tx('30-day pass, no auto-renew', { fontSize: 9, color: C.ink3, marginTop: 10 }),
            ],
          }),
        ),
      ),
    ),
  });
}

function RisksSlide(): React.ReactElement {
  const s = section('risks-open-questions');
  const list = s.blocks.find((b) => b.kind === 'ul');
  const items = list && list.kind === 'ul' ? list.items : [];
  const sources = items.flatMap((item) => item.flatMap((part) => (isCited(part) ? part.sources : [])));
  const half = Math.ceil(items.length / 2);
  const column = (slice: typeof items) =>
    h(
      View,
      { style: { width: 410, gap: 10 } },
      ...slice.map((item, i) =>
        h(
          View,
          { key: i, style: { flexDirection: 'row', gap: 10 } },
          h(View, { style: { width: 5, height: 5, borderRadius: 3, backgroundColor: C.gold, marginTop: 5 } }),
          tx(item.map((part) => (isCited(part) ? part.text : part)).join(' ').trim(), { fontSize: 10.5, lineHeight: 1.45, color: C.ink, width: 394 }),
        ),
      ),
    );
  return Slide({
    id: 'risks',
    title: s.title,
    section: 'The fine print',
    sources: sourceLine(sources),
    children: h(
      View,
      { style: { position: 'absolute', left: PAD, top: 66, width: W - PAD * 2 } },
      Kicker({ children: 'Risks and open questions' }),
      Headline({ children: 'What could change the picture.', size: 32, width: 760 }),
      h(View, { style: { flexDirection: 'row', gap: 28, marginTop: 20 } }, column(items.slice(0, half)), column(items.slice(half))),
    ),
  });
}

function ClosingSlide(): React.ReactElement {
  return Slide({
    id: 'closing',
    title: 'Check your agency next',
    section: 'Next step',
    cover: true,
    children: [
      h(
        View,
        { key: 'c', style: { position: 'absolute', left: PAD, top: 110, width: 560 } },
        Kicker({ children: 'Next step' }),
        h(
          Text,
          { style: { fontFamily: SERIF, fontSize: 60, lineHeight: 1, color: C.ink, marginTop: 10 } },
          note('Check the agency site '),
          h(Text, { style: { fontStyle: 'italic', color: C.goldLight } }, note('next.')),
        ),
        Body({
          children: 'The free check reads a homepage title and description, robots.txt, and llms.txt. No card. Scan the code or visit luminarasuite.com.',
          size: 14,
          color: C.ink2,
          width: 500,
        }),
        h(
          View,
          { style: { flexDirection: 'row', marginTop: 22 } },
          h(
            View,
            { href: APP_URL, style: { backgroundColor: C.gold, borderRadius: 22, paddingHorizontal: 22, paddingVertical: 11 } },
            tx('Check a domain free', { fontSize: 12, fontWeight: 700, color: C.night }),
          ),
        ),
        h(
          View,
          { style: { flexDirection: 'row', gap: 16, marginTop: 22, flexWrap: 'wrap' } },
          ...WHITE_PAPER_PRODUCT_LINKS.map((link) =>
            h(
              View,
              { key: link.href, href: link.href.startsWith('http') ? link.href : `https://www.luminarasuite.com${link.href}` },
              tx(link.label, { fontSize: 10, color: C.goldLight, textDecoration: 'underline' }),
            ),
          ),
        ),
      ),
      h(
        View,
        { key: 'qr', style: { position: 'absolute', right: PAD + 20, top: 130, alignItems: 'center' } },
        Card({
          style: { padding: 18, backgroundColor: '#0f0d09', alignItems: 'center' },
          children: [h(QrCode, { data: APP_URL, size: 150, color: C.goldLight }), tx('luminarasuite.com', { fontSize: 10, color: C.ink, marginTop: 10 })],
        }),
      ),
    ],
  });
}

/* ------------------------------------------------------ reading edition */

function ReadingEdition(): React.ReactElement {
  pending = [];
  const paper = { fontSize: 9.5, lineHeight: 1.5, color: C.paperInk };
  const blocks: React.ReactElement[] = [
    tx('READING EDITION', { fontSize: 9, fontWeight: 700, letterSpacing: 2.4, color: C.goldDeep }),
    tx(WHITE_PAPER_H1, { fontFamily: SERIF, fontSize: 36, color: C.paperInk, marginTop: 6 }),
    tx('The full text of the paper, with every label and source. The slides before this summarise it.', { ...paper, color: C.paperInk2, marginTop: 4 }),
    tx(WHITE_PAPER_AGENCY_BRIEF.title, { fontFamily: SERIF, fontSize: 20, color: C.paperInk, marginTop: 18 }),
    ...WHITE_PAPER_AGENCY_BRIEF.items.map((item, i) => h(View, { key: `b${i}`, style: { marginTop: 4 } }, tx(`-  ${plainRich(item)}`, paper))),
  ];
  for (const s of WHITE_PAPER_SECTIONS) {
    blocks.push(h(View, { key: `${s.id}-h`, bookmark: `Reading: ${s.title}`, style: { marginTop: 20 } }, tx(s.title, { fontFamily: SERIF, fontSize: 20, color: C.paperInk })));
    s.blocks.forEach((block, i) => {
      const key = `${s.id}-${i}`;
      if (block.kind === 'p') blocks.push(h(View, { key, style: { marginTop: 6 } }, tx(plainRich(block.parts), paper)));
      if (block.kind === 'ul') block.items.forEach((item, k) => blocks.push(h(View, { key: `${key}-${k}`, style: { marginTop: 4 } }, tx(`-  ${plainRich(item)}`, paper))));
      if (block.kind === 'table') {
        blocks.push(h(View, { key: `${key}-c`, style: { marginTop: 8 } }, tx(block.caption, { ...paper, fontWeight: 600 })));
        block.rows.forEach((row, k) =>
          blocks.push(h(View, { key: `${key}-${k}`, style: { marginTop: 3, paddingLeft: 10 } }, tx(row.map((cell, c) => `${block.columns[c]}: ${plainRich([cell])}`).join('  |  '), { ...paper, fontSize: 8.5 }))),
        );
      }
      if (block.kind === 'chart') {
        blocks.push(h(View, { key: `${key}-t`, style: { marginTop: 8 } }, tx(`Chart. ${block.title}. ${block.takeaway} ${plainRich([block.cited])}`, { ...paper, fontWeight: 600 })));
        if (block.spec.form === 'tiles') {
          block.spec.tiles.forEach((tile, k) => blocks.push(h(View, { key: `${key}-${k}`, style: { marginTop: 2, paddingLeft: 10 } }, tx(`${tile.value} ${tile.label} ${plainRich([tile.cited])}`, { ...paper, fontSize: 8.5 }))));
        } else {
          const table = chartTable(block.spec);
          blocks.push(h(View, { key: `${key}-h`, style: { marginTop: 2, paddingLeft: 10 } }, tx(table.columns.join('  |  '), { ...paper, fontSize: 8.5, fontWeight: 600 })));
          table.rows.forEach((row, k) => blocks.push(h(View, { key: `${key}-${k}`, style: { paddingLeft: 10 } }, tx(row.join('  |  '), { ...paper, fontSize: 8.5 }))));
        }
        if (block.caveat) blocks.push(h(View, { key: `${key}-v`, style: { marginTop: 2, paddingLeft: 10 } }, tx(block.caveat, { ...paper, fontSize: 8.5, color: C.paperInk2 })));
      }
      if (block.kind === 'shots') block.files.forEach((file) => blocks.push(h(View, { key: `${key}-${file}`, style: { marginTop: 4 } }, tx(`Figure. ${WHITE_PAPER_SHOTS[file].caption}`, { ...paper, fontSize: 8.5, color: C.paperInk2 }))));
      if (block.kind === 'links') blocks.push(h(View, { key, style: { marginTop: 4 } }, tx(WHITE_PAPER_PRODUCT_LINKS.map((l) => `${l.label}: ${l.href}`).join('  |  '), { ...paper, fontSize: 8.5 })));
    });
    if (s.id === 'sources') {
      for (const source of [...WHITE_PAPER_SOURCES].sort((a, b) => compareSourceIds(a.id, b.id))) {
        blocks.push(
          h(
            View,
            { key: `src-${source.id}`, style: { marginTop: 5 } },
            tx(`${source.id}. ${source.title}. Accessed ${accessedLabel(source.accessed)}.`, { ...paper, fontSize: 8.5, fontWeight: 600 }),
            tx(`${source.urls.join('  ')}  ${source.notes}`, { ...paper, fontSize: 8, color: C.paperInk2 }),
          ),
        );
      }
    }
  }
  const page = h(
    Page,
    { size: { width: W, height: H }, margin: { top: 54, bottom: 44, left: 150, right: 150 }, style: { backgroundColor: C.paper } },
    h(
      Fixed,
      { position: 'header' },
      h(
        View,
        { style: { flexDirection: 'row', justifyContent: 'space-between', borderBottomWidth: 0.6, borderColor: C.paperRule, paddingBottom: 6, marginBottom: 12 } },
        h(Text, { style: { fontSize: 7.5, fontWeight: 600, letterSpacing: 0.8, color: C.goldDeep } }, 'LUMINARA SUITE  |  WHITE PAPER  |  READING EDITION'),
        h(Text, { style: { fontSize: 7.5, color: C.paperInk2 } }, EDITION),
      ),
    ),
    h(View, { bookmark: 'Reading edition' }, ...blocks),
  );
  claim('reading-edition', 'Reading edition', []);
  return page;
}

/* --------------------------------------------------------------- document */

const CHAPTERS = [
  { n: '01', title: 'The shift', line: 'AI answers now sit above the links. What the 2025 and 2026 data says about clicks, reach and trust.' },
  { n: '02', title: 'The product', line: 'How Luminara measures an agency, what it ships, where it runs, and what it costs.' },
  { n: '03', title: 'The fine print', line: 'Risks, open questions, and the full text with every source.' },
];

function fonts() {
  const f = (file: string) => new Uint8Array(readFileSync(`assets/fonts/pdf/${file}.ttf`));
  return [
    { family: SANS, src: f('outfit-400'), fontWeight: 400 },
    { family: SANS, src: f('outfit-600'), fontWeight: 600 },
    { family: SANS, src: f('outfit-700'), fontWeight: 700 },
    { family: SERIF, src: f('instrument-serif-regular'), fontWeight: 400 },
    { family: SERIF, src: f('instrument-serif-italic'), fontWeight: 400, fontStyle: 'italic' as const },
  ];
}

/** The deck as a Forme document element, plus the text it sets, slide by slide. */
export function whitePaperDeck(): { element: React.ReactElement; slides: DeckSlideRecord[] } {
  const build = () => [
    CoverSlide(),
    BriefSlide(),
    ContentsSlide(CHAPTERS),
    Divider('01', 'The shift', CHAPTERS[0].line),
    ChartSlide('Reach', 'google-ai-users'),
    ChartSlide('Clicks', 'zero-click'),
    ChartSlide('Clicks', 'seer-ctr'),
    ChartSlide('Ranking', 'ahrefs-positions'),
    ChartSlide('Market share', 'genai-share'),
    ChartSlide('Australia', 'australia-ai-tools'),
    ChartSlide('Australia', 'australia-ai-age'),
    ChartSlide('Citations', 'citation-sources'),
    TileSlide('Trust', 'trust'),
    TileSlide('Property demand', 'property-demand'),
    GapSlide(),
    Divider('02', 'The product', CHAPTERS[1].line),
    MeasurementSlide(),
    SurfacesSlide(),
    CompetitionSlide(),
    PricingSlide(),
    Divider('03', 'The fine print', CHAPTERS[2].line),
    RisksSlide(),
    ClosingSlide(),
  ];
  // First pass counts the slides so every footer can say "07 / 23".
  record = [];
  pending = [];
  slideCount = 0;
  slideTotal = 0;
  slideTotal = build().length;
  record = [];
  pending = [];
  slideCount = 0;
  const slides = build();
  const reading = ReadingEdition();
  const element = h(
    Document,
    {
      title: 'Luminara Suite White Paper: Product and methodology',
      author: 'LUMINARA DIGITAL PTY LTD',
      subject: 'AI answer visibility for independent real estate agencies. Every number labelled and sourced.',
      creator: 'Luminara Suite',
      lang: 'en-AU',
      tagged: true,
      fonts: fonts(),
      style: { fontFamily: SANS, color: C.ink },
    },
    ...slides,
    reading,
  );
  return { element, slides: record };
}

export const DECK_SIZE = { width: W, height: H } as const;
