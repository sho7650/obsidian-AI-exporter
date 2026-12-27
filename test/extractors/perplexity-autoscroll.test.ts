/**
 * Perplexity auto-scroll (unmounted turns) integration tests — issue #532.
 *
 * Perplexity keeps one slot per question and per answer in a flat list, and
 * empties the slots that are far from the viewport. The fixture copies the DOM
 * and the scroll behaviour recorded in
 * docs/requirements/REQ-532-perplexity-unmounted-turns.md: which slots are
 * mounted at each position, and the snap back to the bottom that lasts until
 * the page sees an upward wheel event.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PerplexityExtractor } from '../../src/content/extractors/perplexity';
import {
  clearFixture,
  createPerplexityPillCitation,
  resetLocation,
  setPerplexitySessionLocation,
} from '../fixtures/dom-helpers';
import type { ExtractionResult, SyncSettings } from '../../src/lib/types';

const SLOT_HEIGHT = 400;
const VIEWPORT = 800;
/** How far outside the viewport a slot stays mounted, above and below it. */
const OVERSCAN = { above: 1200, below: 800 };

interface Slot {
  role: 'user' | 'assistant';
  /** One entry per content block; a measured slot always held exactly one. */
  blocks: string[];
  /** Other markup in the slot, such as a report card. */
  extra?: string;
}

/** A collapsed Deep Research card (issue #463). */
const REPORT_CARD =
  '<div><button aria-label="Open report" type="button"></button><div><div>Deep research report</div></div></div>';

const ask = (text: string): Slot => ({ role: 'user', blocks: [text] });
const answer = (...blocks: string[]): Slot => ({ role: 'assistant', blocks });

const FOUR_TURNS: Slot[] = [
  ask('Q1'),
  answer('A1'),
  ask('Q2'),
  answer('A2'),
  ask('Q3'),
  answer('A3'),
  ask('Q4'),
  answer('A4'),
];

function renderBlock(role: Slot['role'], html: string): string {
  return role === 'user'
    ? `<div class="group/user-bubble"><div class="bg-subtle rounded-2xl"><div data-renderer="lm"><p>${html}</p></div></div></div>`
    : `<div><div class="prose dark:prose-invert inline" data-renderer="lm"><p>${html}</p></div></div>`;
}

function renderSlotBody(slot: Slot): string {
  return slot.blocks.map(block => renderBlock(slot.role, block)).join('') + (slot.extra ?? '');
}

const REPORT_PANEL =
  '<aside><div class="prose dark:prose-invert max-w-none"><div class="prose dark:prose-invert inline"><h1>Report</h1></div></div></aside>';

interface ThreadOptions {
  /** Whether an upward wheel event stops the snap back to the bottom. */
  wheelReleases?: boolean;
  /** Keep every slot mounted, as on a short thread. */
  allMounted?: boolean;
  /** Markup after the thread, e.g. an open report panel. */
  after?: string;
  /** Omit the scroller's class, as if Perplexity had renamed it. */
  scrollerClass?: string;
}

interface Thread {
  scroller: HTMLElement;
  wheelEvents: () => number;
  /** Every scrollTop the extractor asked for. */
  writes: number[];
}

/** Give `scroller` a scroll range, snapping to the bottom until released. */
function installScrolling(
  scroller: HTMLElement,
  height: number,
  wheelReleases: boolean,
  onScroll: (scrollTop: number) => void
): Thread {
  const bottom = Math.max(0, height - VIEWPORT);
  const writes: number[] = [];
  let scrollTop = bottom;
  let released = false;
  let wheels = 0;

  scroller.addEventListener('wheel', event => {
    wheels++;
    if (wheelReleases && event.deltaY < 0) released = true;
  });
  Object.defineProperties(scroller, {
    clientHeight: { get: () => VIEWPORT, configurable: true },
    scrollHeight: { get: () => height, configurable: true },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        writes.push(value);
        scrollTop = released ? Math.max(0, Math.min(bottom, value)) : bottom;
        onScroll(scrollTop);
      },
      configurable: true,
    },
  });
  onScroll(scrollTop);
  return { scroller, wheelEvents: () => wheels, writes };
}

