// Regenerates apps/android/.../CrewPrompts.kt from services/prompts/crew.
// Sets CREW_PROMPTS_WRITE itself so it works in every shell, Windows cmd included.
import { spawnSync } from 'node:child_process';

const result = spawnSync('npx', ['vitest', 'run', 'tests/androidCrewPrompts.test.ts'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, CREW_PROMPTS_WRITE: '1' },
});
process.exit(result.status ?? 1);
