/**
 * Example rows for the Weekly Decision Card Why panel.
 * Not a measurement of the site. Never invent cite KPIs.
 */
export type SampleAiSaidRow = {
  id: string;
  label: 'Example';
  engine: 'ChatGPT' | 'Perplexity' | 'Google AI Overviews';
  prompt: string;
  excerpt: string;
  /** Example rows have no measured presence. The field stays so stored rows stay one shape. */
  presence: 'example';
  measurementStatus: 'not_measured';
  note: string;
};

/**
 * Example rows for the Why panel. They do not name the site or the brand,
 * and they do not claim absent, mentioned, or recommended.
 */
export function sampleAiSaidFixtures(domain?: string | null, brandName?: string | null): SampleAiSaidRow[] {
  void domain;
  void brandName;
  return [
    {
      id: 'sample-chatgpt-local',
      label: 'Example',
      engine: 'ChatGPT',
      prompt: 'Example prompt: who do people ask about for this kind of work?',
      excerpt: 'Example only. This row is not an answer about the site you typed.',
      presence: 'example',
      measurementStatus: 'not_measured',
      note: 'Example. It does not say whether this site was named.',
    },
    {
      id: 'sample-perplexity-compare',
      label: 'Example',
      engine: 'Perplexity',
      prompt: 'Example prompt: which pages get quoted for this question?',
      excerpt: 'Example only. This row is not a citation of the site you typed.',
      presence: 'example',
      measurementStatus: 'not_measured',
      note: 'Example. It is not a measured mention.',
    },
    {
      id: 'sample-aio-trust',
      label: 'Example',
      engine: 'Google AI Overviews',
      prompt: 'Example prompt: what would an overview need from a page?',
      excerpt: 'Example only. This row is not an overview of the site you typed.',
      presence: 'example',
      measurementStatus: 'not_measured',
      note: 'Example. Do not report it as a citation rate.',
    },
  ];
}
