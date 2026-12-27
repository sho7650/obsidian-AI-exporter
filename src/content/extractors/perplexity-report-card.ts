/**
 * Finds the Deep Research report cards in a Perplexity conversation (#463).
 *
 * Shared by the extractor, which warns about a collapsed report, and by the
 * live E2E test, which opens one, so both recognize a card the same way.
 */

import { SELECTORS } from './selectors/perplexity';

/** What {@link findReportCardButtons} needs to recognize a card. */
export interface ReportCardQuery {
  /** Exact text of the card's type line. English UI only. */
  label: string;
  /** The scroller of the conversation; keeps sidebar titles out. */
  scroller: string;
  /** Written content, where the same words are not a card. */
  excluded: string;
}

export const REPORT_CARD_QUERY: ReportCardQuery = {
  label: 'Deep research report',
  scroller: [...SELECTORS.userQuery, ...SELECTORS.answerProse]
    .map(turn => `div.scrollable-container:has(${turn})`)
    .join(', '),
  excluded: [
    ...SELECTORS.proseContent,
    '[class*="group/user-bubble"]',
    'div.bg-subtle.rounded-2xl',
  ].join(', '),
};

/**
 * The button of every report card, in document order. A card stays after its
 * report is opened, so a match does not say that the report is collapsed.
 *
 * Playwright runs this function inside the page by its source text, so it must
 * not refer to anything outside its own body: no imports, no module constants.
 */
export function findReportCardButtons(query: ReportCardQuery): HTMLButtonElement[] {
  const buttons = new Set<HTMLButtonElement>();
  for (const scroller of document.querySelectorAll(query.scroller)) {
    for (const el of scroller.querySelectorAll('*')) {
      if (el.childElementCount > 0 || el.textContent?.trim() !== query.label) continue;
      if (el.closest(query.excluded)) continue;

      for (let box = el.parentElement; box && box !== scroller; box = box.parentElement) {
        const button = box.querySelector<HTMLButtonElement>(':scope > button[aria-label]');
        if (!button) continue;
        buttons.add(button);
        break;
      }
    }
  }
  return [...buttons];
}
