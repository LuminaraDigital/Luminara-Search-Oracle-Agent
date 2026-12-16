import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseJsonc } from '../scripts/lib/jsonc.mjs';
import { PREPROD_GATED_FLAGS } from '../worker/preprodFlags';

// Parallel branches all append to the same lists, and their merge conflicts are resolved by keeping both
// sides. These checks fail when a resolution drops a side or doubles an entry.

const root = resolve(__dirname, '..');
const smoke = readFileSync(resolve(root, 'scripts', 'smoke-check.mjs'), 'utf8');

function listBody(name: string): string {
  const match = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`).exec(smoke);
  if (!match) throw new Error(`${name} not found in scripts/smoke-check.mjs`);
  return match[1];
}

function quoted(body: string): string[] {
  return [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

function duplicates(items: readonly string[]): string[] {
  return items.filter((item, i) => items.indexOf(item) !== i);
}

/** Migrations from 0062 on must be listed for the smoke check. Older ones were listed selectively. */
const FIRST_LISTED_MIGRATION = 62;

describe('shared lists survive keep-both merges', () => {
  const migrations = quoted(listBody('REQUIRED_D1_MIGRATIONS'));
  const tables = quoted(listBody('REQUIRED_D1_TABLES'));

  it('lists no flag, migration or table twice', () => {
    expect(duplicates([...PREPROD_GATED_FLAGS]), 'PREPROD_GATED_FLAGS').toEqual([]);
    expect(duplicates(migrations), 'REQUIRED_D1_MIGRATIONS').toEqual([]);
    expect(duplicates(tables), 'REQUIRED_D1_TABLES').toEqual([]);
  });

  it('lists every new migration and every table it creates for the smoke check', () => {
    const newer = readdirSync(resolve(root, 'migrations'))
      .filter((f) => /^\d{4}_.*\.sql$/.test(f) && Number(f.slice(0, 4)) >= FIRST_LISTED_MIGRATION)
      .sort();
    for (const file of newer) {
      expect(migrations, `scripts/smoke-check.mjs REQUIRED_D1_MIGRATIONS is missing migrations/${file}`).toContain(`migrations/${file}`);
      const sql = readFileSync(resolve(root, 'migrations', file), 'utf8');
      for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_0-9]+)/gi)) {
        expect(tables, `scripts/smoke-check.mjs REQUIRED_D1_TABLES is missing ${m[1]} (from ${file})`).toContain(m[1]);
      }
    }
  });

  it('defines every gated flag in all three wrangler blocks', () => {
    const wrangler = parseJsonc(readFileSync(resolve(root, 'wrangler.jsonc'), 'utf8')) as {
      vars: Record<string, unknown>;
      env: { production: { vars: Record<string, unknown> }; staging: { vars: Record<string, unknown> } };
    };
    for (const flag of PREPROD_GATED_FLAGS) {
      expect(wrangler.vars, `wrangler.jsonc top-level vars is missing ${flag}`).toHaveProperty(flag);
      expect(wrangler.env.production.vars, `wrangler.jsonc env.production is missing ${flag}`).toHaveProperty(flag);
      expect(wrangler.env.staging.vars, `wrangler.jsonc env.staging is missing ${flag}`).toHaveProperty(flag);
    }
  });
});
