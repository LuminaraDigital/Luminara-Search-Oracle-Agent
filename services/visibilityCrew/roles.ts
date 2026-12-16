/** Job descriptions for the persistent crew. Config, not a prompt that publishes. */

export const CREW_ROLES = [
  {
    id: 'watcher',
    title: 'Watcher',
    job: 'Rerun the public site signals on the schedule. Open a finding only when a measured signal flips. Do not publish.',
  },
  {
    id: 'fixer',
    title: 'Fixer',
    job: 'Turn a finding into a proposed schema fix and wait. Publish only after a person approves, then read the live page again.',
  },
  {
    id: 'checker',
    title: 'Checker',
    job: 'Grade a fix from the proposal text and the live page only. Do not see the approval decision and do not publish.',
  },
  {
    id: 'reporter',
    title: 'Reporter',
    job: 'Write the Monday briefing from the ledger and the findings. Do not invent a metric and do not publish.',
  },
] as const;

export type CrewRoleId = (typeof CREW_ROLES)[number]['id'];
