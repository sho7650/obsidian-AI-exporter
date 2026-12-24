# ADR-051: The sync button's label, size and height are user settings, applied to open tabs

- Status: Accepted
- Date: 2026-12-23
- Related: [ADR-034](034-persistent-sync-status-indicator.md)

## Context

The floating sync button is fixed to the bottom-right corner. At some window widths it covers
the AI page's own send / stop control. Most of the button's width is its text label.

## Decision

- `showSyncButtonLabel` (sync storage, default **true**) controls the label. Existing users
  see no change.
- Off hides the label visually instead of removing it. It remains the button's accessible
  name, and is mirrored into `title` as a tooltip.
- `syncButtonSizePx` (28–44, default 32) sizes the icon-only button. 24 px was tried and
  the icon was too small to make out.
- `syncButtonOffsetPx` (20–300, default 20) sets the distance from the bottom of the window.
  Shrinking alone was not enough: the button stays anchored to the same corner, so going from
  44 to 32 px moves its centre by only 6 px. The toast and the detail panel follow the button,
  and short windows cap the height so all three stay on screen.
- Content scripts listen to `chrome.storage.sync.onChanged` so a saved change reaches open tabs
  without a reload. They must not use the global `chrome.storage.onChanged`: it also delivers
  local-area changes, whose payload includes the API key, into a process shared with a
  third-party page. A test guards this.
- The event is only a signal: the value is re-read with the `getSettings` message, which keeps
  normalization and API key redaction in one place.
- If settings cannot be read, the button is injected with its label.

## Consequences

- The defaults keep the button in the corner, so it can still overlap a page control until the
  user raises it. One height applies to every platform.
- Automatic switching by window width was not included: the user chooses explicitly.
