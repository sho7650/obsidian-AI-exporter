import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { PerplexityExtractor } from '../../src/content/extractors/perplexity';
import { htmlToMarkdown } from '../../src/content/markdown';
import { neutralizeLiveHtml } from '../../src/lib/html-gate';
import { sanitizeHtml } from '../../src/lib/sanitize';
import {
  loadFixture,
  clearFixture,
  resetLocation,
  createPerplexityConversationDOM,
  setPerplexityLocation,
  setPerplexitySessionLocation,
  defineLocation,
  createPerplexityInlineCitation,
  createPerplexityPillCitation,
  createPerplexityLegacyPillCitation,
  createPerplexityPage,
  createPerplexityDeepResearchPage,
  createPerplexityMultiTurnWithDeepResearch,
} from '../fixtures/dom-helpers';

describe('PerplexityExtractor', () => {
  let extractor: PerplexityExtractor;

  beforeEach(() => {
    extractor = new PerplexityExtractor();
    clearFixture();
  });

  afterEach(() => {
    clearFixture();
    resetLocation();
  });

  // ========== Platform Detection ==========
  describe('Platform Detection', () => {
    describe('platform', () => {
      it('identifies as perplexity platform', () => {
        expect(extractor.platform).toBe('perplexity');
      });
    });

    describe('canExtract', () => {
      it('returns true for www.perplexity.ai', () => {
        setPerplexityLocation('test-slug-abc123');
        expect(extractor.canExtract()).toBe(true);
      });

      it('returns false for perplexity.ai (no www)', () => {
        defineLocation('perplexity.ai');
        expect(extractor.canExtract()).toBe(false);
      });

      it('returns false for evil.www.perplexity.ai.attacker.com', () => {
        defineLocation('evil.www.perplexity.ai.attacker.com');
        expect(extractor.canExtract()).toBe(false);
      });

      it('returns false for other domains', () => {
        defineLocation('chatgpt.com');
        expect(extractor.canExtract()).toBe(false);
      });
    });
  });

  // ========== URL Extraction ==========
  describe('Conversation ID Extraction', () => {
    it('extracts slug from /search/{slug} URL', () => {
      setPerplexityLocation('perplexitynohtmlgou-zao-wotesu-Y8vT04G0SKap6aQTA8L6hg');
      expect(extractor.getConversationId()).toBe(
        'perplexitynohtmlgou-zao-wotesu-Y8vT04G0SKap6aQTA8L6hg'
      );
    });

    it('extracts slug with URL-encoded characters', () => {
      setPerplexityLocation('da-shou-ting-toraba-CG5SwgBvRti46_Hs1jFYAw');
      expect(extractor.getConversationId()).toBe('da-shou-ting-toraba-CG5SwgBvRti46_Hs1jFYAw');
    });

    it('extracts uuid from /session/{uuid} URL', () => {
      setPerplexitySessionLocation('bd1ba34a-f750-487b-8640-d2491123fcbb');
      expect(extractor.getConversationId()).toBe('bd1ba34a-f750-487b-8640-d2491123fcbb');
    });

    it('extracts uuid from /session/{uuid}/ with a trailing slash', () => {
      setPerplexitySessionLocation('bd1ba34a-f750-487b-8640-d2491123fcbb/');
      expect(extractor.getConversationId()).toBe('bd1ba34a-f750-487b-8640-d2491123fcbb');
    });

    it('returns null for /session/ without an id', () => {
      defineLocation('www.perplexity.ai', '/session/');
      expect(extractor.getConversationId()).toBeNull();
    });

    it('returns null for non-search paths', () => {
      defineLocation('www.perplexity.ai', '/hub');
      expect(extractor.getConversationId()).toBeNull();
    });

    it('returns null for root path', () => {
      defineLocation('www.perplexity.ai', '/');
      expect(extractor.getConversationId()).toBeNull();
    });
  });

  // ========== Title Extraction ==========
  describe('Title Extraction', () => {
    it('returns first user query text', () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'What is TypeScript?' },
        { role: 'assistant', content: '<p>TypeScript is...</p>' },
      ]);
      expect(extractor.getTitle()).toBe('What is TypeScript?');
    });

    it('truncates long titles to 100 characters', () => {
      setPerplexityLocation('test-slug');
      const longTitle = 'a'.repeat(150);
      createPerplexityPage('test-slug', [
        { role: 'user', content: longTitle },
        { role: 'assistant', content: '<p>Response</p>' },
      ]);
      expect(extractor.getTitle().length).toBe(100);
    });

    it('returns default title when no queries found', () => {
      setPerplexityLocation('test-slug');
      loadFixture('<div>Empty page</div>');
      expect(extractor.getTitle()).toBe('Untitled Perplexity Conversation');
    });
  });

  // ========== Message Extraction ==========
  describe('Message Extraction', () => {
    it('extracts paired user/assistant messages', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Hello Perplexity' },
        { role: 'assistant', content: '<p>Hello! How can I help?</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages.length).toBe(2);
      expect(result.data?.messages[0].role).toBe('user');
      expect(result.data?.messages[1].role).toBe('assistant');
    });

    it('handles multi-turn conversations', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Question 1' },
        { role: 'assistant', content: '<p>Answer 1</p>' },
        { role: 'user', content: 'Question 2' },
        { role: 'assistant', content: '<p>Answer 2</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages.length).toBe(4);
    });

    it('returns empty array when no content found', () => {
      setPerplexityLocation('test-slug');
      loadFixture('<div class="empty-page"></div>');

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const messages = extractor.extractMessages();

      expect(messages).toHaveLength(0);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('No conversation content found')
      );
      warnSpy.mockRestore();
    });

    it('preserves HTML content for assistant messages', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Test' },
        { role: 'assistant', content: '<p>Response with <strong>bold</strong> text</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.htmlContent).toContain('<strong>');
    });

    it('handles query without response (pending)', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [{ role: 'user', content: 'Pending question' }]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages.length).toBe(1);
      expect(result.data?.messages[0].role).toBe('user');
      expect(result.warnings).toContain('No assistant messages found');
    });
  });

  // ========== Citation Handling (issue #291) ==========
  //
  // Perplexity renders inline citations as "pill" spans carrying the source
  // URL in data-pplx-citation-url. Without transformation, DOMPurify strips
  // the wrapper and the pill text is glued to the prose ("sketch.facebook+1").
  // Citations are rewritten to footnote-ref placeholders BEFORE sanitization
  // (same pipeline as NotebookLM), with per-message footnote definitions
  // linking title and URL.
  describe('Citation Handling (issue #291)', () => {
    it('converts hover-trigger pill citations to footnote refs with URL', async () => {
      setPerplexityLocation('test-slug');
      const pill = createPerplexityPillCitation(
        'https://www.biccamera.co.jp/apple/applecare/',
        'biccamera.co'
      );
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'AppleCare question' },
        { role: 'assistant', content: `<p>Global repair is included.${pill}</p>` },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      // Assistant message is messages[1] → footnote label prefix m1-
      expect(assistantMsg?.content).toContain('data-footnote-ref="m1-1"');
      expect(htmlToMarkdown(assistantMsg?.content ?? '')).toContain(
        '[^m1-1]: [biccamera.co](https://www.biccamera.co.jp/apple/applecare/)'
      );
      // The reported bug: pill text glued to prose as "domain+N"
      expect(assistantMsg?.content).not.toContain('biccamera.co+1');
      expect(assistantMsg?.content).not.toContain('data-pplx');
    });

    it('converts anchor citations to footnotes using aria-label as title', async () => {
      setPerplexityLocation('test-slug');
      const anchor = createPerplexityInlineCitation(
        'https://www.macworld.com/article/230521/applecare-warranty-faq.html',
        'macworld',
        'AppleCare+: How to extend your Apple warranty'
      );
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Warranty question' },
        { role: 'assistant', content: `<p>Enroll within 60 days.${anchor}</p>` },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('data-footnote-ref="m1-1"');
      expect(htmlToMarkdown(assistantMsg?.content ?? '')).toContain(
        '[^m1-1]: [AppleCare+: How to extend your Apple warranty]' +
          '(https://www.macworld.com/article/230521/applecare-warranty-faq.html)'
      );
    });

    it('dedupes citations with the same URL within one message', async () => {
      setPerplexityLocation('test-slug');
      const pillA = createPerplexityPillCitation('https://example.com/a', 'example');
      const pillB = createPerplexityPillCitation('https://example.com/a', 'example');
      const pillC = createPerplexityPillCitation('https://other.example.org/b', 'other.example');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Dedup test' },
        {
          role: 'assistant',
          content: `<p>First.${pillA}</p><p>Second.${pillB}</p><p>Third.${pillC}</p>`,
        },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      // Same URL → same label, single definition
      expect(content.match(/data-footnote-ref="m1-1"/g)).toHaveLength(2);
      expect(htmlToMarkdown(content).match(/\[\^m1-1\]: /g)).toHaveLength(1);
      // Different URL → next sequential label
      expect(content).toContain('data-footnote-ref="m1-2"');
      expect(htmlToMarkdown(content)).toContain(
        '[^m1-2]: [other.example](https://other.example.org/b)'
      );
    });

    it('produces unique footnote labels across messages', async () => {
      setPerplexityLocation('test-slug');
      const pill1 = createPerplexityPillCitation('https://example.com/one', 'example');
      const pill2 = createPerplexityPillCitation('https://example.com/two', 'example');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Q1' },
        { role: 'assistant', content: `<p>A1.${pill1}</p>` },
        { role: 'user', content: 'Q2' },
        { role: 'assistant', content: `<p>A2.${pill2}</p>` },
      ]);
      const result = await extractor.extract();
      const messages = result.data?.messages ?? [];
      expect(messages[1].content).toContain('data-footnote-ref="m1-1"');
      expect(messages[3].content).toContain('data-footnote-ref="m3-1"');
    });

    it('removes citation-nbsp spacer spans', async () => {
      setPerplexityLocation('test-slug');
      const pill = createPerplexityPillCitation('https://example.com', 'example');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Spacer test' },
        { role: 'assistant', content: `<p>Text.${pill}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      expect(content).not.toContain('citation-nbsp');
    });

    it('drops citations with unsafe (non-http) URLs without emitting footnotes', async () => {
      setPerplexityLocation('test-slug');
      const evil = createPerplexityPillCitation('javascript:alert(1)', 'evil');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'XSS test' },
        { role: 'assistant', content: `<p>Safe text.${evil}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      expect(content).toContain('Safe text.');
      expect(content).not.toContain('javascript:alert');
      expect(content).not.toContain('data-footnote-ref');
      expect(content).not.toContain('[^m1-');
    });

    it('falls back to pill domain text as title when aria-label is absent', async () => {
      setPerplexityLocation('test-slug');
      const pill = createPerplexityPillCitation(
        'https://netsetsu.com/mac-applecare-later/',
        'netsetsu',
        2
      );
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Title fallback' },
        { role: 'assistant', content: `<p>Note.${pill}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      // "+2" suffix must be stripped from the title
      expect(htmlToMarkdown(content)).toContain(
        '[^m1-1]: [netsetsu](https://netsetsu.com/mac-applecare-later/)'
      );
    });

    it('renders footnote syntax through the markdown pipeline', async () => {
      setPerplexityLocation('test-slug');
      const pill = createPerplexityPillCitation(
        'https://www.biccamera.co.jp/apple/applecare/',
        'biccamera.co'
      );
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Markdown test' },
        { role: 'assistant', content: `<p>Repairs are global.${pill}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      const markdown = htmlToMarkdown(content);
      expect(markdown).toContain('Repairs are global.[^m1-1]');
      expect(markdown).toContain(
        '[^m1-1]: [biccamera.co](https://www.biccamera.co.jp/apple/applecare/)'
      );
    });

    it('removes legacy pills (no URL in static DOM) instead of gluing their text', async () => {
      setPerplexityLocation('test-slug');
      const legacyPill = createPerplexityLegacyPillCitation('perplexity');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Legacy pill test' },
        { role: 'assistant', content: `<p>Citations are numbered.${legacyPill}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      const markdown = htmlToMarkdown(content);
      expect(markdown).toContain('Citations are numbered.');
      // No URL available → no footnote, and no glued "perplexity+1" text
      expect(markdown).not.toContain('perplexity+1');
      expect(content).not.toContain('data-footnote-ref');
    });

    it('handles modern and legacy pills in the same message', async () => {
      setPerplexityLocation('test-slug');
      const modern = createPerplexityPillCitation('https://example.com/modern', 'example');
      const legacy = createPerplexityLegacyPillCitation('legacysite');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Mixed pills' },
        { role: 'assistant', content: `<p>Modern.${modern}</p><p>Legacy.${legacy}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      expect(content).toContain('data-footnote-ref="m1-1"');
      expect(htmlToMarkdown(content)).toContain('[^m1-1]: [example](https://example.com/modern)');
      expect(content).not.toContain('legacysite');
    });

    it('renders footnote refs inside table cells (not literal REF)', async () => {
      setPerplexityLocation('test-slug');
      const pill = createPerplexityPillCitation('https://example.com/table-source', 'example');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Table test' },
        {
          role: 'assistant',
          content:
            '<table><thead><tr><th>Plan</th><th>Detail</th></tr></thead>' +
            `<tbody><tr><td>Pro</td><td>10x citations${pill}</td></tr></tbody></table>`,
        },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      const markdown = htmlToMarkdown(content);
      expect(markdown).toContain('10x citations[^m1-1]');
      expect(markdown).not.toContain('REF');
    });

    it('keeps legacy citations that embed a working <a href>', async () => {
      setPerplexityLocation('test-slug');
      // Legacy DOM (no data-pplx-citation-url anywhere) but with a real anchor:
      // the link is recoverable and must survive as a markdown link.
      const legacyAnchor =
        '<span class="group/trigger inline-flex min-w-0" data-state="closed">' +
        '<span class="citation inline-flex min-w-0">' +
        '<a rel="noopener" target="_blank" href="https://example.com/video">' +
        '<span>example</span></a></span></span>';
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Legacy anchor test' },
        { role: 'assistant', content: `<p>Watch this.${legacyAnchor}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      expect(content).toContain('href="https://example.com/video"');
    });

    it('upgrades footnote title when a later duplicate carries aria-label', async () => {
      setPerplexityLocation('test-slug');
      const url = 'https://example.com/article';
      const pillFirst = createPerplexityPillCitation(url, 'example');
      const anchorLater = createPerplexityInlineCitation(url, 'example', 'Full Article Title');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Title upgrade test' },
        { role: 'assistant', content: `<p>First.${pillFirst}</p><p>Later.${anchorLater}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      expect(htmlToMarkdown(content)).toContain(
        '[^m1-1]: [Full Article Title](https://example.com/article)'
      );
      expect(content.match(/data-footnote-ref="m1-1"/g)).toHaveLength(2);
    });

    it('escapes markdown metacharacters in footnote titles', async () => {
      setPerplexityLocation('test-slug');
      const anchor = createPerplexityInlineCitation(
        'https://example.com/win',
        'example',
        'Intro to C:\\Windows\\ [draft] (v2)'
      );
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Escape test' },
        { role: 'assistant', content: `<p>Paths.${anchor}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      const markdown = htmlToMarkdown(content);
      // Backslashes, brackets, and parens must all be escaped so the link
      // text terminates correctly and the URL part stays intact.
      const defLine = markdown.split('\n').find(l => l.startsWith('[^m1-1]:')) ?? '';
      expect(defLine).toContain('(https://example.com/win)');
      expect(defLine).toContain('Intro to C:\\\\Windows\\\\ \\[draft\\] \\(v2\\)');
    });

    it('escapes HTML in a citation title (DES-019 §4.8)', async () => {
      setPerplexityLocation('test-slug');
      const anchor = createPerplexityInlineCitation(
        'https://example.com/x',
        'example',
        '<iframe src=x>'
      );
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Escape test' },
        { role: 'assistant', content: `<p>Text.${anchor}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      const markdown = htmlToMarkdown(content);
      expect(markdown).toContain('[^m1-1]: [\\<iframe src=x\\>](https://example.com/x)');
      expect(neutralizeLiveHtml(markdown)).toBe(markdown);
    });

    it('percent-escapes parentheses and spaces in footnote URLs', async () => {
      setPerplexityLocation('test-slug');
      const pill = createPerplexityPillCitation(
        'https://en.wikipedia.org/wiki/Mercury_(planet)',
        'wikipedia'
      );
      const pillSpace = createPerplexityPillCitation('https://example.com/my page', 'example');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'URL escape test' },
        { role: 'assistant', content: `<p>Planet.${pill}</p><p>Space.${pillSpace}</p>` },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      expect(htmlToMarkdown(content)).toContain(
        '(https://en.wikipedia.org/wiki/Mercury_%28planet%29)'
      );
      expect(htmlToMarkdown(content)).toContain('(https://example.com/my%20page)');
    });

    it('preserves ordinary (non-citation) links in prose', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Plain link test' },
        {
          role: 'assistant',
          content: '<p>See <a href="https://example.com/docs">the docs</a> for details.</p>',
        },
      ]);
      const result = await extractor.extract();
      const content = result.data?.messages.find(m => m.role === 'assistant')?.content ?? '';
      expect(content).toContain('href="https://example.com/docs"');
      expect(content).toContain('the docs');
    });
  });

  // ========== Full Extraction ==========
  describe('Full Extraction', () => {
    it('returns success with valid data', async () => {
      setPerplexityLocation('test-slug-abc123');
      createPerplexityPage('test-slug-abc123', [
        { role: 'user', content: 'Test question' },
        { role: 'assistant', content: '<p>Test answer</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.data?.messages.length).toBe(2);
    });

    it('sets source to perplexity', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Test' },
        { role: 'assistant', content: '<p>Response</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.source).toBe('perplexity');
    });

    it('returns failure when not on Perplexity page', async () => {
      resetLocation();
      const result = await extractor.extract();
      expect(result.success).toBe(false);
      expect(result.error).toBe('Not on a Perplexity page');
    });

    it('handles empty conversation', async () => {
      setPerplexityLocation('test-slug');
      loadFixture('<div class="empty-page"></div>');
      const result = await extractor.extract();
      expect(result.success).toBe(false);
      expect(result.error).toContain('No messages found');
    });

    it('generates fallback ID when URL parsing fails', async () => {
      defineLocation('www.perplexity.ai', '/pro');
      loadFixture(
        createPerplexityConversationDOM([
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: '<p>Hi!</p>' },
        ])
      );
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.id).toMatch(/^perplexity-\d+$/);
    });

    it('sets correct metadata', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Question' },
        { role: 'assistant', content: '<pre><code>console.log("test")</code></pre>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.metadata.messageCount).toBe(2);
      expect(result.data?.metadata.userMessageCount).toBe(1);
      expect(result.data?.metadata.assistantMessageCount).toBe(1);
      expect(result.data?.metadata.hasCodeBlocks).toBe(true);
    });
  });

  // ========== Security Tests ==========
  describe('Security', () => {
    it('sanitizes XSS script tags in assistant content', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Test' },
        { role: 'assistant', content: '<script>alert("xss")</script><p>Safe content</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).not.toContain('<script>');
      expect(assistantMsg?.content).toContain('Safe content');
    });

    it('sanitizes XSS onerror attributes in content', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: 'Test' },
        { role: 'assistant', content: '<img src="x" onerror="alert(1)"><p>Safe</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).not.toContain('onerror');
    });
  });

  // ========== Error Handling ==========
  describe('Error Handling', () => {
    it('returns error with Error.message in catch block', async () => {
      setPerplexityLocation('test-slug');
      const originalQSA = document.querySelectorAll.bind(document);
      vi.spyOn(document, 'querySelectorAll').mockImplementation(selector => {
        if (typeof selector === 'string' && selector.includes('select-text')) {
          throw new Error('DOM access failed');
        }
        return originalQSA(selector);
      });

      const result = await extractor.extract();

      expect(result.success).toBe(false);
      expect(result.error).toBe('DOM access failed');
      vi.restoreAllMocks();
    });

    it('returns stringified error for non-Error throw in catch block', async () => {
      setPerplexityLocation('test-slug');
      const originalQSA = document.querySelectorAll.bind(document);
      vi.spyOn(document, 'querySelectorAll').mockImplementation(selector => {
        if (typeof selector === 'string' && selector.includes('select-text')) {
          throw 'string error';
        }
        return originalQSA(selector);
      });

      const result = await extractor.extract();

      expect(result.success).toBe(false);
      expect(result.error).toBe('string error');
      vi.restoreAllMocks();
    });
  });

  // ========== Unicode Content ==========
  describe('Edge Cases', () => {
    it('handles unicode content', async () => {
      setPerplexityLocation('test-slug');
      createPerplexityPage('test-slug', [
        { role: 'user', content: '日本語テスト 🎉 emoji test' },
        { role: 'assistant', content: '<p>こんにちは！</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages[0].content).toContain('日本語');
    });
  });

  // ========== Coverage Gap: extractUserContent/extractAssistantContent edge cases ==========
  describe('Content extraction edge cases', () => {
    it('skips user query when textContent is empty', () => {
      // Covers: perplexity.ts line 157 (return '')
      setPerplexityLocation('test-slug');
      loadFixture(`
        <div class="max-w-threadContentWidth">
          <div class="group/query">
            <div class="bg-offset rounded-2xl">
              <span class="select-text"></span>
            </div>
          </div>
          <div id="markdown-content-0" class="markdown-content">
            <div class="prose dark:prose-invert">
              <p>Assistant response</p>
            </div>
          </div>
        </div>
      `);
      const messages = extractor.extractMessages();
      // User message should be skipped (empty content), only assistant remains
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe('assistant');
    });

    it('falls back to innerHTML when .prose child is absent', () => {
      // Covers: perplexity.ts lines 174-175 (innerHTML fallback)
      setPerplexityLocation('test-slug');
      loadFixture(`
        <div class="max-w-threadContentWidth">
          <div class="group/query">
            <div class="bg-offset rounded-2xl">
              <span class="select-text">Test question</span>
            </div>
          </div>
          <div id="markdown-content-0" class="markdown-content">
            <p>Direct HTML without prose wrapper</p>
          </div>
        </div>
      `);
      const messages = extractor.extractMessages();
      expect(messages).toHaveLength(2);
      const assistantMsg = messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('Direct HTML without prose wrapper');
    });

    it('skips assistant message when container has no .prose and empty innerHTML', () => {
      // Covers: perplexity.ts line 178 (return '')
      setPerplexityLocation('test-slug');
      loadFixture(`
        <div class="max-w-threadContentWidth">
          <div class="group/query">
            <div class="bg-offset rounded-2xl">
              <span class="select-text">Test question</span>
            </div>
          </div>
          <div id="markdown-content-0" class="markdown-content"></div>
        </div>
      `);
      const messages = extractor.extractMessages();
      // Only user message should exist, assistant skipped due to empty content
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe('user');
    });

    // Regression: Perplexity started rendering some responses as multiple sibling
    // .prose blocks inside a single #markdown-content-N container (each section
    // wrapped in its own .has-inline-images > div > .prose wrapper). The previous
    // implementation used querySelector (first match), dropping every block after
    // the first. Observed in the wild on 2026-04-23 (data/perplexity-fail.html,
    // "Polaris とは何か" answer — truncated after one paragraph).
    it('concatenates all sibling .prose blocks inside one markdown-content container', () => {
      setPerplexityLocation('test-slug');
      loadFixture(`
        <div class="max-w-threadContentWidth">
          <div class="group/query">
            <div class="bg-offset rounded-2xl">
              <span class="select-text">Polarisについて教えて</span>
            </div>
          </div>
          <div id="markdown-content-0" class="markdown-content">
            <div class="has-inline-images">
              <div>
                <div class="prose dark:prose-invert inline">
                  <p>First intro paragraph.</p>
                </div>
              </div>
            </div>
            <div class="has-inline-images">
              <div>
                <div class="prose dark:prose-invert inline">
                  <h2>Polaris とは何か</h2>
                </div>
              </div>
            </div>
            <div class="has-inline-images">
              <div>
                <div class="prose dark:prose-invert inline">
                  <p>Body of the Polaris section.</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      `);

      const messages = extractor.extractMessages();
      const assistantMsg = messages.find(m => m.role === 'assistant');

      expect(assistantMsg).toBeDefined();
      expect(assistantMsg?.content).toContain('First intro paragraph.');
      expect(assistantMsg?.content).toContain('Polaris とは何か');
      expect(assistantMsg?.content).toContain('Body of the Polaris section.');
    });

    it('preserves DOM order when concatenating sibling .prose blocks', () => {
      setPerplexityLocation('test-slug');
      loadFixture(`
        <div class="max-w-threadContentWidth">
          <div class="group/query">
            <div class="bg-offset rounded-2xl">
              <span class="select-text">ordering test</span>
            </div>
          </div>
          <div id="markdown-content-0" class="markdown-content">
            <div class="has-inline-images"><div><div class="prose dark:prose-invert inline"><p>ALPHA</p></div></div></div>
            <div class="has-inline-images"><div><div class="prose dark:prose-invert inline"><p>BETA</p></div></div></div>
            <div class="has-inline-images"><div><div class="prose dark:prose-invert inline"><p>GAMMA</p></div></div></div>
          </div>
        </div>
      `);

      const messages = extractor.extractMessages();
      const content = messages.find(m => m.role === 'assistant')?.content ?? '';
      const alphaIdx = content.indexOf('ALPHA');
      const betaIdx = content.indexOf('BETA');
      const gammaIdx = content.indexOf('GAMMA');

      expect(alphaIdx).toBeGreaterThanOrEqual(0);
      expect(betaIdx).toBeGreaterThan(alphaIdx);
      expect(gammaIdx).toBeGreaterThan(betaIdx);
    });

    it('still works with the legacy single-.prose structure', () => {
      setPerplexityLocation('test-slug');
      loadFixture(`
        <div class="max-w-threadContentWidth">
          <div class="group/query">
            <div class="bg-offset rounded-2xl">
              <span class="select-text">legacy</span>
            </div>
          </div>
          <div id="markdown-content-0" class="markdown-content">
            <div class="prose dark:prose-invert">
              <p>Only paragraph.</p>
            </div>
          </div>
        </div>
      `);

      const messages = extractor.extractMessages();
      const assistantMsg = messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('Only paragraph.');
    });
  });

  // ========== Issue #96: Math equations rendering ==========
  // Issue #96 was originally reported against v0.12.0 when Perplexity emitted
  // raw LaTeX inside <pre><code>/<code> blocks. Perplexity has since switched to
  // standard KaTeX (<span class="katex"> with <annotation encoding="application/x-tex">),
  // which preprocessKatex() in src/lib/sanitize.ts converts to data-math attributes
  // before DOMPurify strips MathML. The Turndown rules in markdown-rules.ts then
  // emit $..$ for inline math and $$..$$ for display math, which Obsidian renders
  // natively. These tests pin the current end-to-end behavior so future regressions
  // surface immediately.
  describe('Math equations rendering (issue #96)', () => {
    it('converts inline KaTeX to $..$ delimiters', () => {
      const html = `
        <p>The quadratic formula is
          <span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><annotation encoding="application/x-tex">x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}</annotation></semantics></math></span></span>
          which solves
          <span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><annotation encoding="application/x-tex">ax^2 + bx + c = 0</annotation></semantics></math></span></span>.
        </p>
      `;

      const markdown = htmlToMarkdown(sanitizeHtml(html));

      expect(markdown).toContain('$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$');
      expect(markdown).toContain('$ax^2 + bx + c = 0$');
      // Must NOT regress to inline code or fenced blocks
      expect(markdown).not.toMatch(/`x = \\frac/);
      expect(markdown).not.toMatch(/```[\s\S]*x = \\frac/);
    });

    it('converts display KaTeX to $$..$$ blocks', () => {
      const html = `
        <p>Integrating gives</p>
        <span class="katex-display"><span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><annotation encoding="application/x-tex">\\int_{0}^{1} x^2\\,dx = \\frac{1}{3}</annotation></semantics></math></span></span></span>
      `;

      const markdown = htmlToMarkdown(sanitizeHtml(html));

      expect(markdown).toContain('$$');
      expect(markdown).toContain('\\int_{0}^{1} x^2\\,dx = \\frac{1}{3}');
      // Must NOT regress to fenced code blocks
      expect(markdown).not.toMatch(/```[\s\S]*\\int_/);
    });
  });

  // ========== Deep Research Report Extraction ==========
  describe('Deep Research Report', () => {
    it('extracts report content from Deep Research page', async () => {
      createPerplexityDeepResearchPage('deep-research-test', {
        query: 'Analyze market trends',
        reportTitle: 'Market Trends Analysis Report',
        reportContent: '<h1>Market Trends</h1><p>The market is growing steadily.</p>',
        summaryContent: '<p>Here is a summary of the report.</p>',
      });

      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();

      // Should have: user query + report + summary = 3 messages
      expect(result.data?.messages.length).toBe(3);
    });

    it('includes report as assistant message before summary', async () => {
      createPerplexityDeepResearchPage('deep-research-test', {
        query: 'Research question',
        reportTitle: 'Deep Research Report',
        reportContent: '<h1>Report Title</h1><p>Detailed analysis here.</p>',
        summaryContent: '<p>Summary text.</p>',
      });

      const result = await extractor.extract();
      expect(result.success).toBe(true);

      const messages = result.data!.messages;
      expect(messages[0].role).toBe('user');
      expect(messages[0].content).toBe('Research question');

      // Report should be the second message (assistant)
      expect(messages[1].role).toBe('assistant');
      expect(messages[1].content).toContain('Report Title');
      expect(messages[1].content).toContain('Detailed analysis');

      // Summary should be the third message (assistant)
      expect(messages[2].role).toBe('assistant');
      expect(messages[2].content).toContain('Summary text');
    });

    it('extracts report with rich content (tables, lists, headings)', async () => {
      createPerplexityDeepResearchPage('deep-research-rich', {
        query: 'Complex topic',
        reportTitle: 'Comprehensive Report',
        reportContent: `
          <h1>Main Title</h1>
          <h2>Section 1</h2>
          <p>Paragraph with <strong>bold</strong> text.</p>
          <ul><li>Item 1</li><li>Item 2</li></ul>
          <table><thead><tr><th>Col A</th><th>Col B</th></tr></thead>
          <tbody><tr><td>Val 1</td><td>Val 2</td></tr></tbody></table>
        `,
      });

      const result = await extractor.extract();
      expect(result.success).toBe(true);

      const reportMsg = result.data?.messages.find((m, i) => m.role === 'assistant' && i === 1);
      expect(reportMsg).toBeDefined();
      expect(reportMsg?.content).toContain('<h1>');
      expect(reportMsg?.content).toContain('<strong>');
      expect(reportMsg?.content).toContain('<table>');
    });

    it('handles Deep Research page without summary', async () => {
      createPerplexityDeepResearchPage('deep-research-no-summary', {
        query: 'Question without summary',
        reportTitle: 'Report Only',
        reportContent: '<p>Report content only.</p>',
        // No summaryContent
      });

      const result = await extractor.extract();
      expect(result.success).toBe(true);

      // Should have: user query + report = 2 messages
      expect(result.data?.messages.length).toBe(2);
      expect(result.data?.messages[0].role).toBe('user');
      expect(result.data?.messages[1].role).toBe('assistant');
      expect(result.data?.messages[1].content).toContain('Report content only');
    });

    it('sets htmlContent on report messages', async () => {
      createPerplexityDeepResearchPage('deep-research-html', {
        query: 'Test HTML content',
        reportTitle: 'HTML Test',
        reportContent: '<p>Report with <em>emphasis</em>.</p>',
        summaryContent: '<p>Summary here.</p>',
      });

      const result = await extractor.extract();
      expect(result.success).toBe(true);

      const reportMsg = result.data!.messages[1];
      expect(reportMsg.htmlContent).toBeDefined();
      expect(reportMsg.htmlContent).toContain('<em>');
    });

    it('converts citations in report content to footnotes', async () => {
      const citationHtml = createPerplexityPillCitation('https://example.com', 'source');
      createPerplexityDeepResearchPage('deep-research-citations', {
        query: 'Test citations',
        reportTitle: 'Report with Citations',
        reportContent: `<p>Key finding.${citationHtml} supports this.</p>`,
      });

      const result = await extractor.extract();
      expect(result.success).toBe(true);

      // Report is messages[1] → footnote label prefix m1-
      const reportMsg = result.data!.messages[1];
      expect(reportMsg.content).toContain('data-footnote-ref="m1-1"');
      // URL is normalized via new URL().href (adds the trailing slash)
      expect(htmlToMarkdown(reportMsg.content)).toContain(
        '[^m1-1]: [source](https://example.com/)'
      );
      expect(reportMsg.content).not.toContain('source+1');
    });

    it('preserves DOM order in multi-turn with Deep Research', async () => {
      // Real-world scenario: normal Q&A turn 1, then Deep Research turn 2
      // The report should appear after the second query, not after the first
      createPerplexityMultiTurnWithDeepResearch('multi-turn-dr', {
        firstQuery: 'Can I get AppleCare in Japan?',
        firstResponse: '<p>Yes, AppleCare is global.</p>',
        secondQuery: 'Hidden limitations of AppleCare',
        reportTitle: 'AppleCare Limitations Report',
        reportContent: '<h1>Detailed Report</h1><p>Here are the limitations.</p>',
        summaryContent: '<p>Summary of the report.</p>',
      });

      const result = await extractor.extract();
      expect(result.success).toBe(true);

      const messages = result.data!.messages;
      // Expected order: query1 → response1 → query2 → report → summary
      expect(messages.length).toBe(5);
      expect(messages[0].role).toBe('user');
      expect(messages[0].content).toBe('Can I get AppleCare in Japan?');
      expect(messages[1].role).toBe('assistant');
      expect(messages[1].content).toContain('AppleCare is global');
      expect(messages[2].role).toBe('user');
      expect(messages[2].content).toBe('Hidden limitations of AppleCare');
      expect(messages[3].role).toBe('assistant');
      expect(messages[3].content).toContain('Detailed Report');
      expect(messages[4].role).toBe('assistant');
      expect(messages[4].content).toContain('Summary of the report');
    });
  });

  /**
   * Issue #444. Perplexity rolled out a layout that keeps
   * `div[id^="markdown-content-"]` as an EMPTY placeholder and renders the
   * answer beside it. Both layouts are served concurrently, so the extractor
   * has to read either one without double-counting the other.
   *
   * The fixtures below mirror the class lists measured on live threads:
   *
   * - answer prose (BOTH layouts): `prose dark:prose-invert inline leading-relaxed …`
   * - Deep Research card prose:    `… prose dark:prose-invert max-w-none text-sm`,
   *   plus an `inline` prose nested INSIDE the card — which is why "collect
   *   every .prose" is wrong and the card has to be excluded explicitly.
   */
  describe('Answers rendered outside the markdown-content placeholder (issue #444)', () => {
    const ANSWER_PROSE_CLASS =
      'prose dark:prose-invert inline leading-relaxed break-words min-w-0 [word-break:break-word]';

    beforeEach(() => {
      setPerplexityLocation('conv-444');
    });

    it('extracts the answer when the placeholder is empty', () => {
      loadFixture(`
        <div class="group/query"><span class="select-text">What is a modern email signature?</span></div>
        <div class="relative font-sans text-base">
          <div id="markdown-content-0" class="gap-y-4 after:clear-both after:block"></div>
        </div>
        <div class="flex flex-col flex-1 min-w-0 gap-4">
          <div class="contents">
            <div class="break-words min-w-0 flex-1">
              <div>
                <div class="${ANSWER_PROSE_CLASS}">
                  <p>Use a hosted PNG under 240px wide.</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      `);

      const messages = extractor.extractMessages();

      expect(messages.map(m => m.role)).toEqual(['user', 'assistant']);
      expect(messages[1].content).toContain('Use a hosted PNG');
    });

    it('keeps every answer of a multi-turn thread, in order', () => {
      const turn = (q: string, a: string, i: number): string => `
        <div class="group/query"><span class="select-text">${q}</span></div>
        <div class="relative font-sans text-base">
          <div id="markdown-content-${i}" class="gap-y-4"></div>
        </div>
        <div class="contents"><div class="break-words min-w-0 flex-1"><div>
          <div class="${ANSWER_PROSE_CLASS}"><p>${a}</p></div>
        </div></div></div>
      `;
      loadFixture(turn('q1', 'answer one', 0) + turn('q2', 'answer two', 1));

      const messages = extractor.extractMessages();

      expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(messages[1].content).toContain('answer one');
      expect(messages[3].content).toContain('answer two');
    });

    it('does not double-count when the prose IS inside the placeholder (old layout)', () => {
      loadFixture(`
        <div class="group/query"><span class="select-text">q</span></div>
        <div class="relative font-sans text-base">
          <div id="markdown-content-0" class="gap-y-4">
            <div class="has-inline-images my-2">
              <div><div class="${ANSWER_PROSE_CLASS}"><p>only answer</p></div></div>
            </div>
          </div>
        </div>
      `);

      const messages = extractor.extractMessages();

      expect(messages.map(m => m.role)).toEqual(['user', 'assistant']);
      expect(messages.filter(m => m.role === 'assistant')).toHaveLength(1);
    });

    it('does not mistake a Deep Research card for a second answer', () => {
      // The card carries an `inline` prose of its own; the extractor already
      // routes the card through the report path, so it must not be collected
      // again by the placeholder fallback.
      loadFixture(`
        <div class="group/query"><span class="select-text">q</span></div>
        <div class="relative font-sans text-base">
          <div id="markdown-content-0" class="gap-y-4"></div>
        </div>
        <div class="bg-raised rounded-lg">
          <div class="overflow-hidden px-4 py-3 prose dark:prose-invert max-w-none text-sm">
            <div class="${ANSWER_PROSE_CLASS}"><p>report body</p></div>
          </div>
        </div>
        <div class="contents"><div class="break-words min-w-0 flex-1"><div>
          <div class="${ANSWER_PROSE_CLASS}"><p>the actual answer</p></div>
        </div></div></div>
      `);

      const messages = extractor.extractMessages();
      const assistant = messages.filter(m => m.role === 'assistant');

      expect(assistant).toHaveLength(2);
      expect(assistant.filter(m => m.content.includes('report body'))).toHaveLength(1);
      expect(assistant.filter(m => m.content.includes('the actual answer'))).toHaveLength(1);
    });

    it('reports success without the missing-assistant warning', async () => {
      loadFixture(`
        <div class="group/query"><span class="select-text">q</span></div>
        <div class="relative font-sans text-base">
          <div id="markdown-content-0" class="gap-y-4"></div>
        </div>
        <div class="contents"><div class="break-words min-w-0 flex-1"><div>
          <div class="${ANSWER_PROSE_CLASS}"><p>an answer</p></div>
        </div></div></div>
      `);

      const result = await extractor.extract();

      expect(result.success).toBe(true);
      expect(result.warnings ?? []).not.toContain('No assistant messages found');
      expect(result.data?.metadata.assistantMessageCount).toBe(1);
    });
  });
  // ========================================================================
  // 2026-08 layout rollout (live-verified via CDP on www.perplexity.ai)
  //
  // Three changes landed together after the 2026-08-16 selector baseline:
  //   1. `#markdown-content-N` is gone id and all — the answer renders as a
  //      bare `.prose.inline` carrying the new `data-renderer="lm"` hook.
  //   2. The user bubble lost its `group/query` wrapper; the bubble itself is
  //      `.bg-subtle.rounded-2xl`.
  //   3. A Deep Research report is no longer inline prose in a raised card.
  //      It collapses to an attachment card (`rounded-xl`, title + "Deep
  //      research report" label, NO body in the DOM) and the report only
  //      mounts — into a `?preview=1` side panel — once the card is clicked.
  //
  // The old layout is still exercised by the blocks above: this rollout is a
  // migration, not a replacement, so both must extract.
  // ========================================================================
  describe('2026-08 layout: placeholder removed, Deep Research collapsed', () => {
    const ANSWER_PROSE_CLASS =
      'prose dark:prose-invert inline leading-relaxed break-words min-w-0 [word-break:break-word]';

    /** User bubble as rendered since 2026-08 (no `group/query` ancestor). */
    const userBubble = (text: string): string => `
      <div class="group flex items-start justify-end gap-2">
        <div class="flex flex-col items-end gap-1 max-w-[600px]">
          <div class="relative inline-flex flex-col items-end">
            <div class="min-w-[48px] select-none p-3 bg-subtle rounded-2xl flex items-center justify-center">
              <span class="min-w-0 font-sans text-base select-text break-words">${text}</span>
            </div>
          </div>
        </div>
      </div>
    `;

    /** Assistant answer as rendered since 2026-08 (no placeholder anywhere). */
    const answer = (html: string): string => `
      <div class="flex flex-col flex-1 min-w-0 gap-4">
        <div class="contents">
          <div class="break-words min-w-0 flex-1">
            <div>
              <div class="${ANSWER_PROSE_CLASS}" data-renderer="lm">${html}</div>
            </div>
          </div>
        </div>
      </div>
    `;

    /** Collapsed Deep Research attachment card — carries no report body. */
    const collapsedReportCard = (title: string): string => `
      <div class="flex w-full flex-col divide-y divide-subtlest overflow-hidden rounded-xl border border-subtlest bg-raised">
        <div class="group relative w-full gap-2.5 overflow-hidden p-2 flex items-center">
          <button class="absolute inset-0 z-0 cursor-pointer appearance-none"></button>
          <div class="pointer-events-none relative z-[1] flex min-w-0 flex-1 flex-col">
            <div class="font-sans text-primary font-bold text-sm truncate"><span>${title}</span></div>
            <div class="flex min-w-0 items-center gap-1">
              <div class="min-w-0 font-sans text-secondary text-sm truncate">Deep research report</div>
            </div>
          </div>
        </div>
      </div>
    `;

    /** The `?preview=1` side panel mounted after the card is clicked. */
    const openedReportPanel = (html: string): string => `
      <div class="relative flex h-full min-h-0">
        <div class="relative min-w-0 flex-1">
          <div class="scrollbar-subtle h-full min-h-0 overflow-auto">
            <div class="relative prose dark:prose-invert max-w-none p-6">
              <div class="@container/artifact-comment relative">
                <div>
                  <div class="${ANSWER_PROSE_CLASS}" data-renderer="lm">${html}</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    beforeEach(() => {
      setPerplexityLocation('conv-2026-08');
    });

    it('extracts a multi-turn thread that has no markdown-content placeholder', () => {
      loadFixture(
        userBubble('first question') +
          answer('<p>first answer</p>') +
          userBubble('second question') +
          answer('<p>second answer</p>')
      );

      const messages = extractor.extractMessages();

      expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(messages[0].content).toBe('first question');
      expect(messages[1].content).toContain('first answer');
      expect(messages[2].content).toBe('second question');
      expect(messages[3].content).toContain('second answer');
    });

    it('titles the conversation from the query in the new bubble', () => {
      loadFixture(userBubble('what changed in the layout') + answer('<p>a</p>'));

      expect(extractor.getTitle()).toBe('what changed in the layout');
    });

    it('keeps the inline summary and adds nothing for a collapsed report card', () => {
      loadFixture(
        userBubble('research this') +
          collapsedReportCard('A Deep Research Report') +
          answer('<p>summary of the report</p>')
      );

      const messages = extractor.extractMessages();

      expect(messages.map(m => m.role)).toEqual(['user', 'assistant']);
      expect(messages[1].content).toContain('summary of the report');
    });

    it('extracts the opened preview panel as a report message', () => {
      loadFixture(
        userBubble('research this') +
          collapsedReportCard('A Deep Research Report') +
          answer('<p>summary of the report</p>') +
          openedReportPanel('<h1>Executive summary</h1><p>the full report body</p>')
      );

      const messages = extractor.extractMessages();
      const report = messages.filter(m => m.content.includes('the full report body'));

      expect(report).toHaveLength(1);
      expect(report[0].id).toMatch(/^report-/);
      expect(report[0].role).toBe('assistant');
      expect(report[0].content).toContain('Executive summary');
    });

    it('does not also count the opened panel as a plain answer', () => {
      loadFixture(
        userBubble('research this') +
          collapsedReportCard('A Deep Research Report') +
          answer('<p>summary of the report</p>') +
          openedReportPanel('<p>the full report body</p>')
      );

      const messages = extractor.extractMessages();

      expect(messages.map(m => m.id)).toEqual(['user-0', 'assistant-0', 'report-0']);
    });
  });

  // The card and the panel copy the DOM measured live on 2026-12-25 and
  // 2026-12-26 (docs/requirements/REQ-463-perplexity-collapsed-report.md).
  describe('collapsed Deep Research report (issue #463)', () => {
    const LABEL = 'Deep research report';
    const WARNING =
      '1 Deep Research report in this conversation is collapsed and was not exported. ' +
      'Open it, then sync again. The rest of the conversation was saved.';

    const slot = (html: string): string =>
      `<div class="w-full"><div class="w-full flex flex-col">${html}</div></div>`;
    const question = (text: string): string =>
      slot(
        `<div class="group/user-bubble"><div class="bg-subtle rounded-2xl"><div data-renderer="lm"><p>${text}</p></div></div><button aria-label="Edit" type="button"></button></div>`
      );
    const prose = (html: string): string =>
      `<div><div class="prose dark:prose-invert inline" data-renderer="lm">${html}</div></div>`;
    const card = (title = 'A report'): string => `
      <div class="contents"><div class="flex w-full flex-col overflow-hidden rounded-xl bg-raised">
        <div class="group relative w-full flex items-center" aria-busy="false">
          <button aria-label="Open ${title}" type="button" class="reset absolute inset-0 z-0"></button>
          <span><svg role="img"><use xlink:href="#pplx-icon-file-text"></use></svg></span>
          <div class="pointer-events-none relative flex flex-col">
            <div class="font-bold truncate"><span class="block truncate">${title}</span></div>
            <div class="flex items-center gap-1"><div class="text-secondary truncate">${LABEL}</div></div>
          </div>
          <div><div aria-haspopup="menu"><button aria-label="More" type="button"></button></div></div>
        </div>
      </div></div>`;
    const PANEL =
      '<aside><div class="prose dark:prose-invert max-w-none"><div class="prose dark:prose-invert inline" data-renderer="lm"><h1>Findings</h1><p>the report body</p></div></div></aside>';

    const thread = (...slots: string[]): string =>
      `<div class="scrollable-container"><div>${slots.join('')}</div></div>`;
    const plainTurn = [question('Q1'), slot(prose('<p>A1</p>'))];
    const withCards = (...cards: string[]): string =>
      thread(...plainTurn, question('Q2'), slot(prose('<p>A2</p>') + cards.join('')));

    beforeEach(() => {
      setPerplexitySessionLocation('00000000-0000-4000-8000-000000000463');
    });

    it('saves the conversation and says how to get a collapsed report', async () => {
      loadFixture(withCards(card()));

      const result = await extractor.extract();

      expect(result.data?.messages.map(m => m.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
      ]);
      expect(result.warnings).toEqual([WARNING]);
      expect(result.data?.hasCollapsedReport).toBe(true);
    });

    it('counts every collapsed report', async () => {
      loadFixture(withCards(card('First'), card('Second')));

      const result = await extractor.extract();

      expect(result.warnings).toEqual([
        '2 Deep Research reports in this conversation are collapsed and were not exported. ' +
          'Open them, then sync again. The rest of the conversation was saved.',
      ]);
    });

    it('exports an open report without a warning, though its card stays', async () => {
      loadFixture(withCards(card()) + PANEL);

      const result = await extractor.extract();

      expect(result.data?.messages).toHaveLength(5);
      expect(result.data?.messages[4].content).toContain('the report body');
      expect(result.warnings).toBeUndefined();
      expect(result.data).not.toHaveProperty('hasCollapsedReport');
    });

    it('stays silent when the conversation has no report', async () => {
      loadFixture(thread(...plainTurn));

      const result = await extractor.extract();

      expect(result.data?.messages).toHaveLength(2);
      expect(result.warnings).toBeUndefined();
      expect(result.data).not.toHaveProperty('hasCollapsedReport');
    });

    it('does not take the same words in a question or an answer for a card', async () => {
      const answerWithButton = `<div><button aria-label="Copy" type="button"></button>${prose(`<p>${LABEL}</p>`)}</div>`;
      loadFixture(thread(question(LABEL), slot(answerWithButton)));

      const result = await extractor.extract();

      expect(result.data?.messages).toHaveLength(2);
      expect(result.warnings).toBeUndefined();
    });

    it('does not take a conversation titled the same in the sidebar for a card', async () => {
      const sidebar = `<div class="scrollable-container"><div><button aria-label="Menu" type="button"></button><span>${LABEL}</span></div></div>`;
      loadFixture(sidebar + thread(...plainTurn));

      const result = await extractor.extract();

      expect(result.warnings).toBeUndefined();
    });

    it('does not take the same words without a button for a card', async () => {
      loadFixture(thread(...plainTurn, slot(`<div><div>${LABEL}</div></div>`)));

      const result = await extractor.extract();

      expect(result.warnings).toBeUndefined();
    });

    it('never clicks the card', async () => {
      loadFixture(withCards(card()));
      const clicked = vi.fn();
      document.addEventListener('click', clicked, true);

      await extractor.extract();

      document.removeEventListener('click', clicked, true);
      expect(clicked).not.toHaveBeenCalled();
    });

    it('starts counting afresh on every sync', async () => {
      loadFixture(withCards(card()));
      await extractor.extract();
      loadFixture(thread(...plainTurn));

      const result = await extractor.extract();

      expect(result.warnings).toBeUndefined();
    });
  });

  describe('2026-09 layout: user query rendered by the markdown renderer', () => {
    const ANSWER_PROSE_CLASS =
      'prose dark:prose-invert inline leading-relaxed break-words min-w-0 [word-break:break-word]';

    /**
     * User bubble as measured live on 2026-09-25: the `select-text` span is
     * gone from the whole page; the query is markdown-rendered inside the
     * bubble under a `data-renderer="lm"` node, and the bubble's ancestor now
     * carries `group/user-bubble`. Long queries are visually clipped by
     * `max-h-[144px] overflow-hidden` but the DOM holds the full text.
     */
    const userBubble = (html: string): string => `
      <div class="flex flex-col flex-1 min-w-0 gap-1">
        <div>
          <div class="contents">
            <div class="group/user-bubble flex min-w-0 items-center justify-end gap-2">
              <div class="min-w-0 max-w-[600px] bg-subtle px-4 py-3 whitespace-pre-wrap break-words font-sans text-base text-primary rounded-2xl">
                <div class="flex min-w-0 max-w-full flex-col items-start">
                  <div class="min-w-0 max-w-full max-h-[144px] overflow-hidden">
                    <div><div data-renderer="lm">${html}</div></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    const answer = (html: string): string => `
      <div class="flex flex-col flex-1 min-w-0 gap-4">
        <div class="contents">
          <div class="break-words min-w-0 flex-1">
            <div><div class="${ANSWER_PROSE_CLASS}" data-renderer="lm">${html}</div></div>
          </div>
        </div>
      </div>
    `;

    beforeEach(() => {
      setPerplexityLocation('conv-2026-09');
    });

    it('extracts the user query from the renderer-backed bubble', () => {
      loadFixture(
        userBubble('<p class="my-2">first question</p>') +
          answer('<p>first answer</p>') +
          userBubble('<p class="my-2">second question</p>') +
          answer('<p>second answer</p>')
      );

      const messages = extractor.extractMessages();

      expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
      expect(messages[0].content).toBe('first question');
      expect(messages[2].content).toBe('second question');
    });

    it('titles the conversation from the renderer-backed bubble', () => {
      loadFixture(
        userBubble('<p class="my-2">what changed on 2026-09-25</p>') + answer('<p>a</p>')
      );

      expect(extractor.getTitle()).toBe('what changed on 2026-09-25');
    });

    it('extracts the full text of a long query that the bubble clips visually', () => {
      const paragraphs = Array.from(
        { length: 12 },
        (_, i) => `<p class="my-2">line ${i + 1} of a long prompt</p>`
      ).join('');
      loadFixture(userBubble(paragraphs) + answer('<p>a</p>'));

      const [user] = extractor.extractMessages();

      expect(user.role).toBe('user');
      expect(user.content).toContain('line 1 of a long prompt');
      expect(user.content).toContain('line 12 of a long prompt');
    });

    it('does not count a legacy span twice when it sits inside a renderer-backed bubble', () => {
      // Belt and braces for a transitional markup that carries both forms.
      loadFixture(
        userBubble('<p class="my-2"><span class="select-text">both forms</span></p>') +
          answer('<p>a</p>')
      );

      const messages = extractor.extractMessages();

      expect(messages.filter(m => m.role === 'user')).toHaveLength(1);
      expect(messages[0].content).toBe('both forms');
    });
  });
});
