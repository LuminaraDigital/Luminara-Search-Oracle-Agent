import { apiBase, workerFetchWithAuthRetry } from '../apiClient';
import type { BrandKit } from './brandKit';

/** Null when the feature is off (the route answers 404), the user is signed out, or the call fails. */
export async function fetchBrandKit(): Promise<BrandKit | null> {
  const base = apiBase();
  if (!base) return null;
  try {
    const response = await workerFetchWithAuthRetry(`${base}/api/brand-kit`);
    if (!response.ok) return null;
    const data = (await response.json()) as { kit?: BrandKit };
    return data.kit ?? null;
  } catch {
    return null;
  }
}

export async function saveBrandKit(kit: BrandKit): Promise<{ ok: true; kit: BrandKit } | { ok: false; error: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'Sign in to save the brand kit.' };
  try {
    const response = await workerFetchWithAuthRetry(`${base}/api/brand-kit`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(kit),
    });
    const data = (await response.json().catch(() => ({}))) as { kit?: BrandKit; error?: string };
    if (!response.ok || !data.kit) return { ok: false, error: data.error || 'The brand kit was not saved. Try again.' };
    return { ok: true, kit: data.kit };
  } catch {
    return { ok: false, error: 'The brand kit was not saved. Check your connection and try again.' };
  }
}
