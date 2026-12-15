// The one link rule for cards: https on luminarasuite.com (or a subdomain), no credentials.

export function isLuminaraUrl(link: string): boolean {
  try {
    const u = new URL(link);
    const host = u.hostname.toLowerCase();
    return u.protocol === 'https:' && (host === 'luminarasuite.com' || host.endsWith('.luminarasuite.com')) && !u.username && !u.password;
  } catch {
    return false;
  }
}
