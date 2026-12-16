/**
 * Brand kit: the rules a customer's marketing copy is checked against.
 * It extends Business DNA. `negativeConstraints` stays where it is and is read as banned claims.
 * Pure parsing and validation, shared by the Worker and the editor.
 */

export const BRAND_ARCHETYPES = [
  'innocent',
  'sage',
  'explorer',
  'outlaw',
  'magician',
  'hero',
  'lover',
  'jester',
  'everyman',
  'caregiver',
  'ruler',
  'creator',
] as const;

export type BrandArchetype = (typeof BRAND_ARCHETYPES)[number];

export const MAX_EMOTIONAL_HOOKS = 2;
export const MAX_ESSENCE_VALUES = 5;
export const TONE_MIN = 1;
export const TONE_MAX = 5;

/**
 * The owner's answers from the guided brand essence interview (MK-1b). Voice guidance only: nothing here
 * is an approved claim, and checkAsset never reads it, so it cannot back a fact.
 */
export interface BrandEssence {
  mission: string;
  vision: string;
  values: string[];
  purpose: string;
  /** 1 is formal, 5 is playful. Null until answered. */
  tone: number | null;
}

export const EMPTY_ESSENCE: BrandEssence = { mission: '', vision: '', values: [], purpose: '', tone: null };

const LIMITS = {
  voiceRules: 20,
  bannedWords: 100,
  approvedClaims: 50,
  regulatedTopics: 20,
  jurisdictions: 10,
  itemChars: 200,
  claimChars: 400,
  sourceChars: 300,
} as const;

/** A claim the owner stands behind. `source` is an https link or an evidence id. */
export interface ApprovedClaim {
  id: string;
  text: string;
  source: string;
  /** ISO date (YYYY-MM-DD). The claim stops counting after this day. */
  expiresAt?: string;
}

export interface BrandKit {
  voiceRules: string[];
  bannedWords: string[];
  approvedClaims: ApprovedClaim[];
  regulatedTopics: string[];
  jurisdictions: string[];
  archetype: BrandArchetype | null;
  emotionalHooks: string[];
  /** Set by the brand essence interview. Absent until the owner saves it. */
  essence?: BrandEssence;
}

export const EMPTY_BRAND_KIT: BrandKit = {
  voiceRules: [],
  bannedWords: [],
  approvedClaims: [],
  regulatedTopics: [],
  jurisdictions: [],
  archetype: null,
  emotionalHooks: [],
};

export function isBrandArchetype(value: unknown): value is BrandArchetype {
  return typeof value === 'string' && (BRAND_ARCHETYPES as readonly string[]).includes(value);
}

export function claimIsExpired(claim: Pick<ApprovedClaim, 'expiresAt'>, now: number): boolean {
  if (!claim.expiresAt) return false;
  const end = Date.parse(`${claim.expiresAt}T23:59:59.999Z`);
  return Number.isFinite(end) && end < now;
}

function stringList(
  value: unknown,
  max: number,
  field: string,
  maxChars: number = LIMITS.itemChars,
): { ok: true; items: string[] } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, items: [] };
  if (!Array.isArray(value)) return { ok: false, error: `${field} must be a list.` };
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') return { ok: false, error: `${field} must hold text only.` };
    const text = entry.trim();
    if (!text) continue;
    if (text.length > maxChars) return { ok: false, error: `Each item in ${field} must be ${maxChars} characters or fewer.` };
    if (!items.some((existing) => existing.toLowerCase() === text.toLowerCase())) items.push(text);
  }
  if (items.length > max) return { ok: false, error: `${field} can hold ${max} items at most.` };
  return { ok: true, items };
}

function validSource(source: string): boolean {
  if (/^https:\/\/\S+$/i.test(source)) return true;
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,120}$/.test(source);
}

const ESSENCE_TEXT_CHARS = 400;

/** One line of plain text: control characters dropped, any run of whitespace or line breaks made one space. */
export function singleLine(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Splits typed text into one entry per line, for lists the owner types in a textarea. */
export function splitLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

function cleanList(value: unknown): unknown {
  return Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? singleLine(v) : v)) : value;
}

