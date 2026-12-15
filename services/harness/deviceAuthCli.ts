/**
 * RFC 8628 CLI authentication helpers (`luminara login` / `luminara status`).
 * Kept dependency-free and injectable for fast deterministic unit testing.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const DEFAULT_CLI_API_BASE = 'https://luminarasuite.com';

export type StoredCliCredentials = {
  apiBase: string;
  accessToken: string;
  scope: string;
  keyPrefix: string;
  savedAt: string;
};

export type DeviceLoginOptions = {
  apiBase?: string;
  scope?: string;
  clientName?: string;
  credentialsPath?: string;
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onPrompt?: (info: { userCode: string; verificationUri: string; verificationUriComplete: string }) => void;
  writeConfig?: (filePath: string, creds: StoredCliCredentials) => Promise<void> | void;
  maxPollAttempts?: number;
};

export function defaultCredentialsPath(): string {
  const override = process.env.LUMINARA_CREDENTIALS_PATH?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.luminara', 'credentials.json');
}

export function defaultWriteCredentials(filePath: string, creds: StoredCliCredentials): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, `${JSON.stringify(creds, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    /* ignore platforms where POSIX chmod is a no-op */
  }
}

export function defaultReadCredentials(filePath: string): StoredCliCredentials | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoredCliCredentials>;
    if (typeof parsed.accessToken !== 'string' || !parsed.accessToken.startsWith('lm_live_')) return null;
    return {
      apiBase: typeof parsed.apiBase === 'string' && parsed.apiBase ? parsed.apiBase : DEFAULT_CLI_API_BASE,
      accessToken: parsed.accessToken,
      scope: typeof parsed.scope === 'string' ? parsed.scope : 'mcp:free inference:free',
      keyPrefix: typeof parsed.keyPrefix === 'string' ? parsed.keyPrefix : parsed.accessToken.slice(0, 12),
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date(0).toISOString(),
    };
  } catch {
    return null;
  }
}

export async function runDeviceLogin(opts: DeviceLoginOptions = {}): Promise<StoredCliCredentials> {
  const apiBase = (opts.apiBase || DEFAULT_CLI_API_BASE).replace(/\/+$/, '');
  const fetcher = opts.fetcher || fetch;
  const sleep = opts.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const credentialsPath = opts.credentialsPath || defaultCredentialsPath();
  const writeConfig = opts.writeConfig || defaultWriteCredentials;
  const maxAttempts = opts.maxPollAttempts ?? 120;

  const startRes = await fetcher(`${apiBase}/api/oauth/device/code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      scope: opts.scope || 'mcp:free inference:free',
      client_name: opts.clientName || 'Luminara CLI',
    }),
  });
  if (!startRes.ok) {
    throw new Error(`Device login initialization failed (HTTP ${startRes.status}): ${await startRes.text()}`);
  }
  const started = (await startRes.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete: string;
    interval?: number;
  };
  if (opts.onPrompt) {
    opts.onPrompt({
      userCode: started.user_code,
      verificationUri: started.verification_uri,
      verificationUriComplete: started.verification_uri_complete,
    });
  }

  let intervalSec = Math.max(1, Number(started.interval || 5));
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    await sleep(intervalSec * 1000);
    const pollRes = await fetcher(`${apiBase}/api/oauth/device/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        device_code: started.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    });
    const payload = (await pollRes.json().catch(() => ({}))) as {
      access_token?: string;
      scope?: string;
      key_meta?: { prefix?: string };
      error?: string;
      interval?: number;
      error_description?: string;
    };

    if (pollRes.ok && typeof payload.access_token === 'string') {
      const creds: StoredCliCredentials = {
        apiBase,
        accessToken: payload.access_token,
        scope: payload.scope || opts.scope || 'mcp:free inference:free',
        keyPrefix: payload.key_meta?.prefix || payload.access_token.slice(0, 12),
        savedAt: new Date().toISOString(),
      };
      await writeConfig(credentialsPath, creds);
      return creds;
    }

    if (pollRes.status === 429) {
      const retryRaw = Number(pollRes.headers?.get?.('Retry-After') || 0);
      intervalSec = Math.max(intervalSec, Number.isFinite(retryRaw) && retryRaw > 0 ? retryRaw : intervalSec);
      continue;
    }
    if (payload.error === 'slow_down') {
      intervalSec = typeof payload.interval === 'number' && payload.interval > intervalSec ? payload.interval : intervalSec + 5;
      continue;
    }
    if (payload.error === 'authorization_pending') {
      continue;
    }
    throw new Error(
      `Device login failed (${payload.error || `HTTP ${pollRes.status}`}): ${payload.error_description || 'denied or expired'}`,
    );
  }

  throw new Error('Device login timed out waiting for browser authorization.');
}

export async function readDeviceStatus(opts: {
  credentialsPath?: string;
  apiBase?: string;
  readConfig?: (filePath: string) => StoredCliCredentials | null;
  fetcher?: typeof fetch;
} = {}): Promise<{
  authenticated: boolean;
  credentialsPath: string;
  apiBase?: string;
  keyPrefix?: string;
  scope?: string;
  savedAt?: string;
  modelsReachable?: boolean;
}> {
  const credentialsPath = opts.credentialsPath || defaultCredentialsPath();
  const readConfig = opts.readConfig || defaultReadCredentials;
  const creds = readConfig(credentialsPath);
  if (!creds) {
    return { authenticated: false, credentialsPath };
  }
  const base = (opts.apiBase || creds.apiBase).replace(/\/+$/, '');
  const fetcher = opts.fetcher || fetch;
  let modelsReachable: boolean | undefined;
  try {
    const res = await fetcher(`${base}/api/providers/luminara/v1/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${creds.accessToken}` },
    });
    modelsReachable = res.ok;
  } catch {
    modelsReachable = false;
  }
  return {
    authenticated: true,
    credentialsPath,
    apiBase: base,
    keyPrefix: creds.keyPrefix,
    scope: creds.scope,
    savedAt: creds.savedAt,
    modelsReachable,
  };
}
