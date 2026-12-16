/** White-label text. The same brand name is what prompts, emails, PDFs and the scorecard use. */

export type BrandMark = {
  orgName: string;
  brandName: string;
  accent: string;
};

const ACCENT = /^#[0-9a-fA-F]{6}$/;

export function cleanLabel(value: string, max = 80): string {
  let out = '';
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) continue;
    if (char === '<' || char === '>' || char === '&') continue;
    out += char;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function parseBrand(input: { orgName?: unknown; brandName?: unknown; accent?: unknown }): BrandMark | null {
  if (typeof input.orgName !== 'string' || typeof input.brandName !== 'string') return null;
  const orgName = cleanLabel(input.orgName);
  const brandName = cleanLabel(input.brandName);
  const accent = typeof input.accent === 'string' && ACCENT.test(input.accent) ? input.accent : '#14532d';
  if (!orgName || !brandName) return null;
  return { orgName, brandName, accent };
}

export function brandPromptPrefix(brand: BrandMark): string {
  return `You are the visibility agent for ${brand.brandName} (${brand.orgName}). Do not invent a metric. Say not measured when a number was not read.`;
}

export function brandEmailSubject(brand: BrandMark, topic: string): string {
  return `${brand.brandName}: ${cleanLabel(topic, 60)}`;
}

export function brandPdfLines(brand: BrandMark): string[] {
  return [brand.brandName, brand.orgName, 'Checked by Suite'];
}

export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
