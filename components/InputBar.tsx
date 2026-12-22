import { CrewControls } from './chat/CrewControls';
import React, { useState, useEffect } from 'react';
import { CREW, participants } from '../services/chat/crew';
import { ICONS } from '../constants';
import { OracleMode } from '../types';
import { liveVoiceAvailable } from '../services/live/voiceAvailable';
import { ComposerModelPicker } from './llm/ComposerModelPicker';
import { draftPersistenceService, DRAFT_KEYS } from '../services/state/draftPersistenceService';
import { productTelemetry } from '../services/analytics/productTelemetry';
import { mostlyPasted } from '../services/memory/memoryTrustLabels';

interface InputBarProps {
  assistant?: import('../services/chat/crew').CrewMember;
  draftKey?: string;
  /** `pasted` is true when at least half of the sent text came from paste events. */
  onSendMessage: (text: string, opts?: { pasted?: boolean; attachment?: string }) => void;
  onVoiceToggle: () => void;
  isVoiceActive: boolean;
  isThinking: boolean;
  mode: OracleMode;
}

const InputBar: React.FC<InputBarProps> = ({ assistant, draftKey = DRAFT_KEYS.CHAT_INPUT, onSendMessage, onVoiceToggle, isVoiceActive, isThinking, mode }) => {
  const [inputValue, setInputValue] = useState(() => draftPersistenceService.getDraft(draftKey));
  const [showDraftNotice, setShowDraftNotice] = useState(() => draftPersistenceService.hasDraft(draftKey));
  const [attachment, setAttachment] = useState<string>();
  const [fileError, setFileError] = useState('');
  const [pastedChars, setPastedChars] = useState(0);

  useEffect(() => {
    if (showDraftNotice) {
      productTelemetry.recordDraftRestored('chat_input');
      const timer = setTimeout(() => setShowDraftNotice(false), 4000);
      return () => clearTimeout(timer);
    }
  }, [showDraftNotice]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setInputValue(val);
    // A cleared box starts a new message, so earlier pastes no longer count.
    if (!val) setPastedChars(0);
    draftPersistenceService.setDraft(draftKey, val);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (participants(inputValue, CREW[0]).length > 3) {
      setFileError('Choose up to three assistants in a single question.');
      return;
    }
    setFileError('');
    if (inputValue.trim() && !isThinking) {
      const text = inputValue.trim();
      draftPersistenceService.clearDraft(draftKey);
      productTelemetry.recordFirstValue('chat');
      onSendMessage(text, { pasted: mostlyPasted(pastedChars, text), attachment });
      setAttachment(undefined);
      setInputValue('');
      setPastedChars(0);
      setShowDraftNotice(false);
    }
  };

  return (
    <div className="w-full max-w-4xl mx-auto px-4 pb-3 sm:pb-4 pt-1 sm:pt-2">
      <div className="flex flex-wrap items-center gap-x-4 text-xs text-gold-light">
        <label className="cursor-pointer py-2 focus-within:ring-1">+ Add text file
          <input className="sr-only" type="file" accept="text/*,.md,.csv" disabled={isThinking} onChange={async event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            setFileError('');
            if (file.size > 16000) return setFileError('Choose a text file under 4,000 characters.');
            try {
              const text = await file.text();
              if (!text.trim() || text.length > 4000 || text.includes('\0')) return setFileError('Choose plain text up to 4,000 characters.');
              setAttachment(text);
            } catch { setFileError('Could not read the file.'); }
          }} />
        </label>
        <select aria-label="Mention a teammate" disabled={isThinking} className="bg-black text-gold-light" value="" onChange={event => {
          const next = (inputValue + ' @' + event.target.value + ' ').trimStart();
          setInputValue(next);
          draftPersistenceService.setDraft(draftKey, next);
        }}>
          <option value="" disabled>@ Crew</option>
          {CREW.map(bot => <option key={bot.id}>{bot.name}</option>)}
        </select>
        {assistant && <CrewControls bot={assistant} attach={setAttachment} />}
        {attachment && <button onClick={() => setAttachment(undefined)}>Text attached · AI only · Remove</button>}
        {fileError && <span role="alert">{fileError}</span>}
      </div>
      <form 
        onSubmit={handleSubmit}
        className={`glass-morphism rounded-[24px] p-2 flex items-center gap-2 transition-all duration-700 shadow-2xl relative overflow-hidden ${
          isThinking 
            ? 'opacity-40 grayscale-[40%] cursor-not-allowed pointer-events-none scale-[0.985] border-gold/10 ring-1 ring-gold/5' 
            : 'border-gold/20 hover:border-gold/40'
        }`}
      >
        {/* Subtle background pulse for thinking state */}
        {isThinking && (
          <div className="absolute inset-0 bg-gradient-to-r from-transparent via-gold/5 to-transparent animate-[shimmer_2s_infinite] pointer-events-none" />
        )}

        <div className="relative z-10 pl-1">
          <ComposerModelPicker disabled={isThinking} />
        </div>

        <button
          type="button"
          onClick={onVoiceToggle}
          disabled={isThinking || !liveVoiceAvailable()}
          title={liveVoiceAvailable() ? 'Live voice' : 'Live voice needs a Gemini API key in Settings'}
          aria-label={isVoiceActive ? 'Stop voice input' : 'Start live voice'}
          aria-pressed={isVoiceActive}
          className={`p-3.5 rounded-xl transition-all relative z-10 outline-none focus-visible:ring-2 focus-visible:ring-gold disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent ${
            isVoiceActive
              ? 'bg-danger-500/20 text-danger-400 animate-pulse'
              : 'hover:bg-white/5 text-gold'
          } ${isThinking ? 'cursor-not-allowed opacity-30' : ''}`}
        >
          <ICONS.Mic />
        </button>
        
        <div className="flex-1 flex items-center relative z-10">
          <label htmlFor="chat-query-input" className="sr-only">
            Ask a question or paste your website address
          </label>
          <input
            id="chat-query-input"
            type="text"
            value={inputValue}
            onChange={handleInputChange}
            onPaste={(e) => {
              const pastedText = e.clipboardData.getData('text');
              setPastedChars((n) => n + pastedText.length);
            }}
            disabled={isThinking}
            placeholder={
              isThinking 
                ? "Working on your answer…" 
                : isVoiceActive 
                  ? "Listening…" 
                  : "Ask a question, or paste your website address"
            }
            className={`w-full bg-transparent border-none outline-none text-gray-100 py-3.5 px-3 placeholder-gray-500 text-sm tracking-wide transition-all focus-visible:ring-1 focus-visible:ring-gold/50 rounded-lg ${
              isThinking ? 'cursor-not-allowed italic text-gray-400' : ''
            }`}
          />
          {showDraftNotice && (
            <span className="hidden sm:inline-flex items-center gap-1 text-[9px] font-mono text-gold-light bg-gold/15 border border-gold/30 px-2 py-0.5 rounded-full mr-2 shrink-0 animate-in fade-in">
              <span className="w-1.5 h-1.5 rounded-full bg-gold animate-pulse" />
              Draft restored
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 pr-2 relative z-10">
          {inputValue.trim() && !isThinking ? (
            <button
              type="submit"
              disabled={isThinking}
              aria-label="Send message"
              className="p-3.5 bg-gradient-to-br from-gold to-gold-dark text-black rounded-xl hover:opacity-90 active:scale-[0.98] transition-all shadow-lg gold-glow outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-black disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:opacity-50"
            >
              <ICONS.Send />
            </button>
          ) : (
            <div className="flex items-center gap-1">
              {isThinking ? (
                <div className="w-10 h-10 flex items-center justify-center">
                   <div className="w-5 h-5 border-2 border-gold/30 border-t-gold rounded-full animate-spin"></div>
                </div>
              ) : (
                <div className={`px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-widest transition-all ${
                  mode === OracleMode.DEEP_THINK 
                    ? 'bg-gold/10 text-gold border border-gold/20' 
                    : 'bg-white/5 text-gray-400 border border-white/10'
                }`}>
                  {mode === OracleMode.DEEP_THINK ? 'Thorough' : 'Quick'}
                </div>
              )}
            </div>
          )}
        </div>
      </form>
      <div className="mt-2 text-center">
        <p className={`text-[10px] uppercase tracking-[0.2em] transition-all duration-500 ${isThinking ? 'text-gray-500' : 'text-gray-400'}`}>
          Answers can be wrong. Check important facts before acting. &copy; Luminara Suite
        </p>
      </div>
    </div>
  );
};

export default InputBar;