/** Turns untrusted JSON into a BrandEssence, or says what is wrong in plain words. */
export function parseBrandEssence(input: unknown): { ok: true; essence: BrandEssence } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Send the answers as an object.' };
  const raw = input as Record<string, unknown>;
  const text = (value: unknown, label: string): { ok: true; text: string } | { ok: false; error: string } => {
    if (value === undefined || value === null) return { ok: true, text: '' };
    if (typeof value !== 'string') return { ok: false, error: `${label} must be text.` };
    const trimmed = singleLine(value);
    if (trimmed.length > ESSENCE_TEXT_CHARS) return { ok: false, error: `${label} must be ${ESSENCE_TEXT_CHARS} characters or fewer.` };
    return { ok: true, text: trimmed };
  };
  const mission = text(raw.mission, 'Mission');
  if (!mission.ok) return mission;
  const vision = text(raw.vision, 'Vision');
  if (!vision.ok) return vision;
  const purpose = text(raw.purpose, 'Purpose');
  if (!purpose.ok) return purpose;
  const values = stringList(cleanList(raw.values), MAX_ESSENCE_VALUES, 'Values', 80);
  if (!values.ok) return { ok: false, error: `Pick up to ${MAX_ESSENCE_VALUES} values, 80 characters each.` };
  let tone: number | null = null;
  if (raw.tone !== undefined && raw.tone !== null) {
    if (typeof raw.tone !== 'number' || !Number.isInteger(raw.tone) || raw.tone < TONE_MIN || raw.tone > TONE_MAX) {
      return { ok: false, error: `Tone is a whole number from ${TONE_MIN} (formal) to ${TONE_MAX} (playful).` };
    }
    tone = raw.tone;
  }
  return { ok: true, essence: { mission: mission.text, vision: vision.text, values: values.items, purpose: purpose.text, tone } };
}

/** Turns untrusted JSON into a BrandKit, or says what is wrong in plain words. */
export function parseBrandKit(input: unknown): { ok: true; kit: BrandKit } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'Send the brand kit as an object.' };
  const raw = input as Record<string, unknown>;

  const voice = stringList(raw.voiceRules, LIMITS.voiceRules, 'Voice rules');
  if (!voice.ok) return voice;
  const banned = stringList(raw.bannedWords, LIMITS.bannedWords, 'Banned words', 60);
  if (!banned.ok) return banned;
  const topics = stringList(raw.regulatedTopics, LIMITS.regulatedTopics, 'Regulated topics');
  if (!topics.ok) return topics;
  const jurisdictions = stringList(raw.jurisdictions, LIMITS.jurisdictions, 'Jurisdictions', 60);
  if (!jurisdictions.ok) return jurisdictions;
  const hooks = stringList(cleanList(raw.emotionalHooks), MAX_EMOTIONAL_HOOKS, 'Emotional hooks', 80);
  if (!hooks.ok) return { ok: false, error: `Pick up to ${MAX_EMOTIONAL_HOOKS} emotional hooks.` };

  let archetype: BrandArchetype | null = null;
  if (raw.archetype !== undefined && raw.archetype !== null && raw.archetype !== '') {
    if (!isBrandArchetype(raw.archetype)) return { ok: false, error: 'Archetype must be one of the 12 listed.' };
    archetype = raw.archetype;
  }

  const claimsRaw = raw.approvedClaims ?? [];
  if (!Array.isArray(claimsRaw)) return { ok: false, error: 'Approved claims must be a list.' };
  if (claimsRaw.length > LIMITS.approvedClaims)
    return { ok: false, error: `Approved claims can hold ${LIMITS.approvedClaims} items at most.` };
  const approvedClaims: ApprovedClaim[] = [];
  const seen = new Set<string>();
  for (const entry of claimsRaw) {
    if (!entry || typeof entry !== 'object') return { ok: false, error: 'Each approved claim needs text and a source.' };
    const row = entry as Record<string, unknown>;
    const text = typeof row.text === 'string' ? row.text.trim() : '';
    const source = typeof row.source === 'string' ? row.source.trim() : '';
    if (!text) continue;
    if (text.length > LIMITS.claimChars) return { ok: false, error: `Each claim must be ${LIMITS.claimChars} characters or fewer.` };
    if (!source || source.length > LIMITS.sourceChars || !validSource(source)) {
      return { ok: false, error: `The claim "${text.slice(0, 40)}" needs a source: an https link or an evidence id.` };
    }
    let expiresAt: string | undefined;
    if (row.expiresAt !== undefined && row.expiresAt !== null && row.expiresAt !== '') {
      if (typeof row.expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.expiresAt) || !Number.isFinite(Date.parse(row.expiresAt))) {
        return { ok: false, error: 'Claim expiry must be a date written YYYY-MM-DD.' };
      }
      expiresAt = row.expiresAt;
    }
    let id = typeof row.id === 'string' ? row.id.trim() : '';
    if (id && !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { ok: false, error: 'Claim ids use letters, numbers, - and _ only.' };
    if (!id) id = `claim_${approvedClaims.length + 1}`;
    if (seen.has(id)) return { ok: false, error: `Two claims share the id ${id}.` };
    seen.add(id);
    approvedClaims.push({ id, text, source, ...(expiresAt ? { expiresAt } : {}) });
  }

  let essence: BrandEssence | undefined;
  if (raw.essence !== undefined && raw.essence !== null) {
    const parsed = parseBrandEssence(raw.essence);
    if (!parsed.ok) return parsed;
    essence = parsed.essence;
  }

  return {
    ok: true,
    kit: {
      voiceRules: voice.items,
      bannedWords: banned.items,
      approvedClaims,
      regulatedTopics: topics.items,
      jurisdictions: jurisdictions.items,
      archetype,
      emotionalHooks: hooks.items,
      ...(essence ? { essence } : {}),
    },
  };
}