function mountThread(slots: Slot[], options: ThreadOptions = {}): Thread {
  const { wheelReleases = true, allMounted = false, after = '' } = options;
  const { scrollerClass = 'scrollable-container' } = options;
  const emptySlot =
    '<div class="w-full" style="min-height: 72px;"><div class="w-full flex flex-col"></div></div>';
  document.body.innerHTML = `<main><div class="${scrollerClass}" id="scroller"><div id="list">${emptySlot.repeat(slots.length)}</div></div></main>${after}`;
  const bodies = [...document.querySelectorAll('#list > div > div')];

  const isMounted = (index: number, scrollTop: number): boolean => {
    if (allMounted || index >= slots.length - 2) return true; // the last turn never unmounts
    const top = index * SLOT_HEIGHT;
    return (
      top + SLOT_HEIGHT > scrollTop - OVERSCAN.above && top < scrollTop + VIEWPORT + OVERSCAN.below
    );
  };

  return installScrolling(
    document.getElementById('scroller') as HTMLElement,
    slots.length * SLOT_HEIGHT,
    wheelReleases,
    scrollTop =>
      bodies.forEach((body, index) => {
        const mounted = isMounted(index, scrollTop);
        if (mounted === body.childElementCount > 0) return;
        body.innerHTML = mounted ? renderSlotBody(slots[index]) : '';
      })
  );
}

/** Text of a message without its footnote markers and definitions. */
function bodyText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('[data-footnote-def], [data-footnote-ref]').forEach(el => el.remove());
  return doc.body.textContent?.trim() ?? '';
}

function texts(result: ExtractionResult): string[] {
  return (result.data?.messages ?? []).map(message => bodyText(message.content));
}

function footnoteLabels(result: ExtractionResult): string[] {
  return (result.data?.messages ?? []).flatMap(message => {
    const doc = new DOMParser().parseFromString(message.content, 'text/html');
    return [...doc.querySelectorAll('[data-footnote-def]')].map(
      el => el.getAttribute('data-footnote-def') ?? ''
    );
  });
}

async function sync(overrides: Partial<SyncSettings> = {}): Promise<ExtractionResult> {
  const extractor = new PerplexityExtractor();
  extractor.applySettings({ enableAutoScroll: true, ...overrides } as SyncSettings);
  const promise = extractor.extract();
  await vi.runAllTimersAsync();
  return promise;
}

