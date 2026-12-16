/** Listing page draft from an inbound LSI event. Price and room counts stay unstated. */

export type ListingDraft = {
  schemaJsonLd: string;
  content: string;
};

export function buildListingDraft(event: { address: string; listingId: string }): ListingDraft {
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'RealEstateListing',
    name: event.address,
    identifier: event.listingId,
    description: `Listing at ${event.address}. Price, beds and days on market are not measured.`,
  };
  return {
    schemaJsonLd: JSON.stringify(schema),
    content: [
      `Listing page draft for ${event.address}.`,
      'Use the business name and the suburb only when they were measured on the site.',
      'Price, beds and days on market are not measured.',
      'Nothing is published until this draft is approved.',
    ].join('\n'),
  };
}
