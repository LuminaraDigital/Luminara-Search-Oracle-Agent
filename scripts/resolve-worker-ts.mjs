/** Lets Node's type stripper resolve extensionless relative .ts/.tsx modules and barrel /index.ts files. */
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CANDIDATE_SUFFIXES = ['.ts', '.tsx', '/index.ts', '/index.tsx'];

function isFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.(ts|tsx|js|mjs|cjs|json)$/.test(specifier)) {
    if (context.parentURL?.startsWith('file:')) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      for (const suffix of CANDIDATE_SUFFIXES) {
        const candidate = path.resolve(parentDir, `${specifier}${suffix}`);
        if (isFile(candidate)) {
          return nextResolve(`${specifier}${suffix}`, context);
        }
      }
    }
    return nextResolve(specifier, context);
  }
  return nextResolve(specifier, context);
}
