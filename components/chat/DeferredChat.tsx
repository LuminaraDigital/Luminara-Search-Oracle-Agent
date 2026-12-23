import React, { Suspense } from 'react';
import type { Message, OracleMode } from '../../types';
import { lazyWithReload } from '../../utils/lazyWithReload';

const MessageList = lazyWithReload(() => import('../MessageList'));
const InputBar = lazyWithReload(() => import('../InputBar'));

export function ChatTranscript(props: {
  member?: import('../../services/chat/crew').CrewMember;
  messages: Message[];
  isThinking?: boolean;
  activeTool?: { name: string; stage: string; output?: string } | null;
  onSimplify?: (content: string) => void;
  onDecideAction?: (messageId: string, actionId: string, approved: boolean) => void;
}) {
  return (
    <Suspense fallback={null}>
      <MessageList {...props} />
    </Suspense>
  );
}

export function ChatComposer(props: {
  assistant?: import('../../services/chat/crew').CrewMember;
  draftKey?: string;
  onSendMessage: (text: string, opts?: { pasted?: boolean; attachment?: string }) => void;
  onVoiceToggle: () => void;
  isVoiceActive: boolean;
  isThinking: boolean;
  mode: OracleMode;
}) {
  return (
    <Suspense fallback={null}>
      <InputBar {...props} />
    </Suspense>
  );
}
