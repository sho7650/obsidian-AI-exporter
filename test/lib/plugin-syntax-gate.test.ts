/**
 * Plugin-syntax gate (DES-020 §3.0, C2): page-derived content never reaches a
 * note as syntax an Obsidian plugin executes on render.
 *
 * The oracle is a markdown-it instance defined HERE. It reads a fence's
 * language the way a renderer does (decode the info string, trim, take the
 * first word), so the gate is never graded by its own decoding.
 */
import { describe, it, expect } from 'vitest';
import MarkdownIt, { type PluginSimple } from 'markdown-it';
import footnote from 'markdown-it-footnote';
import {
  EXECUTABLE_FENCE_LANGUAGES,
  neutralizePluginSyntax,
  neutralizeTemplateTags,
} from '../../src/lib/plugin-syntax-gate';

type Token = ReturnType<MarkdownIt['parse']>[number];

const ZWSP = '\u200B';
const F3 = '```';
const DENIED = new Set<string>(EXECUTABLE_FENCE_LANGUAGES);

// Footnote-aware, like the HTML gate's parser: a footnote definition holds
// block content, fences included, and Obsidian renders it.
const oracle = new MarkdownIt({ html: true }).use(footnote as unknown as PluginSimple);
const { unescapeAll } = oracle.utils;

/** The language a renderer gives a fence: decoded, trimmed, first word. */
function renderedLanguage(info: string): string {
  return (unescapeAll(info).trim().split(/\s+/)[0] ?? '').toLowerCase();
}

function flatten(tokens: readonly Token[]): Token[] {
  return tokens.flatMap(token => [token, ...flatten(token.children ?? [])]);
}

/** Fence languages in `markdown` that a denylisted processor would claim. */
function liveFences(markdown: string): string[] {
  return flatten(oracle.parse(markdown, {}))
    .filter(token => token.type === 'fence')
    .map(token => renderedLanguage(token.info))
    .filter(lang => DENIED.has(lang));
}

/** Code elements Dataview would evaluate as inline JS (trimmed text starts with `$=`). */
function liveInlineJs(markdown: string): string[] {
  return flatten(oracle.parse(markdown, {}))
    .filter(token => ['code_inline', 'fence', 'code_block'].includes(token.type))
    .map(token => token.content)
    .filter(content => content.trim().startsWith('$='));
}

function fence(info: string, body = 'x', run = F3): string {
  return `${run}${info}\n${body}\n${run}`;
}

describe('EXECUTABLE_FENCE_LANGUAGES', () => {
  it('pins the denylist (DES-020 Q12 and O3)', () => {
    expect([...EXECUTABLE_FENCE_LANGUAGES]).toEqual([
      'dataviewjs',
      'js-engine',
      'datacorejs',
      'datacorejsx',
      'datacorets',
      'datacoretsx',
      'meta-bind-js-view',
    ]);
  });
});

