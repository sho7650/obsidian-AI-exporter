/**
 * Perplexity Extractor
 *
 * Extracts conversations from Perplexity AI (www.perplexity.ai)
 * Supports normal chat mode and Deep Research reports
 *
 * @see docs/design/DES-004-perplexity-extractor.md
 */

import { BaseExtractor, type ScrollConfig } from './base';
import { sanitizeHtml } from '../../lib/sanitize';
import { isHttpUrl } from '../../lib/validation';
import type { HarvestEntry } from '../../lib/scroll-accumulate';
import type { AIPlatform, ConversationMessage, ExtractionResult } from '../../lib/types';
import { createFootnoteRef, footnoteDefsToHtml, transformCitations } from './footnotes';
import type { CitationTransformResult } from './footnotes';

import { findReportCardButtons, REPORT_CARD_QUERY } from './perplexity-report-card';
import { DEEP_RESEARCH_SELECTORS, SELECTORS } from './selectors/perplexity';

/**
 * Conversation URL path; the last segment is the conversation id.
 *
 * Since 2026-11 Perplexity serves conversations at `/session/{uuid}` and
 * redirects the old `/search/{slug}` to it (measured live, see
 * docs/requirements/REQ-perplexity-session-url.md). The `/search/` form stays
 * accepted because it is still in old links and is on screen until the
 * redirect lands.
 */
const CONVERSATION_PATH = /^\/(?:search|session)\/([^/]+)\/?$/;

// ========== Layout selectors kept out of the live contract ==========
//
// Both groups below are DETECTION-ONLY: neither can be guaranteed to match on
// a freshly loaded conversation, so neither may live in SELECTORS — the live
// baseline refuses to record a zero-match selector, and a name that cannot be
// recorded blocks the whole platform (ADR-016, issues #402/#444).

/**
 * The pre-2026-08 answer placeholder.
 *
 * Perplexity removed `#markdown-content-N` id and all; the answer now renders
 * as a bare `.prose.inline`. Users who have not received the rollout still see
 * the placeholder, so it stays as a collection anchor and as the guard that
 * keeps an answer inside it from being counted twice — but it is invisible to
 * the live contract and belongs here rather than in SELECTORS.
 */
const LEGACY_MARKDOWN_CONTENT: readonly string[] = ['div[id^="markdown-content-"]'];

/**
 * The pre-2026-09 user query.
 *
 * Perplexity replaced the `select-text` span with a markdown-rendered
 * `data-renderer="lm"` node inside the bubble (measured live 2026-09-25,
 * docs/investigation/perplexity-user-bubble-2026-09.md). Users who have not
 * received the rollout still get the span, so it stays as a collection
 * anchor and as the title fallback — outside the live contract, where a
 * selector that cannot match a live page would block every baseline update.
 */
const LEGACY_USER_QUERY: readonly string[] = ['span.select-text'];

/** Every user-query form, contract first, for the title fallback. */
const USER_QUERY_ANY_LAYOUT: readonly string[] = [...SELECTORS.userQuery, ...LEGACY_USER_QUERY];

/**
 * The scroller that holds the conversation (issue #532).
 *
 * The class alone could match another scroller on the page, and scrolling the
 * wrong one exports a partial conversation (#499), so it must hold a turn.
 */
const SCROLL_CONTAINER: readonly string[] = [
  ...USER_QUERY_ANY_LAYOUT,
  ...SELECTORS.answerProse,
  ...LEGACY_MARKDOWN_CONTENT,
].map(turn => `div.scrollable-container:has(${turn})`);

// ========== Turn slots (issue #532, ADR-053) ==========
//
// Every question and every answer has its own slot in one flat list:
//
//   <div>                                             ← the list
//     <div class="w-full" style="min-height: 72px">   ← slot of an unmounted turn
//       <div class="w-full flex flex-col"></div>
//     </div>
//     <div class="w-full"><div …>…</div></div>        ← slot of a mounted turn
//   </div>
//
// Perplexity empties the slots far from the viewport but keeps the slots, so
// a slot's position in the list is a stable identity and the order.

