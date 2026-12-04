/**
 * CSS Selectors for Claude AI (claude.ai)
 *
 * Selectors are ordered by stability (HIGH → LOW)
 * @see DES-002-claude-extractor.md Section 5.2.2
 * @see docs/adr/005-shared-selector-modules.md
 */

import type { SelectorGroup, ComputedSelectors } from './types';

/**
 * CSS Selectors for normal chat extraction
 */
export const SELECTORS = {
  // NOTE: a conversationBlock group used to live here. It was removed in
  // 2026-08 (issue #446): nothing in the extractor ever queried it — messages
  // are found through userMessage / assistantResponse — while its primary
  // (`.group[style*="height: auto"]`) became unmatchable when Claude stopped
  // writing that inline style, which blocked the whole platform baseline. A
  // selector no code reads is a contract obligation with no payoff.

  // User message content selectors
  //
  // Primary targets the grid container that wraps the entire user turn,
  // so multi-paragraph questions and <pre>/<code> blocks stay together
  // in a single extracted message (see issue #200).
  //
  // 2026-08: two fallbacks dropped, both measured at zero on the live pages.
  // `.bg-bg-300 p` — Claude removed the bg-bg-300 token outright (the user
  // bubble is now `.bg-neutral-30 dark:…bg-surface-3 .rounded-xl`).
  // `[class*="user-message"]` — the turn is identified by the data-testid
  // attribute, not by a class; the `!font-user-message` class that made this
  // substring match work disappeared a day after bg-bg-300 did. Chasing either
  // token would only buy the next rename.
  //
  // 2026-12 (issue #568): the last class fallback,
  // `.whitespace-pre-wrap.break-words`, dropped for the same reason — the inner
  // <p> lost `break-words` and the container's classes are now hashed.
  userMessage: [
    '[data-testid="user-message"]', // User turn container (HIGH)
  ],

  // The virtual-row wrapper of one conversation turn.
  //
  // Read by isInDismissedPanel() to tell a real turn from a dismissed Deep
  // Research / Artifact panel: turns live inside a row, the artifact panel does
  // not (measured live 2026-08-16). Also the accumulation key for virtualized
  // scrolling, where its numeric value is the conversation order.
  conversationRow: [
    '[data-index]', // Virtual row (HIGH)
  ],

  // Assistant response selectors
  //
  // 2026-10: Claude rebuilt the transcript and `.font-claude-response` left the
  // DOM entirely (both the class and its partial match measured at zero, live
  // and in a regular browser). The answer is now one element carrying
  // data-testid="assistant-message", data-cds="AssistantMessage" and
  // data-is-streaming together — the testid pairs with userMessage's.
  assistantResponse: [
    '[data-testid="assistant-message"]', // Test id (HIGH)
    '[data-cds="AssistantMessage"]', // Design-system component (MEDIUM)
    '[data-is-streaming]', // Functional attribute (MEDIUM)
  ],

  // Tool activity rows inside an answer (2026-10 transcript).
  //
  // Each step of an answer renders as a [data-cds="TurnStatus"] row; the
  // data-item-key suffix tells the kind apart: `:grp:cblk_<id>` is a tool
  // (web search, skill, file), `:grp:th<n>` is the Thinking summary, which is
  // never exported. Rows are collapsed by default, so only their label is in
  // the DOM — we read the label and never click to expand.
  toolStatus: [
    '[data-cds="TurnStatus"][data-item-key*=":grp:cblk_"]', // Design-system row + content-block key (HIGH)
  ],

  // Markdown content selectors
  // 2026-07: .progressive-markdown disappeared from the live site (removed
  // under the zero-match baseline contract)
  markdownContent: [
    '.standard-markdown', // Semantic (HIGH)
    '[class*="markdown"]', // Partial match (MEDIUM)
  ],

  // NOTE (2026-08): `userWrapper` and `messageDate` used to live here. No code
  // ever read either of them — Claude date extraction was never implemented —
  // yet the live selector suite validates every declared group, so when Claude
  // dropped the `bg-bg-300` and `.text-text-500.text-xs` classes the run failed
  // over selectors nothing consumes. Declare them again only alongside the code
  // that reads them, measured against the DOM of that day.

  // Scroll container for virtualized-conversation auto-scroll (ADR-017).
  // Claude windows/evicts turns; this is the overflow-y-auto element that
  // scrolls the message list.
  //
  // 2026-09 (issue #499): the container was found by its overflow classes
  // alone (`.overflow-y-auto.overflow-x-hidden.flex-1`). Claude's redesigned
  // left sidebar (`dframe-nav-scroll`) now carries the same three classes,
  // precedes the thread in document order, and is itself scrollable — so the
  // first match was the sidebar, auto-scroll scrolled the wrong element, and
  // only the initially mounted tail of the conversation was exported (a
  // 22-message thread came out as 7). ChatGPT's nav caused the identical
  // failure in 2026-07, which is why that platform anchors on
  // `[data-scroll-root]`. The thread scroller is the only element carrying
  // `data-autoscroll-container` (measured live 2026-09-12: 1 match, holding
  // every `[data-index]` row), so anchor on that. The looser class selectors
  // resolved to the sidebar first, and a fallback that does so is worse than
  // none, so they are gone.
  //
  // 2026-12 (issue #568): the remaining class fallback, guarded with
  // `:has([data-index])`, dropped too — the scroller's classes are now hashed.
  // Re-measured live 2026-12-03: the marker is still the one scroller holding
  // every mounted row.
  scrollContainer: [
    '[data-autoscroll-container]', // Semantic scroll root (HIGH)
  ],
} as const satisfies SelectorGroup;

/**
 * CSS Selectors for Deep Research extraction
 *
 * @see DES-002-claude-extractor.md Section 5.2.3
 */
export const DEEP_RESEARCH_SELECTORS = {
  // Artifact container (existence check)
  artifact: [
    '#markdown-artifact', // ID (HIGH)
    '[id*="markdown-artifact"]', // Partial match (HIGH)
  ],

  // Report title
  // 2026-08: `h1.text-text-100` dropped — text-text-100 survives elsewhere in
  // the DOM but no longer lands on an h1, so the pairing can never match.
  title: [
    '#markdown-artifact h1', // Structure (HIGH)
    '.standard-markdown h1', // Structure (HIGH)
    'h1', // Generic (LOW)
  ],

  // Report content
  content: [
    '#markdown-artifact .standard-markdown', // Structure (HIGH)
    '.standard-markdown', // Semantic (HIGH)
  ],

  // Inline citation links
  // 2026-07: the group/tag class moved from a wrapper onto the <a> itself
  inlineCitation: [
    'span.inline-flex a[href^="http"]', // Structure (HIGH)
    'a[class~="group/tag"][href^="http"]', // Class on the anchor (MEDIUM)
    'a[target="_blank"][href^="http"]', // Attribute (MEDIUM)
  ],
} as const satisfies SelectorGroup;

/**
 * Pre-computed selector strings for querySelectorAll
 * Avoids repeated .join(', ') calls at runtime
 */
export const JOINED_SELECTORS = {
  inlineCitation: DEEP_RESEARCH_SELECTORS.inlineCitation.join(', '),
  // For `closest()`: "is this element inside an assistant response?"
  assistantResponse: SELECTORS.assistantResponse.join(', '),
} as const satisfies ComputedSelectors;
