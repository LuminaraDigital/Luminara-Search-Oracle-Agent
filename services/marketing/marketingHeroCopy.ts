import { LIVE_ANSWER_CHECKS } from './engineCoverage';
import { PLAN_ENTITLEMENTS } from '../plans/planEntitlements';

/** Audience line for home and pricing. It does not claim clients or offices. */
export const REAL_ESTATE_AUDIENCE =
  'For independent real estate agencies in Australia, Oceania and South-East Asia.';

/** Hero copy shared by the React pages and the worker's first paint. */
export interface MarketingHeroCopy {
  path: '/' | '/pricing' | '/methodology';
  layout: 'home' | 'pricing';
  eyebrow: string;
  titleLead: string;
  titleEm: string;
  lede: string;
}

export const HOME_HERO: MarketingHeroCopy = {
  path: '/',
  layout: 'home',
  eyebrow: 'AI visibility specialist',
  titleLead: 'An AI employee',
  titleEm: 'for your agency.',
  lede: `It checks whether AI answers name your agency, flags the page leaks that cost appraisal calls, and hands you the next fix. ${REAL_ESTATE_AUDIENCE}`,
};

/** Previous homepage headline. The lede stays the employee copy: the test is the headline. */
export const ANSWER_HERO: MarketingHeroCopy = {
  path: '/',
  layout: 'home',
  eyebrow: HOME_HERO.eyebrow,
  titleLead: 'Be the answer',
  titleEm: 'AI gives.',
  lede: HOME_HERO.lede,
};

export function homeHeroForVariant(variant: 'answer' | 'employee'): MarketingHeroCopy {
  return variant === 'answer' ? ANSWER_HERO : HOME_HERO;
}

export const PRICING_HERO: MarketingHeroCopy = {
  path: '/pricing',
  layout: 'pricing',
  eyebrow: 'Pricing',
  titleLead: 'Plans for audits, share links,',
  titleEm: 'and reminders.',
  lede: `${REAL_ESTATE_AUDIENCE} A free account includes 3 hosted Instant Audit checks a day, ${PLAN_ENTITLEMENTS.free.mcpDailyCallLimit} MCP calls a day, and ${PLAN_ENTITLEMENTS.free.shareDailyLimit} share links a day. Starter adds white-label PDFs, ${PLAN_ENTITLEMENTS.starter.shareDailyLimit} share links a day, and ${PLAN_ENTITLEMENTS.starter.mcpDailyCallLimit} MCP calls a day. Growth removes the daily cap on share links and MCP. Agency adds API access and client workspaces. ${LIVE_ANSWER_CHECKS}`,
};

export const METHODOLOGY_HERO: MarketingHeroCopy = {
  path: '/methodology',
  layout: 'pricing',
  eyebrow: 'Methodology',
  titleLead: 'Measured, estimated,',
  titleEm: 'or not measured.',
  lede: 'Live evidence is labeled Measured. A directional read is Estimated. Missing data stays Not measured, and it is never filled in.',
};

const HEROES = [HOME_HERO, PRICING_HERO, METHODOLOGY_HERO] as const;

export function marketingHeroForPath(path: string): MarketingHeroCopy | null {
  return HEROES.find((hero) => hero.path === path) ?? null;
}
