const GENERIC_PREFIX = /^(www|home|welcome|index|untitled|official site|official website)$/i;

let rememberedHost = '';
let rememberedName = '';

function hostOnly(input: string): string {
  let host = input.trim().toLowerCase().replace(/^https?:\/\//, '');
  host = host.split('/')[0]?.split('?')[0]?.split('#')[0] || '';
  const colon = host.indexOf(':');
  if (colon > 0) host = host.slice(0, colon);
  if (host.startsWith('www.')) host = host.slice(4);
  return host;
}

/** A name copied from the page. A host, a URL, or a generic word is not a name. Casing stays as scraped. */
export function cleanScrapedName(value: string | null | undefined): string {
  const raw = (value || '').replace(/\s+/g, ' ').trim();
  if (!raw || raw.length > 80) return '';
  if (GENERIC_PREFIX.test(raw)) return '';
  if (/^https?:/i.test(raw)) return '';
  if (raw.includes('.') && !raw.includes(' ')) return '';
  return raw;
}

/** Title or site-name prefix. A generic prefix such as Home is not a brand, and the tail is not used. */
function named(value: string | null | undefined): string | null {
  const raw = (value || '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  const head = raw.split(/\s+[|:]\s+|\s+-\s+|\s+\u2013\s+|\s+\u2014\s+/)[0]?.trim() || '';
  if (head !== raw && !cleanScrapedName(head)) return null;
  return cleanScrapedName(head) || null;
}

export type BrandSources = {
  siteName?: string | null;
  organizationName?: string | null;
  title?: string | null;
};

/** og:site_name, then the Organization name, then the title prefix. Never a title-cased domain. */
export function brandFromEvidence(sources: BrandSources): string | null {
  return named(sources.siteName) || named(sources.organizationName) || named(sources.title);
}

/** Title-cased domain stem. raywhite.com.au becomes Raywhite. ray-white.com becomes Ray White. */
export function readableStem(host: string): string {
  const stem = hostOnly(host).split('.')[0] || 'site';
  const words = stem.split(/[-_]+/).filter(Boolean);
  if (words.length === 0) return 'Site';
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(' ');
}

function nameParts(value: string | null | undefined): string[] {
  const raw = (value || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  return raw
    .split(/\s+[|:]\s+|\s+-\s+|\s+\u2013\s+|\s+\u2014\s+/)
    .map((part) => cleanScrapedName(part))
    .filter((part) => part.length > 0);
}

/** Names already on the page or in search titles. A host is not a name. At most six. */
export function brandCandidates(sources: BrandSources & { searchTitles?: readonly string[] | null }): string[] {
  const values = [sources.siteName, sources.organizationName, sources.title, ...(sources.searchTitles || [])];
  const found: string[] = [];
  for (const value of values) {
    for (const part of nameParts(value)) {
      if (found.some((item) => item.toLowerCase() === part.toLowerCase())) continue;
      found.push(part);
      if (found.length >= 6) return found;
    }
  }
  return found;
}

function schemaLeaf(type: string): string {
  const trimmed = type.trim().toLowerCase();
  const slash = trimmed.lastIndexOf('/');
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  const colon = base.lastIndexOf(':');
  const leaf = colon >= 0 ? base.slice(colon + 1) : base;
  const hash = leaf.indexOf('#');
  return (hash >= 0 ? leaf.slice(0, hash) : leaf).trim();
}

/**
 * schema.org Organization subtypes whose names do not already end in Organization.
 * LocalBusiness and its subtypes are in this tree. Organization itself matches the suffix.
 * shortcut: schema.org release 29.4. Add a leaf when a later release adds an Organization subtype whose name does not end in Organization.
 */
const ORGANIZATION_SUBTYPES = new Set([
  'accountingservice',
  'adultentertainment',
  'airline',
  'amusementpark',
  'animalshelter',
  'artgallery',
  'attorney',
  'autobodyshop',
  'autodealer',
  'automatedteller',
  'automotivebusiness',
  'autopartsstore',
  'autorental',
  'autorepair',
  'autowash',
  'bakery',
  'bankorcreditunion',
  'barorpub',
  'beautysalon',
  'bedandbreakfast',
  'bikestore',
  'bookstore',
  'bowlingalley',
  'brewery',
  'cafeorcoffeeshop',
  'campground',
  'casino',
  'childcare',
  'clothingstore',
  'collegeoruniversity',
  'comedyclub',
  'communityhealth',
  'computerstore',
  'consortium',
  'conveniencestore',
  'cooperative',
  'corporation',
  'covidtestingfacility',
  'dancegroup',
  'dayspa',
  'dentist',
  'departmentstore',
  'dermatology',
  'diagnosticlab',
  'dietnutrition',
  'distillery',
  'drycleaningorlaundry',
  'electrician',
  'electronicsstore',
  'elementaryschool',
  'emergency',
  'emergencyservice',
  'employmentagency',
  'entertainmentbusiness',
  'exercisegym',
  'fastfoodrestaurant',
  'financialservice',
  'firestation',
  'florist',
  'foodestablishment',
  'fundingagency',
  'fundingscheme',
  'furniturestore',
  'gardenstore',
  'gasstation',
  'generalcontractor',
  'geriatric',
  'golfcourse',
  'governmentoffice',
  'grocerystore',
  'gynecologic',
  'hairsalon',
  'hardwarestore',
  'healthandbeautybusiness',
  'healthclub',
  'highschool',
  'hobbyshop',
  'homeandconstructionbusiness',
  'homegoodsstore',
  'hospital',
  'hostel',
  'hotel',
  'housepainter',
  'hvacbusiness',
  'icecreamshop',
  'individualphysician',
  'insuranceagency',
  'internetcafe',
  'jewelrystore',
  'legalservice',
  'library',
  'librarysystem',
  'liquorstore',
  'localbusiness',
  'locksmith',
  'lodgingbusiness',
  'medicalbusiness',
  'medicalclinic',
  'mensclothingstore',
  'middleschool',
  'midwifery',
  'mobilephonestore',
  'motel',
  'motorcycledealer',
  'motorcyclerepair',
  'movierentalstore',
  'movietheater',
  'movingcompany',
  'musicgroup',
  'musicstore',
  'nailsalon',
  'ngo',
  'nightclub',
  'notary',
  'nursing',
  'obstetric',
  'officeequipmentstore',
  'oncologic',
  'onlinebusiness',
  'onlinemarketplace',
  'onlinestore',
  'optician',
  'optometric',
  'otolaryngologic',
  'outletstore',
  'pawnshop',
  'pediatric',
  'performinggroup',
  'petstore',
  'pharmacy',
  'physician',
  'physiciansoffice',
  'physiotherapy',
  'plasticsurgery',
  'plumber',
  'podiatric',
  'policestation',
  'politicalparty',
  'postoffice',
  'preschool',
  'primarycare',
  'professionalservice',
  'project',
  'psychiatric',
  'publichealth',
  'publicswimmingpool',
  'radiostation',
  'realestateagent',
  'recyclingcenter',
  'researchproject',
  'resort',
  'restaurant',
  'roofingcontractor',
  'school',
  'selfstorage',
  'shoestore',
  'shoppingcenter',
  'skiresort',
  'sportinggoodsstore',
  'sportsactivitylocation',
  'sportsclub',
  'sportsteam',
  'stadiumorarena',
  'store',
  'tattooparlor',
  'televisionstation',
  'tenniscomplex',
  'theatergroup',
  'tireshop',
  'touristinformationcenter',
  'toystore',
  'travelagency',
  'vacationrental',
  'veterinarycare',
  'wholesalestore',
  'winery',
  'workersunion',
]);

export function isOrganizationEntityType(type: string): boolean {
  const leaf = schemaLeaf(type);
  if (!leaf) return false;
  if (leaf.endsWith('organization')) return true;
  return ORGANIZATION_SUBTYPES.has(leaf);
}

const JSON_LD_NODE_CAP = 200;

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function typeTokens(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) out.push(item);
  }
  return out;
}

function walkJsonLd(
  node: unknown,
  budget: { n: number },
  visit: (record: Record<string, unknown>) => string | undefined,
): string | null {
  if (budget.n >= JSON_LD_NODE_CAP) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = walkJsonLd(item, budget, visit);
      if (found) return found;
    }
    return null;
  }
  if (!isJsonRecord(node)) return null;
  budget.n += 1;
  const hit = visit(node);
  if (hit) return hit;
  for (const [key, value] of Object.entries(node)) {
    if (key === '@type' || key === '@context') continue;
    if (value && typeof value === 'object') {
      const found = walkJsonLd(value, budget, visit);
      if (found) return found;
    }
  }
  return null;
}

