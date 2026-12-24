/**
 * Ask answers about a site. When none is known, the model's first reply is "which site?", and
 * that reply spends one of the day's Ask questions. This asks first, in the app, with no model
 * call and nothing metered. It asks once per chat: sending again goes to the model as written.
 */

export const ASK_SITE_REPLY =
  'Which website is this about? Reply with its address, for example yoursite.com.au, and I will answer for that site. ' +
  'This reply did not use one of your Ask questions. To ask without a site, send your question again.';

const DOMAIN = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i;

export function mentionsSite(text: string): boolean {
  return DOMAIN.test(text);
}

/**
 * True only for the first message of a chat with no site in it. The caller then checks whether
 * the app already knows a site, which can need a network read, so that read runs only here.
 */
export function shouldAskForSite(input: { content: string; priorMessages: number; alreadyAsked: boolean }): boolean {
  if (input.alreadyAsked || input.priorMessages > 0) return false;
  return !mentionsSite(input.content);
}
