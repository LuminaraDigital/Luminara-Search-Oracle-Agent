import { describe, expect, it } from 'vitest';
import { ASK_SITE_REPLY, mentionsSite, shouldAskForSite } from '../services/chat/askSiteCheck';

describe('Ask asks which site before a metered call', () => {
  const first = { priorMessages: 0, siteKnown: false, alreadyAsked: false };

  it('asks when the first question names no site and none is known', () => {
    expect(shouldAskForSite({ ...first, content: 'best real estate agent in Richmond' })).toBe(true);
  });

  it('lets the question through when a site is in it or already known', () => {
    expect(shouldAskForSite({ ...first, content: 'is agency.com.au named for Richmond?' })).toBe(false);
    expect(shouldAskForSite({ ...first, siteKnown: true, content: 'best agent in Richmond' })).toBe(false);
    expect(mentionsSite('see https://www.example.com/page')).toBe(true);
    expect(mentionsSite('what is llms.txt? e.g. this')).toBe(true);
  });

  it('asks once per chat, so a resend reaches the model', () => {
    expect(shouldAskForSite({ ...first, alreadyAsked: true, content: 'best agent in Richmond' })).toBe(false);
    expect(shouldAskForSite({ ...first, priorMessages: 2, content: 'best agent in Richmond' })).toBe(false);
  });

  it('tells the user the reply was free and has no em dash', () => {
    expect(ASK_SITE_REPLY).toMatch(/did not use one of your Ask questions/);
    expect(ASK_SITE_REPLY).not.toMatch(/[\u2013\u2014]/);
  });
});
