/**
 * The homepage read in the free check (G1c): what the page itself writes for search, and the
 * fix for each gap. Shared by the Worker probe and the landing result. No DOM.
 *
 * Honesty: these fields are read from the page, so they are Measured as page facts. They are not
 * what Google shows; Google can rewrite titles and snippets, and Google stays Not measured here.
 */
import { checkDescription, checkTitle } from '../freeTools/serpPreview';
import { safePublicHostname } from '../security/publicHostname';
import type { FreeTool } from './freeTools';
import type { SitePlatform } from '../audit/sitePlatform';

/** Parsed head fields only, each at most 300 characters. The page HTML is never returned or stored. */
export interface HomepageHead {
  /** Where the read ended after redirects. */
  finalUrl: string;
  title: string | null;
  description: string | null;
  jsonLdTypes: string[];
  /** A robots meta tag or X-Robots-Tag header asks search engines not to index the page. */
  noindex: boolean;
  /** Absent when the page was not fetched from the site itself. */
  platform?: SitePlatform;
}

/** Why the homepage could not be read. One coarse code per case, never a raw error. */
export type HomepageReadFailure = 'unreachable' | 'blocked' | 'http_error' | 'not_html';

export const HOMEPAGE_FAILURE_TEXT: Record<HomepageReadFailure, string> = {
  unreachable: 'We could not read this homepage. The site may be slow, down, or refusing automated checks. Try again in a minute.',
  blocked:
    "The site's security turned our check away, so the homepage was not read. This is common and does not tell us whether Google can read it.",
  http_error:
    'This homepage answered our check with an error. Some sites do this only for automated checks, so open it in a browser to be sure.',
  not_html: 'This homepage did not answer our check with a web page, so it was not read.',
};

export type SnippetCheckState = 'ok' | 'fix' | 'warn';

export interface SnippetCheck {
  id: 'title' | 'description' | 'noindex' | 'schema';
  label: string;
  state: SnippetCheckState;
  text: string;
  /** Free tool that writes the fix, when there is one. */
  fixPath?: FreeTool['path'];
}

const SERP_TOOL: FreeTool['path'] = '/free-tools/serp-preview';
const SCHEMA_TOOL: FreeTool['path'] = '/free-tools/schema-generator';
/**
 * LocalBusiness and its direct schema.org subtypes: what tells Google a business serves a place.
 * WebSite or Organization alone does not, so the check suggests the schema generator.
 */
const LOCAL_BUSINESS_TYPES = new Set([
  'LocalBusiness', 'RealEstateAgent', 'ProfessionalService', 'AnimalShelter', 'ArchiveOrganization',
  'AutomotiveBusiness', 'ChildCare', 'Dentist', 'DryCleaningOrLaundry', 'EmergencyService', 'EmploymentAgency',
  'EntertainmentBusiness', 'FinancialService', 'FoodEstablishment', 'GovernmentOffice', 'HealthAndBeautyBusiness',
  'HomeAndConstructionBusiness', 'InternetCafe', 'LegalService', 'Library', 'LodgingBusiness', 'MedicalBusiness',
  'RadioStation', 'RecyclingCenter', 'SelfStorage', 'ShoppingCenter', 'SportsActivityLocation', 'Store',
  'TelevisionStation', 'TouristInformationCenter', 'TravelAgency',
]);

/** The first few types (the page's own entities come first), then a count: helper types such as PostalAddress add noise. */
function typeSummary(types: string[]): string {
  const shown = types.slice(0, 3).join(', ');
  return types.length > 3 ? `${shown} and ${types.length - 3} more` : shown;
}

function lengthCheck(
  id: 'title' | 'description',
  label: string,
  verdict: ReturnType<typeof checkTitle>['verdict'],
  chars: number,
  missing: string,
): SnippetCheck {
  if (verdict === 'empty') return { id, label, state: 'fix', text: missing, fixPath: SERP_TOOL };
  if (verdict === 'truncated') return { id, label, state: 'fix', text: 'Too long. Google will likely cut it.', fixPath: SERP_TOOL };
  if (verdict === 'short') return { id, label, state: 'warn', text: 'Short. Say what you do and where.', fixPath: SERP_TOOL };
  return { id, label, state: 'ok', text: `${chars} characters. Should fit.` };
}

