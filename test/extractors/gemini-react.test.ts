/**
 * Gemini's React page (issue #664, ADR-055). Requirement numbers refer to
 * docs/requirements/REQ-664-gemini-react-page.md.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { GeminiExtractor } from '../../src/content/extractors/gemini';
import { htmlToMarkdown } from '../../src/content/markdown';
import {
  clearFixture,
  createGeminiConversationDOM,
  loadFixture,
  resetLocation,
  setGeminiLocation,
} from '../fixtures/dom-helpers';
import {
  codeBlock,
  exchange,
  LIST_REPLY,
  mermaidBlock,
  mountReactPage,
  renderConversation,
  renderPage,
  type Exchange,
  type MountOptions,
} from '../fixtures/gemini-react';
import type { ExtractionResult, SyncSettings } from '../../src/lib/types';

const PAIRING_WARNING = /missing a question or an answer/;

function range(from: number, to: number): Exchange[] {
  return Array.from({ length: to - from + 1 }, (_, i) => exchange(from + i));
}

function expectedTexts(from: number, to: number): string[] {
  return range(from, to).flatMap((_, i) => [`Q${from + i}`, `A${from + i}`]);
}

function texts(result: ExtractionResult): string[] {
  return (result.data?.messages ?? []).map(m =>
    m.role === 'user' ? m.content : htmlToMarkdown(m.content).trim()
  );
}

async function run(
  exchanges: Exchange[],
  settings: Partial<SyncSettings> = {},
  options: MountOptions = {}
): Promise<ExtractionResult> {
  mountReactPage(exchanges, options);
  const extractor = new GeminiExtractor();
  extractor.applySettings(settings as SyncSettings);
  const promise = extractor.extract();
  await vi.runAllTimersAsync();
  return promise;
}

/** The Markdown of a single reply. */
async function replyMarkdown(reply: string): Promise<string> {
  return texts(await run([exchange(1, { reply })]))[1];
}

function expectComplete(result: ExtractionResult): void {
  expect(result.success).toBe(true);
  expect(result.warnings).toBeUndefined();
  expect(result.data?.truncated).toBeUndefined();
}

