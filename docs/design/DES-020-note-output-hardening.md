# DES-020: Note Output Hardening — Markdown Syntax and Plugin-Executable Content

> Source: internal review of `src/` at revision `f3b8cb35` (2026-11-18) and the 2026-11-19 design session
> Re-verified: against `f619a07` (2026-12-07). No file referenced here changed; all line references hold. H3's entry paths and the §4 PR 2 fixtures were corrected (`codeBlocksRule` reads the language with `\w+`)
> Extends: [DES-019](DES-019-note-body-html-boundary.md) / [ADR-044](../adr/044-note-body-html-boundary.md) (note body HTML boundary)
> Decision record: ADR-046 (written in PR 2, §6)
> Status: Accepted. PR 2 implemented (ADR-046); PR 1 and PR 3 pending (§6)
> Date: 2026-11-19

## 1. Problem Statement

DES-019 made one promise about saved notes: text derived from a platform page never becomes **live HTML**. A final gate in the background enforces it on every output path, and per-path escaping keeps the gate idle.

That promise is narrower than what Obsidian actually treats as active content. Two further classes of page-derived text can reach a note in a form Obsidian, or a plugin running inside it, acts on:

| ID  | Class                     | Where                                                                                                                                                                                                                                                                                    | Current state                                                                                                                                                                                        |
| --- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| H1  | Live Markdown syntax      | `tableCellText()` (`markdown-rules.ts:226-236`), via `escapeInlineText()` (`:139-141`)                                                                                                                                                                                                   | The primitive escapes only `\ < >`. Cell text is raw `textContent`, so `[`, `]`, `!`, `(`, `)`, `#` and line breaks survive and are parsed as Markdown (links, embeds, tags, block structure)        |
| H2  | Live Markdown syntax      | `formatMath()` plain-text fallback (`markdown-rules.ts:212-216`)                                                                                                                                                                                                                         | Escapes only `\ $ < >`. Same gap as H1, plus multi-line fallback text keeps its line structure, and a display fallback starts its own line, so `#`, `-`, `+` or `1.` at its start opens a block      |
| H3  | Plugin-executable content | Fence info strings: `codemirrorCodeBlocks` (header text, lower-cased, used verbatim), user fences kept verbatim by `escapeUserText()` (`:119`), and `codeBlocksRule` (`markdown-rules.ts:249`), whose `language-(\w+)` stops at `-` and `&`, so only `dataviewjs` passes through a class | `sanitizeInfoString()` (`code-fence.ts:66-68`) strips backticks and line breaks only. A page-supplied language name that a plugin registers as an executable code-block processor is written as such |
| H4  | Plugin-executable content | Code and prose in every body, and the `title` frontmatter value                                                                                                                                                                                                                          | Template-engine tags pass through unchanged. The HTML gate only acts on lines markdown-it parses as HTML; frontmatter is not gated at all (DES-019 Q4)                                               |
| H5  | Resource use              | `PLACEHOLDER_PATTERN` (`image-output.ts:38`), applied to the whole page-derived body in the worker                                                                                                                                                                                       | The alt group is unbounded, so match cost grows quadratically on bodies with many `![` and no `]`                                                                                                    |
| H6  | Action origin             | `injectSyncButton()` click listener (`ui.ts:308`)                                                                                                                                                                                                                                        | The listener does not distinguish a user's click from a script-dispatched one                                                                                                                        |

`escapeInlineText()` has two more callers that share H1's primitive: question headers (`markdown-formatting.ts:51, 59`) and Claude Tool activity labels (`extractors/claude.ts:390`).

## 2. Contract

DES-019 §2 stays in force unchanged. This design adds two clauses and two hardening rules.

> **C1 — Inline page text is inert Markdown.** A page-derived plain-text fragment that the extension inserts into Markdown it builds (table cells, Tool activity labels, question headers, the math plain-text fallback) renders as the literal text it was on the page: it decodes no character reference and opens no link, embed, tag, emphasis, code span, table cell or block (heading, list item, thematic break, blockquote, code block), wherever in a line it lands.

