import React, { useEffect, useRef, useState } from 'react';
import type { BarRow, ChartBlock, ChartSpec, LinePoint, PairedRow, StatTile } from '../../services/marketing/whitePaper';
import { chartTable, monthIndex, monthLabel, pointDisplay } from '../../services/marketing/whitePaperCharts';
import { MARKETING_BODY } from './MarketingPageShell';
import { countUp, segment, usePlayOnce, useSeen } from './motion/frame';
import { CitedSpan } from './whitePaperCite';

/** Validated for the black page: gold, blue, magenta (CVD and contrast checked, all pairs). */
const SERIES = ['var(--wp-series-1)', 'var(--wp-series-2)', 'var(--wp-series-3)'] as const;
const FONT = 'var(--wp-chart-font, inherit)';

function useWidth<T extends HTMLElement>(fallback: number): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width);
      if (next > 0) setWidth(next);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

const Legend: React.FC<{ items: readonly { name: string; color: string; hollow?: boolean }[] }> = ({ items }) => (
  <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-[var(--color-ink-2)]">
    {items.map((item) => (
      <li key={item.name} className="inline-flex items-center gap-2">
        <span
          aria-hidden
          className="inline-block h-2.5 w-2.5 rounded-full"
          style={item.hollow ? { border: `2px solid ${item.color}` } : { background: item.color }}
        />
        {item.name}
      </li>
    ))}
  </ul>
);

/* ------------------------------------------------------------------ line */

