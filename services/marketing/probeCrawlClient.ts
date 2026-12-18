/**
 * Client helper for the landing Probe crawl (robots / llms / ai.txt, the homepage head,
 * and a capped Tavily answer sample when the server key and the daily allowance allow it).
 */
import type { AiAnswerSample } from '../audit/aiAnswerSample';
import { getApiAuthHeaders } from '../apiClient';
import type { HomepageHead, HomepageReadFailure } from './homepageSnippet';

export type ProbeCrawlClientResult =
  | {
      ok: true;
      host: string;
      crawl: {
        status: 'measured' | 'not_measured';
        note: string;
        robotsPresent: boolean;
        llmsPresent: boolean;
        aiTxtPresent: boolean;
      };
      /** Absent from an older Worker, so treat undefined as not read. */
      page?: HomepageHead | null;
      pageReason?: HomepageReadFailure | null;
      checkedAt?: string;
      /** Absent on an older Worker. */
      aiSample?: AiAnswerSample;
    }
  | { ok: false; error: string; code?: string };

export async function fetchProbeCrawl(pageUrl: string): Promise<ProbeCrawlClientResult> {
  const base = typeof window !== 'undefined' ? window.location.origin : '';
  try {
    const res = await fetch(
      `${base}/api/visibility/probe-crawl?url=${encodeURIComponent(pageUrl)}`,
      // The session cookie or the cached ID token lets a signed-in account use its daily sample
      // allowance and get signed-in next steps. A guest sends neither.
      { method: 'GET', credentials: 'same-origin', headers: getApiAuthHeaders() },
    );
    const data = (await res.json()) as ProbeCrawlClientResult & { error?: string; code?: string };
    if (!res.ok || !data || data.ok !== true) {
      return {
        ok: false,
        error: (data && 'error' in data && data.error) || `Probe crawl failed (${res.status})`,
        code: data && 'code' in data ? data.code : undefined,
      };
    }
    return data;
  } catch {
    return { ok: false, error: 'Probe crawl unavailable.', code: 'NETWORK' };
  }
}
