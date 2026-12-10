#!/usr/bin/env node
/**
 * Luminara Archy: Standalone CLI Runner
 * Execute from terminal: node services/harness/standaloneCli.ts <group> <action> [args] [--flags]
 */

import { readDeviceStatus, runDeviceLogin } from './deviceAuthCli.ts';

function readFlag(args: string[], name: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === name) {
      const next = i + 1 < args.length ? args[i + 1] : undefined;
      return next && !next.startsWith('--') ? next : undefined;
    }
    if (arg.startsWith(`${name}=`)) {
      const val = arg.slice(name.length + 1);
      return val || undefined;
    }
  }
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
    process.exitCode = 0;
    return;
  }

  const commandLine = rawArgs.join(' ');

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
