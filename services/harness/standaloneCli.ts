#!/usr/bin/env node
/**
 * Luminara Archy: Standalone CLI Runner
 * Execute from terminal: node services/harness/standaloneCli.ts <group> <action> [args] [--flags]
 */

import { commandRouterService } from './commandRouterService.ts';
import { readDeviceStatus, runDeviceLogin } from './deviceAuthCli.ts';

function readFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const subcommand = (rawArgs[0] || '').toLowerCase();

  if (subcommand === 'login') {
    const apiBase = readFlag(rawArgs, '--url');
    const scope = readFlag(rawArgs, '--scope');
    const clientName = readFlag(rawArgs, '--name');
    const jsonOut = rawArgs.includes('--json');
    try {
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
      process.exit(0);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Luminara CLI login failed] ${msg}`);
      process.exit(1);
    }
  }

  if (subcommand === 'status') {
    const apiBase = readFlag(rawArgs, '--url');
    const jsonOut = rawArgs.includes('--json');
    const status = await readDeviceStatus({ apiBase });
    if (jsonOut) {
      console.log(JSON.stringify(status));
    } else if (!status.authenticated) {
      console.log(`Not logged in (${status.credentialsPath}). Run: node services/harness/standaloneCli.ts login`);
    } else {
      console.log(`Logged in (${status.keyPrefix}...) at ${status.apiBase} · scopes: ${status.scope}`);
    }
    process.exit(0);
  }

  const commandLine = rawArgs.join(' ');

  try {
    const result = await commandRouterService.executeCommandLine(commandLine);
    if (result.format === 'json' || rawArgs.includes('--json')) {
      console.log(result.output);
    } else {
      console.log(result.output);
      console.log(`\n[Luminara Archy] Executed in ${result.executionTimeMs}ms (${result.status})`);
    }
    process.exit(result.status === 'error' ? 1 : 0);
  } catch (err: any) {
    console.error(`[Luminara Archy Error] ${err?.message || err}`);
    process.exit(1);
  }
}

if (typeof process !== 'undefined' && process.argv) {
  main();
}
