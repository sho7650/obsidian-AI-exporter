/**
 * Fixtures for Gemini's React page (issue #664), written from the structure
 * measured on 2026-12-29. All text is made up.
 */

export interface Exchange {
  /** 16 hex digits on the live page. Null leaves every id off the exchange. */
  id: string | null;
  /** Leave the id off the wrapper only; the answer still carries it. */
  hideWrapperId?: boolean;
  /** One `<p>` per typed line, as HTML. Null leaves the question out. */
  prompt: string[] | null;
  /** Reply body HTML. Null leaves the answer out. */
  reply: string | null;
}

const ICON_BUTTON = '<button type="button"><span aria-hidden="true">content_copy</span></button>';

function promptSection(lines: string[]): string {
  const paragraphs = lines.map(line => `<p dir="ltr">${line}</p>`).join('');
  return `<section aria-label="You" data-test-id="user-query"><div>
    <div data-testid="user-prompt-bubble"><div data-testid="user-prompt-content">${paragraphs}</div>
    <div><button data-testid="user-prompt-collapse-toggle"><span>keyboard_arrow_down</span></button></div></div>
    <div data-testid="user-turn-actions">${ICON_BUTTON}</div></div></section>`;
}

function replySection(id: string | null, body: string): string {
  const turnId = id === null ? '' : `r_${id}`;
  return `<section aria-label="Gemini" data-test-id="model-response" data-turn-status="settled">
    <div data-model-response-turn-id="${turnId}">${body}</div>
    <div data-testid="chat-response-action-bar">${ICON_BUTTON}</div></section>`;
}

function renderExchange(exchange: Exchange, isLatest = false): string {
  const id = exchange.id === null || exchange.hideWrapperId ? '' : ` id="${exchange.id}"`;
  const latest = isLatest ? ' data-testid="latest-turn-exchange"' : '';
  const prompt = exchange.prompt === null ? '' : promptSection(exchange.prompt);
  const reply = exchange.reply === null ? '' : replySection(exchange.id, exchange.reply);
  return `<div${id}${latest}><div>${prompt}${reply}</div></div>`;
}

/** The page around the conversation; `exchanges` is the rendered HTML. */
export function renderPage(exchanges: string): string {
  return `<div data-test-id="chat-container"><div data-chat-scrollport="">
    <article aria-label="Conversation"><h1>Conversation with Gemini</h1><div id-host>${exchanges}</div></article>
    </div></div><div data-test-id="prompt-input"></div>`;
}

export function renderConversation(exchanges: Exchange[]): string {
  return exchanges.map((e, i) => renderExchange(e, i === exchanges.length - 1)).join('');
}

/** Exchange `n` with the question `Qn` and the answer `An`. */
export function exchange(n: number, overrides: Partial<Exchange> = {}): Exchange {
  const id = n.toString(16).padStart(16, 'a');
  return { id, prompt: [`Q${n}`], reply: `<div><p>A${n}</p></div>`, ...overrides };
}

export function codeBlock(label: string, code: string): string {
  return `<div data-stream-block="x_Code"><div data-testid="code-block">
    <div data-suppress-highlight-to-ask=""><span>${label}</span><div>
      <button><span aria-hidden="true">arrow_circle_down</span></button>${ICON_BUTTON}</div></div>
    <div role="presentation"><pre dir="ltr"><code data-testid="code-content">${code}</code></pre></div>
    </div></div>`;
}

export const LIST_REPLY = `
  <ol start="3"><li><div data-hide-from-message-actions=""><span>3.</span></div><div><p>third step</p></div></li>
    <li><div data-hide-from-message-actions=""><span>4.</span></div><div><p>fourth step</p></div></li></ol>
  <ul><li><div aria-hidden="true" data-hide-from-message-actions=""></div><div><div><p>outer</p></div>
    <div><ul><li><div aria-hidden="true" data-hide-from-message-actions=""></div><div><p>inner</p></div></li></ul></div></div></li></ul>
  <div><table><thead><tr><th>Name<span aria-hidden="true" data-hide-from-message-actions="">sort</span></th><th>Value</th></tr></thead>
    <tbody><tr><td>alpha</td><td>10</td></tr></tbody></table>
    <div data-hide-from-message-actions=""><button data-testid="table-more-options-button">more_horiz</button></div></div>`;

export function mermaidBlock(source: string | null): string {
  const code =
    source === null ? '' : `<pre><code data-testid="code-content">${source}</code></pre>`;
  return `<div data-testid="mermaid-code-block">
    <div data-testid="code-block-header-shell"><span>Mermaid</span>${ICON_BUTTON}</div>
    <div data-testid="mermaid-diagram-pane"><img alt="Mermaid diagram preview" src="data:image/svg+xml;base64,PHN2Zy8+"></div>
    <div data-testid="code-block-header-code-pane" hidden>${code}</div></div>`;
}

const CLIENT_HEIGHT = 900;

export interface MountOptions {
  /** How many exchanges are mounted at once; the rest are evicted. */
  windowSize?: number;
  /** Scroll range in px; 0 means everything fits the viewport. */
  range?: number;
  /** The page snaps back to the bottom on every scroll. */
  stuck?: boolean;
  /**
   * Older exchanges prepended later, one per entry, in ms after the view first
   * rests at the top (or after mounting when there is no scroll range).
   */
  olderAfterMs?: Array<{ ms: number; exchange: Exchange }>;
}

/** Mount a scrollable React page into document.body, opened at the bottom. */
export function mountReactPage(initial: Exchange[], options: MountOptions = {}): HTMLElement {
  const range = options.range ?? 0;
  document.body.innerHTML = renderPage('');
  const scroller = document.querySelector<HTMLElement>('[data-chat-scrollport]')!;
  const host = document.querySelector<HTMLElement>('[id-host]')!;
  let exchanges = initial;
  let scrollTop = range;
  let scheduled = false;

  const render = (): void => {
    const size = options.windowSize ?? exchanges.length;
    const start =
      range === 0 ? 0 : Math.round((scrollTop / range) * Math.max(0, exchanges.length - size));
    host.innerHTML = exchanges
      .slice(start, start + size)
      .map((e, i) => renderExchange(e, start + i === exchanges.length - 1))
      .join('');
  };
  const scheduleOlder = (): void => {
    if (scheduled) return;
    scheduled = true;
    options.olderAfterMs?.forEach(({ ms, exchange: older }) => {
      setTimeout(() => {
        exchanges = [older, ...exchanges];
        render();
      }, ms);
    });
  };

  Object.defineProperty(scroller, 'clientHeight', { get: () => CLIENT_HEIGHT });
  Object.defineProperty(scroller, 'scrollHeight', { get: () => range + CLIENT_HEIGHT });
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = options.stuck ? range : Math.max(0, Math.min(range, value));
      render();
      if (scrollTop === 0) scheduleOlder();
    },
  });
  render();
  if (range === 0) scheduleOlder();
  return scroller;
}