describe('neutralizePluginSyntax: fence languages', () => {
  it.each(EXECUTABLE_FENCE_LANGUAGES)('renames a %s fence with a text- prefix', lang => {
    expect(liveFences(fence(lang))).toEqual([lang]);
    const out = neutralizePluginSyntax(fence(lang));
    expect(out).toBe(fence(`text-${lang}`));
    expect(liveFences(out)).toEqual([]);
  });

  it.each([
    ['upper case', 'DataviewJS', 'text-DataviewJS'],
    ['tilde fence', '~~~dataviewjs', '~~~text-dataviewjs'],
    ['long backtick run', '````js-engine', '````text-js-engine'],
    ['space before the info', '``` dataviewjs', '``` text-dataviewjs'],
    ['attributes after a space', '```dataviewjs {.a}', '```text-dataviewjs {.a}'],
    ['attributes joined', '```dataviewjs{.a}', '```text-dataviewjs{.a}'],
    ['more info words', '```js-engine extra words', '```text-js-engine extra words'],
  ])('renames the opener: %s', (_name, line, expected) => {
    const opener = line.startsWith('`') || line.startsWith('~') ? line : `${F3}${line}`;
    const want =
      expected.startsWith('`') || expected.startsWith('~') ? expected : `${F3}${expected}`;
    expect(neutralizePluginSyntax(`${opener}\nx`)).toBe(`${want}\nx`);
  });

  it.each([
    ['blockquote', '> '],
    ['nested blockquote', '> > '],
    ['blockquote without space', '>'],
    ['bullet -', '- '],
    ['bullet +', '+ '],
    ['bullet *', '* '],
    ['ordered 1.', '1. '],
    ['ordered 1)', '1) '],
    ['nine-digit ordered', '123456789. '],
    ['Turndown list item', '-   '],
    ['list continuation, 4 spaces', '    '],
    ['list continuation, 6 spaces', '      '],
    ['tab', '\t'],
    ['list in a callout', '> - '],
    ['nested list in a callout', '> - 1. '],
    ['indented list in nested quotes', '>   > * '],
    ['footnote definition', '[^a]: '],
    ['footnote definition, long label', '[^note-1_x]: '],
    ['footnote definition, tab', '[^a]:\t'],
    ['footnote definition, no space', '[^a]:'],
    ['footnote definition in a callout', '> [^a]: '],
    ['footnote definition in a list item', '- [^a]: '],
  ])('renames an opener behind a container prefix: %s', (_name, prefix) => {
    const line = `${prefix}${F3}dataviewjs`;
    expect(neutralizePluginSyntax(line)).toBe(`${prefix}${F3}text-dataviewjs`);
  });

  it.each([
    'dataview&#106;s',
    'js&#45;engine',
    'DataviewJ&#x53;',
    'js\\-engine',
    'datacore&#x6A;sx',
    'meta-bind-js&#45;view',
    '&#32;dataviewjs',
    'dataviewjs&#32;extra',
    'js-engine&#9;extra',
    'dataviewjs&#10;',
  ])('neutralises a language that is denylisted only after decoding: %s', info => {
    const before = fence(info);
    expect(liveFences(before)).toHaveLength(1);
    const out = neutralizePluginSyntax(before);
    expect(liveFences(out)).toEqual([]);
    expect(out.split('\n')[0]).toBe(`${F3}text-${info}`);
  });

  it.each([
    'dataview',
    'javascript',
    'js',
    'dataviewjsx',
    'text-dataviewjs',
    'jsengine',
    'meta-bind',
    '',
    '{dataviewjs}',
  ])('leaves a fence it does not deny alone: %j', info => {
    expect(neutralizePluginSyntax(fence(info))).toBe(fence(info));
  });

  it.each([
    ['top level', `[^a]: ${F3}dataviewjs\n    dv.paragraph(1)\n\nsee[^a]`],
    ['in a callout', `> [!NOTE] Claude\n> [^a]: ${F3}dataviewjs\n>     dv.paragraph(1)\n\nx[^a]`],
    ['in a list item', `- [^a]: ~~~js-engine\n      return 1\n\nx[^a]`],
  ])('renames a fence that opens a footnote definition: %s', (_name, text) => {
    expect(liveFences(text)).toHaveLength(1);
    expect(liveFences(neutralizePluginSyntax(text))).toEqual([]);
  });

  it('leaves a bracket that is not a footnote label alone', () => {
    const text = `[a]: ${F3}dataviewjs\n[^a] ${F3}dataviewjs\n[^a`;
    expect(neutralizePluginSyntax(text)).toBe(text);
  });

  it('leaves Dataview DQL inline queries alone (Q12)', () => {
    const text = 'Today is `= this.file.name` and `=date(today)`.';
    expect(neutralizePluginSyntax(text)).toBe(text);
  });

  it('also renames a line that only looks like an opener (over-matching is the safe side)', () => {
    const body = `${F3}markdown\n${F3}dataviewjs\n${F3}`;
    expect(neutralizePluginSyntax(body)).toBe(`${F3}markdown\n${F3}text-dataviewjs\n${F3}`);
  });

  it('leaves the closing fence and the code unchanged', () => {
    const out = neutralizePluginSyntax(fence('dataviewjs', 'dv.paragraph(1)\n```not-a-close'));
    expect(out).toBe(fence('text-dataviewjs', 'dv.paragraph(1)\n```not-a-close'));
  });
});