function recordName(record: Record<string, unknown>): string {
  return cleanScrapedName(typeof record.name === 'string' ? record.name : '');
}

/** True when the type field or the JSON-LD body (@graph, @type array, or a nested entity) is an organization type. */
export function schemaDeclaresOrganization(schema: { type?: string | null; rawJson?: string | null }): boolean {
  if (schema.type && isOrganizationEntityType(schema.type)) return true;
  if (!schema.rawJson) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(schema.rawJson);
  } catch {
    return false;
  }
  return walkJsonLd(parsed, { n: 0 }, (record) => (
    typeTokens(record['@type']).some((type) => isOrganizationEntityType(type)) ? 'yes' : undefined
  )) === 'yes';
}

/** Name on an organization block, including one nested in @graph or under another type. */
export function organizationNameFromJson(schemas: Array<{ type: string; rawJson: string }>): string | null {
  for (const schema of schemas) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(schema.rawJson);
    } catch {
      continue;
    }
    if (isOrganizationEntityType(schema.type) && isJsonRecord(parsed)) {
      const name = recordName(parsed);
      if (name) return name;
    }
    const nested = walkJsonLd(parsed, { n: 0 }, (record) => {
      if (!typeTokens(record['@type']).some((type) => isOrganizationEntityType(type))) return undefined;
      return recordName(record) || undefined;
    });
    if (nested) return nested;
  }
  return null;
}

export function rememberScrapedBrand(host: string, value: string | null | undefined): void {
  rememberedHost = hostOnly(host);
  rememberedName = cleanScrapedName(value);
}

export function clearRememberedBrand(): void {
  rememberedHost = '';
  rememberedName = '';
}

/** Scraped name for this host. Null when the page did not give one. */
export function brandNameFor(host: string, explicit?: string | null): string | null {
  const given = named(explicit);
  if (given) return given;
  if (rememberedName && hostOnly(host) === rememberedHost) return rememberedName;
  return null;
}
