# ADR-053: Collect Perplexity's unmounted turns by slot position

- Status: Accepted
- Date: 2026-12-25
- Related: [ADR-017](017-autoscroll-virtualized-platforms.md) (accumulation engine),
  [ADR-024](024-scroll-progress-includes-movement.md) (what counts as progress),
  [ADR-033](033-truncated-capture-may-not-overwrite.md) (truncated-overwrite guard), issue #532

## Context

Perplexity removes the content of turns that are far from the viewport. On a live 4-turn thread
(2026-12-25, 1280×800) the page held 5 of the 8 messages when it opened, and the extractor saved
those 5 without a warning.

Measured on 21 threads:

- Every question and every answer has its own slot in one flat list. The list has twice as many
  children as the thread has turns, and it keeps a slot when it empties it, so a slot's position
  does not change while scrolling.
- Setting `scrollTop` does not bring the missing turns back: the page returns to the bottom each
  time. After one upward `wheel` event it stops doing so, and every turn appears on the way up.

## Decision

1. **Use the ADR-017 engine unchanged**, with the slot position as both the key and the order. A
   second block in the same slot gets its own key, so neither block is lost.
2. **Send one synthetic upward `WheelEvent` before the pass**, through a new optional
   `ScrollConfig.beforeScroll`. Only Perplexity sets it.
3. **Do not scroll without slots.** If any turn on screen is outside the list, `getScrollConfig()`
   returns null and the page is read once, as before. Without a reliable identity, two equal
   questions would become one.
4. **Report what a single read misses.** A new optional `ScrollConfig.countUnmounted` counts the
   empty slots. When the page is read once and the count is not zero, the export carries a warning
   and `truncated`, so ADR-033 protects a fuller note. It is not asked after a pass, which ends at
   the top, where the later turns are unmounted as expected.
5. **Keep the scroller and slot detection private to the extractor.** In `SELECTORS` they would
   become part of the live baseline contract (#402).

## Alternatives considered

- **Read the page's own thread API.** It is not public, and the extension reads the DOM.
- **Send the wheel event from the engine.** Claude and ChatGPT do not need it.
- **Key by a hash of the text.** Equal questions collapse into one, and the order is lost.
- **Always scroll on Perplexity.** That would ignore the user's Auto-scroll setting.

## Consequences

- With Auto-scroll off (the default), a long thread is still saved in part, but the user is told.
- If Perplexity stops reacting to the synthetic event, the pass runs until a deadline and reports a
  partial capture.
- If Perplexity changes the slot structure, extraction returns to the single read, and the
  missing-turn warning disappears with it. The live baseline does not detect that.
