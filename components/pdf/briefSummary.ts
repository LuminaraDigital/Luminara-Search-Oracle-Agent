/**
 * Reads the cover facts back out of the report markdown that withReportLead builds:
 * "# title", "Score: ...", the verdict, then "## Fixes" with "### fix" and "Severity: ...".
 * The cover only repeats what the report body already says.
 */

export type BriefSeverity = 'critical' | 'high' | 'medium' | 'low' | 'unknown';

export interface BriefSummary {
  title: string;
  score: string;
  verdict: string;
  fixes: { title: string; severity: BriefSeverity }[];
  sections: string[];
}

const SEVERITIES: readonly BriefSeverity[] = ['critical', 'high', 'medium', 'low'];

function plain(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .trim();
}

export function briefSummary(markdown: string): BriefSummary {
  const lines = (markdown || '').split(/\r?\n/);
  let title = '';
  let score = 'Not measured';
  let verdict = '';
  const fixes: BriefSummary['fixes'] = [];
  const sections: string[] = [];
  let inFixes = false;
  let sawScore = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!title && /^#\s+/.test(line)) {
      title = plain(line.replace(/^#\s+/, ''));
      continue;
    }
    const scoreMatch = /^Score:\s*(.+)$/i.exec(line);
    if (scoreMatch && !sawScore) {
      score = plain(scoreMatch[1]);
      sawScore = true;
      for (let j = i + 1; j < lines.length; j += 1) {
        const next = lines[j].trim();
        if (!next) continue;
        if (/^#/.test(next)) break;
        verdict = plain(next);
        break;
      }
      continue;
    }
    if (/^##\s+/.test(line)) {
      const heading = plain(line.replace(/^##\s+/, ''));
      inFixes = /^fixes$/i.test(heading);
      if (heading && !sections.includes(heading)) sections.push(heading);
      continue;
    }
    if (inFixes && /^###\s+/.test(line)) {
      const fixTitle = plain(line.replace(/^###\s+/, ''));
      let severity: BriefSeverity = 'unknown';
      for (let j = i + 1; j < Math.min(lines.length, i + 5); j += 1) {
        const m = /^Severity:\s*(\w+)/i.exec(lines[j].trim());
        if (m) {
          const value = m[1].toLowerCase() as BriefSeverity;
          severity = SEVERITIES.includes(value) ? value : 'unknown';
          break;
        }
      }
      if (fixTitle) fixes.push({ title: fixTitle, severity });
    }
  }
  return { title: title || 'Audit report', score, verdict, fixes, sections };
}

/** "#BF953F" darkened toward black by `amount` (0 to 1), for the cover gradient. */
export function shade(hex: string, amount: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '#1b1912';
  const n = parseInt(m[1], 16);
  const ch = (shift: number) => Math.round(((n >> shift) & 255) * (1 - amount));
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('')}`;
}
