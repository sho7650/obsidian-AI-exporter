# ADR-055: Read Gemini's React page beside the Angular one

- Status: Accepted
- Date: 2026-12-29
- Related: [ADR-016](016-e2e-baseline-contract-and-reporting.md) (live selector contract),
  [ADR-017](017-autoscroll-virtualized-platforms.md) (accumulation engine),
  [ADR-033](033-truncated-capture-may-not-overwrite.md) (truncated-overwrite guard),
  [ADR-053](053-perplexity-slot-accumulation.md) (single read without stable identity), issue #664

## Context

Google serves some accounts a rewritten Gemini page. None of the Angular page's elements exist
there, so every sync failed with "No messages found in conversation". The E2E account still gets
the Angular page, so the daily run stayed green.

Measured on 2026-12-29 in signed-out sessions, 8 exchanges on 3 pages:

- A question and its answer are two `section` elements in a wrapper whose `id` equals the answer's
  turn id. Class names are hashed; `data-*` marks are not.
- The body contains drawn list numbers, button icon text and code headers as ordinary text.

Not measured: whether a long chat evicts turns or loads older ones late, because a signed-out chat
stopped at 3 exchanges. Generated images and Deep Research were not seen either.

## Decision

1. **Detect the page by its turns** and keep a separate reader (`gemini-react-page.ts`). The Angular
   path is unchanged.
2. **Keep the selectors out of `selectors/gemini.ts`.** They match nothing for the E2E account, and
   one unmatched selector blocks the whole platform's baseline (#402).
3. **Collect with the ADR-017 engine**, keyed by exchange id. It gives the same result whether the
   page evicts turns, loads them late or keeps them all. Without an id that survives re-creation of
   the element, the page is read once instead, as in ADR-053.
4. **Add `settleAfterGrowth` to the engine.** `topSettleMs` alone does not wait when the chat fits
   the viewport, and does not restart when turns arrive while the view stays at the top. Only this
   page sets the option, so other platforms keep their timing.
5. **Report half exchanges.** An exchange without its question, or without its answer unless it is
   the newest, adds a warning and `truncated`, so ADR-033 protects a fuller note.
6. **Clean the answer on a copy before sanitizing**, which strips the marks that identify the page's
   own controls. A Mermaid diagram becomes code when its source is on the page, otherwise one line of
   text; its `data:` picture is never saved.

## Alternatives considered

- **Add the new selectors as fallbacks of the old ones.** Blocks the baseline, and lists, code and
  questions need different handling anyway.
- **Use the Angular page's scroll-then-read-once.** Loses turns if the page evicts them.
- **Change the engine's wait for every platform.** Adds about 2 seconds to short ChatGPT chats.

## Consequences

- With Auto-scroll on, a short chat on this page takes about 2 seconds longer.
- With Auto-scroll off, an exchange that is missing as a whole goes unnoticed, as on the Angular page.
- The daily E2E run does not cover this page.
