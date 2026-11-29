import type { GuestScoutSummary } from './guestScoutSummary';
import { plainScoutVerdict } from './guestScoutSummary';
import { canMintTeaserShare, createShareTeaser } from '../share/shareReportClient';
import { shareExternalLink } from '../telegram/tma';
import { MINI_APP_URL } from '../referrals/rules';

/** Copies or shares a redacted teaser. The caller owns the busy flag. */
export async function shareAuditTeaser(input: {
  mode: 'share' | 'copy';
  summary: GuestScoutSummary;
  note: (message: string) => void;
}): Promise<void> {
  const { mode, summary, note } = input;
  let url = `${MINI_APP_URL}?startapp=${encodeURIComponent(`audit_${summary.domain}`)}`;
  if (canMintTeaserShare()) {
    const minted = await createShareTeaser({
      domain: summary.domain,
      verdict: plainScoutVerdict(summary.verdict),
      topFix: summary.topFix,
      evidenceNote: summary.evidenceUsed,
      badges: summary.badges.map((badge) => ({
        label: badge.label,
        status: 'not_measured' as const,
      })),
      crawlerChecks: summary.crawlerChecks.map((check) => ({
        id: check.id,
        label: check.label,
        status: 'not_measured' as const,
        detail: check.detail,
      })),
      failed: summary.failureCodes,
    });
    if (minted.ok && minted.url) url = minted.url;
    else if (mode === 'share') {
      note(minted.error || 'Public teaser needs a Telegram or signed-in session. Sharing the Mini App link instead.');
    }
  } else if (mode === 'share') {
    note('Public teaser links need Telegram or a signed-in session. Sharing the Mini App link instead.');
  }
  const text = `${plainScoutVerdict(summary.verdict)} Next: ${summary.topFix}`;
  if (mode === 'copy') {
    try {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      note('Copied. The link is a redacted teaser or the Mini App, with no account secrets.');
    } catch {
      note(url);
    }
    return;
  }
  const shared = await shareExternalLink(url, text);
  if (shared === 'copied') note('Copied. Open Telegram to paste it, or use Share teaser inside the Mini App.');
  else if (shared === 'failed') note(url);
}