describe('GeminiExtractor on the React page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setGeminiLocation('0123456789abcdef');
    document.title = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    clearFixture();
    resetLocation();
  });

  const AUTO_SCROLL = [
    ['off', { enableAutoScroll: false }],
    ['on', { enableAutoScroll: true }],
  ] as const;

  describe('messages (requirements 1 and 2)', () => {
    it.each(AUTO_SCROLL)('returns every message in order, auto-scroll %s', async (_, settings) => {
      const result = await run(range(1, 3), settings);

      expect(texts(result)).toEqual(expectedTexts(1, 3));
      expect(result.data?.messages.map(m => m.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
        'user',
        'assistant',
      ]);
      expect(result.data?.messages.map(m => m.index)).toEqual([0, 1, 2, 3, 4, 5]);
      expectComplete(result);
    });

    it.each(AUTO_SCROLL)('keeps two equal questions, auto-scroll %s', async (_, settings) => {
      const result = await run([exchange(1), exchange(2, { prompt: ['Q1'] })], settings);

      expect(texts(result)).toEqual(['Q1', 'A1', 'Q1', 'A2']);
    });

    it.each(AUTO_SCROLL)(
      'keeps every message when exchanges carry no id, auto-scroll %s',
      async (_, settings) => {
        const result = await run(
          range(1, 3).map(e => ({ ...e, id: null })),
          settings
        );

        expect(texts(result)).toEqual(expectedTexts(1, 3));
        expectComplete(result);
      }
    );

    it('keeps every message when one id wraps the whole conversation', async () => {
      const exchanges = range(1, 2).map(e => ({ ...e, id: null }));
      document.body.innerHTML = renderPage(`<div id="all">${renderConversation(exchanges)}</div>`);

      const messages = new GeminiExtractor().extractMessages();

      expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(new Set(messages.map(m => m.id)).size).toBe(4);
    });

    it('keeps typed line breaks and markup characters, without button text', async () => {
      const result = await run([
        exchange(1, { prompt: ['first &lt;b&gt;line&lt;/b&gt;', 'second **line**', 'a<br>b'] }),
      ]);

      expect(texts(result)[0]).toBe('first <b>line</b>\nsecond **line**\na\nb');
    });

    it('reads the question from its section when the content marker is gone', async () => {
      document.body.innerHTML = renderPage(renderConversation([exchange(1)]));
      document.querySelector('[data-testid="user-prompt-content"]')!.removeAttribute('data-testid');

      expect(new GeminiExtractor().extractMessages()[0].content).toBe('Q1');
    });

    it('reads the answer without the action bar when the body marker is gone', async () => {
      document.body.innerHTML = renderPage(renderConversation([exchange(1)]));
      document
        .querySelector('[data-model-response-turn-id]')!
        .removeAttribute('data-model-response-turn-id');

      const reply = new GeminiExtractor().extractMessages()[1];
      expect(htmlToMarkdown(reply.content).trim()).toBe('A1');
    });
  });

  describe('reply body (requirements 3, 4 and 5)', () => {
    it('drops drawn list numbers and button text around lists and tables', async () => {
      const markdown = await replyMarkdown(LIST_REPLY);

      expect(markdown).toMatch(/^3\.\s+third step$/m);
      expect(markdown).toMatch(/^4\.\s+fourth step$/m);
      expect(markdown).toMatch(/^-\s+outer$/m);
      expect(markdown).toMatch(/^\s+-\s+inner$/m);
      expect(markdown).toContain('| Name | Value |\n| --- | --- |\n| alpha | 10 |');
      expect(markdown).not.toMatch(/more|horiz|sort/);
    });

    it('keeps code verbatim under its language', async () => {
      const code = 'if a &lt; b:\n    <span>print</span>("1. x")\n';

      const markdown = await replyMarkdown(`<p>before</p>${codeBlock('Python', code)}`);

      expect(markdown).toBe('before\n\n```python\nif a < b:\n    print("1. x")\n```');
    });

    it.each([
      ['C++', 'cpp'],
      ['C#', 'csharp'],
      ['JavaScript', 'javascript'],
      ['Some Language!', ''],
      ['', ''],
    ])('maps the label %j to the fence language %j', async (label, language) => {
      expect(await replyMarkdown(codeBlock(label, 'x'))).toBe(`\`\`\`${language}\nx\n\`\`\``);
    });

    it('keeps inline and display math', async () => {
      const markdown = await replyMarkdown(
        '<p>sum <span class="math-inline" data-math="a+b"><span aria-hidden="true">a+b</span></span></p>' +
          '<div class="math-block" data-math="x^2"><span aria-hidden="true">x2</span></div>'
      );

      expect(markdown).toContain('sum $a+b$');
      expect(markdown).toContain('$$\nx^2\n$$');
    });

    it('saves a Mermaid diagram as code when its source is on the page', async () => {
      const markdown = await replyMarkdown(mermaidBlock('flowchart LR\n  A--&gt;B'));

      expect(markdown).toBe('```mermaid\nflowchart LR\n  A-->B\n```');
    });

    it('leaves one line for a Mermaid diagram without source, and no data: image', async () => {
      const markdown = await replyMarkdown(`<p>before</p>${mermaidBlock(null)}<p>after</p>`);

      expect(markdown).toBe(
        'before\n\nMermaid diagram (source not available on the page)\n\nafter'
      );
    });

    it('does not change the page', async () => {
      mountReactPage([
        exchange(1, { reply: LIST_REPLY + codeBlock('Python', 'x') + mermaidBlock(null) }),
      ]);
      const before = document.body.innerHTML;

      await new GeminiExtractor().extract();

      expect(document.body.innerHTML).toBe(before);
    });
  });

  describe('long conversations (requirement 6)', () => {
    const settings = { enableAutoScroll: true };

    it('collects exchanges the page evicts while scrolling', async () => {
      const result = await run(range(1, 12), settings, { windowSize: 3, range: 6000 });

      expect(texts(result)).toEqual(expectedTexts(1, 12));
      expectComplete(result);
    });

    it('recognises evicted exchanges by the id on the answer when the wrapper has none', async () => {
      const exchanges = range(1, 8).map(e => ({ ...e, hideWrapperId: true }));

      const result = await run(exchanges, settings, { windowSize: 3, range: 4000 });

      expect(texts(result)).toEqual(expectedTexts(1, 8));
      expectComplete(result);
    });

    it('does not scroll when turns cannot be recognised again', async () => {
      const scroller = mountReactPage(
        range(1, 3).map(e => ({ ...e, id: null })),
        { range: 4000 }
      );
      const extractor = new GeminiExtractor();
      extractor.applySettings(settings as SyncSettings);

      expect(texts(await extractor.extract())).toEqual(expectedTexts(1, 3));
      expect(scroller.scrollTop).toBe(4000);
    });

    it.each<[string, MountOptions]>([
      [
        'one second after reaching the top',
        { range: 3000, olderAfterMs: [{ ms: 1000, exchange: exchange(3) }] },
      ],
      [
        'one second after opening a conversation that fits the viewport',
        { range: 0, olderAfterMs: [{ ms: 1000, exchange: exchange(3) }] },
      ],
      [
        'in three batches while the view rests at the top',
        {
          range: 3000,
          olderAfterMs: [
            { ms: 1800, exchange: exchange(3) },
            { ms: 3600, exchange: exchange(2) },
            { ms: 5400, exchange: exchange(1) },
          ],
        },
      ],
    ])('waits for older exchanges that arrive %s', async (_, options) => {
      const first = 4 - (options.olderAfterMs?.length ?? 0);

      const result = await run(range(4, 5), settings, options);

      expect(texts(result)).toEqual(expectedTexts(first, 5));
      expectComplete(result);
    });

    it('warns and marks the capture partial when the page will not scroll up', async () => {
      const result = await run(
        range(1, 6),
        { ...settings, scrollIdleTimeoutSec: 5, scrollMaxTimeoutSec: 30 },
        { windowSize: 2, range: 6000, stuck: true }
      );

      expect(texts(result)).toEqual(expectedTexts(5, 6));
      expect(result.warnings?.join()).toContain('earlier messages may be missing');
      expect(result.data?.truncated).toBe(true);
    });
  });

  describe('missing halves (requirement 7)', () => {
    const missing: Array<[string, Partial<Exchange>, string[]]> = [
      ['question', { prompt: null }, ['Q1', 'A1', 'A2', 'Q3', 'A3']],
      ['answer', { reply: null }, ['Q1', 'A1', 'Q2', 'Q3', 'A3']],
      ['answer text', { reply: '<div> </div>' }, ['Q1', 'A1', 'Q2', 'Q3', 'A3']],
    ];
    const cases = missing.flatMap(([what, overrides, expected]) =>
      AUTO_SCROLL.map(([mode, settings]) => ({ what, mode, overrides, expected, settings }))
    );

    it.each(cases)(
      'warns about a missing $what, auto-scroll $mode',
      async ({ overrides, expected, settings }) => {
        const result = await run([exchange(1), exchange(2, overrides), exchange(3)], settings);

        expect(texts(result)).toEqual(expected);
        expect(result.warnings).toHaveLength(1);
        expect(result.warnings?.[0]).toMatch(PAIRING_WARNING);
        expect(result.warnings?.[0].includes('Turn on Auto-scroll')).toBe(
          !settings.enableAutoScroll
        );
        expect(result.data?.truncated).toBe(true);
      }
    );

    it('accepts a latest question that has no answer yet', async () => {
      const result = await run([exchange(1), exchange(2, { reply: null })]);

      expect(texts(result)).toEqual(['Q1', 'A1', 'Q2']);
      expectComplete(result);
    });

    it('accepts a question without text, such as an attachment alone', async () => {
      const result = await run([exchange(1, { prompt: [] }), exchange(2)]);

      expect(texts(result)).toEqual(['A1', 'Q2', 'A2']);
      expectComplete(result);
    });

    it('accepts an answer that is only an image', async () => {
      const result = await run([
        exchange(1, { reply: '<img alt="pic" src="https://example.com/a.png">' }),
        exchange(2),
      ]);

      expectComplete(result);
    });

    it('reports both reasons when the pass also ran into a deadline', async () => {
      const result = await run(
        [exchange(1), exchange(2, { prompt: null }), exchange(3)],
        { enableAutoScroll: true, scrollIdleTimeoutSec: 5, scrollMaxTimeoutSec: 30 },
        { windowSize: 2, range: 6000, stuck: true }
      );

      const warnings = result.warnings?.join() ?? '';
      expect(warnings).toContain('earlier messages may be missing');
      expect(warnings).toMatch(PAIRING_WARNING);
    });
  });

  describe('title (requirement 8)', () => {
    it('uses the chat name in document.title', async () => {
      document.title = 'Tea notes - Google Gemini';
      expect((await run([exchange(1)])).data?.title).toBe('Tea notes');
    });

    it('falls back to the first line of the first question', async () => {
      document.title = 'Google Gemini';
      const result = await run([exchange(1, { prompt: ['first line', 'second line'] })]);
      expect(result.data?.title).toBe('first line');
    });
  });

  it('starts each extraction with a clean pairing record', async () => {
    mountReactPage([exchange(1), exchange(2, { prompt: null }), exchange(3)]);
    const extractor = new GeminiExtractor();
    expect((await extractor.extract()).data?.truncated).toBe(true);

    mountReactPage(range(1, 3));
    expectComplete(await extractor.extract());
  });

  it('still reads the Angular page the old way (requirement 10)', async () => {
    const html = createGeminiConversationDOM([
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: '<p>old answer</p>' },
    ]);
    loadFixture(html);

    expect(texts(await new GeminiExtractor().extract())).toEqual(['old question', 'old answer']);
  });
});
