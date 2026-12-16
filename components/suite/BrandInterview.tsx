import React, { useEffect, useState } from 'react';
import {
  BRAND_ARCHETYPES,
  EMPTY_ESSENCE,
  MAX_EMOTIONAL_HOOKS,
  MAX_ESSENCE_VALUES,
  TONE_MAX,
  TONE_MIN,
  splitLines,
  type BrandArchetype,
  type BrandKit,
} from '../../services/marketing/brandKit';
import { fetchBrandInterview, saveBrandInterview, type BrandInterviewState } from '../../services/marketing/brandKitClient';

const LINE_BREAK = String.fromCharCode(10);
const FIELD = 'w-full bg-black/60 border border-white/20 rounded-xl p-3 text-xs text-white';
const BUTTON = 'px-4 py-2 rounded-xl border border-white/15 text-xs text-gray-300 hover:text-white focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none disabled:opacity-40';

type Step = 'mission' | 'vision' | 'values' | 'purpose' | 'tone' | 'archetype' | 'hooks' | 'review';
const STEPS: readonly Step[] = ['mission', 'vision', 'values', 'purpose', 'tone', 'archetype', 'hooks', 'review'];
const QUESTIONS: Record<Exclude<Step, 'review'>, { title: string; help: string }> = {
  mission: { title: 'What is your mission?', help: 'What you do and who it is for, in a sentence or two.' },
  vision: { title: 'What is your vision?', help: 'What do you want things to look like in five or ten years?' },
  values: { title: `What do you stand for? (up to ${MAX_ESSENCE_VALUES} values)`, help: 'One value per line, for example honesty or care.' },
  purpose: { title: 'Why does your business exist?', help: 'The reason beyond making money.' },
  tone: { title: 'How should your writing sound?', help: 'Pick a spot between formal and playful.' },
  archetype: { title: 'Which personality fits your brand best?', help: 'Pick one. You can change it later.' },
  hooks: { title: `What should customers feel? (up to ${MAX_EMOTIONAL_HOOKS})`, help: 'One or two feelings, for example belonging or relief.' },
};

