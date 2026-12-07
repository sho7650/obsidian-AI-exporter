/**
 * Plugin-syntax gate for note bodies and frontmatter (DES-020 §3.0, ADR-046).
 *
 * Page-derived content must never reach a note as syntax an Obsidian plugin
 * executes on render: a code-block processor that runs JavaScript, Dataview's
 * inline JS, or a Templater tag. The HTML gate cannot see these (they are not
 * HTML), so this gate runs beside it, right before it, on every output path.
 *
 * It works line by line, not on a token stream, and over-matches on purpose:
 * renaming a label inside someone's code sample costs little, while missing a
 * real opener would leave the processor live.
 */
import MarkdownIt from 'markdown-it';

/**
 * Fence languages whose processor runs JavaScript on render, without a click
 * (DES-020 Q12, O3). Compared case-insensitively.
 */
export const EXECUTABLE_FENCE_LANGUAGES = [
  'dataviewjs', // Dataview
  'js-engine', // JS Engine
  'datacorejs', // Datacore
  'datacorejsx',
  'datacorets',
  'datacoretsx',
  'meta-bind-js-view', // Meta Bind (when JS view fields are enabled)
] as const;

const DENIED: ReadonlySet<string> = new Set(EXECUTABLE_FENCE_LANGUAGES);

/** Prefix that makes a denylisted language match no processor (Q3). */
const RENAME_PREFIX = 'text-';

const ZWSP = '\u200B';
const INLINE_JS = '$=';
const TEMPLATE_TAG = '<%';

// markdown-it 14 has no static `utils`; an instance exposes the same module.
// The renderer decodes the info string with this before taking the language.
const { unescapeAll } = new MarkdownIt().utils;

// Same line breaks as the HTML gate (`countLines()`), so `fromLine` and its
// `repairFromLine` name the same line. Captured to keep each break as it was.
const LINE_BREAK = /(\r\n?|\n)/;

const MAX_ORDERED_MARKER_DIGITS = 9;

function isBlank(char: string | undefined): boolean {
  return char === ' ' || char === '\t';
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}

/** End of a list marker (`-`, `+`, `*`, `1.`, `1)`) at `start`, or `start` if none. */
function listMarkerEnd(line: string, start: number): number {
  const char = line[start];
  if ((char === '-' || char === '+' || char === '*') && isBlank(line[start + 1])) {
    return start + 1;
  }
  let end = start;
  while (isDigit(line[end]) && end - start < MAX_ORDERED_MARKER_DIGITS) end++;
  const punct = line[end];
  if (end > start && (punct === '.' || punct === ')') && isBlank(line[end + 1])) return end + 1;
  return start;
}

/**
 * End of a footnote definition label (`[^label]:`) at `start`, or `start` if
 * none. The definition's content is parsed as blocks, so a fence can open
 * right after it (markdown-it-footnote, which Obsidian follows). Any label is
 * accepted: over-matching only renames a fence that would not have run.
 */
function footnoteLabelEnd(line: string, start: number): number {
  if (line[start] !== '[' || line[start + 1] !== '^') return start;
  const close = line.indexOf(']', start + 2);
  return close > start + 2 && line[close + 1] === ':' ? close + 2 : start;
}

/**
 * Skip any mix of whitespace, blockquote markers, list markers and footnote
 * labels. A token loop, not a nested regex quantifier: every step consumes
 * what it scanned or ends the loop, so a long prefix stays linear (R4).
 */
function containerPrefixEnd(line: string): number {
  let at = 0;
  for (;;) {
    while (isBlank(line[at])) at++;
    if (line[at] === '>') {
      at++;
      continue;
    }
    const next = Math.max(listMarkerEnd(line, at), footnoteLabelEnd(line, at));
    if (next === at) return at;
    at = next;
  }
}

/** The language a renderer reads: decode, trim, first word, cut at `{`, lower-cased. */
function renderedLanguage(info: string): string {
  const decoded = unescapeAll(info).trim();
  const space = decoded.search(/\s/);
  const word = space === -1 ? decoded : decoded.slice(0, space);
  const brace = word.indexOf('{');
  return (brace === -1 ? word : word.slice(0, brace)).toLowerCase();
}

/**
 * Rename a denylisted fence opener's language, or return null. The prefix is
 * inserted into the RAW info string, so whatever its first character decodes
 * to, the rendered language starts with `text-`.
 */
function renameFenceOpener(line: string): string | null {
  const start = containerPrefixEnd(line);
  const fenceChar = line[start];
  if (fenceChar !== '`' && fenceChar !== '~') return null;
  let end = start;
  while (line[end] === fenceChar) end++;
  if (end - start < 3) return null;
  const info = line.slice(end);
  if (!DENIED.has(renderedLanguage(info))) return null;
  let insertAt = end;
  while (isBlank(line[insertAt])) insertAt++;
  return line.slice(0, insertAt) + RENAME_PREFIX + line.slice(insertAt);
}

function breakAll(text: string, token: string): string {
  return text.split(token).join(`${token[0]}${ZWSP}${token.slice(1)}`);
}

function countOf(text: string, token: string): number {
  return text.split(token).length - 1;
}

interface Tally {
  fences: number;
  inlineJs: number;
  templateTags: number;
}

function neutralizeLine(line: string): { text: string; tally: Tally } {
  const renamed = renameFenceOpener(line);
  const fenced = renamed ?? line;
  const tally = {
    fences: renamed === null ? 0 : 1,
    inlineJs: countOf(fenced, INLINE_JS),
    templateTags: countOf(fenced, TEMPLATE_TAG),
  };
  return { text: breakAll(breakAll(fenced, INLINE_JS), TEMPLATE_TAG), tally };
}

export interface PluginGateOptions {
  /**
   * First line the gate may change, counted like the HTML gate's
   * `repairFromLine`. Earlier lines are the user's existing note on the append
   * path and are never rewritten. Default 0.
   */
  fromLine?: number;
}

/**
 * Neutralise plugin-executable syntax: rename denylisted fence languages with
 * a `text-` prefix, and break every `$=` and `<%` with U+200B (DES-020 Q3).
 * Changes no line count and creates no HTML, so it runs before the HTML gate.
 */
export function neutralizePluginSyntax(body: string, options: PluginGateOptions = {}): string {
  const from = options.fromLine ?? 0;
  const parts = body.split(LINE_BREAK);
  const lines = parts.map((part, i) =>
    i % 2 === 1 || i / 2 < from ? { text: part, tally: null } : neutralizeLine(part)
  );
  const total = lines.reduce<Tally>(
    (sum, { tally }) =>
      tally === null
        ? sum
        : {
            fences: sum.fences + tally.fences,
            inlineJs: sum.inlineJs + tally.inlineJs,
            templateTags: sum.templateTags + tally.templateTags,
          },
    { fences: 0, inlineJs: 0, templateTags: 0 }
  );
  if (total.fences + total.inlineJs + total.templateTags > 0) {
    // Counts only: the content is page-derived and may be sensitive.
    console.warn('[G2O Background] plugin syntax neutralised', total);
  }
  return lines.map(({ text }) => text).join('');
}

/**
 * Break template tags in a frontmatter value. Fences and `$=` cannot run from
 * a YAML value; Templater reads the raw file, frontmatter included.
 */
export function neutralizeTemplateTags(value: string): string {
  return breakAll(value, TEMPLATE_TAG);
}
