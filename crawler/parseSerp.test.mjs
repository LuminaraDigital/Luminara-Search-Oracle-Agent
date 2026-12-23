import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGoogleSerpHtml as parse } from './parseSerp.mjs';

test('blocked responses and desktop and mobile layouts', () => {
  assert.equal(parse('<form id="captcha-form"></form>').blocked, true);
  const desktop = parse('<div class="g"><a href="https://example.org"><h3>Example</h3></a><div class="VwiC3b">News</div></div><div data-q="What is new?"></div>');
  assert.deepEqual(desktop.results, [{ rank: 1, url: 'https://example.org', title: 'Example', snippet: 'News' }]);
  assert.deepEqual(desktop.peopleAlsoAsk, ['What is new?']);
  const mobile = parse('<div class="kCrYT"><a href="/url?q=https%3A%2F%2Fexample.org">Example</a></div><div class="kCrYT"><div class="BNeawe s3v9rd">Story</div></div>');
  assert.equal(mobile.results[0].snippet, 'Story');
});