interface Answers {
  mission: string;
  vision: string;
  /** Raw typed text, split into values only on Next and Save so Enter and spaces survive typing. */
  valuesText: string;
  purpose: string;
  tone: number | null;
  archetype: BrandArchetype | null;
  hooks: string[];
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Guided brand essence interview: one question at a time, pre-filled from the saved Business DNA where it
 * holds an answer. A pre-filled answer is marked "from your site" until the owner confirms or edits it, and
 * the answers are voice guidance only, never facts a check can rely on.
 */
export const BrandInterview: React.FC<{ onSaved: (kit: BrandKit) => void }> = ({ onSaved }) => {
  const [state, setState] = useState<BrandInterviewState | null>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Answers | null>(null);
  const [fromSite, setFromSite] = useState<ReadonlySet<Step>>(new Set());
  const [skipped, setSkipped] = useState<ReadonlySet<Step>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    void fetchBrandInterview().then((loaded) => { if (live) setState(loaded); });
    return () => { live = false; };
  }, []);

  if (!state) return null;

  const start = () => {
    const essence = state.essence ?? EMPTY_ESSENCE;
    const suggested = !essence.mission && state.prefill.mission ? state.prefill.mission : '';
    setAnswers({
      mission: essence.mission || suggested,
      vision: essence.vision,
      valuesText: essence.values.join(LINE_BREAK),
      purpose: essence.purpose,
      tone: essence.tone,
      archetype: state.archetype,
      hooks: Array.from({ length: MAX_EMOTIONAL_HOOKS }, (_, i) => state.emotionalHooks[i] ?? ''),
    });
    setFromSite(new Set(suggested ? ['mission'] : []));
    setSkipped(new Set());
    setIndex(0);
    setError(null);
    setStatus(null);
    setOpen(true);
  };

  if (!open || !answers) {
    return (
      <div className="rounded-xl border border-white/10 bg-black/30 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-xs font-bold text-white">Brand essence interview</h4>
          <p className="text-[11px] text-gray-400">A few short questions about your mission, values and tone. We use your answers as writing guidance, never as facts.</p>
          {status && <p className="text-xs text-gold-light mt-1" role="status">{status}</p>}
        </div>
        <button type="button" onClick={start} className={BUTTON}>{state.essence?.mission || state.essence?.vision || state.essence?.purpose ? 'Review your answers' : 'Start the interview'}</button>
      </div>
    );
  }

  const step = STEPS[index];
  const set = (patch: Partial<Answers>) => { setAnswers({ ...answers, ...patch }); setStatus(null); };
  const confirm = (key: Step) => setFromSite((prev) => new Set([...prev].filter((k) => k !== key)));
  const edit = (key: Step, patch: Partial<Answers>) => { confirm(key); set(patch); };
  const go = (delta: number) => {
    // Moving on from a pre-filled answer confirms it.
    if (step !== 'review') confirm(step);
    setSkipped((prev) => new Set([...prev].filter((k) => k !== step)));
    setIndex(Math.max(0, Math.min(STEPS.length - 1, index + delta)));
  };
  const skip = () => {
    // A skipped pre-filled answer is dropped: nothing is saved that the owner did not confirm.
    if (step === 'mission' && fromSite.has('mission')) set({ mission: '' });
    confirm(step);
    setSkipped((prev) => new Set([...prev, step]));
    setIndex(index + 1);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    const unconfirmed = fromSite.has('mission');
    const result = await saveBrandInterview({
      mission: unconfirmed ? '' : answers.mission,
      vision: answers.vision,
      values: splitLines(answers.valuesText).slice(0, MAX_ESSENCE_VALUES),
      purpose: answers.purpose,
      tone: answers.tone,
      archetype: answers.archetype,
      emotionalHooks: answers.hooks.map((h) => h.trim()).filter(Boolean).slice(0, MAX_EMOTIONAL_HOOKS),
    });
    setSaving(false);
    if (!result.ok) { setError(result.error); return; }
    onSaved(result.kit);
    setState({ ...state, essence: result.kit.essence ?? EMPTY_ESSENCE, archetype: result.kit.archetype, emotionalHooks: result.kit.emotionalHooks });
    setStatus('Your brand essence is saved.');
    setOpen(false);
  };

  const text = (key: 'mission' | 'vision' | 'purpose', rows: number) => (
    <textarea aria-label={QUESTIONS[key].title} rows={rows} maxLength={400} value={answers[key]} onChange={(e) => edit(key, { [key]: e.target.value })} className={FIELD} />
  );

  const review: Array<[string, string]> = [
    ['Mission', answers.mission],
    ['Vision', answers.vision],
    ['Values', splitLines(answers.valuesText).slice(0, MAX_ESSENCE_VALUES).join(', ')],
    ['Purpose', answers.purpose],
    ['Tone', answers.tone ? `${answers.tone} of ${TONE_MAX} (${answers.tone <= 2 ? 'formal' : answers.tone >= 4 ? 'playful' : 'in between'})` : ''],
    ['Personality', answers.archetype ? cap(answers.archetype) : ''],
    ['Feelings', answers.hooks.map((h) => h.trim()).filter(Boolean).join(', ')],
  ];

  return (
    <div className="rounded-xl border border-gold/30 bg-black/40 p-4 space-y-3" role="group" aria-label="Brand essence interview">
      <p className="text-[10px] uppercase tracking-widest text-gray-400" aria-live="polite">
        {step === 'review' ? 'Review' : `Question ${index + 1} of ${STEPS.length - 1}`}
      </p>
      <div className="h-1 rounded bg-white/10" aria-hidden="true"><div className="h-1 rounded bg-gold" style={{ width: `${((index + 1) / STEPS.length) * 100}%` }} /></div>

      {step !== 'review' && (
        <div className="space-y-2">
          <h4 className="text-sm font-bold text-white">{QUESTIONS[step].title}</h4>
          <p className="text-[11px] text-gray-400">{QUESTIONS[step].help}</p>
          {fromSite.has(step) && <p className="text-[11px] text-gold-light">From your site. Edit it or press Next to confirm it.</p>}
          {step === 'mission' && text('mission', 3)}
          {step === 'vision' && text('vision', 3)}
          {step === 'purpose' && text('purpose', 3)}
          {step === 'values' && (
            <textarea aria-label="Values" rows={5} value={answers.valuesText} placeholder="Honesty" onChange={(e) => set({ valuesText: e.target.value })} className={FIELD} />
          )}
          {step === 'tone' && (
            <div>
              <input type="range" aria-label="Tone from formal to playful" min={TONE_MIN} max={TONE_MAX} step={1} value={answers.tone ?? 3} onChange={(e) => set({ tone: Number(e.target.value) })} className="w-full" />
              <div className="flex justify-between text-[11px] text-gray-400"><span>Formal</span><span>{answers.tone ? `${answers.tone}` : 'Not picked yet'}</span><span>Playful</span></div>
            </div>
          )}
          {step === 'archetype' && (
            <select aria-label="Brand personality" value={answers.archetype ?? ''} onChange={(e) => set({ archetype: BRAND_ARCHETYPES.find((a) => a === e.target.value) ?? null })} className={FIELD}>
              <option value="">Not set</option>
              {BRAND_ARCHETYPES.map((a) => <option key={a} value={a}>{cap(a)}</option>)}
            </select>
          )}
          {step === 'hooks' && (
            <div className="flex gap-2">
              {Array.from({ length: MAX_EMOTIONAL_HOOKS }, (_, i) => (
                <input key={i} type="text" aria-label={`Feeling ${i + 1}`} maxLength={80} value={answers.hooks[i] ?? ''} placeholder={i === 0 ? 'belonging' : 'relief'}
                  onChange={(e) => set({ hooks: answers.hooks.map((h, n) => (n === i ? e.target.value : h)) })} className={FIELD} />
              ))}
            </div>
          )}
        </div>
      )}

      {step === 'review' && (
        <div className="space-y-2">
          <h4 className="text-sm font-bold text-white">Does this sound like you?</h4>
          <dl className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
            {review.map(([label, value]) => (
              <React.Fragment key={label}>
                <dt className="text-gray-400">{label}</dt>
                <dd className="text-white">{value || <span className="text-gray-500">Skipped</span>}</dd>
              </React.Fragment>
            ))}
          </dl>
          {fromSite.has('mission') && <p className="text-[11px] text-gold-light">Your mission came from your site and is not confirmed, so it will not be saved. Go back and press Next on it to keep it.</p>}
          <p className="text-[11px] text-gray-400">These answers guide the tone of your drafts. They are not used to prove any fact.</p>
        </div>
      )}

      {error && <p className="text-xs text-red-300" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className={BUTTON} onClick={() => (index === 0 ? setOpen(false) : go(-1))}>{index === 0 ? 'Cancel' : 'Back'}</button>
        <div className="flex gap-2">
          {step !== 'review' && <button type="button" className={BUTTON} onClick={skip}>Skip</button>}
          {step !== 'review' ? (
            <button type="button" className={BUTTON} onClick={() => go(1)}>Next</button>
          ) : (
            <button type="button" disabled={saving} onClick={() => void save()} className="px-6 py-2 rounded-xl bg-gradient-to-r from-gold to-gold-dark text-black font-bold uppercase text-xs tracking-wider disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none">
              {saving ? 'Saving' : 'Save answers'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