/** Footnote numbers for the n-th block of a slot start at n times this. */
const SLOT_BLOCK_STRIDE = 10_000;

/** Footnote numbers for turns outside the slots start here. */
const UNSLOTTED_BASE = 1_000_000_000;

function isSlotList(el: Element): boolean {
  const children = [...el.children];
  return (
    children.length > 1 &&
    children.every(child => child.classList.contains('w-full') && child.childElementCount <= 1)
  );
}

/** The slot list that holds `el`, or null when the page has no such structure. */
function findSlotList(el: Element): Element | null {
  let candidate = el.parentElement;
  while (candidate && !isSlotList(candidate)) candidate = candidate.parentElement;
  return candidate;
}

/** Position in `list` of the slot that holds `el`, or -1. */
function slotIndexOf(list: Element, el: Element): number {
  return [...list.children].findIndex(slot => slot.contains(el));
}

function countEmptySlots(list: Element): number {
  return [...list.children].filter(slot => !slot.firstElementChild?.childElementCount).length;
}

/** Where a turn belongs across scroll windows. */
interface TurnPlace {
  key: string;
  /** Number that keeps this turn's footnote labels apart from the others'. */
  footnoteIndex: number;
  order?: number;
}

// ========== Citation transformation (issue #291) ==========
//
// Perplexity renders inline source citations as "pill" spans:
//
//   <span class="citation inline" data-pplx-citation=""
//         data-pplx-citation-url="https://example.com/...">
//     <span class="group/trigger ...">          ← hover-trigger variant (no <a>)
//       ... <span>example.co</span><span>+1</span> ...
//   OR
//     <span class="inline-flex" aria-label="Source Title">  ← anchor variant
//       <a href="https://example.com/...">... <span>example.co</span> ...</a>
//
// Without transformation, DOMPurify strips the wrappers but keeps the pill
// text nodes, gluing "example.co+1" to the prose (the bug reported in #291).
// Every citation carries its source URL in data-pplx-citation-url, so each
// pill is rewritten into a footnote-ref placeholder span, with per-message
// footnote definitions linking title and URL (same pipeline as NotebookLM).

/** Attribute carrying the source URL on modern citation spans. */
const CITATION_URL_ATTR = 'data-pplx-citation-url';

/** A source collected from one message's citations. */
interface CitationSource {
  number: number;
  title: string;
  /** True when the title came from aria-label (richer than pill text). */
  hasRichTitle: boolean;
}

/**
 * Resolve a human-readable title for a citation.
 *
 * Priority: aria-label (anchor variant carries the source title) →
 * pill text with the trailing "+N" counter stripped → URL hostname.
 */
function parseCitationTitle(citation: Element, url: string): { title: string; rich: boolean } {
  const ariaLabel = citation.querySelector('[aria-label]')?.getAttribute('aria-label')?.trim();
  if (ariaLabel) return { title: ariaLabel, rich: true };

  const pillText = (citation.textContent ?? '').replace(/\+\d+\s*$/, '').trim();
  if (pillText) return { title: pillText, rich: false };

  return { title: new URL(url).hostname, rich: false };
}

/**
 * Rewrite modern citation pills into footnote-ref placeholder spans,
 * deduping by URL. The same source cited twice reuses one footnote label;
 * labels are `m{messageIndex}-{n}` so they stay unique across messages.
 * When a later duplicate carries a richer aria-label title, it upgrades
 * the stored title.
 */
