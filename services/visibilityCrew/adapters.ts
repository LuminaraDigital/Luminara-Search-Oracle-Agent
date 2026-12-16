/**
 * Pluggable reads for Search Console and Google Business Profile.
 * The repo has no OpenCore MCP client. These adapters return not_measured until a later
 * build calls the APIs. They never invent a click count.
 */

export type SignalReadResult = {
  status: 'not_measured';
  note: string;
};

export interface SignalAdapter {
  id: 'gsc' | 'gbp';
  read(domain: string): Promise<SignalReadResult>;
}

export type SignalAdapterEnv = {
  GSC_OAUTH_ENABLED?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  GBP_OAUTH_CLIENT_ID?: string;
  GBP_OAUTH_CLIENT_SECRET?: string;
  GBP_OAUTH_REFRESH_TOKEN?: string;
};

const NOT_MEASURED = 'not_measured' as const;

export function gscAdapter(env: SignalAdapterEnv): SignalAdapter {
  return {
    id: 'gsc',
    async read(domain: string) {
      const ready = String(env.GSC_OAUTH_ENABLED || '').trim().toLowerCase() === 'true'
        && Boolean(env.GOOGLE_OAUTH_CLIENT_ID?.trim())
        && Boolean(env.GOOGLE_OAUTH_CLIENT_SECRET?.trim());
      return {
        status: NOT_MEASURED,
        note: ready
          ? `Search Console OAuth is set for ${domain}. This crew read does not call Google, so clicks stay not measured.`
          : 'Search Console OAuth is not configured. Clicks are not measured.',
      };
    },
  };
}

export function gbpAdapter(env: SignalAdapterEnv): SignalAdapter {
  return {
    id: 'gbp',
    async read(domain: string) {
      const ready = Boolean(env.GBP_OAUTH_CLIENT_ID?.trim())
        && Boolean(env.GBP_OAUTH_CLIENT_SECRET?.trim())
        && Boolean(env.GBP_OAUTH_REFRESH_TOKEN?.trim());
      return {
        status: NOT_MEASURED,
        note: ready
          ? `Google Business Profile OAuth is set for ${domain}. This crew read does not call Google, so profile views stay not measured.`
          : 'Google Business Profile OAuth is not configured. Profile views are not measured.',
      };
    },
  };
}

export function signalAdapter(id: 'gsc' | 'gbp', env: SignalAdapterEnv): SignalAdapter {
  return id === 'gsc' ? gscAdapter(env) : gbpAdapter(env);
}
