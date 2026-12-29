/**
 * Reader for Gemini's React page (issue #664, ADR-055).
 *
 * Google serves this page to some accounts instead of the Angular one.
 * GeminiExtractor decides which page it is on and hands the reading to
 * {@link ReactTranscript}; nothing here touches the live DOM.
 */

import { sanitizeHtml } from '../../lib/sanitize';
import type { HarvestEntry } from '../../lib/scroll-accumulate';
import type { ConversationMessage } from '../../lib/types';
import { GEMINI_REACT_SELECTORS as REACT } from './selectors/gemini-react';

const TURNS = `${REACT.userQuery}, ${REACT.modelResponse}`;

const REPLY_ID_ATTRIBUTE = 'data-model-response-turn-id';

/** Stands in for a diagram the page only holds as a rendered picture. */
const MERMAID_WITHOUT_SOURCE = 'Mermaid diagram (source not available on the page)';

/** Header labels whose fence language is not simply the label in lower case. */
const FENCE_LANGUAGES: Readonly<Record<string, string>> = { 'c++': 'cpp', 'c#': 'csharp' };

/** Whether this is the React page with at least one turn rendered. */
export function isReactPage(): boolean {
  return document.querySelector(TURNS) !== null;
}

// ========== Question ==========

/** The question as typed: one line per typed line, blank lines dropped. */
function readPrompt(section: Element): string {
  const copy = (section.querySelector(REACT.promptContent) ?? section).cloneNode(true) as Element;
  copy.querySelectorAll(`${REACT.turnActions}, ${REACT.drawnParts}`).forEach(el => el.remove());
  copy.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
  copy.querySelectorAll('p').forEach(p => p.append('\n'));
  return (copy.textContent ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
}

// ========== Answer ==========

function fenceLanguage(label: string): string {
  const name = label.trim().toLowerCase();
  return FENCE_LANGUAGES[name] ?? (/^\w+$/.test(name) ? name : '');
}

/** The `<pre><code class="language-…">` shape the Turndown rule reads. */
function createCodeElement(source: string, language: string): HTMLElement {
  const pre = document.createElement('pre');
  const code = document.createElement('code');
  if (language) code.className = `language-${language}`;
  code.textContent = source;
  pre.append(code);
  return pre;
}

function replaceMermaid(block: Element): void {
  const source = block.querySelector(REACT.codeContent)?.textContent;
  if (source) {
    block.replaceWith(createCodeElement(source, 'mermaid'));
    return;
  }
  const line = document.createElement('p');
  line.textContent = MERMAID_WITHOUT_SOURCE;
  block.replaceWith(line);
}

/** Drop the header, whose label is the only place the language is written. */
function replaceCodeBlock(block: Element): void {
  const code = block.querySelector(REACT.codeContent);
  if (!code) return;
  const header = block.querySelector(REACT.codeHeader);
  header?.querySelectorAll('button').forEach(button => button.remove());
  block.replaceWith(
    createCodeElement(code.textContent ?? '', fenceLanguage(header?.textContent ?? ''))
  );
}

/**
 * The answer's HTML without page chrome, or '' when it holds neither text nor
 * an image. Cleaned on a copy and before sanitizing, which strips the `data-*`
 * marks that identify the chrome.
 */
function readReply(section: Element): string {
  const copy = (section.querySelector(REACT.replyBody) ?? section).cloneNode(true) as Element;
  copy.querySelectorAll(REACT.turnActions).forEach(el => el.remove());
  copy.querySelectorAll(REACT.mermaidBlock).forEach(replaceMermaid);
  copy.querySelectorAll(REACT.codeBlock).forEach(replaceCodeBlock);
  // Not `[aria-hidden]` as a whole: rendered math is hidden that way too.
  copy.querySelectorAll(REACT.drawnParts).forEach(el => el.remove());
  const hasContent = Boolean(copy.textContent?.trim()) || copy.querySelector('img') !== null;
  return hasContent ? sanitizeHtml(copy.innerHTML) : '';
}

// ========== Exchanges ==========

/** What a pass has seen of one exchange, over every window. */
interface ExchangeRecord {
  hasQuestion: boolean;
  hasAnswer: boolean;
  isLatest: boolean;
}

function holdsOneQuestion(element: Element): boolean {
  return element.querySelectorAll(REACT.userQuery).length <= 1;
}

/**
 * The page's own id for the exchange a section belongs to: the id of its
 * wrapper, or the same id read off the answer (`r_<id>`). Null when the page
 * gives neither, or when the element covers more than one exchange.
 */
function pageExchangeId(section: Element): string | null {
  const owner = section.parentElement?.closest('article [id]');
  if (owner?.id && holdsOneQuestion(owner)) return owner.id;

  const holder = section.parentElement;
  if (!holder || !holdsOneQuestion(holder)) return null;
  const turnId = holder.querySelector(REACT.replyBody)?.getAttribute(REPLY_ID_ATTRIBUTE);
  return turnId ? turnId.replace(/^r_/, '') : null;
}

/**
 * Whether every mounted turn can be recognised again after the page removes and
 * re-creates its element. Without that, scrolling would collect it repeatedly.
 */
export function hasStableIds(): boolean {
  return [...document.querySelectorAll(TURNS)].every(turn => pageExchangeId(turn) !== null);
}

/**
 * Collects the turns of one extraction. The page may be read once or once per
 * scroll window; either way each turn keeps its key.
 */
export class ReactTranscript {
  private readonly exchanges = new Map<string, ExchangeRecord>();
  private readonly fallbackIds = new WeakMap<Element, string>();
  private fallbackCount = 0;

  /** The turns mounted right now, in document order. */
  harvest(): HarvestEntry<ConversationMessage>[] {
    const occurrences = new Map<string, number>();
    const entries: HarvestEntry<ConversationMessage>[] = [];

    document.querySelectorAll(TURNS).forEach(section => {
      const role = section.matches(REACT.userQuery) ? 'user' : 'assistant';
      const content = role === 'user' ? readPrompt(section) : readReply(section);
      const exchange = this.exchangeId(section);
      this.record(exchange, section, role, content);
      if (!content) return;

      // A second answer in the same exchange must not replace the first.
      const base = `${role}-${exchange}`;
      const nth = occurrences.get(base) ?? 0;
      occurrences.set(base, nth + 1);
      const key = nth === 0 ? base : `${base}-${nth}`;
      const htmlContent = role === 'assistant' ? { htmlContent: content } : {};
      const index = entries.length;
      entries.push({ key, value: { id: key, role, content, ...htmlContent, index } });
    });
    return entries;
  }

  /**
   * How many exchanges lack their question or their answer. The newest one may
   * still be waiting for its answer, so that alone does not count.
   */
  countIncomplete(): number {
    return [...this.exchanges.values()].filter(
      ({ hasQuestion, hasAnswer, isLatest }) => !hasQuestion || (!hasAnswer && !isLatest)
    ).length;
  }

  /**
   * Note which half of the exchange this section is. A question counts even
   * without text (an attachment alone); an answer without content does not.
   */
  private record(
    exchange: string,
    section: Element,
    role: ConversationMessage['role'],
    content: string
  ): void {
    const seen = this.exchanges.get(exchange);
    this.exchanges.set(exchange, {
      hasQuestion: seen?.hasQuestion === true || role === 'user',
      hasAnswer: seen?.hasAnswer === true || (role === 'assistant' && content !== ''),
      isLatest: seen?.isLatest === true || section.closest(REACT.latestExchange) !== null,
    });
  }

  /**
   * Identity of the exchange a section belongs to. Where the page gives none, a
   * number tied to the element that holds the pair, good for a single read.
   */
  private exchangeId(section: Element): string {
    const pageId = pageExchangeId(section);
    if (pageId) return pageId;

    const holder = section.parentElement ?? section;
    const known = this.fallbackIds.get(holder);
    if (known) return known;
    const id = `unidentified-${++this.fallbackCount}`;
    this.fallbackIds.set(holder, id);
    return id;
  }
}