function collectCitationSources(doc: Document, messageIndex: number): Map<string, CitationSource> {
  const sources = new Map<string, CitationSource>();

  for (const citation of doc.querySelectorAll(SELECTORS.citation.join(', '))) {
    // Guard against nested matches detached by an earlier replacement
    if (!citation.isConnected) continue;

    const url = citation.getAttribute(CITATION_URL_ATTR) ?? '';
    if (!isHttpUrl(url)) {
      // No usable URL. Keep the pill only if it embeds a working anchor
      // (Turndown converts it to a markdown link); otherwise remove it so
      // its text is not glued to the prose.
      if (!citation.querySelector('a[href]')) {
        citation.remove();
      }
      continue;
    }

    const parsed = parseCitationTitle(citation, url);
    const existing = sources.get(url);
    if (!existing) {
      sources.set(url, {
        number: sources.size + 1,
        title: parsed.title,
        hasRichTitle: parsed.rich,
      });
    } else if (parsed.rich && !existing.hasRichTitle) {
      sources.set(url, { ...existing, title: parsed.title, hasRichTitle: true });
    }

    const number = sources.get(url)!.number;
    citation.replaceWith(createFootnoteRef(doc, `m${messageIndex}-${number}`));
  }

  return sources;
}

/**
 * Remove citation artifacts that cannot be converted to footnotes:
 *
 * - Legacy pills (observed before 2026-07): rendered WITHOUT a
 *   data-pplx-citation-url ancestor — the source URL genuinely does not
 *   exist in the static DOM. Modern pills were already replaced, so any
 *   remaining `.citation` element is legacy. Pills embedding a working
 *   <a href> are kept (Turndown converts them to markdown links).
 * - Empty `citation-nbsp` spacer spans (contribute no whitespace).
 */
function removeCitationResidue(doc: Document): void {
  for (const residue of doc.querySelectorAll(SELECTORS.legacyCitationPill.join(', '))) {
    if (!residue.isConnected) continue;
    if (residue.querySelector('a[href]') || residue.closest('a[href]')) continue;
    residue.remove();
  }

  for (const spacer of doc.querySelectorAll(SELECTORS.citationSpacer.join(', '))) {
    spacer.remove();
  }
}

function transformCitationsToFootnotes(
  html: string,
  messageIndex: number
): CitationTransformResult {
  const citationGroups = [
    SELECTORS.citation,
    SELECTORS.legacyCitationPill,
    SELECTORS.citationSpacer,
  ];

  return transformCitations(html, {
    hasCitations: doc => citationGroups.some(group => doc.querySelector(group.join(', '))),
    collectFootnotes: doc => {
      const sources = collectCitationSources(doc, messageIndex);
      removeCitationResidue(doc);

      return [...sources.entries()].map(([url, source]) => ({
        label: `m${messageIndex}-${source.number}`,
        title: source.title,
        url,
      }));
    },
  });
}

/** Tagged element for DOM-order sorting */
type TaggedElement =
  | { type: 'user'; element: HTMLElement }
  | { type: 'response'; element: HTMLElement }
  | { type: 'report'; element: HTMLElement };

/**
 * Perplexity conversation extractor
 *
 * Implements IConversationExtractor interface
 * @see src/lib/types.ts
 */
export class PerplexityExtractor extends BaseExtractor {
  readonly platform = 'perplexity';

  /**
   * Report cards seen in each slot. A card leaves the DOM with its turn while
   * scrolling, so counting only at the end would miss it (#463).
   */
  private reportCardsBySlot = new Map<number, number>();

  protected onExtractStart(): void {
    this.reportCardsBySlot = new Map();
  }

  // ========== ID & Title Extraction ==========

  /**
   * Extract conversation ID from URL
   *
   * URL formats:
   * - https://www.perplexity.ai/session/{uuid} (current)
   * - https://www.perplexity.ai/search/{slug} (legacy, redirects to /session/)
   * @returns The uuid or slug, or null if not on a conversation URL
   */
  getConversationId(): string | null {
    const match = window.location.pathname.match(CONVERSATION_PATH);
    return match ? match[1] : null;
  }

  /**
   * Get conversation title
   *
   * Priority:
   * 1. document.title (via getPageTitle())
   * 2. First user query text (truncated to MAX_CONVERSATION_TITLE_LENGTH)
   * 3. Default title
   */
  getTitle(): string {
    return (
      this.getPageTitle() ??
      this.getFirstMessageTitle(USER_QUERY_ANY_LAYOUT, 'Untitled Perplexity Conversation')
    );
  }