> **C2 — Page-derived content never reaches a note as plugin-executable syntax.** No code-block processor or template tag from the denylist in §3.0 survives in a body, or in a frontmatter value, the extension writes, downloads or copies. Content the user already had in an existing note is never rewritten (ADR-044 append rule kept).

> **R4 — Background regexes over page-derived text run in linear time.**

> **R5 — Privileged actions start only from a user gesture.** A content-script control that sends a save to the background acts only on a trusted event.

**Enforcement.**

- C1 is enforced in the fidelity layer (the escaping primitives), not by a gate. A gate cannot tell a Markdown image the extension emitted from an `<img>` element (`imagesRule`, `markdown-rules.ts:364-371`, a legitimate output) from one spelled out in page text. The primitive can, because it only ever sees text.
- C2 is enforced by a new **plugin-syntax gate** (§3.0) in the background, beside the HTML gate, on every output path. Like the HTML gate it makes no assumption about how the body was built.

Decisions from the design session (2026-11-19):

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | All six items H1–H6 are in scope                                                                                                                                                                                                                                                                                                                                                                    |
| Q2  | C1 is fixed in the escaping primitives only. The HTML gate is not extended to Markdown images, because Markdown images from `<img>` are legitimate output (§2 Enforcement)                                                                                                                                                                                                                          |
| Q3  | Denylisted fence languages are renamed with a `text-` prefix (the original name stays readable, the processor no longer matches). Template tags are broken with U+200B ZERO WIDTH SPACE between `<` and `%`                                                                                                                                                                                         |
| Q4  | Always on. No setting                                                                                                                                                                                                                                                                                                                                                                               |
| Q5  | H6 is fixed by an `isTrusted` check only. The button stays in the page DOM (no shadow root)                                                                                                                                                                                                                                                                                                         |
| Q6  | Three fix PRs by root cause: PR 2 plugin-syntax gate (H3, H4), PR 1 inline escaping (H1, H2), PR 3 (H5, H6)                                                                                                                                                                                                                                                                                         |
| Q7  | Tracked privately until fixed releases ship                                                                                                                                                                                                                                                                                                                                                         |
| Q8  | This DES, in English, following DES-019's structure; ADR-046 records C2                                                                                                                                                                                                                                                                                                                             |
| Q9  | `escapeInlineText()` itself is strengthened, so all three callers get C1                                                                                                                                                                                                                                                                                                                            |
| Q10 | Whitespace runs (line breaks, tabs, repeated spaces) inside an inline fragment become a single space (widened in plan review round 2)                                                                                                                                                                                                                                                               |
| Q11 | The plugin-syntax gate lives only in the background (one boundary, as DES-019). `fenceCodeBlock()` is not changed                                                                                                                                                                                                                                                                                   |
| Q12 | Denylist covers syntax that **executes JavaScript**: `dataviewjs`, `js-engine` fences (plus Datacore and Meta Bind fences, added on O3 review, 2026-12-07); DataviewJS inline `$=…` (in inline code and, because Dataview's `inlineQueriesInCodeblocks` defaults to on, in fenced code); Templater tags. DQL (`dataview` fences, inline `` `=…` ``) is excluded: it queries but cannot execute code |
| Q13 | Frontmatter values are covered by C2 (template tags only; fences cannot occur there). This was found in the design session, beyond the review                                                                                                                                                                                                                                                       |
| Q14 | No vault migration. Release notes advise re-saving or reviewing notes saved from untrusted conversations (same rule as DES-019 Q9)                                                                                                                                                                                                                                                                  |
| Q15 | Order: this docs PR, then PR 2 → PR 1 → PR 3                                                                                                                                                                                                                                                                                                                                                        |
| Q16 | No CVE                                                                                                                                                                                                                                                                                                                                                                                              |
| Q17 | This document states contracts and design, not exploitation detail                                                                                                                                                                                                                                                                                                                                  |
| Q18 | Plan review (2026-11-21): fence openers are detected behind any container prefix (blockquote, list marker, any indentation); `$=` is neutralised wherever it occurs; fence names are compared after CommonMark decoding; C1 also covers block starts, indentation, tags and character references                                                                                                    |

## 3. Design

### 3.0 Plugin-syntax gate (C2; H3, H4) — PR 2

New module `src/lib/plugin-syntax-gate.ts`:

```ts
export function neutralizePluginSyntax(body: string, options?: { fromLine?: number }): string;
export function neutralizeTemplateTags(value: string): string;
```

**Denylist** (exported constant `EXECUTABLE_FENCE_LANGUAGES`, pinned by a test):

| Syntax                                                                   | Plugin                                     | Neutralised form                    |
| ------------------------------------------------------------------------ | ------------------------------------------ | ----------------------------------- |
| Fence language `dataviewjs`                                              | Dataview (JS queries)                      | `text-dataviewjs`                   |
| Fence language `js-engine`                                               | JS Engine                                  | `text-js-engine`                    |
| Fence languages `datacorejs`, `datacorejsx`, `datacorets`, `datacoretsx` | Datacore                                   | `text-` prefix                      |
| Fence language `meta-bind-js-view`                                       | Meta Bind (JS view fields, off by default) | `text-meta-bind-js-view`            |
| `$=` (anywhere)                                                          | Dataview (inline JS)                       | U+200B inserted between `$` and `=` |
| `<%` (all tag variants)                                                  | Templater                                  | U+200B inserted between `<` and `%` |

**Matching is conservative (DES-019 R2 applied to C2).** The gate works line by line with regexes, not with the markdown-it token stream:

- A fence opener is any line whose **container prefix**, then a run of three or more `` ` `` or `~`, and an info string whose language, **read the way a renderer reads it**, is denylisted, match. CommonMark decodes backslash escapes and HTML character references in the whole info string before the language is taken from it: markdown-it's fence rule computes `unescapeAll(token.info).trim()` and then takes the text before the first whitespace. So `dataview&#106;s`, `js\-engine`, `&#32;dataviewjs` and `dataviewjs&#32;extra` all render as a denylisted language. The gate follows the same order on the raw info string (the rest of the line after the fence run): decode the **whole** string with markdown-it's `unescapeAll` (taken from the `utils` of the HTML gate's existing `new MarkdownIt()` instance; `MarkdownIt.utils` is not a static API in 14.x), trim, take the text before the first whitespace, cut it at the first `{` (attribute syntax), lower-case it, and look it up in the denylist. A match is neutralised by inserting `text-` before the first non-space character of the **raw** info string. Whatever that character decodes to, the rendered language then starts with `text-` (or is `text-` itself when the raw string began with an encoded space), which matches no processor, and a second pass finds nothing to rewrite. The container prefix is any sequence of whitespace (any amount, so 4+ space indentation inside list items counts), blockquote markers `>` (callouts), list markers (`-`, `+`, `*`, or `1.`/`1)` with up to nine digits) followed by whitespace, and footnote definition labels `[^label]:` (their content is parsed as blocks; added in PR 2 review), in any order and nesting. This covers what Turndown emits for a `<pre>` inside a list item (`-   ```dataviewjs`) and nested lists inside callouts. The prefix is consumed by a small token loop, not a nested regex quantifier, so the scan stays linear (R4). Only the name is rewritten; the prefix, fence characters and the rest of the info string are kept, so fence structure (and therefore the HTML gate's view of the body) is unchanged.
- A line that only looks like an opener (for example, inside another fence, or a 4-space indented code block outside any list) is rewritten too. The cost is a renamed label inside someone's code sample; missing a real opener would leave the processor live. Over-matching is the safe direction.
- `$=` is matched **anywhere**, not only after a backtick. Dataview evaluates any rendered `code` element whose trimmed text starts with `$=`, and with `inlineQueriesInCodeblocks` (default on) that includes fenced code blocks, so a `text` fence whose first line is `$=…` is live. Tracking where a code element's text starts would need a Markdown parser; neutralising every `$=` does not. In prose the inserted U+200B changes nothing visible.
- `<%` is matched everywhere, code included, because Templater processes the whole file regardless of Markdown structure.
- Character references need no handling for `$=` and `<%`: Dataview reads a code element's text, and code spans and code blocks do not decode references, so `&#36;=` in code stays literal; Templater reads the raw file, where `&lt;%` is not a tag.

**Where it runs.** Immediately **before** `neutralizeLiveHtml()`, at the same two places:

- `renderNote()` (`note-generator.ts:64`): `neutralizeLiveHtml(neutralizePluginSyntax(note.body))`. `title` passes through `neutralizeTemplateTags()` before `escapeYamlValue()`. Other frontmatter values are extension-generated (`id`, `source`, `url`, dates, tags from settings) and are passed through it as well, so the rule needs no per-field reasoning.
- `appendToExistingNote()` (`obsidian-handlers.ts:125`): on the joined body with `fromLine` equal to the HTML gate's `repairFromLine`. Lines before it belong to the user's existing note and are never changed. The append path keeps the existing `title` (it is frozen on append, #504), so no frontmatter change is needed there.

Running it before the HTML gate keeps DES-019's rule that the HTML gate is the last body transform. Neither change the plugin gate makes can create HTML: U+200B after `<` cannot start a tag, and renaming a fence label leaves fences paired as before. A test pins this (§4).

**Observability.** `console.warn('[G2O Background] plugin syntax neutralised', { fences, inlineJs, templateTags })`, counts only, no content.

**Cost.** A user who saves a conversation that legitimately contains Dataview or Templater code gets a note in which those snippets do not run, and a copied `<%` snippet carries an invisible U+200B. This is the agreed trade-off (Q3, Q4).

### 3.1 Inline escaping primitive (C1; H1) — PR 1

`escapeInlineText(text)` is redefined, still as a single pass (DES-019 R1):

1. Replace every run of whitespace (spaces, tabs, `\r\n`, `\r`, `\n`) with one space (Q10). The fragment is then a single line that never starts with more than one space, so it cannot open an indented code block wherever it lands, including an inline math fallback at the start of a paragraph. Collapsing is visually lossless: the page rendered these runs as one space (none of the callers reads `<pre>` text), and Markdown does the same.
2. In one pass, put `\` before each match of
   - the **anywhere** class ``[\\`*_[\]<>|!$~=%#&]``, and
   - a **block start** at the beginning of the fragment, after an optional space: a `-` or `+`, or the `.`/`)` after one to nine digits (`1.` becomes `1\.`).

   Both are alternatives of one regex, so the pass stays single (DES-019 R1).

CommonMark lets a backslash escape any ASCII punctuation and renders it as the literal character, so the extra escapes are visually lossless in a table cell, a header and a bold label. The anywhere class covers every character that starts inline Markdown or an Obsidian extension the extension does not itself emit in these fragments: emphasis, code spans, links, embeds and wikilinks (`[`, `]`, `!`), table cells (`|`), math (`$`), strikethrough (`~`), highlights (`=`), comments (`%`), tags and headings (`#`), and HTML character references (`&`: page text `&copy;` would otherwise render as `©`; `\&` renders as `&`). The block-start alternative covers the remaining block openers a one-line fragment can begin with: list items (`-`, `+`, `1.`, `1)`) and thematic breaks (`---`). `*`, `_`, `>`, `=`, `` ` ``, `~` and `#` already sit in the anywhere class, which also rules out `***`, blockquotes, setext underlines, fences and ATX headings. Escaping the block start is required even for inline callers, because an inline fragment can be the first thing in a paragraph (an inline math fallback at the start of a line). Whether Obsidian honours the backslash before `=`, `%` and `#` is O1. Escaping `\` in the same pass keeps every target behind an odd backslash run, so DES-019's mechanical form still holds.

Callers are unchanged in shape:

- `tableCellText()` keeps inserting validated `[^label]` refs **after** escaping. Today the refs are spliced into the clone before `textContent` is read and escaped, which would now escape the ref's own brackets. The rule is reordered: the cell's text is split at the ref elements, each text segment is escaped on its own, and the segments are joined with `[^label]`. A non-first segment that happens to begin with `-` gets a harmless `\-`; this keeps the primitive free of a position parameter.
- `buildQuestionHeader()` keeps its truncation-before-escape order (DES-019 §4.7). `stripMarkdownChars()` already removes some of the set; the overlap is harmless.
- Claude Tool activity labels need no change.

### 3.2 Math plain-text fallback (C1; H2) — PR 1

The fallback branch of `formatMath()` uses `escapeInlineText()` (which includes `$` in its set) instead of its own four-character class, for display and inline math alike. A multi-line fallback therefore becomes one line, and its first character can no longer open a heading, list item or thematic break (§3.1 block-start alternative). Leading indentation cannot turn either fallback into an indented code block, because §3.1 step 1 collapses it to at most one space; this is a property of the primitive, not of `formatMath()`, so the inline fallback at the start of a paragraph is covered as well as the display one. The display fallback keeps being emitted on its own line. The math branch (`$…$` with `\lt`/`\gt`) is unchanged.

### 3.3 Placeholder pattern (R4; H5) — PR 3

`PLACEHOLDER_PATTERN` becomes

```
/!\[((?:\\.|[^\]\\]){0,MAX_IMAGE_ALT_LENGTH})\]\(g2o-image:\/\/([A-Za-z0-9_-]{1,128})\)/g
```

with `MAX_IMAGE_ALT_LENGTH = 1000` exported from `src/lib/image-output.ts`. The id class now equals `IMAGE_ID_PATTERN`'s.

**Writer/reader seam (#406 class).** A bounded reader stops resolving a placeholder whose alt is longer than the bound. The writer (`g2oImageRule` alt, `markdown-rules.ts:343-345`) therefore truncates the raw alt to `MAX_IMAGE_ALT_LENGTH` characters measured **after** escaping, without cutting an escape pair, using the shared constant. A seam test writes a maximal alt through the rule and resolves it through the reader.

### 3.4 Sync button (R5; H6) — PR 3

`injectSyncButton()` registers `event => { if (event.isTrusted) onClick(); }`. Keyboard activation of a focused button produces a trusted click, so accessibility is unchanged. No other content-script control sends a save.

Tests can no longer drive the button with `button.click()` (jsdom events are untrusted). The guard is exported as a tiny wrapper, `onTrustedClick(handler)`, unit-tested with `{ isTrusted: true | false }` event objects. `test/content/ui.test.ts:68, 86` switch to asserting that an untrusted click does **not** call the handler, and wiring is tested through the wrapper.

## 4. Test Plan

Each PR is test-first (RED before GREEN).

PR 2:

- `test/lib/plugin-syntax-gate.test.ts`: every denylist row; case variants; openers inside callouts and nested blockquotes; info words that are denylisted only after decoding (`dataview&#106;s`, `js&#45;engine`, `DataviewJ&#x53;`, `js\-engine`) or whose decoding introduces whitespace (`&#32;dataviewjs`, `dataviewjs&#32;extra`, `js-engine&#9;extra`, `dataviewjs&#10;`), each neutralised so that the renderer's language for the result (decode, trim, first word) is no longer denylisted; openers behind list markers (`-`, `+`, `*`, `1.`, `1)`), behind 4+ spaces of list-continuation indentation, and in lists nested in callouts; tilde fences; info strings with attributes; `$=` inside inline code, as the first line of a `text` fence, after leading spaces, and in prose; `dataview` and inline `` `=…` `` left untouched (Q12); `fromLine` leaves earlier lines byte-identical; idempotence (`f(f(x)) === f(x)`); a long adversarial container prefix (thousands of `> - ` tokens and spaces) completes under a time bound (R4).
- Acceptance through the real conversion path: HTML fixtures (`<pre><code class="language-dataviewjs">` at top level, in `<ul>`/`<ol>` items, in nested lists, inside a blockquote; ChatGPT CodeMirror blocks (`<pre>` with `.cm-content`) whose header text is `js-engine`, `DataviewJS` or `dataview&#106;s`, the path by which hyphenated and encoded names reach a fence; `<pre><code class="language-text">$=…</code></pre>`; `<code>$=…</code>` inline; `<%…%>` in prose and code) go through `htmlToMarkdown()` and then `neutralizePluginSyntax()`. The result is parsed with the project's markdown-it as a test oracle and must contain no `fence` token whose first info word, read as the renderer reads it (`unescapeAll(token.info).trim()`, text before the first whitespace, lower-cased), is denylisted; raw Markdown fences with encoded names (through `escapeUserText()`) are included. `<code class="language-js-engine">` and `<code class="language-dataview&amp;#106;s">` are kept as regression guards only: `codeBlocksRule` turns them into `js` and `dataview` fences, so they pass without the gate and cannot serve as the RED case. The oracle also requires no `code_inline`/`fence`/`code_block` token whose trimmed content starts with `$=`, and no `<%` anywhere.
- Seam: for every payload in `test/lib/note-html-boundary-seam.test.ts`, the HTML gate's output is unchanged when the plugin gate runs first (the plugin gate never creates or removes HTML).
- `test/lib/note-generator.test.ts`: `title` containing a template tag is neutralised in the frontmatter.
- `test/background/append-html-gate.test.ts` (or a sibling): existing-body lines with denylisted syntax are not changed; tail lines are.
- Download and clipboard outputs carry the neutralised body (through `renderNote()`).

PR 1:

- `test/content/markdown-escape.test.ts`: every character in the anywhere class; every block-start form (`-`, `+`, `1.`, `1)`, `---`, each with and without leading spaces and tabs); whitespace runs (spaces, tabs, line breaks) collapse to one space; odd-backslash-run property for every target.
- Render tests (markdown-it as oracle, as in DES-019's seam tests): for each of `# Heading $`, `- item $`, `+ item $`, `1. item $`, `1) item $`, `--- $`, `   # x $`, `    value $` (four spaces), `\tvalue $` (tab), `&copy; $`, `&#36; $` and a multi-line value whose second line is `# x`, the display and inline math fallbacks (the inline one at the start of a paragraph) render as a single `paragraph` with no `heading`, `bullet_list`, `ordered_list`, `hr` or `code_block` token, and the rendered text equals the input with whitespace runs collapsed (so `&copy;` stays `&copy;`). The inline fallback cases run through `htmlToMarkdown()` with a preceding paragraph (`<p>intro</p><p><span data-math="…">`), the position that produced an indented code block in review.
- Tables: link, image and embed syntax, `#tag` and character references (`&copy;`, `&#60;`) in a cell render as literal text, compared against the cell's page text; `[^label]` refs still resolve; a `|` in a cell no longer splits it.
- Math: fallback with link or image syntax; multi-line fallback becomes one line.
- Existing e2e snapshots (`test/extractors/e2e/__snapshots__`) are updated only where the new escapes appear, reviewed diff by diff.

PR 3:

- `test/lib/image-output.test.ts`: a long run of `![` with no `]` completes under a time bound; a maximal-length alt round-trips through writer and reader.
- `test/content/ui.test.ts`: untrusted click ignored; `onTrustedClick` unit tests.

## 5. Files Changed

| PR  | Files                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2   | `src/lib/plugin-syntax-gate.ts` (new), `src/lib/note-generator.ts`, `src/background/obsidian-handlers.ts`, `docs/adr/046-plugin-executable-content.md` (new), tests above |
| 1   | `src/content/markdown-rules.ts` (`escapeInlineText`, `tableCellText`, `formatMath`), `src/content/markdown-formatting.ts` (comment only), tests and snapshots above       |
| 3   | `src/lib/image-output.ts`, `src/content/markdown-rules.ts` (`g2oImageRule` alt bound), `src/content/ui.ts`, tests above                                                   |

## 6. Delivery

Each PR on its own branch from `main`, conventional commit `fix:` (release-please patch bump), squash merge.

1. **Docs PR**: this DES. No code.
2. **PR 2** (`fix/plugin-syntax-gate`): §3.0, ADR-046, tests. Released first.
3. **PR 1** (`fix/inline-markdown-escaping`): §3.1, §3.2.
4. **PR 3** (`fix/placeholder-pattern-and-trusted-click`): §3.3, §3.4.
5. Before each merge: lint → format:check → test:coverage → build (project CI sequence), and a manual Chrome smoke save on one platform.
6. Release notes for PR 2 and PR 1 carry the Q14 advice.

## 7. Open Items

| #   | Item                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | Confirm in Obsidian (Reading view and Live Preview) that `\=`, `\%` and `\#` render as `=`, `%` and `#` (and that `\#tag` creates no tag). If any shows a backslash, drop that character from the set and record why                                                                                                                                                                              |
| O2  | Confirm that Dataview and JS Engine match their processor name case-sensitively. The gate matches case-insensitively either way; this only decides whether case variants need a test comment                                                                                                                                                                                                      |
| O3  | Review the denylist against other popular plugins that run code on render without a click, before ADR-046 is accepted. **Done 2026-12-07:** Datacore (`datacorejs`, `datacorejsx`, `datacorets`, `datacoretsx`, run on render by default) and Meta Bind (`meta-bind-js-view`, runs when JS view fields are enabled) were added. Click-to-run plugins such as Execute Code stay out of scope (Q12) |
| O4  | Dataview's inline-JS prefix is configurable. The gate covers the default `$=` only; recorded as residual risk in ADR-046                                                                                                                                                                                                                                                                          |
| O5  | Ordinary body text goes through Turndown's escaper (`escapeMarkdownText`, DES-019), which also leaves `&` alone, so a literal `&copy;` in a paragraph renders as `©`. This is a fidelity gap outside C1's fragments with no security effect (the HTML gate still runs); file a separate issue rather than widening this DES                                                                       |

## 8. Risks

- **Denylist incompleteness.** C2 is a denylist, so a plugin outside it, or a configured non-default prefix, is not covered (O3, O4). An allowlist of fence languages was rejected because it would rename every language the extension does not know.
- **Fidelity cost.** Legitimate Dataview/Templater snippets saved from a conversation no longer run, and copied template tags and every `$=` (in code or prose) carry U+200B (Q3, Q4, Q18). Fence labels behind indentation that is not a list are renamed too (over-matching, §3.0). Visible backslashes do not appear: CommonMark renders escaped punctuation as the character.
- **Snapshot churn.** PR 1 changes escaping in tables and headers; e2e snapshots change and must be reviewed by hand, not bulk-accepted.
- **Gate ordering.** The plugin gate must stay before the HTML gate. The §4 seam test fails if either gate's output starts depending on the other's.
- **No reliance on DOMPurify for template tags.** DOMPurify's `SAFE_FOR_TEMPLATES` had reparse bypasses (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j, fixed in 3.5.0). `sanitizeHtml()` (`src/lib/sanitize.ts`) does not set that option, so the advisories do not apply, and C2 must not start relying on it: template tags are neutralised by the plugin-syntax gate on the final Markdown, after every HTML stage. The dependency is upgraded separately (Dependabot #655).
