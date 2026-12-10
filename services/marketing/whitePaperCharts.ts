/**
 * Chart helpers shared by the page, the crawler HTML and the PDF.
 * The table form of a chart is the source of truth; the SVG draws the same rows.
 */
import type { ChartSpec, LinePoint } from './whitePaper';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 2026-05 becomes a month count, so uneven dates sit at their true distance apart. */
export function monthIndex(t: string): number {
  const [year, month] = t.split('-').map(Number);
  return year * 12 + (month - 1);
}

/** 2026-05 becomes May 2026. */
export function monthLabel(t: string): string {
  const [year, month] = t.split('-').map(Number);
  return `${SHORT_MONTHS[month - 1]} ${year}`;
}

export function pointDisplay(point: LinePoint): string {
  return point.secondary ? `${point.display} (secondary report)` : point.display;
}

export interface ChartTable {
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}

/** Rows a screen reader, a crawler, or the PDF reads instead of the drawing. */
export function chartTable(spec: ChartSpec): ChartTable {
  if (spec.form === 'line') {
    const times = [...new Set(spec.series.flatMap((series) => series.points.map((point) => point.t)))].sort(
      (a, b) => monthIndex(a) - monthIndex(b),
    );
    return {
      columns: ['Month', ...spec.series.map((series) => series.name)],
      rows: times.map((t) => [
        monthLabel(t),
        ...spec.series.map((series) => {
          const point = series.points.find((item) => item.t === t);
          return point ? pointDisplay(point) : 'Not reported';
        }),
      ]),
    };
  }
  if (spec.form === 'bars') {
    return { columns: ['Item', capitalise(spec.unit)], rows: spec.rows.map((row) => [row.label, row.display]) };
  }
  if (spec.form === 'paired') {
    return {
      columns: ['Item', spec.before, spec.after],
      rows: spec.rows.map((row) => [row.label, row.before.display, row.after.display]),
    };
  }
  return { columns: ['Figure', 'What it means'], rows: spec.tiles.map((tile) => [tile.value, tile.label]) };
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Every reader-facing string inside a chart spec, for the citation check. */
export function chartStrings(spec: ChartSpec): string[] {
  const table = chartTable(spec);
  const strings = [...table.columns, ...table.rows.flat()];
  if (spec.form === 'line') {
    spec.ticks.forEach((tick) => strings.push(tick.label));
    spec.xTicks.forEach((tick) => strings.push(tick.label));
  }
  return strings;
}