  // ========== Message Extraction ==========

  /**
   * Extract all messages from conversation
   *
   * Strategy: Collect all content elements (user queries, responses, Deep Research
   * reports), sort them by DOM position, and build messages in document order.
   * This ensures multi-turn conversations with Deep Research maintain correct ordering.
   *
   * @see DES-004 Section 4.2
   */
  extractMessages(): ConversationMessage[] {
    const tagged = this.collectTaggedElements();

    if (tagged.length === 0) {
      console.warn('[G2O] No conversation content found with primary selectors');
      return [];
    }

    // Sort by DOM position to preserve visual ordering
    const sorted = this.sortByDomPosition(tagged);

    const messages: ConversationMessage[] = [];
    const ordinals = { user: 0, response: 0, report: 0 };

    for (const item of sorted) {
      // The ordinal advances for every element of its kind, extracted or not,
      // so ids stay aligned with DOM position even when one element is empty.
      const message = this.messageFor(item, ordinals[item.type]++, messages.length);
      if (message) messages.push(message);
    }

    return messages;
  }

  // ========== Auto-scroll (issue #532, ADR-053) ==========

  /**
   * Null unless every turn on screen sits in one slot list: without that
   * identity, two equal questions would merge into one while scrolling, so the
   * page is read once instead.
   */
  protected getScrollConfig(): ScrollConfig | null {
    const turns = this.collectTaggedElements().filter(item => item.type !== 'report');
    const list = turns.length > 0 ? findSlotList(turns[0].element) : null;
    if (!list || !turns.every(({ element }) => findSlotList(element) === list)) return null;

    const unslotted = new WeakMap<Element, number>();
    let unslottedCount = 0;
    const unslottedId = (el: Element): number => {
      const id = unslotted.get(el) ?? unslottedCount++;
      unslotted.set(el, id);
      return id;
    };

    return {
      container: SCROLL_CONTAINER,
      harvest: () => this.harvestWindow(list, unslottedId),
      // Perplexity snaps back to the bottom until it sees the user scroll up,
      // and setting scrollTop does not count as that (measured 2026-12-25).
      beforeScroll: container => {
        container.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true })
        );
      },
      countUnmounted: () => countEmptySlots(list),
    };
  }

  /** The turns mounted right now, keyed by slot, plus any open report. */
  private harvestWindow(
    list: Element,
    unslottedId: (el: Element) => number
  ): HarvestEntry<ConversationMessage>[] {
    this.recordReportCards(list);

    const entries: HarvestEntry<ConversationMessage>[] = [];
    const blocksInSlot = new Map<number, number>();
    let reports = 0;

    const placeOf = ({ type, element }: TaggedElement): TurnPlace => {
      const slot = slotIndexOf(list, element);
      if (slot >= 0) {
        const block = blocksInSlot.get(slot) ?? 0;
        blocksInSlot.set(slot, block + 1);
        const footnoteIndex = SLOT_BLOCK_STRIDE * block + slot;
        return { key: `slot-${slot}-${block}`, footnoteIndex, order: slot };
      }
      if (type === 'report') {
        const nth = reports++;
        const last = list.childElementCount + nth;
        return { key: `report-${nth}`, footnoteIndex: last, order: last };
      }
      // Mounted outside the list mid-pass. Its position is unknown, but a key
      // of its own keeps it from replacing another turn.
      const id = unslottedId(element);
      return { key: `unslotted-${id}`, footnoteIndex: UNSLOTTED_BASE + id };
    };

    for (const item of this.sortByDomPosition(this.collectTaggedElements())) {
      const { key, footnoteIndex, order } = placeOf(item);
      const message = this.messageFor(item, 0, footnoteIndex);
      if (message) entries.push({ key, value: { ...message, id: key }, order });
    }
    return entries;
  }

  // ========== Collapsed Deep Research reports (issue #463) ==========

  private recordReportCards(list: Element): void {
    const mounted = new Map<number, number>();
    for (const button of findReportCardButtons(REPORT_CARD_QUERY)) {
      const slot = slotIndexOf(list, button);
      mounted.set(slot, (mounted.get(slot) ?? 0) + 1);
    }
    for (const [slot, count] of mounted) {
      const seen = this.reportCardsBySlot.get(slot) ?? 0;
      this.reportCardsBySlot.set(slot, Math.max(seen, count));
    }
  }

  /** A card stays after its report is opened, so open reports are subtracted. */
  private countCollapsedReports(): number {
    const cards =
      this.reportCardsBySlot.size > 0
        ? [...this.reportCardsBySlot.values()].reduce((sum, count) => sum + count, 0)
        : findReportCardButtons(REPORT_CARD_QUERY).length;
    const open = this.queryAllWithFallback(DEEP_RESEARCH_SELECTORS.reportProse).length;
    return Math.max(0, cards - open);
  }

  /**
   * Warn when a report was left out. Its body is not in the DOM until the user
   * opens the card; the extension does not open it, because that changes the
   * page and there is no way found to change it back. The flag tells the save
   * step the same thing, so it can protect a note that has the report (ADR-054).
   */
  protected buildConversationResult(
    messages: ConversationMessage[],
    conversationId: string,
    title: string,
    source: AIPlatform
  ): ExtractionResult {
    const result = super.buildConversationResult(messages, conversationId, title, source);
    const collapsed = this.countCollapsedReports();
    if (!result.success || !result.data || collapsed === 0) return result;

    const one = collapsed === 1;
    return {
      ...result,
      data: { ...result.data, hasCollapsedReport: true },
      warnings: [
        ...(result.warnings ?? []),
        `${collapsed} Deep Research ${one ? 'report' : 'reports'} in this conversation ` +
          `${one ? 'is' : 'are'} collapsed and ${one ? 'was' : 'were'} not exported. ` +
          `Open ${one ? 'it' : 'them'}, then sync again. The rest of the conversation was saved.`,
      ],
    };
  }

  /** The message for one tagged element, or null when it yields no content. */
  private messageFor(
    item: TaggedElement,
    ordinal: number,
    index: number
  ): ConversationMessage | null {
    if (item.type === 'user') {
      const content = this.extractPlainText(item.element);
      return content ? { id: `user-${ordinal}`, role: 'user', content, index } : null;
    }

    const content =
      item.type === 'report'
        ? this.extractReportContent(item.element, index)
        : this.extractAssistantContent(item.element, index);
    if (!content) return null;

    const kind = item.type === 'report' ? 'report' : 'assistant';
    return { id: `${kind}-${ordinal}`, role: 'assistant', content, htmlContent: content, index };
  }

  /**
   * Collect all content elements tagged by type for DOM-order sorting
   */
  private collectTaggedElements(): TaggedElement[] {
    const tagged: TaggedElement[] = [];

    for (const el of this.queryAllWithFallback<HTMLElement>(SELECTORS.userQuery)) {
      tagged.push({ type: 'user', element: el });
    }

    // Pre-2026-09 query span, for users still on the old rollout. A span that
    // sits inside a renderer-backed bubble is already collected above.
    for (const el of this.queryAllWithFallback<HTMLElement>(LEGACY_USER_QUERY)) {
      if (this.isInside(el, SELECTORS.userQuery)) continue;
      tagged.push({ type: 'user', element: el });
    }

    for (const el of this.queryAllWithFallback<HTMLElement>(LEGACY_MARKDOWN_CONTENT)) {
      tagged.push({ type: 'response', element: el });
    }

    // An answer that is NOT inside a markdown-content placeholder (issue #444).
    //
    // Perplexity now serves two layouts at once. Under the newer one the
    // placeholder is present but empty and the answer renders as its sibling,
    // so anchoring only on the placeholder loses every assistant message while
    // the user query — read from a different subtree — survives alone.
    //
    // Collecting these unconditionally is safe rather than clever: under the
    // old layout every answer prose IS inside a placeholder, so this set is
    // empty and nothing is added twice. Deep Research report prose is skipped
    // because the report path below already owns it — a report nests an
    // `inline` prose of its own that would otherwise be counted as an answer.
    for (const prose of this.queryAllWithFallback<HTMLElement>(SELECTORS.answerProse)) {
      if (this.isInside(prose, LEGACY_MARKDOWN_CONTENT)) continue;
      if (this.isInside(prose, DEEP_RESEARCH_SELECTORS.reportProse)) continue;
      tagged.push({ type: 'response', element: prose });
    }

    for (const prose of this.queryAllWithFallback<HTMLElement>(
      DEEP_RESEARCH_SELECTORS.reportProse
    )) {
      tagged.push({ type: 'report', element: prose });
    }

    return tagged;
  }

  /** True when `el` sits inside an element matching any of `selectors`. */
  private isInside(el: HTMLElement, selectors: readonly string[]): boolean {
    return selectors.some(selector => {
      try {
        return el.closest(selector) !== null;
      } catch {
        // An invalid selector must not abort extraction; treat it as no match.
        return false;
      }
    });
  }

  /**
   * Extract assistant response content (HTML for markdown conversion)
   *
   * Perplexity uses two layouts for `#markdown-content-N`:
   *   (1) Legacy: a single `.prose` child wraps the whole answer.
   *   (2) New: multiple sibling `.has-inline-images > div > .prose` blocks,
   *       one per section (observed around 2026-04). Using querySelector
   *       here dropped every block after the first, truncating the answer.
   *
   * Strategy: collect all `.prose` descendants and concatenate their innerHTML
   * in document order. querySelectorAll already returns DOM order, so a single
   * matching selector covers both layouts.
   *
   * Inline citations (both hover-trigger pills and anchor pills) carry their
   * source URL in data-pplx-citation-url (observed 2026-07-02, issue #291)
   * and are rewritten to footnote-ref placeholders BEFORE sanitization so the
   * URLs survive DOMPurify's data-* attribute stripping.
   *
   * All HTML is sanitized via DOMPurify to prevent XSS.
   */
  private extractAssistantContent(contentElement: HTMLElement, messageIndex: number): string {
    const proseEls = this.queryAllWithFallback<HTMLElement>(SELECTORS.proseContent, contentElement);

    // Fallback: use the content element's innerHTML directly
    const rawHtml =
      proseEls.length > 0 ? proseEls.map(el => el.innerHTML).join('\n') : contentElement.innerHTML;

    if (!rawHtml) {
      return '';
    }

    return this.toSanitizedHtmlWithFootnotes(rawHtml, messageIndex);
  }

  /**
   * Extract Deep Research report content from the report prose element.
   *
   * The `max-w-none` prose is the report's outer wrapper; the rendered body is
   * an inner prose inside it under both the inline-card layout and the side
   * panel, so the inner element is preferred and the wrapper is
   * the fallback. Citations are converted to footnotes the same way as normal
   * answers.
   */
  private extractReportContent(reportProse: HTMLElement, messageIndex: number): string {
    const innerProse = this.queryWithFallback<HTMLElement>(SELECTORS.proseContent, reportProse);
    const targetEl = innerProse ?? reportProse;
    const content = this.toSanitizedHtmlWithFootnotes(targetEl.innerHTML, messageIndex);
    return content.trim() ? content : '';
  }

  /**
   * Convert raw response HTML to sanitized HTML with citation footnotes
   * appended as `<p data-footnote-def>` paragraphs.
   */
  private toSanitizedHtmlWithFootnotes(rawHtml: string, messageIndex: number): string {
    const { html, footnotes } = transformCitationsToFootnotes(rawHtml, messageIndex);
    return sanitizeHtml(html + footnoteDefsToHtml(footnotes));
  }
}
