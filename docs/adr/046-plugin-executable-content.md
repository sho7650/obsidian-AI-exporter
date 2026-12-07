# ADR-046: A plugin-syntax gate keeps page-derived content from becoming plugin-executable

- Status: Accepted
- Date: 2026-12-07
- Related: [DES-020](../design/DES-020-note-output-hardening.md) (the design this records, §3.0),
  [ADR-044](044-note-body-html-boundary.md) (the HTML gate this one runs beside)

## Context

ADR-044 promises that page-derived text never becomes live HTML in a note. Obsidian plugins act
on more than HTML. Some code-block processors run JavaScript when a note is rendered, Dataview
evaluates inline code that starts with `$=`, and Templater evaluates `<% … %>` tags in the raw
file. When Templater's "trigger on new file creation" is enabled, that includes notes the
extension creates through the REST API. A conversation can carry any of these as ordinary text
or code, and before this decision they were written to the note unchanged. The HTML gate does
not see them, and the frontmatter is not gated at all (DES-019 Q4).

## Decision

**C2: page-derived content never reaches a note as plugin-executable syntax.** A new background
module, `src/lib/plugin-syntax-gate.ts`, enforces it on every output path, immediately before the
HTML gate:

- `renderNote()` (fresh save, file download, clipboard): `neutralizeLiveHtml(neutralizePluginSyntax(body))`,
  and every frontmatter value passes `neutralizeTemplateTags()` before YAML escaping.
- The append path gates the joined body with `fromLine` equal to the HTML gate's
  `repairFromLine`, so lines of the user's existing note are never rewritten (ADR-044 rule kept).

What the gate neutralises (always on, no setting; DES-020 Q3, Q4, Q12):

| Syntax                                                                                                                  | Plugin                                   | Neutralised form                   |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------- |
| Fence language `dataviewjs`, `js-engine`, `datacorejs`, `datacorejsx`, `datacorets`, `datacoretsx`, `meta-bind-js-view` | Dataview, JS Engine, Datacore, Meta Bind | `text-` prefix before the language |
| `$=` anywhere                                                                                                           | Dataview inline JS                       | U+200B between `$` and `=`         |
| `<%` anywhere, code included                                                                                            | Templater                                | U+200B between `<` and `%`         |

Fence languages are read the way a renderer reads them: the whole info string is decoded with
markdown-it's `unescapeAll`, trimmed, and cut at the first whitespace and at `{`. The comparison
is case-insensitive. Openers are found behind any container prefix (blockquotes, list markers,
footnote definition labels, any indentation), using a token loop that stays linear on adversarial prefixes (R4). Matching
over-matches on purpose. A renamed label in someone's code sample is the cost; a missed opener
would leave a processor live.

The gate changes no line count and creates no HTML, so the HTML gate's result does not depend on
running after it. A seam test pins this as commutation over every DES-019 payload.

## Consequences

- Legitimate Dataview, Datacore, JS Engine, Meta Bind and Templater snippets saved from a
  conversation no longer run, and copied `<%` and `$=` carry an invisible U+200B (accepted
  trade-off, DES-020 §8).
- Notes saved before this release are not migrated. Release notes advise re-saving or reviewing
  notes saved from untrusted conversations (DES-020 Q14).
- `console.warn('[G2O Background] plugin syntax neutralised', …)` logs counts only, never content.

### Residual risk

- **Denylist, not allowlist.** A plugin outside the list, or one added later, is not covered.
  The list was reviewed on 2026-12-07 (DES-020 O3). Datacore and Meta Bind were added then.
  Plugins that run code only on a click (for example, Execute Code) are out of scope.
- **Configurable prefixes.** Dataview's inline-JS prefix is configurable. Only the default `$=`
  is covered (DES-020 O4).
- **Renderer differences.** Language decoding follows CommonMark as markdown-it implements it.
  Obsidian's own parser is assumed to read the language no more liberally.

## Alternatives considered

- **An allowlist of fence languages.** Rejected: every language the extension does not know would
  be renamed, which damages ordinary code blocks.
- **Escaping in the content script, per path.** Rejected for the same reason as in ADR-044: one
  boundary in the background, independent of how the body was built, cannot be bypassed by a
  missed path.
- **A setting to turn the gate off.** Rejected (DES-020 Q4). A vault that runs these plugins is
  exactly where an off switch would be used, and where it would be dangerous.

## Files

- `src/lib/plugin-syntax-gate.ts`: the gate and `EXECUTABLE_FENCE_LANGUAGES`
- `src/lib/note-generator.ts`, `src/background/obsidian-handlers.ts`: where it runs
- `test/lib/plugin-syntax-gate.test.ts`, `test/lib/plugin-syntax-gate-acceptance.test.ts`,
  `test/lib/note-html-boundary-seam.test.ts` (seam 4), `test/lib/note-generator.test.ts`,
  `test/background/append-html-gate.test.ts`, `test/background/plugin-syntax-outputs.test.ts`