describe('neutralizePluginSyntax: Dataview inline JS ($=)', () => {
  it.each([
    ['inline code', '`$=dv.current().file.name`', `\`$${ZWSP}=dv.current().file.name\``],
    ['inline code after spaces', '` $=1`', `\` $${ZWSP}=1\``],
    ['prose', 'cost $= 5', `cost $${ZWSP}= 5`],
    ['several on a line', '`$=a` `$=b`', `\`$${ZWSP}=a\` \`$${ZWSP}=b\``],
  ])('breaks $= in %s', (_name, text, expected) => {
    expect(neutralizePluginSyntax(text)).toBe(expected);
    expect(liveInlineJs(neutralizePluginSyntax(text))).toEqual([]);
  });

  it('breaks $= as the first line of a text fence (inlineQueriesInCodeblocks)', () => {
    const text = fence('text', '$=dv.pages().length');
    expect(liveInlineJs(text)).toHaveLength(1);
    const out = neutralizePluginSyntax(text);
    expect(out).toBe(fence('text', `$${ZWSP}=dv.pages().length`));
    expect(liveInlineJs(out)).toEqual([]);
  });
});

describe('neutralizePluginSyntax: Templater tags (<%)', () => {
  it.each([
    '<% tp.file.title %>',
    '<%* tR += 1 %>',
    '<%+ tp.date.now() %>',
    '<%_ x _%>',
    '<%- x -%>',
  ])('breaks %s wherever it is', tag => {
    const text = `prose ${tag}\n\`${tag}\`\n${fence('js', tag)}`;
    const out = neutralizePluginSyntax(text);
    expect(out).not.toContain('<%');
    expect(out).toBe(text.split('<%').join(`<${ZWSP}%`));
  });
});

describe('neutralizePluginSyntax: fromLine', () => {
  const existing = [fence('dataviewjs'), '`$=1`', '<% x %>'].join('\n');
  const tail = [fence('js-engine'), '`$=2`', '<% y %>'].join('\n');

  it('leaves lines before fromLine byte-identical and gates the rest', () => {
    const joined = `${existing}\n\n${tail}`;
    const from = existing.split('\n').length + 1;
    const out = neutralizePluginSyntax(joined, { fromLine: from });
    expect(out.startsWith(`${existing}\n\n`)).toBe(true);
    expect(out.slice(existing.length + 2)).toBe(neutralizePluginSyntax(tail));
  });

  it('counts lone CR and CRLF as line breaks, like the HTML gate', () => {
    const joined = `<% a %>\r<% b %>\r\n<% c %>`;
    expect(neutralizePluginSyntax(joined, { fromLine: 2 })).toBe(
      `<% a %>\r<% b %>\r\n<${ZWSP}% c %>`
    );
  });
});

describe('neutralizePluginSyntax: properties', () => {
  const corpus = [
    fence('dataviewjs'),
    `> - ${F3}DataviewJ&#x53;`,
    '`$=x` and <%* y %>',
    fence('text', '$=z'),
    'plain text',
  ].join('\n\n') + '\r<% cr %>\r\n`$=crlf`';

  it('is idempotent', () => {
    const once = neutralizePluginSyntax(corpus);
    expect(neutralizePluginSyntax(once)).toBe(once);
  });

  it('returns a body without plugin syntax unchanged', () => {
    const text = `# Title\n\n> [!NOTE] Claude\n> ${F3}python\n> print(1)\n> ${F3}`;
    expect(neutralizePluginSyntax(text)).toBe(text);
  });

  it('keeps the line structure', () => {
    const breaks = (text: string): string[] => text.match(/\r\n?|\n/g) ?? [];
    expect(breaks(neutralizePluginSyntax(corpus))).toEqual(breaks(corpus));
  });

  it('runs in linear time on a long adversarial container prefix (R4)', () => {
    const prefix = '> - '.repeat(50_000) + '[^a]: '.repeat(20_000) + ' '.repeat(50_000);
    const lines = [
      `${prefix}${F3}dataviewjs`,
      prefix,
      `${'$'.repeat(100_000)}=`,
      '<'.repeat(100_000),
    ];
    const started = performance.now();
    const out = neutralizePluginSyntax(lines.join('\n'));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(out.split('\n')[0]).toBe(`${prefix}${F3}text-dataviewjs`);
  });
});

describe('neutralizeTemplateTags', () => {
  it('breaks every template tag in a frontmatter value', () => {
    expect(neutralizeTemplateTags('Plan <% tp.x %> and <%* y %>')).toBe(
      `Plan <${ZWSP}% tp.x %> and <${ZWSP}%* y %>`
    );
  });

  it('leaves fences and $= alone: they cannot run from a frontmatter value', () => {
    expect(neutralizeTemplateTags('```dataviewjs $=1')).toBe('```dataviewjs $=1');
  });

  it('returns a value without tags unchanged', () => {
    expect(neutralizeTemplateTags('A 100% <b> title')).toBe('A 100% <b> title');
  });
});
