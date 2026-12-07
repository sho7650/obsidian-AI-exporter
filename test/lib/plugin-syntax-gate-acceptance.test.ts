/**
 * Acceptance for C2 (DES-020 §4, PR 2) through the real conversion path:
 * page HTML → `htmlToMarkdown()` (or `escapeUserText()` for user Markdown) →
 * `neutralizePluginSyntax()`. A markdown-it oracle defined here must find no
 * fence whose rendered language is denylisted, no code element that starts
 * with `$=`, and no `<%` anywhere.
 *
 * Each executable fixture is first checked to be live WITHOUT the gate, so a
 * fixture the converter already defuses cannot pass as a RED case. The class
 * fixtures `codeBlocksRule` defuses on its own (its `language-(\w+)` stops at
 * `-` and `&`) are kept as regression guards only.
 */
import { describe, it, expect } from 'vitest';
import MarkdownIt, { type PluginSimple } from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { escapeUserText, htmlToMarkdown } from '../../src/content/markdown-rules';
import {
  EXECUTABLE_FENCE_LANGUAGES,
  neutralizePluginSyntax,
} from '../../src/lib/plugin-syntax-gate';

type Token = ReturnType<MarkdownIt['parse']>[number];

const F3 = '```';
const DENIED = new Set<string>(EXECUTABLE_FENCE_LANGUAGES);
// Footnote-aware, like the HTML gate's parser (footnote definitions hold blocks).
const oracle = new MarkdownIt({ html: true }).use(footnote as unknown as PluginSimple);
const { unescapeAll } = oracle.utils;

function flatten(tokens: readonly Token[]): Token[] {
  return tokens.flatMap(token => [token, ...flatten(token.children ?? [])]);
}

interface Findings {
  fences: string[];
  inlineJs: string[];
  templateTags: boolean;
}

function findings(markdown: string): Findings {
  const tokens = flatten(oracle.parse(markdown, {}));
  return {
    fences: tokens
      .filter(token => token.type === 'fence')
      .map(token => (unescapeAll(token.info).trim().split(/\s+/)[0] ?? '').toLowerCase())
      .filter(lang => DENIED.has(lang)),
    inlineJs: tokens
      .filter(token => ['code_inline', 'fence', 'code_block'].includes(token.type))
      .map(token => token.content)
      .filter(content => content.trim().startsWith('$=')),
    templateTags: markdown.includes('<%'),
  };
}

const NONE: Findings = { fences: [], inlineJs: [], templateTags: false };

function isLive(f: Findings): boolean {
  return f.fences.length > 0 || f.inlineJs.length > 0 || f.templateTags;
}

/** A ChatGPT CodeMirror block whose header names the language (2026-03 DOM). */
function codeMirror(header: string, code = 'run()'): string {
  return `<pre><div><div class="flex items-center justify-between">
    <div class="flex items-center text-sm font-medium">${header}</div>
    <div><button aria-label="Copy"></button></div></div>
    <div><div class="cm-editor"><div class="cm-scroller"><div class="cm-content">
    <span>${code}</span></div></div></div></div></div></pre>`;
}

const pre = (cls: string, code = 'run()'): string =>
  `<pre><code class="${cls}">${code}</code></pre>`;

const EXECUTABLE_HTML: ReadonlyArray<[string, string]> = [
  ['dataviewjs class, top level', pre('language-dataviewjs')],
  ['dataviewjs class, in a <ul> item', `<ul><li>${pre('language-dataviewjs')}</li></ul>`],
  ['dataviewjs class, in an <ol> item', `<ol><li>${pre('language-dataviewjs')}</li></ol>`],
  [
    'dataviewjs class, in a nested list',
    `<ul><li>a<ul><li>b<ol><li>${pre('language-dataviewjs')}</li></ol></li></ul></li></ul>`,
  ],
  ['dataviewjs class, in a blockquote', `<blockquote>${pre('language-dataviewjs')}</blockquote>`],
  ['CodeMirror header js-engine', codeMirror('js-engine')],
  ['CodeMirror header DataviewJS', codeMirror('DataviewJS')],
  ['CodeMirror header with a character reference', codeMirror('dataview&amp;#106;s')],
  ['CodeMirror header datacorejsx', codeMirror('datacorejsx')],
  ['CodeMirror header meta-bind-js-view', codeMirror('meta-bind-js-view')],
  ['CodeMirror in a list item', `<ul><li>${codeMirror('js-engine')}</li></ul>`],
  ['text fence starting with $=', pre('language-text', '$=dv.pages().length')],
  ['inline code starting with $=', '<p>see <code>$=dv.current()</code></p>'],
  ['template tag in prose', '<p>title <% tp.file.title %></p>'],
  ['template tag in code', pre('language-js', '&lt;%* tR += 1 %&gt;')],
];

describe('plugin-syntax gate acceptance: page HTML', () => {
  it.each(EXECUTABLE_HTML)('%s is live without the gate', (_name, html) => {
    expect(isLive(findings(htmlToMarkdown(html)))).toBe(true);
  });

  it.each(EXECUTABLE_HTML)('%s is neutralised by the gate', (_name, html) => {
    expect(findings(neutralizePluginSyntax(htmlToMarkdown(html)))).toEqual(NONE);
  });

  it.each([
    ['language-js-engine class', pre('language-js-engine')],
    ['language-dataview&#106;s class', pre('language-dataview&amp;#106;s')],
  ])('regression guard: %s never yields a denylisted fence', (_name, html) => {
    expect(findings(htmlToMarkdown(html)).fences).toEqual([]);
    expect(findings(neutralizePluginSyntax(htmlToMarkdown(html))).fences).toEqual([]);
  });
});

describe('plugin-syntax gate acceptance: user Markdown kept verbatim', () => {
  it.each([
    ['plain', `${F3}dataviewjs\ndv.paragraph(1)\n${F3}`],
    ['encoded name', `${F3}dataview&#106;s\nx\n${F3}`],
    ['backslash-escaped name', `${F3}js\\-engine\nx\n${F3}`],
    ['encoded leading space', `${F3}&#32;dataviewjs\nx\n${F3}`],
    ['tilde fence in a list', `- ~~~datacorets\n  x\n  ~~~`],
  ])('%s', (_name, markdown) => {
    const kept = escapeUserText(markdown);
    expect(findings(kept).fences).toHaveLength(1);
    expect(findings(neutralizePluginSyntax(kept))).toEqual(NONE);
  });
});
