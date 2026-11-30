/**
 * The downloadable white paper: a 16:9 presentation deck plus a reading edition, built from the
 * same sections as the page. Workers cannot run the renderer per request, so the file is
 * written at build time (scripts/write-white-paper-pdf.ts) and served from public/.
 */
import { renderDocument } from '@formepdf/core';
import { whitePaperDeck, type DeckSlideRecord } from './whitePaperDeck';

/** Real text PDF: selectable sentences, vector charts, bookmarks and tags, not pictures of slides. */
export async function whitePaperPdfBytes(): Promise<Uint8Array> {
  const { element } = whitePaperDeck();
  return renderDocument(element);
}

/** The text each slide sets, for checks that should not decode the PDF. */
export function whitePaperDeckSlides(): DeckSlideRecord[] {
  return whitePaperDeck().slides;
}
