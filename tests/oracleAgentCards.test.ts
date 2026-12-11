/**
 * Approval cards on the client after a reload. Seen on staging 2026-12-11: a rejected card came back
 * with live buttons, once in its own message (stale cache) and once as "One action is waiting".
 */
import { describe, expect, it } from 'vitest';
import { startCardSync, withCardUpdate, withServerCards } from '../hooks/useOracleAgent';
import type { OracleActionCard } from '../services/apiClient';
import type { Message } from '../types';

const card = (actionId: string, status = 'pending') => ({ actionId, preview: 'p', costNote: '', tainted: true, expiresAt: 10_000, status });
const server = (actionId: string, status: string, expiresAt = 10_000): OracleActionCard => ({
  actionId,
  toolName: 'create_watch',
  preview: 'p',
  costNote: '',
  tainted: true,
  status,
  summary: status === 'denied' ? null : 'Created a citation watch',
  createdAt: 1,
  expiresAt,
});
const reply = (id: string, cards: ReturnType<typeof card>[]): Message => ({ id, role: 'model', content: 'r', timestamp: 1, approvalCards: cards });

describe('approval cards after a reload', () => {
  it('shows a card rejected since as rejected, and does not add it again', () => {
    const out = withServerCards([reply('m1', [card('a1')])], [server('a1', 'denied')], 5_000);
    expect(out).toHaveLength(1);
    expect(out[0]!.approvalCards![0]!.status).toBe('denied');
  });

  it('adds a pending card only when the chat does not show it yet', () => {
    const shown = withServerCards([reply('m1', [card('a1')])], [server('a1', 'pending')], 5_000);
    expect(shown).toHaveLength(1);
    const missing = withServerCards([], [server('a2', 'pending'), server('a3', 'pending', 4_000), server('a4', 'approved_done')], 5_000);
    expect(missing).toHaveLength(1);
    expect(missing[0]!.content).toBe('One action is waiting for your approval.');
    expect(missing[0]!.approvalCards!.map((c) => c.actionId)).toEqual(['a2']);
  });

  it('leaves the chat untouched when nothing changed', () => {
    const before = [reply('m1', [card('a1', 'approved_done')])];
    expect(withServerCards(before, [server('a1', 'approved_done')], 5_000)[0]).toBe(before[0]);
  });

  it('updates every copy of a decided card', () => {
    const out = withCardUpdate([reply('m1', [card('a1')]), reply('m2', [card('a1'), card('b1')])], 'a1', { status: 'denied' });
    expect(out.flatMap((m) => m.approvalCards!).map((c) => `${c.actionId}:${c.status}`)).toEqual(['a1:denied', 'a1:denied', 'b1:pending']);
  });

  it('syncs again when the workspace pull puts back an older copy of the chat', async () => {
    let chat: Message[] = [reply('m1', [card('a1')])];
    const setMessages = (next: Message[] | ((prev: Message[]) => Message[])) => {
      chat = typeof next === 'function' ? next(chat) : next;
    };
    let restored: () => void = () => {};
    const flush = () => new Promise((r) => setTimeout(r, 0));
    const stop = startCardSync({
      runNow: true,
      isAgentOn: async () => true,
      loadActions: async () => [server('a1', 'denied')],
      setMessages,
      onRestored: (listener) => {
        restored = listener;
        return () => {
          restored = () => {};
        };
      },
      now: () => 5_000,
    });
    await flush();
    expect(chat[0]!.approvalCards![0]!.status).toBe('denied');
    // The pull replaces the chat with the copy stored before the reject.
    chat = [reply('m1', [card('a1')])];
    restored();
    await flush();
    expect(chat[0]!.approvalCards![0]!.status).toBe('denied');
    stop();
    chat = [reply('m1', [card('a1')])];
    restored();
    await flush();
    expect(chat[0]!.approvalCards![0]!.status).toBe('pending');
  });
});
