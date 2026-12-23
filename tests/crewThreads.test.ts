import { describe, expect, it } from 'vitest';
import { CREW, crewPrompt, inThread, participants } from '../services/chat/crew';
import type { Message } from '../types';

describe('crew conversations', () => {
  const [oracle, auditor, scout, fixer] = CREW;
  it('keeps legacy chats in Oracle when another conversation is cleared', () => {
    const old: Message = { id: '1', timestamp: 1, role: 'user', content: 'private' };
    const messages = [old, { ...old, id: '2', thread: fixer.id }];
    expect(messages.filter(m => inThread(m, oracle))).toEqual([old]);
    expect(messages.filter(m => !inThread(m, fixer))).toEqual([old]);
    expect(messages.filter(m => inThread(m, scout))).toEqual([]);
  });

  it('keeps explicit mention order and ignores email addresses and duplicates', () => {
    expect(participants('hello@scout.test', auditor)).toEqual([auditor]);
    expect(participants('@Fixer @auditor @fixer', oracle)).toEqual([fixer, auditor]);
    expect(crewPrompt('Check this', [oracle])).toBe('Check this');
    expect(crewPrompt('Check this', [scout])).toContain(scout.task);
  });
});
