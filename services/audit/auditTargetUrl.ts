/**
 * Instant Audit URL gate. Prefill and manual entry share this check so a
 * hosted rail cannot spend provider quota on a non-public host.
 */
import { safePublicHostname } from '../security/publicHostname';

/** Same empty-field sentence on the homepage probe and Instant Audit. */
export const EMPTY_SITE_INPUT_MESSAGE =
  'Enter a website address or domain (for example, yourbrand.com).';

export const PRIVATE_HOST_MESSAGE =
  'Enter a public website such as luminara.digital. Local hosts, IP addresses, and private suffixes are not audited.';

export const UNCLEAR_SITE_MESSAGE =
  'That is not a website address. Use a domain such as yourbrand.com.';

function hostCandidate(raw: string): string {
  let host = raw.trim().toLowerCase();
  host = host.replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/^[^@]*@/, '').replace(/:\d+$/, '');
  if (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

/** A host-shaped string that safePublicHostname already refused. Other text is just not an address. */
function looksLikeHost(host: string): boolean {
  return /^[a-z0-9.:[\]-]+$/i.test(host);
}

export function validateAuditTargetUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return EMPTY_SITE_INPUT_MESSAGE;
  if (safePublicHostname(trimmed)) return null;
  return looksLikeHost(hostCandidate(trimmed)) ? PRIVATE_HOST_MESSAGE : UNCLEAR_SITE_MESSAGE;
}
