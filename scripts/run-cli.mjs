#!/usr/bin/env node
/**
 * Unified Luminara CLI runner.
 * - Fast-path auth subcommands (`login`, `status`) run directly under Node's type stripper.
 * - Full Archy harness subcommands bundle on the fly via esbuild so TS enums and barrel
 *   exports resolve identically under Node 22/24 without extra runtime dependencies.
 */
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const sub = (args[0] || '').toLowerCase();

async function loadEsbuild() {
  try {
    return await import('esbuild');
  } catch {
    const req = createRequire(path.join(ROOT, 'package.json'));
    const viteReq = createRequire(req.resolve('vite/package.json'));
    return await import(pathToFileURL(viteReq.resolve('esbuild')).href);
  }
}

if (sub === 'login' || sub === 'status') {
  const res = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--import', './scripts/register-worker-ts.mjs', 'services/harness/standaloneCli.ts', ...args],
    { cwd: ROOT, stdio: 'inherit' },
  );
  process.exitCode = res.status ?? 1;
} else {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'luminara-cli-'));
  const bundleOut = path.join(tmpDir, 'standaloneCli.mjs');
  try {
    let esbuild;
    try {
      esbuild = await loadEsbuild();
    } catch {
      console.error(
        '[Luminara CLI] Full Archy subcommands require devDependencies (run "npm install"). Auth commands (login/status) work without bundling.',
      );
      process.exitCode = 1;
    }
    if (esbuild) {
      await esbuild.build({
        entryPoints: [path.join(ROOT, 'services/harness/standaloneCli.ts')],
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        external: ['node:*'],
        banner: {
          js: `import { createRequire as __cliCreateRequire } from 'node:module'; const require = __cliCreateRequire(${JSON.stringify(pathToFileURL(path.join(ROOT, 'package.json')).href)});`,
        },
        outfile: bundleOut,
        logLevel: 'silent',
      });
      const res = spawnSync(process.execPath, [bundleOut, ...args], {
        cwd: ROOT,
        stdio: 'inherit',
      });
      process.exitCode = res.status ?? 1;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