describe('PerplexityExtractor auto-scroll (issue #532)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setPerplexitySessionLocation('00000000-0000-4000-8000-000000000532');
  });

  afterEach(() => {
    vi.useRealTimers();
    clearFixture();
    resetLocation();
  });

  it('collects every turn in conversation order, off-screen ones included', async () => {
    mountThread(FOUR_TURNS);

    const result = await sync();

    expect(texts(result)).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4', 'A4']);
    expect(result.data?.messages.map(m => m.role)).toEqual(FOUR_TURNS.map(s => s.role));
    expect(result.data?.messages.map(m => m.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(result.warnings).toBeUndefined();
    expect(result.data?.truncated).toBeUndefined();
  });

  it('keeps both of two identical questions', async () => {
    mountThread([ask('continue'), answer('A1'), ask('continue'), ...FOUR_TURNS.slice(3)]);

    const result = await sync();

    expect(texts(result)).toEqual(['continue', 'A1', 'continue', 'A2', 'Q3', 'A3', 'Q4', 'A4']);
  });

  it('reports a partial capture when the page never stops snapping back', async () => {
    mountThread(FOUR_TURNS, { wheelReleases: false });

    const result = await sync({ scrollIdleTimeoutSec: 5, scrollMaxTimeoutSec: 30 });

    expect(texts(result)).toEqual(['A2', 'Q3', 'A3', 'Q4', 'A4']);
    expect(result.warnings).toEqual([expect.stringContaining('earlier messages may be missing')]);
    expect(result.data?.truncated).toBe(true);
  });

  it('warns about unloaded turns, without scrolling, when auto-scroll is off', async () => {
    const thread = mountThread(FOUR_TURNS);

    const result = await sync({ enableAutoScroll: false });

    expect(texts(result)).toEqual(['A2', 'Q3', 'A3', 'Q4', 'A4']);
    expect(result.warnings).toEqual([
      '3 messages are not loaded on the page and were not exported. Turn on Auto-scroll in Settings and sync again.',
    ]);
    expect(result.data?.truncated).toBe(true);
    expect(thread.writes).toEqual([]);
    expect(thread.wheelEvents()).toBe(0);
  });

  it('stays silent when auto-scroll is off and every turn is loaded', async () => {
    mountThread(FOUR_TURNS, { allMounted: true });

    const result = await sync({ enableAutoScroll: false });

    expect(texts(result)).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4', 'A4']);
    expect(result.warnings).toBeUndefined();
    expect(result.data?.truncated).toBeUndefined();
  });

  it('puts an open report last, once', async () => {
    mountThread(FOUR_TURNS, { after: REPORT_PANEL });

    const result = await sync();

    expect(texts(result)).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4', 'A4', 'Report']);
  });

  it('warns about a collapsed report whose turn is unloaded again by the end', async () => {
    const withCard = { ...answer('A3'), extra: REPORT_CARD };
    const { scroller } = mountThread(FOUR_TURNS.map((slot, i) => (i === 5 ? withCard : slot)));

    const result = await sync();

    expect(scroller.textContent).not.toContain('Deep research report');
    expect(texts(result)).toEqual(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4', 'A4']);
    expect(result.warnings).toEqual([
      expect.stringContaining('1 Deep Research report in this conversation is collapsed'),
    ]);
  });

  it('gives footnotes of different answers different labels', async () => {
    const cited = (n: number): Slot =>
      answer(`A${n}${createPerplexityPillCitation(`https://example.com/${n}`, 'example')}`);
    mountThread(FOUR_TURNS.map((slot, i) => (i === 1 ? cited(1) : i === 7 ? cited(4) : slot)));

    const result = await sync();

    expect(footnoteLabels(result)).toHaveLength(2);
    expect(new Set(footnoteLabels(result)).size).toBe(2);
  });

  it.each([true, false])(
    'reads a page without slots once, as before (auto-scroll %s)',
    async enableAutoScroll => {
      const flat = [ask('same'), answer('A1'), ask('same'), answer('A2')];
      document.body.innerHTML = `<div class="scrollable-container" id="scroller"><div>${flat.map(renderSlotBody).join('')}</div></div>`;
      const scroller = document.getElementById('scroller') as HTMLElement;
      const thread = installScrolling(scroller, 5000, true, () => undefined);

      const result = await sync({ enableAutoScroll });

      expect(texts(result)).toEqual(['same', 'A1', 'same', 'A2']);
      expect(result.warnings).toBeUndefined();
      expect(thread.writes).toEqual([]);
      expect(thread.wheelEvents()).toBe(0);
    }
  );

  it('keeps every block of an answer that shares one slot', async () => {
    const cite = (n: number): string =>
      createPerplexityPillCitation(`https://example.com/${n}`, 'example');
    const split = answer(`first${cite(1)}`, `second${cite(2)}`);
    mountThread([FOUR_TURNS[0], split, ...FOUR_TURNS.slice(2)]);

    const result = await sync();

    expect(texts(result)).toEqual(['Q1', 'first', 'second', 'Q2', 'A2', 'Q3', 'A3', 'Q4', 'A4']);
    expect(footnoteLabels(result)).toHaveLength(2);
    expect(new Set(footnoteLabels(result)).size).toBe(2);
  });

  it('does not advise turning auto-scroll on when it already is', async () => {
    mountThread(FOUR_TURNS, { scrollerClass: 'renamed' });

    const result = await sync();

    expect(result.warnings).toEqual([
      '3 messages are not loaded on the page and were not exported.',
    ]);
    expect(result.data?.truncated).toBe(true);
  });

  it('never merges turns that turn up outside the slots mid-scroll', async () => {
    const { scroller } = mountThread(FOUR_TURNS);
    // On release the page also mounts two identical questions with no slot.
    scroller.addEventListener('wheel', () => {
      const stray = document.createElement('div');
      stray.innerHTML = renderSlotBody(ask('stray')).repeat(2);
      scroller.append(stray);
    });

    const result = await sync();

    expect(texts(result).filter(text => text === 'stray')).toHaveLength(2);
    expect(texts(result).filter(text => text !== 'stray')).toEqual([
      'Q1',
      'A1',
      'Q2',
      'A2',
      'Q3',
      'A3',
      'Q4',
      'A4',
    ]);
  });
});