const LineChart: React.FC<{ spec: Extract<ChartSpec, { form: 'line' }>; progress: number; title: string }> = ({
  spec,
  progress,
  title,
}) => {
  const [boxRef, width] = useWidth<HTMLDivElement>(560);
  const [hover, setHover] = useState<number | null>(null);
  const height = Math.round(Math.min(300, Math.max(210, width * 0.52)));
  const pad = { top: 18, right: 22, bottom: 30, left: 40 };
  const times = [...new Set(spec.series.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => monthIndex(a) - monthIndex(b));
  const allTicks = [...times, ...spec.xTicks.map((tick) => tick.t)].map(monthIndex);
  const t0 = Math.min(...allTicks);
  const t1 = Math.max(...allTicks);
  const x = (t: string) => pad.left + ((monthIndex(t) - t0) / Math.max(1, t1 - t0)) * (width - pad.left - pad.right);
  const y = (v: number) => pad.top + (1 - v / spec.max) * (height - pad.top - pad.bottom);
  const lineIn = segment(progress, 0.05, 0.85);

  const onMove = (event: React.PointerEvent<SVGRectElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const px = event.clientX - rect.left + pad.left;
    let best = 0;
    times.forEach((t, index) => {
      if (Math.abs(x(t) - px) < Math.abs(x(times[best]) - px)) best = index;
    });
    setHover(best);
  };

  const hoverT = hover === null ? null : times[hover];
  const lastLabels = spec.series.map((series, index) => {
    const last = series.points[series.points.length - 1];
    return { index, last, lx: x(last.t), ly: y(last.value) - 10 };
  });
  lastLabels.forEach((label, i) => {
    for (let j = 0; j < i; j += 1) {
      const other = lastLabels[j];
      if (Math.abs(other.ly - label.ly) < 14 && Math.abs(other.lx - label.lx) < 48) label.ly += 28;
    }
  });

  return (
    <div ref={boxRef} className="relative">
      <svg width={width} height={height} role="img" aria-label={`${title}. Line chart; the table below has every value.`} className="block max-w-full overflow-visible">
        {spec.ticks.map((tick) => (
          <g key={tick.value}>
            <line x1={pad.left} x2={width - pad.right} y1={y(tick.value)} y2={y(tick.value)} stroke="var(--wp-grid)" strokeWidth={1} />
            <text x={pad.left - 8} y={y(tick.value) + 4} textAnchor="end" fontSize={12} fill="var(--wp-axis)" fontFamily={FONT}>
              {tick.label}
            </text>
          </g>
        ))}
        {spec.xTicks.map((tick) => (
          <text key={tick.t} x={x(tick.t)} y={height - 8} textAnchor="middle" fontSize={12} fill="var(--wp-axis)" fontFamily={FONT}>
            {tick.label}
          </text>
        ))}
        {hoverT ? <line x1={x(hoverT)} x2={x(hoverT)} y1={pad.top} y2={height - pad.bottom} stroke="var(--wp-axis)" strokeWidth={1} strokeDasharray="3 3" /> : null}
        {spec.series.map((series, index) => {
          const d = series.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
          return (
            <path
              key={series.name}
              d={d}
              fill="none"
              stroke={SERIES[index]}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              pathLength={1}
              strokeDasharray="1 1"
              strokeDashoffset={1 - lineIn}
            />
          );
        })}
        {spec.series.map((series, index) =>
          series.points.map((point: LinePoint, pi) => {
            const appear = segment(progress, 0.05 + (0.8 * pi) / Math.max(1, series.points.length), 0.95);
            return (
              <circle
                key={`${series.name}-${point.t}`}
                cx={x(point.t)}
                cy={y(point.value)}
                r={4 * appear}
                fill={point.secondary ? 'var(--wp-surface)' : SERIES[index]}
                stroke={point.secondary ? SERIES[index] : 'var(--wp-surface)'}
                strokeWidth={2}
              >
                <title>{`${series.name}, ${monthLabel(point.t)}: ${pointDisplay(point)}`}</title>
              </circle>
            );
          }),
        )}
        {lastLabels.map(({ index, last, lx, ly }) => (
          <text
            key={index}
            x={Math.min(lx, width - pad.right - 4)}
            y={ly}
            textAnchor={lx > width - pad.right - 30 ? 'end' : 'middle'}
            fontSize={12}
            fontWeight={600}
            fill="var(--color-ink)"
            opacity={segment(progress, 0.8, 1)}
            fontFamily={FONT}
          >
            {last.display}
          </text>
        ))}
        <rect
          x={pad.left}
          y={pad.top}
          width={Math.max(0, width - pad.left - pad.right)}
          height={Math.max(0, height - pad.top - pad.bottom)}
          fill="transparent"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        />
      </svg>
      {hoverT ? (
        <div
          role="status"
          className="wp-tooltip pointer-events-none absolute z-10 rounded-xl px-3 py-2 text-[13px]"
          style={{ left: Math.min(Math.max(8, x(hoverT) - 80), width - 176), top: 0 }}
        >
          <p className="font-semibold text-[var(--color-ink)]">{monthLabel(hoverT)}</p>
          {spec.series.map((series, index) => {
            const point = series.points.find((p) => p.t === hoverT);
            return (
              <p key={series.name} className="mt-1 flex items-center gap-2 text-[var(--color-ink-2)]">
                <span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: SERIES[index] }} />
                {series.name}: <span className="text-[var(--color-ink)]">{point ? pointDisplay(point) : 'Not reported'}</span>
              </p>
            );
          })}
        </div>
      ) : null}
      <Legend items={[...spec.series.map((s, i) => ({ name: s.name, color: SERIES[i] })), ...(spec.series.some((s) => s.points.some((p) => p.secondary)) ? [{ name: 'Secondary report', color: 'var(--color-ink-2)', hollow: true }] : [])]} />
    </div>
  );
};

/* ------------------------------------------------------------------ bars */

