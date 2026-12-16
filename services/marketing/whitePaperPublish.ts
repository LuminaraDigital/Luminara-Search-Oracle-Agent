import {
  isCited,
  WHITE_PAPER_H1,
  WHITE_PAPER_PRODUCT_LINKS,
  WHITE_PAPER_SHOTS,
  type ChartBlock,
  type Cited,
  type Rich,
} from './whitePaper';
import { WHITE_PAPER_AGENCY_BRIEF, WHITE_PAPER_SECTIONS } from './whitePaperSections';
import { chartStrings, chartTable } from './whitePaperCharts';
import { accessedLabel, compareSourceIds, whitePaperSource, WHITE_PAPER_SOURCES } from './whitePaperSources';

function visitPart(
  part: Rich,
  visit: (text: string, cited: Cited | null, where: string) => void,
  where: string,
) {
  if (isCited(part)) visit(part.text, part, where);
  else visit(part, null, where);
}

/** Walks reader-facing copy. Source notes are excluded: each note sits on its own link. */
export function visitCopy(visit: (text: string, cited: Cited | null, where: string) => void): void {
  visit(WHITE_PAPER_AGENCY_BRIEF.title, null, 'brief.title');
  visit(WHITE_PAPER_AGENCY_BRIEF.kicker, null, 'brief.kicker');
  WHITE_PAPER_AGENCY_BRIEF.items.forEach((item, itemIndex) => {
    item.forEach((part, partIndex) => visitPart(part, visit, `brief.${itemIndex}.${partIndex}`));
  });
  for (const section of WHITE_PAPER_SECTIONS) {
    visit(section.title, null, `${section.id}.title`);
    visit(section.nav, null, `${section.id}.nav`);
    if (section.opener) {
      visit(section.opener.kicker, null, `${section.id}.opener.kicker`);
      const figure = section.opener.figure;
      if (figure) {
        visit(figure.value, figure.cited, `${section.id}.opener.value`);
        visit(figure.label, figure.cited, `${section.id}.opener.label`);
      }
    }
    section.blocks.forEach((block, index) => {
      const where = `${section.id}.${block.kind}.${index}`;
      if (block.kind === 'p') {
        block.parts.forEach((part, partIndex) => visitPart(part, visit, `${where}.${partIndex}`));
      }
      if (block.kind === 'ul') {
        block.items.forEach((item, itemIndex) => {
          item.forEach((part, partIndex) => visitPart(part, visit, `${where}.${itemIndex}.${partIndex}`));
        });
      }
      if (block.kind === 'table') {
        visit(block.caption, null, `${where}.caption`);
        block.columns.forEach((column, columnIndex) => visit(column, null, `${where}.column.${columnIndex}`));
        block.rows.forEach((row, rowIndex) => {
          row.forEach((part, cellIndex) => visitPart(part, visit, `${where}.cell.${rowIndex}.${cellIndex}`));
        });
      }
      if (block.kind === 'chart') {
        for (const text of [block.title, block.takeaway, block.caveat ?? '']) visit(text, block.cited, `${where}.${block.id}`);
        if (block.spec.form === 'tiles') {
          block.spec.tiles.forEach((tile, tileIndex) => {
            visit(tile.value, tile.cited, `${where}.${block.id}.tile.${tileIndex}.value`);
            visit(tile.label, tile.cited, `${where}.${block.id}.tile.${tileIndex}.label`);
          });
        } else {
          chartStrings(block.spec).forEach((text, textIndex) => visit(text, block.cited, `${where}.${block.id}.${textIndex}`));
        }
      }
      if (block.kind === 'shots') {
        block.files.forEach((file) => {
          const shot = WHITE_PAPER_SHOTS[file];
          visit(shot.alt, null, `${where}.${file}.alt`);
          visit(shot.caption, null, `${where}.${file}.caption`);
        });
      }
    });
  }
  for (const link of WHITE_PAPER_PRODUCT_LINKS) {
    visit(link.label, null, `link.${link.label}`);
  }
}

export function uncitedDigitSpans(): string[] {
  const found: string[] = [];
  visitCopy((text, cited, where) => {
    if (!/\d/.test(text)) return;
    if (!cited || cited.sources.length === 0) found.push(`${where}: ${text}`);
  });
  return found;
}

