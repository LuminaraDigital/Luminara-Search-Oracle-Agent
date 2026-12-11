#!/usr/bin/env node
/**
 * Luminara Archy: Standalone CLI Runner
 * Execute from terminal: npm run cli -- <group> <action> [args] [--flags]
 */

import { readDeviceStatus, runDeviceLogin } from './deviceAuthCli.ts';

function readFlag(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === name) {
      const next = i + 1 < args.length ? args[i + 1].trim() : undefined;
      if (!next || next.startsWith('--')) {
        throw new Error(`Flag ${name} requires a value`);
      }
      return next;
    }
    if (arg.startsWith(`${name}=`)) {
      const val = arg.slice(name.length + 1).trim();
      if (!val) {
        throw new Error(`Flag ${name} requires a non-empty value`);
      }
      return val;
    }
  }
  return undefined;
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const subcommand = (rawArgs[0] || '').toLowerCase();

  if (subcommand === 'login') {
    const jsonOut = rawArgs.includes('--json');
    try {
      const apiBase = readFlag(rawArgs, '--url');
      const scope = readFlag(rawArgs, '--scope');
      const clientName = readFlag(rawArgs, '--name');
      const creds = await runDeviceLogin({
        apiBase,
        scope,
        clientName,
        onPrompt: ({ userCode, verificationUri, verificationUriComplete }) => {
          if (!jsonOut) {
            console.log(`Open this URL to authorize this CLI:\n  ${verificationUriComplete}`);
            console.log(`Or visit ${verificationUri} and enter code: ${userCode}\nWaiting for approval...`);
          }
        },
      });
      if (jsonOut) {
        console.log(JSON.stringify({ ok: true, keyPrefix: creds.keyPrefix, scope: creds.scope, apiBase: creds.apiBase }));
      } else {
        console.log(`Authorized (${creds.keyPrefix}...) with scopes [${creds.scope}]. Credentials saved.`);
      }
      process.exitCode = 0;
      return;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Luminara CLI login failed] ${msg}`);
      process.exitCode = 1;
      return;
    }
  }

  if (subcommand === 'status') {
    const jsonOut = rawArgs.includes('--json');
    try {
      const apiBase = readFlag(rawArgs, '--url');
      const status = await readDeviceStatus({ apiBase });
      if (jsonOut) {
        console.log(JSON.stringify(status));
      } else if (!status.authenticated) {
        console.log(`Not logged in (${status.credentialsPath}). Run: npm run cli -- login`);
      } else {
        const gw = typeof status.modelsReachable === 'boolean'
          ? ` · gateway: ${status.modelsReachable ? 'reachable' : 'offline'}`
          : '';
        console.log(`Logged in (${status.keyPrefix}...) at ${status.apiBase} · scopes: ${status.scope}${gw}`);
      }
      process.exitCode = 0;
      return;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Luminara CLI status failed] ${msg}`);
      process.exitCode = 1;
      return;
    }
  }

  const commandLine = rawArgs.join(' ');

  if (typeof (globalThis as { localStorage?: unknown }).localStorage === 'undefined') {
    const mem = new Map<string, string>();
    (globalThis as { localStorage?: Storage }).localStorage = {
      get length() { return mem.size; },
      clear() { mem.clear(); },
      getItem(k: string) { return mem.get(k) ?? null; },
      key(i: number) { return Array.from(mem.keys())[i] ?? null; },
      removeItem(k: string) { mem.delete(k); },
      setItem(k: string, v: string) { mem.set(k, String(v)); },
    };
  }

  try {
    const { commandRouterService } = await import('./commandRouterService.ts');
    const result = await commandRouterService.executeCommandLine(commandLine);
    if (result.format === 'json' || rawArgs.includes('--json')) {
      console.log(result.output);
    } else {
      console.log(result.output);
      console.log(`\n[Luminara Archy] Executed in ${result.executionTimeMs}ms (${result.status})`);
    }
    process.exitCode = result.status === 'error' ? 1 : 0;
    return;
  } catch (err: any) {
    console.error(`[Luminara Archy Error] ${err?.message || err}`);
    process.exitCode = 1;
    return;
  }
}

if (typeof process !== 'undefined' && process.argv) {
  main();
}
