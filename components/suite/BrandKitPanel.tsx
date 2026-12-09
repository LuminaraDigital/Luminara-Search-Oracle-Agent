import React, { useEffect, useState } from 'react';
import { BRAND_ARCHETYPES, MAX_EMOTIONAL_HOOKS, type ApprovedClaim, type BrandKit } from '../../services/marketing/brandKit';
import { BrandInterview } from './BrandInterview';
import { fetchBrandKit, saveBrandKit } from '../../services/marketing/brandKitClient';

const FIELD = 'w-full bg-black/60 border border-white/20 rounded-xl p-3 text-xs text-white';
const LABEL = 'block text-[10px] font-bold uppercase tracking-widest text-gold-light mb-1';

const lines = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean);

function ListField({ id, label, hint, value, onChange }: { id: string; label: string; hint: string; value: string[]; onChange: (next: string[]) => void }) {
  // Keep the raw text while typing so a trailing newline is not swallowed.
  const [text, setText] = useState(value.join('\n'));
  useEffect(() => setText(value.join('\n')), [value]);
  return (
    <div>
      <label className={LABEL} htmlFor={id}>{label}</label>
      <textarea id={id} rows={3} value={text} placeholder={hint} onChange={(e) => { setText(e.target.value); onChange(lines(e.target.value)); }} className={FIELD} />
    </div>
  );
}

/**
 * Brand kit editor inside Business DNA. It renders nothing until the Worker says the feature is on.
 * The never-say list in Business DNA stays where it is and is checked as banned claims.
 */
export const BrandKitPanel: React.FC<{ neverSay: string[] }> = ({ neverSay }) => {
  const [kit, setKit] = useState<BrandKit | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    void fetchBrandKit().then((loaded) => { if (live) setKit(loaded); });
    return () => { live = false; };
  }, []);

  if (!kit) return null;
  const update = (patch: Partial<BrandKit>) => { setKit({ ...kit, ...patch }); setStatus(null); };
  const setClaim = (index: number, patch: Partial<ApprovedClaim>) =>
    update({ approvedClaims: kit.approvedClaims.map((claim, i) => (i === index ? { ...claim, ...patch } : claim)) });

  const save = async () => {
    setSaving(true);
    setError(null);
    const result = await saveBrandKit(kit);
    setSaving(false);
    if (result.ok) { setKit(result.kit); setStatus('Brand kit saved.'); } else setError(result.error);
  };

  return (
    <section className="mt-6 glass-morphism rounded-2xl border border-gold/30 p-6 sm:p-8 space-y-4" aria-labelledby="brand-kit-heading">
      <div>
        <h3 id="brand-kit-heading" className="text-sm font-bold text-white">Brand kit</h3>
        <p className="text-[11px] text-gray-400">
          Rules your marketing copy is checked against. A fact only passes when it points at a claim you approved or at evidence you can show.
        </p>
      </div>

      <BrandInterview onSaved={setKit} />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className={LABEL} htmlFor="kit-archetype">Brand archetype</label>
          <select id="kit-archetype" value={kit.archetype ?? ''} onChange={(e) => update({ archetype: BRAND_ARCHETYPES.find((a) => a === e.target.value) ?? null })} className={FIELD}>
            <option value="">Not set</option>
            {BRAND_ARCHETYPES.map((a) => <option key={a} value={a}>{a.charAt(0).toUpperCase() + a.slice(1)}</option>)}
          </select>
        </div>
        <div>
          <span className={LABEL}>Emotional hooks (up to {MAX_EMOTIONAL_HOOKS})</span>
          <div className="flex gap-2">
            {Array.from({ length: MAX_EMOTIONAL_HOOKS }, (_, i) => (
              <input
                key={i}
                type="text"
                aria-label={`Emotional hook ${i + 1}`}
                value={kit.emotionalHooks[i] ?? ''}
                maxLength={80}
                placeholder={i === 0 ? 'belonging' : 'relief'}
                onChange={(e) => {
                  const next = Array.from({ length: MAX_EMOTIONAL_HOOKS }, (_, n) => kit.emotionalHooks[n] ?? '');
                  next[i] = e.target.value;
                  update({ emotionalHooks: next });
                }}
                className={FIELD}
              />
            ))}
          </div>
        </div>
        <ListField id="kit-voice" label="Voice rules (one per line)" hint="Write short sentences." value={kit.voiceRules} onChange={(voiceRules) => update({ voiceRules })} />
        <ListField id="kit-banned" label="Banned words (one per line)" hint="synergy" value={kit.bannedWords} onChange={(bannedWords) => update({ bannedWords })} />
        <ListField id="kit-regulated" label="Regulated topics (one per line)" hint="mortgage" value={kit.regulatedTopics} onChange={(regulatedTopics) => update({ regulatedTopics })} />
        <ListField id="kit-jurisdictions" label="Where you sell (one per line)" hint="AU" value={kit.jurisdictions} onChange={(jurisdictions) => update({ jurisdictions })} />
      </div>

      <div>
        <span className={LABEL}>Approved claims</span>
        <div className="space-y-2">
          {kit.approvedClaims.map((claim, index) => (
            <div key={claim.id} className="grid grid-cols-1 md:grid-cols-[2fr_2fr_1fr_auto] gap-2">
              <input type="text" aria-label="Claim" placeholder="Family owned for 18 years" value={claim.text} maxLength={400} onChange={(e) => setClaim(index, { text: e.target.value })} className={FIELD} />
              <input type="text" aria-label="Claim source" placeholder="https://example.com/about or an evidence id" value={claim.source} maxLength={300} onChange={(e) => setClaim(index, { source: e.target.value })} className={FIELD} />
              <input type="date" aria-label="Claim expiry" value={claim.expiresAt ?? ''} onChange={(e) => setClaim(index, { expiresAt: e.target.value || undefined })} className={FIELD} />
              <button type="button" onClick={() => update({ approvedClaims: kit.approvedClaims.filter((_, i) => i !== index) })} className="px-3 rounded-xl border border-white/15 text-xs text-gray-300 hover:text-white focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none">Remove</button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => update({ approvedClaims: [...kit.approvedClaims, { id: `claim_${Date.now().toString(36)}`, text: '', source: '' }] })}
          className="mt-2 text-xs font-bold text-gold-light hover:underline uppercase tracking-wider focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none"
        >
          Add a claim
        </button>
      </div>

      {neverSay.length > 0 && (
        <p className="text-[11px] text-gray-400">
          Your never-say list from Business DNA is checked as banned claims: {neverSay.join(', ')}.
        </p>
      )}
      {error && <p className="text-xs text-red-300" role="alert">{error}</p>}
      {status && <p className="text-xs text-gold-light" role="status">{status}</p>}
      <div className="flex justify-end">
        <button type="button" disabled={saving} onClick={() => void save()} className="px-6 py-2 rounded-xl bg-gradient-to-r from-gold to-gold-dark text-black font-bold uppercase text-xs tracking-wider disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-gold focus-visible:outline-none">
          {saving ? 'Saving' : 'Save brand kit'}
        </button>
      </div>
    </section>
  );
};