const esc = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function citedHtml(part: Cited): string {
  const chip = `${esc(part.label)}${part.note ? `, ${esc(part.note)}` : ''}`;
  const links = part.sources
    .map((id) => {
      const source = whitePaperSource(id);
      return `<a href="${esc(source.urls[0])}">${esc(id)}</a>`;
    })
    .join(' ');
  const body = part.text ? `${esc(part.text)} ` : '';
  return `${body}<span>${chip}</span> ${links}`;
}

function richHtml(parts: readonly Rich[]): string {
  return parts.map((part) => (isCited(part) ? citedHtml(part) : esc(part))).join('');
}

/** A chart as a captioned table. Agents and crawlers read the same rows the drawing shows. */
function chartHtml(block: ChartBlock): string {
  const table = chartTable(block.spec);
  const head = table.columns.map((column) => `<th>${esc(column)}</th>`).join('');
  const body = table.rows.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`).join('');
  const tiles =
    block.spec.form === 'tiles'
      ? `<ul>${block.spec.tiles.map((tile) => `<li><strong>${esc(tile.value)}</strong> ${esc(tile.label)} ${citedHtml(tile.cited)}</li>`).join('')}</ul>`
      : `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  const caveat = block.caveat ? `<p>${esc(block.caveat)}</p>` : '';
  return `<figure id="chart-${esc(block.id)}"><figcaption><strong>${esc(block.title)}</strong>. ${esc(block.takeaway)} ${citedHtml(block.cited)}</figcaption>${tiles}${caveat}</figure>`;
}

/** Noscript body. Same sentences as the page, with source links. */
export function whitePaperCrawlerHtml(): string {
  const chunks: string[] = [
    '<article>',
    `<h1>${esc(WHITE_PAPER_H1)}</h1>`,
    '<p><a href="/">Free check</a> · <a href="/pricing">Sign up</a></p>',
    `<section><h2>${esc(WHITE_PAPER_AGENCY_BRIEF.title)}</h2><ul>${WHITE_PAPER_AGENCY_BRIEF.items
      .map((item) => `<li>${richHtml(item)}</li>`)
      .join('')}</ul></section>`,
  ];
  for (const section of WHITE_PAPER_SECTIONS) {
    chunks.push(`<section id="${esc(section.id)}">`);
    chunks.push(`<h2>${esc(section.title)}</h2>`);
    const figure = section.opener?.figure;
    if (figure) chunks.push(`<p><strong>${esc(figure.value)}</strong> ${esc(figure.label)} ${citedHtml(figure.cited)}</p>`);
    for (const block of section.blocks) {
      if (block.kind === 'p') chunks.push(`<p>${richHtml(block.parts)}</p>`);
      if (block.kind === 'ul') {
        chunks.push(`<ul>${block.items.map((item) => `<li>${richHtml(item)}</li>`).join('')}</ul>`);
      }
      if (block.kind === 'table') {
        const head = block.columns.map((column) => `<th>${esc(column)}</th>`).join('');
        const body = block.rows
          .map((row) => `<tr>${row.map((cell) => `<td>${richHtml([cell])}</td>`).join('')}</tr>`)
          .join('');
        chunks.push(`<table><caption>${esc(block.caption)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`);
      }
      if (block.kind === 'shots') {
        for (const file of block.files) {
          const shot = WHITE_PAPER_SHOTS[file];
          chunks.push(
            `<figure><img src="${esc(shot.src)}" alt="${esc(shot.alt)}" width="${shot.width}" height="${shot.height}" /><figcaption>${esc(shot.caption)}</figcaption></figure>`,
          );
        }
      }
      if (block.kind === 'chart') chunks.push(chartHtml(block));
      if (block.kind === 'links') {
        chunks.push(
          `<ul>${WHITE_PAPER_PRODUCT_LINKS.map((link) => `<li><a href="${esc(link.href)}">${esc(link.label)}</a></li>`).join('')}</ul>`,
        );
      }
    }
    if (section.id === 'sources') {
      const sources = [...WHITE_PAPER_SOURCES].sort((a, b) => compareSourceIds(a.id, b.id));
      chunks.push('<ul>');
      for (const source of sources) {
        const links = source.urls.map((url) => `<a href="${esc(url)}">${esc(url)}</a>`).join(' ');
        chunks.push(
          `<li id="src-${esc(source.id)}"><strong>${esc(source.id)}</strong> ${esc(source.title)}. ${links} Accessed ${esc(accessedLabel(source.accessed))}. ${esc(source.notes)}</li>`,
        );
      }
      chunks.push('</ul>');
    }
    chunks.push('</section>');
  }
  chunks.push('</article>');
  return chunks.join('\n');
}
