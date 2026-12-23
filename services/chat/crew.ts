import type { Message } from '../../types';

export const CREW = [
  { id: 'oracle', name: 'Oracle', task: 'Prioritize your next move with a verdict, one action and available evidence.' },
  { id: 'audit', name: 'Auditor', task: 'Check crawler access and explain the evidence in your site audit.' },
  { id: 'scout', name: 'Scout', task: 'Research a market or a new page before investing in it.' },
  { id: 'fixer', name: 'Fixer', task: 'Draft a fix and explain how to verify the change.' },
  { id: 'studio', name: 'Studio', task: 'Turn your notes and audit findings into a brief or an audio script.' },
  { id: 'sentinel', name: 'Sentinel', task: 'Review changes and plan what to monitor after a release.' },
] as const;

export type CrewMember = typeof CREW[number];

export function inThread(message: Message, member: CrewMember) {
  return (message.thread ?? 'oracle') === member.id;
}

export function participants(text: string, fallback: CrewMember) {
  const invited = new Set<CrewMember>();
  for (const match of text.matchAll(/(?:^|\s)@(\w+)/g)) {
    const member = CREW.find(m => m.name.toLowerCase() === match[1].toLowerCase());
    if (member) invited.add(member);
  }
  return invited.size ? [...invited] : [fallback];
}

export function crewPrompt(text: string, members: CrewMember[]) {
  if (members.length === 1 && members[0].id === 'oracle') return text;
  const roles = members.map(m => m.name + ' - ' + m.task).join('\n');
  return 'Answer from these perspectives in order. Label each section by name and build on the previous section. Never claim to have performed an action without evidence.\n' + roles + '\n\n' + text;
}