/**
 * One line per field, in the order an owner should fix them. Lengths are estimates of Google's
 * desktop cut. Phones show less, but a description that fits on desktop is not a fault, so the
 * verdict never changes with the visitor's screen (the preview card follows the same rule).
 */
export function snippetChecks(head: HomepageHead): SnippetCheck[] {
  const checks: SnippetCheck[] = [];
  if (head.noindex) {
    checks.push({
      id: 'noindex',
      label: 'Indexing',
      state: 'warn',
      text: 'This homepage asks search engines not to index it. Remove the noindex rule if you want it found.',
    });
  }

  const title = checkTitle(head.title ?? '');
  checks.push(lengthCheck('title', 'Title', title.verdict, title.chars, 'No title tag in the homepage HTML. Google will write its own.'));
  const description = checkDescription(head.description ?? '', 'desktop');
  checks.push(
    lengthCheck(
      'description',
      'Description',
      description.verdict,
      description.chars,
      'No meta description in the homepage HTML. Google picks text from the page instead.',
    ),
  );

  const types = head.jsonLdTypes;
  if (!types.length) {
    checks.push({ id: 'schema', label: 'Structured data', state: 'fix', text: 'No JSON-LD found in the homepage HTML.', fixPath: SCHEMA_TOOL });
  } else if (!types.some((type) => LOCAL_BUSINESS_TYPES.has(type))) {
    checks.push({
      id: 'schema',
      label: 'Structured data',
      state: 'warn',
      text: `Found: ${typeSummary(types)}. No LocalBusiness-type schema found, such as RealEstateAgent.`,
      fixPath: SCHEMA_TOOL,
    });
  } else {
    checks.push({ id: 'schema', label: 'Structured data', state: 'ok', text: `Found: ${typeSummary(types)}.` });
  }

  return checks;
}

export interface FirstFix {
  title: string;
  action: string;
  /** Free tool that writes the fix, when there is one. */
  fixPath?: FreeTool['path'];
}

/**
 * The one change to make first, from what the free check read and nothing else. Order: a page
 * that asks not to be indexed, a missing or cut tag, a missing robots.txt, a weak tag, then a
 * missing llms.txt. Null when the check found nothing to fix, so no fix is invented.
 */
export function firstFix(
  page: HomepageHead | null | undefined,
  files?: { robotsPresent: boolean; llmsPresent: boolean },
): FirstFix | null {
  const checks = page ? snippetChecks(page) : [];
  const fromCheck = (check: SnippetCheck | undefined): FirstFix | null => (
    check
      ? { title: `Fix your homepage ${check.label.toLowerCase()}`, action: check.text, fixPath: check.fixPath }
      : null
  );
  const noindex = checks.find((check) => check.id === 'noindex');
  if (noindex) return { title: 'Let search engines index your homepage', action: noindex.text };
  const broken = fromCheck(checks.find((check) => check.state === 'fix'));
  if (broken) return broken;
  if (files && !files.robotsPresent) {
    return {
      title: 'Add a robots.txt file',
      action: 'No robots.txt was found, so search and AI crawlers get no instructions from you.',
      fixPath: '/free-tools/robots-txt-generator',
    };
  }
  const weak = fromCheck(checks.find((check) => check.state === 'warn'));
  if (weak) return weak;
  if (files && !files.llmsPresent) {
    return {
      title: 'Add an llms.txt file',
      action: 'No llms.txt was found. It is a short plain-text map of your site for AI tools.',
      fixPath: '/free-tools/llms-txt-generator',
    };
  }
  return null;
}

/** Path of the shareable free check for a host. Opening it runs the check again. */
export function checkPathForHost(host: string): string {
  return `/check/${encodeURIComponent(host)}`;
}

/** The public host in a /check/<host> path, or null. Same hostname rules as the Worker fetch guard. */
export function checkHostFromPath(pathname: string): string | null {
  const match = /^\/check\/([^/]+)\/?$/i.exec(pathname);
  if (!match) return null;
  let raw: string;
  try {
    raw = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return safePublicHostname(raw);
}
