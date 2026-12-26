# ADR-052: The sync button is injected without waiting for a conversation

- Status: Accepted
- Date: 2026-12-24
- Related: [ADR-014](014-platform-registry-ssot.md), [ADR-051](051-sync-button-label-setting.md)

## Context

The content script waited for a rendered conversation before showing the button, giving up after
10 s. The check was debounced, so it also waited for the page to stop mutating. Measured on mock
pages: 10.0 s on a page without a conversation (a new chat), and 3.1 s on a page that kept
changing for 3 s. Extraction runs only on click, so the button never needed the wait.

## Decision

- Inject the button as soon as the content script starts and the settings are read.
- Injecting early means the page may still be starting up, and a framework that re-renders the
  whole document would discard the button. A `MutationObserver` on the direct children of
  `document`, `html`, `head` and `body` re-attaches the same elements, at most 20 times.
- A sync that finds no message while no turn is on screen says so in the user's language. If a
  turn is on screen, the original error is kept, because that points at a broken selector.
- That message takes priority over an output problem (added 2026-12-26, #686). With no turn on
  screen, the extraction runs before the outputs are checked; it is short there, because there is
  nothing to scroll. With a turn on screen the outputs are checked first, so a missing API key is
  not reported only after a long auto-scroll. "No turn" alone does not decide it: an open Deep
  Research report can be saved without one.

## Consequences

- Pressing the button before the conversation appears shows an error, saves nothing, and has to
  be repeated.
- Pressing it while only part of a conversation is rendered can save that part. This was already
  possible, but the button is now available earlier.
- If a platform's turn selector breaks completely, the "no conversation yet" text is shown even
  though a conversation is visible.
