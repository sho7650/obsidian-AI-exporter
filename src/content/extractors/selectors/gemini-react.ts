/**
 * CSS selectors for Gemini's React page (issue #664, ADR-055).
 *
 * Google serves this page to some accounts instead of the Angular one that
 * `./gemini.ts` describes. It is a separate module on purpose: every selector
 * in `./gemini.ts` must match on the live E2E page before a baseline can be
 * written (ADR-016), and the E2E account gets the Angular page, where all of
 * these match nothing (the #402 trap).
 *
 * Measured 2026-12-29. Class names are hashed, so only `data-*` marks are used;
 * the page itself mixes `data-test-id` and `data-testid`.
 */
export const GEMINI_REACT_SELECTORS = {
  userQuery: 'section[data-test-id="user-query"]',
  modelResponse: 'section[data-test-id="model-response"]',
  /** The scroller; required to hold a turn so no other scroller can match (#499). */
  scrollContainer: '[data-chat-scrollport]:has(section[data-test-id])',
  /** Marks the newest exchange. */
  latestExchange: '[data-testid="latest-turn-exchange"]',
  promptContent: '[data-testid="user-prompt-content"]',
  /** The answer itself; its value is `r_` plus the id of the exchange. */
  replyBody: '[data-model-response-turn-id]',
  /** Rows of buttons next to a question and an answer. */
  turnActions: '[data-testid="user-turn-actions"], [data-testid="chat-response-action-bar"]',
  /** Drawn list numbers, bullets and controls the page leaves out of its own copy. */
  drawnParts: 'button, [data-hide-from-message-actions]',
  codeBlock: '[data-testid="code-block"]',
  codeHeader: '[data-suppress-highlight-to-ask]',
  codeContent: '[data-testid="code-content"]',
  mermaidBlock: '[data-testid="mermaid-code-block"]',
} as const;