const BarChart: React.FC<{ spec: Extract<ChartSpec, { form: 'bars' }>; progress: number; title: string }> = ({ spec, progress, title }) => {
  const [boxRef, width] = useWidth<HTMLDivElement>(560);
  const labelW = Math.min(150, Math.max(96, width * 0.3));
  const valueW = 64;
  const rowH = 34;
  const barH = 14;
  const plotW = Math.max(40, width - labelW - valueW);
  const height = spec.rows.length * rowH + 4;
  const bar = (row: BarRow, index: number) => {
    const grow = segment(progress, 0.05 + index * 0.06, 0.6 + index * 0.06);
    const w = Math.max(2, (row.value / spec.max) * plotW * grow);
    const top = index * rowH + (rowH - barH) / 2;
    const r = Math.min(4, w / 2);
    const d = `M${labelW},${top} h${w - r} a${r},${r} 0 0 1 ${r},${r} v${barH - 2 * r} a${r},${r} 0 0 1 -${r},${r} h-${w - r} z`;
    return { d, w, top, grow };
  };
  return (
    <div ref={boxRef}>
      <svg width={width} height={height} role="img" aria-label={`${title}. Bar chart; the table below has every value.`} className="block max-w-full">
        <line x1={labelW} x2={labelW} y1={0} y2={height} stroke="var(--wp-grid)" strokeWidth={1} />
        {spec.rows.map((row, index) => {
          const { d, w, top, grow } = bar(row, index);
          return (
            <g key={row.label}>
              <text x={labelW - 10} y={top + barH - 2} textAnchor="end" fontSize={13} fill="var(--color-ink-2)" fontFamily={FONT}>
                {row.label}
              </text>
              <path d={d} fill={row.emphasis ? 'var(--wp-series-1)' : 'var(--wp-series-1-soft)'}>
                <title>{`${row.label}: ${row.display}`}</title>
              </path>
              <text
                x={labelW + w + 8}
                y={top + barH - 2}
                fontSize={13}
                fontWeight={row.emphasis ? 700 : 500}
                fill="var(--color-ink)"
                opacity={grow}
                fontFamily={FONT}
              >
                {countUp(row.display, grow)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/* ---------------------------------------------------------------- paired */

const PairedChart: React.FC<{ spec: Extract<ChartSpec, { form: 'paired' }>; progress: number; title: string }> = ({ spec, progress, title }) => {
  const [boxRef, width] = useWidth<HTMLDivElement>(560);
  /* On a phone the row label sits above its line, so the plot gets the full width. */
  const stacked = width < 440;
  const labelW = stacked ? 0 : Math.min(120, Math.max(80, width * 0.22));
  const sidePad = stacked ? 64 : 78;
  const rowH = stacked ? 58 : 44;
  const plotW = Math.max(60, width - labelW - sidePad * 2);
  const height = spec.rows.length * rowH + 26;
  const x = (v: number) => labelW + sidePad + (v / spec.max) * plotW;
  return (
    <div ref={boxRef}>
      <svg width={width} height={height} role="img" aria-label={`${title}. Before and after chart; the table below has every value.`} className="block max-w-full">
        {[0, spec.max / 2, spec.max].map((v) => (
          <g key={v}>
            <line x1={x(v)} x2={x(v)} y1={0} y2={height - 22} stroke="var(--wp-grid)" strokeWidth={1} />
            <text x={x(v)} y={height - 6} textAnchor="middle" fontSize={12} fill="var(--wp-axis)" fontFamily={FONT}>
              {`${v}%`}
            </text>
          </g>
        ))}
        {spec.rows.map((row: PairedRow, index) => {
          const cy = index * rowH + (stacked ? rowH - 16 : rowH / 2);
          const move = segment(progress, 0.15 + index * 0.1, 0.75 + index * 0.1);
          const bx = x(row.before.value);
          const ax = bx + (x(row.after.value) - bx) * move;
          const rising = row.after.value >= row.before.value;
          return (
            <g key={row.label}>
              <text
                x={stacked ? 0 : labelW - 8}
                y={stacked ? cy - 16 : cy + 4}
                textAnchor={stacked ? 'start' : 'end'}
                fontSize={13}
                fill="var(--color-ink-2)"
                fontFamily={FONT}
              >
                {row.label}
              </text>
              <line x1={bx} x2={ax} y1={cy} y2={cy} stroke="var(--wp-series-1-soft)" strokeWidth={3} strokeLinecap="round" />
              <circle cx={bx} cy={cy} r={5} fill="var(--wp-surface)" stroke="var(--color-ink-2)" strokeWidth={2}>
                <title>{`${row.label}, ${spec.before}: ${row.before.display}`}</title>
              </circle>
              <circle cx={ax} cy={cy} r={6} fill="var(--wp-series-1)" stroke="var(--wp-surface)" strokeWidth={2}>
                <title>{`${row.label}, ${spec.after}: ${row.after.display}`}</title>
              </circle>
              <text x={rising ? bx - 10 : bx + 10} y={cy + 4} textAnchor={rising ? 'end' : 'start'} fontSize={12} fill="var(--color-ink-2)" fontFamily={FONT}>
                {row.before.display}
              </text>
              <text
                x={rising ? ax + 11 : ax - 11}
                y={cy + 4}
                textAnchor={rising ? 'start' : 'end'}
                fontSize={13}
                fontWeight={700}
                fill="var(--color-ink)"
                opacity={segment(progress, 0.6, 1)}
                fontFamily={FONT}
              >
                {row.after.display}
              </text>
            </g>
          );
        })}
      </svg>
      <Legend items={[{ name: spec.before, color: 'var(--color-ink-2)', hollow: true }, { name: spec.after, color: 'var(--wp-series-1)' }]} />
    </div>
  );
};

/* ----------------------------------------------------------------- tiles */

const Tiles: React.FC<{ tiles: readonly StatTile[]; progress: number }> = ({ tiles, progress }) => (
  <ul className="grid gap-3 sm:grid-cols-2">
    {tiles.map((tile, index) => {
      const enter = segment(progress, index * 0.12, 0.55 + index * 0.12);
      return (
        <li
          key={tile.value + tile.label}
          className="wp-tile rounded-2xl px-5 py-5"
          style={{ opacity: 0.25 + 0.75 * enter, translate: `0 ${(1 - enter) * 12}px` }}
        >
          <p className="lx-display text-[2.4rem] leading-none text-[var(--gold-light)] tabular-nums">{countUp(tile.value, enter)}</p>
          <p className={`mt-3 text-[15px] leading-snug ${MARKETING_BODY}`}>{tile.label}</p>
          <p className="mt-3 text-[13px]">
            <CitedSpan cited={tile.cited} />
          </p>
        </li>
      );
    })}
  </ul>
);

/* ---------------------------------------------------------------- figure */

/** A cited chart: title, takeaway, drawing, legend, caveat, and the table it was drawn from. */
export const WhitePaperChart: React.FC<{ block: ChartBlock }> = ({ block }) => {
  const [ref, seen] = useSeen<HTMLElement>();
  const progress = usePlayOnce(seen, 1500);
  const { spec } = block;
  const table = chartTable(spec);
  return (
    <figure ref={ref} id={`chart-${block.id}`} className="wp-chart mt-8 rounded-3xl px-5 py-6 sm:px-6">
      <figcaption>
        <h3 className="lx-display text-[1.35rem] leading-tight text-[var(--color-ink)]">{block.title}</h3>
        <p className={`mt-2 text-[15px] leading-relaxed ${MARKETING_BODY}`}>
          {block.takeaway} <CitedSpan cited={block.cited} />
        </p>
      </figcaption>
      <div className="mt-5">
        {spec.form === 'line' ? <LineChart spec={spec} progress={progress} title={block.title} /> : null}
        {spec.form === 'bars' ? <BarChart spec={spec} progress={progress} title={block.title} /> : null}
        {spec.form === 'paired' ? <PairedChart spec={spec} progress={progress} title={block.title} /> : null}
        {spec.form === 'tiles' ? <Tiles tiles={spec.tiles} progress={progress} /> : null}
      </div>
      {block.caveat ? <p className="mt-4 text-[13px] leading-relaxed text-[var(--color-ink-2)]">{block.caveat}</p> : null}
      {spec.form !== 'tiles' ? (
        <details className="lx-faq mt-4 border-t pt-1 lx-hairline">
          <summary className="flex min-h-11 items-center justify-between gap-4 text-sm text-[var(--color-ink)]">
            <span>Show the numbers</span>
            <span aria-hidden className="lx-faq-icon inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--color-rule)] text-lg leading-none text-[var(--gold-light)]">
              +
            </span>
          </summary>
          <div className="overflow-x-auto pb-2">
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">{block.title}</caption>
              <thead>
                <tr>
                  {table.columns.map((column) => (
                    <th key={column} scope="col" className="py-2 pr-4 font-medium uppercase tracking-[0.1em] text-[var(--color-ink)]">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row) => (
                  <tr key={row.join('|')} className="border-t lx-hairline">
                    {row.map((cell, index) => (
                      <td key={index} className="py-2 pr-4 text-[var(--color-ink-2)] tabular-nums">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </figure>
  );
};
