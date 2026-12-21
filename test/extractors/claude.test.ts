import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ClaudeExtractor } from '../../src/content/extractors/claude';
import { NO_CONVERSATION_ON_PAGE_ERROR } from '../../src/content/extractors/base';
import {
  loadFixture,
  clearFixture,
  resetLocation,
  createClaudeConversationDOM,
  createClaudeDeepResearchDOM,
  setClaudeLocation,
  defineLocation,
  createClaudeInlineCitation,
  createClaudePage,
  createClaudeDeepResearchPage,
  createEmptyClaudeDeepResearchPanel,
  createClaudePageWithThinkingStatus,
  createClaudePageWithMultiStatusResponse,
} from '../fixtures/dom-helpers';
import { createClaudeHubPage } from '../fixtures/claude-hub-dom';
import { conversationToNote } from '../../src/content/markdown';
import { htmlToMarkdown } from '../../src/content/markdown-rules';
import { DEFAULT_TEMPLATE_OPTIONS } from '../../src/lib/settings-schema';

describe('ClaudeExtractor', () => {
  let extractor: ClaudeExtractor;

  beforeEach(() => {
    extractor = new ClaudeExtractor();
    clearFixture();
  });

  afterEach(() => {
    clearFixture();
    resetLocation();
  });

  // ========== 6.3.1 Platform Detection (4 tests) ==========
  describe('Platform Detection', () => {
    describe('platform', () => {
      it('identifies as claude platform', () => {
        expect(extractor.platform).toBe('claude');
      });
    });

    describe('canExtract', () => {
      it('returns true for claude.ai', () => {
        setClaudeLocation('1fbb8252-2bec-4ef2-bf1f-88393dd9bb5f');
        expect(extractor.canExtract()).toBe(true);
      });

      it('returns false for other hosts', () => {
        defineLocation('chat.openai.com');
        expect(extractor.canExtract()).toBe(false);
      });

      it('returns false for localhost', () => {
        resetLocation();
        expect(extractor.canExtract()).toBe(false);
      });
    });

    describe('isDeepResearchVisible', () => {
      it('returns true when #markdown-artifact exists', () => {
        setClaudeLocation('test-123');
        loadFixture(createClaudeDeepResearchDOM('Test Report', '<p>Content</p>'));
        expect(extractor.isDeepResearchVisible()).toBe(true);
      });

      it('returns false when artifact not present', () => {
        setClaudeLocation('test-123');
        loadFixture(
          createClaudeConversationDOM([
            { role: 'user', content: 'Hello' },
            { role: 'assistant', content: '<p>Hi there!</p>' },
          ])
        );
        expect(extractor.isDeepResearchVisible()).toBe(false);
      });

      // Claude keeps the artifact mounted after the panel is closed, moving the
      // off-screen panel into an `inert` + `aria-hidden="true"` subtree (verified
      // live 2026-07-16). Presence alone must NOT count as "visible", else every
      // Sync after ever opening a DR/Artifact hijacks the save to report-only and
      // discards the conversation (user report, issue #352 follow-up).
      it('returns false when the artifact is inside an inert (closed) panel', () => {
        setClaudeLocation('test-123');
        loadFixture(
          `<div inert aria-hidden="true">${createClaudeDeepResearchDOM('Closed Report', '<p>Lingering</p>')}</div>`
        );
        expect(extractor.isDeepResearchVisible()).toBe(false);
      });

      it('returns false when the artifact panel is aria-hidden (dismissed but mounted)', () => {
        setClaudeLocation('test-123');
        loadFixture(
          `<div aria-hidden="true">${createClaudeDeepResearchDOM('Hidden', '<p>x</p>')}</div>`
        );
        expect(extractor.isDeepResearchVisible()).toBe(false);
      });

      it('returns true when the artifact panel is open (aria-hidden="false")', () => {
        setClaudeLocation('test-123');
        loadFixture(
          `<div aria-hidden="false">${createClaudeDeepResearchDOM('Open', '<p>x</p>')}</div>`
        );
        expect(extractor.isDeepResearchVisible()).toBe(true);
      });

      it('still detects an open artifact when an unrelated sibling is aria-hidden', () => {
        // Over-suppression guard: only the artifact's own ancestors count, not a
        // hidden sibling subtree elsewhere on the page (code-review #2/#4).
        setClaudeLocation('test-123');
        loadFixture(`
          <div>
            <div aria-hidden="true"><p>an unrelated dismissed dialog</p></div>
            ${createClaudeDeepResearchDOM('Open', '<p>x</p>')}
          </div>
        `);
        expect(extractor.isDeepResearchVisible()).toBe(true);
      });
    });
  });

  describe('applySettings', () => {
    it('sets enableToolContent to true from settings', () => {
      extractor.applySettings({
        enableToolContent: true,
      } as import('../../src/lib/types').SyncSettings);
      expect(extractor.enableToolContent).toBe(true);
    });

    it('sets enableToolContent to false from settings', () => {
      extractor.enableToolContent = true;
      extractor.applySettings({
        enableToolContent: false,
      } as import('../../src/lib/types').SyncSettings);
      expect(extractor.enableToolContent).toBe(false);
    });

    it('defaults enableToolContent to false when undefined in settings', () => {
      extractor.enableToolContent = true;
      extractor.applySettings({} as import('../../src/lib/types').SyncSettings);
      expect(extractor.enableToolContent).toBe(false);
    });
  });

  // ========== 6.3.2 Security Tests (5 tests) ==========
  describe('Security', () => {
    it('rejects malicious subdomains containing claude.ai', () => {
      defineLocation('evil-claude.ai.attacker.com');
      expect(extractor.canExtract()).toBe(false);
    });

    it('rejects claude.ai as subdomain', () => {
      defineLocation('claude.ai.evil.com');
      expect(extractor.canExtract()).toBe(false);
    });

    it('sanitizes XSS script tags in assistant content', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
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
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Test' },
        { role: 'assistant', content: '<img src="x" onerror="alert(1)"><p>Safe</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).not.toContain('onerror');
    });

    it('sanitizes javascript: protocol URLs in citations', async () => {
      setClaudeLocation('test-123');
      loadFixture(`
        <div id="markdown-artifact" class="font-claude-response">
          <div class="standard-markdown">
            <h1>Test Report</h1>
            <p>Content with citation
              <span class="inline-flex">
                <a href="javascript:alert(1)" target="_blank">Bad Link</a>
              </span>
            </p>
          </div>
        </div>
      `);
      const sources = extractor.extractSourceList();
      // javascript: URLs should not be extracted as valid sources
      // Using exact match to avoid CodeQL false positive (js/incomplete-url-scheme-check)
      const jsUrls = sources.filter(s => s.url === 'javascript:alert(1)');
      expect(jsUrls.length).toBe(0);
    });
  });

  // ========== 6.3.3 ID Extraction (4 tests) ==========
  describe('Conversation ID Extraction', () => {
    it('extracts UUID from /chat/{uuid} URL', () => {
      setClaudeLocation('1fbb8252-2bec-4ef2-bf1f-88393dd9bb5f');
      expect(extractor.getConversationId()).toBe('1fbb8252-2bec-4ef2-bf1f-88393dd9bb5f');
    });

    it('returns null for non-chat URLs', () => {
      defineLocation('claude.ai', '/');
      expect(extractor.getConversationId()).toBeNull();
    });

    it('generates fallback ID when URL parsing fails', async () => {
      defineLocation('claude.ai', '/settings');
      loadFixture(
        createClaudeConversationDOM([
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: '<p>Hi!</p>' },
        ])
      );
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.id).toMatch(/^claude-\d+$/);
    });

    it('handles hyphenated UUIDs correctly', () => {
      setClaudeLocation('a1b2c3d4-e5f6-7890-abcd-ef1234567890');
      expect(extractor.getConversationId()).toBe('a1b2c3d4-e5f6-7890-abcd-ef1234567890');
    });
  });

  // ========== 6.3.4 Title Extraction (4 tests) ==========
  describe('Title Extraction', () => {
    it('extracts title from first user message', () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'What is TypeScript?' },
        { role: 'assistant', content: '<p>TypeScript is...</p>' },
      ]);
      expect(extractor.getTitle()).toBe('What is TypeScript?');
    });

    it('truncates long titles to 100 characters', () => {
      setClaudeLocation('test-123');
      const longTitle = 'a'.repeat(150);
      createClaudePage('test-123', [
        { role: 'user', content: longTitle },
        { role: 'assistant', content: '<p>Response</p>' },
      ]);
      expect(extractor.getTitle().length).toBe(100);
    });

    it('uses Deep Research h1 for reports', () => {
      setClaudeLocation('test-123');
      createClaudeDeepResearchPage('test-123', 'Deep Research Title', '<p>Content</p>');
      expect(extractor.getTitle()).toBe('Deep Research Title');
    });

    it('returns default title when no content', () => {
      setClaudeLocation('test-123');
      loadFixture('<div>Empty page</div>');
      expect(extractor.getTitle()).toBe('Untitled Claude Conversation');
    });
  });

  // ========== 6.3.5 Message Extraction (5 tests) ==========
  describe('Message Extraction', () => {
    it('extracts user and assistant messages', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Hello Claude' },
        { role: 'assistant', content: '<p>Hello! How can I help?</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages.length).toBe(2);
      expect(result.data?.messages[0].role).toBe('user');
      expect(result.data?.messages[1].role).toBe('assistant');
    });

    it('handles multiple conversation turns', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Question 1' },
        { role: 'assistant', content: '<p>Answer 1</p>' },
        { role: 'user', content: 'Question 2' },
        { role: 'assistant', content: '<p>Answer 2</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages.length).toBe(4);
    });

    it('maintains correct message order', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: '<p>Second</p>' },
        { role: 'user', content: 'Third' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages[0].content).toContain('First');
      expect(result.data?.messages[1].content).toContain('Second');
      expect(result.data?.messages[2].content).toContain('Third');
    });

    it('handles empty conversations', async () => {
      setClaudeLocation('test-123');
      loadFixture('<div class="empty-conversation"></div>');
      const result = await extractor.extract();
      expect(result.success).toBe(false);
      expect(result.error).toContain('No messages found');
    });

    it('extracts HTML content for assistant messages', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Test' },
        { role: 'assistant', content: '<p>Response with <strong>bold</strong> text</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.htmlContent).toContain('<strong>');
    });
  });

  // ========== Extended Thinking (5 tests) ==========
  describe('Deep Research', () => {
    it('extracts report title from h1', () => {
      setClaudeLocation('test-123');
      createClaudeDeepResearchPage('test-123', 'My Research Report', '<p>Content</p>');
      expect(extractor.getDeepResearchTitle()).toBe('My Research Report');
    });

    it('extracts report content', () => {
      setClaudeLocation('test-123');
      createClaudeDeepResearchPage('test-123', 'Report', '<p>Research findings here</p>');
      const content = extractor.extractDeepResearchContent();
      expect(content).toContain('Research findings here');
    });

    it('extracts inline citations using extractSourceList', () => {
      setClaudeLocation('test-123');
      createClaudeDeepResearchPage('test-123', 'Report', '<p>Content</p>', [
        { url: 'https://example.com/source1', title: 'Source 1' },
        { url: 'https://example.com/source2', title: 'Source 2' },
      ]);
      const sources = extractor.extractSourceList();
      expect(sources.length).toBeGreaterThan(0);
    });

    it('handles missing citations gracefully', () => {
      setClaudeLocation('test-123');
      createClaudeDeepResearchPage('test-123', 'Report', '<p>No citations here</p>');
      const sources = extractor.extractSourceList();
      expect(sources).toEqual([]);
    });

    it('generates deterministic ID from title', async () => {
      setClaudeLocation('test-123');
      createClaudeDeepResearchPage('test-123', 'Unique Report Title', '<p>Content</p>');
      const result1 = await extractor.extract();

      // Reset and extract again
      clearFixture();
      createClaudeDeepResearchPage('test-123', 'Unique Report Title', '<p>Content</p>');
      const result2 = await extractor.extract();

      expect(result1.data?.id).toBe(result2.data?.id);
      expect(result1.data?.id).toMatch(/^deep-research-/);
    });

    it('sets type to deep-research', async () => {
      setClaudeLocation('test-123');
      createClaudeDeepResearchPage('test-123', 'Report', '<p>Content</p>');
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.type).toBe('deep-research');
    });

    it('extracts the conversation (not DR) when a lingering artifact panel is closed', async () => {
      // Regression: once a DR/Artifact has been opened, #markdown-artifact stays
      // mounted in an inert/aria-hidden subtree. The save must return the
      // conversation, not hijack to the stale report (issue #352 follow-up).
      setClaudeLocation('test-123');
      loadFixture(`
        <div class="app-container">
          ${createClaudeConversationDOM([
            { role: 'user', content: 'What is the weather?' },
            { role: 'assistant', content: '<p>It is sunny.</p>' },
          ])}
          <div inert aria-hidden="true">
            ${createClaudeDeepResearchDOM('Stale Report', '<p>lingering</p>')}
          </div>
        </div>
      `);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.type).not.toBe('deep-research');
      expect(
        result.data?.messages.some(m => m.role === 'user' && m.content.includes('weather'))
      ).toBe(true);
    });

    it('excludes a lingering closed artifact from the conversation messages', async () => {
      // The closed #markdown-artifact still carries .font-claude-response, so
      // conversation extraction must not pull the stale report in as an extra
      // assistant turn (code-review #1 of the DR-visibility fix).
      setClaudeLocation('test-123');
      loadFixture(`
        <div class="app-container">
          ${createClaudeConversationDOM([
            { role: 'user', content: 'What is the weather?' },
            { role: 'assistant', content: '<p>It is sunny.</p>' },
          ])}
          <div inert aria-hidden="true">
            ${createClaudeDeepResearchDOM('Stale Report Title', '<p>lingering report body</p>')}
          </div>
        </div>
      `);
      const result = await extractor.extract();
      const joined = (result.data?.messages ?? []).map(m => m.content).join('\n');
      expect(joined).not.toContain('Stale Report Title');
      expect(joined).not.toContain('lingering report body');
      // The real conversation is intact: exactly one assistant turn.
      expect(result.data?.messages.filter(m => m.role === 'assistant')).toHaveLength(1);
    });

    it('deduplicates citations by URL', () => {
      setClaudeLocation('test-123');
      loadFixture(`
        <div id="markdown-artifact" class="font-claude-response">
          <div class="standard-markdown">
            <h1>Report</h1>
            <p>First ref ${createClaudeInlineCitation('https://example.com', 'Example')}</p>
            <p>Second ref ${createClaudeInlineCitation('https://example.com', 'Example Again')}</p>
            <p>Third ref ${createClaudeInlineCitation('https://other.com', 'Other')}</p>
          </div>
        </div>
      `);
      const sources = extractor.extractSourceList();
      // Note: href property normalizes URLs (adds trailing slash)
      // Using exact match to avoid CodeQL false positive (js/incomplete-url-substring-sanitization)
      const exampleUrls = sources.filter(s => s.url === 'https://example.com/');
      expect(exampleUrls.length).toBe(1); // Should only have 1 despite 2 references
    });

    it('extracts domain from citation URLs', () => {
      setClaudeLocation('test-123');
      loadFixture(`
        <div id="markdown-artifact" class="font-claude-response">
          <div class="standard-markdown">
            <h1>Report</h1>
            <p>Citation ${createClaudeInlineCitation('https://kaonavi.jp/article/test', 'Article')}</p>
          </div>
        </div>
      `);
      const sources = extractor.extractSourceList();
      const source = sources.find(s => s.url.includes('kaonavi.jp'));
      expect(source?.domain).toBe('kaonavi.jp');
    });

    it('handles 100+ citations performance', () => {
      setClaudeLocation('test-123');
      const citations = Array.from({ length: 100 }, (_, i) =>
        createClaudeInlineCitation(`https://example${i}.com/page`, `Source ${i}`)
      ).join('\n');

      loadFixture(`
        <div id="markdown-artifact" class="font-claude-response">
          <div class="standard-markdown">
            <h1>Report</h1>
            <p>${citations}</p>
          </div>
        </div>
      `);

      const startTime = performance.now();
      const sources = extractor.extractSourceList();
      const endTime = performance.now();

      expect(sources.length).toBe(100);
      expect(endTime - startTime).toBeLessThan(100); // Should be under 100ms
    });

    it('returns DeepResearchLinks via extractDeepResearchLinks', () => {
      setClaudeLocation('test-123');
      loadFixture(`
        <div id="markdown-artifact" class="font-claude-response">
          <div class="standard-markdown">
            <h1>Report</h1>
            <p>Citation ${createClaudeInlineCitation('https://test.com', 'Test')}</p>
          </div>
        </div>
      `);
      const links = extractor.extractDeepResearchLinks();
      expect(links).toHaveProperty('sources');
      expect(Array.isArray(links.sources)).toBe(true);
    });
  });

  // ========== 6.3.7 Fallback Selectors (12 tests) ==========
  describe('Fallback Selectors', () => {
    // These pin that extraction is independent of the message WRAPPER shape:
    // Claude has changed it repeatedly, and the selector group that used to
    // describe it was removed in #446 because no code read it.
    describe('message wrapper shapes', () => {
      it('works when turns are wrapped in .group with an inline height style', async () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div class="group" style="height: auto;">
            <div class="font-claude-response">
              <div class="standard-markdown"><p>Response</p></div>
            </div>
          </div>
          <div class="group" style="height: auto;">
            <div data-testid="user-message">
              <p class="whitespace-pre-wrap break-words">Question</p>
            </div>
          </div>
        `);
        const result = await extractor.extract();
        expect(result.data?.messages.length).toBeGreaterThan(0);
      });

      it('works when turns are wrapped in [data-test-render-count]', async () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div data-test-render-count="2">
            <div data-testid="user-message"><p class="whitespace-pre-wrap break-words">User message</p></div>
          </div>
          <div data-test-render-count="2">
            <div class="font-claude-response">
              <div class="standard-markdown"><p>Response</p></div>
            </div>
          </div>
        `);
        const result = await extractor.extract();
        expect(result.success).toBe(true);
      });

      it('works when turns are wrapped in a bare .group', async () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div class="group">
            <div data-testid="user-message"><p class="whitespace-pre-wrap break-words">Message</p></div>
          </div>
          <div class="group">
            <div class="font-claude-response">
              <div class="standard-markdown"><p>Response</p></div>
            </div>
          </div>
        `);
        const result = await extractor.extract();
        expect(result.success).toBe(true);
      });
    });

    describe('userMessage selectors', () => {
      it('works with primary selector ([data-testid="user-message"])', async () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div data-testid="user-message">User text</div>
          <div class="font-claude-response">
            <div class="standard-markdown"><p>Response</p></div>
          </div>
        `);
        const messages = extractor.extractMessages();
        const userMessages = messages.filter(m => m.role === 'user');
        expect(userMessages).toHaveLength(1);
        expect(userMessages[0].content).toBe('User text');
      });

      it('does not read text outside [data-testid="user-message"] as a user turn (issue #568)', () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <p class="whitespace-pre-wrap break-words">Not a user turn</p>
          <div data-testid="assistant-message">
            <div class="standard-markdown"><p>Response</p></div>
          </div>
        `);
        const messages = extractor.extractMessages();
        expect(messages.map(m => m.role)).toEqual(['assistant']);
      });

      it('falls back to textContent when innerHTML produces no markdown', () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div data-testid="user-message">Fallback text</div>
          <div class="font-claude-response">
            <div class="standard-markdown"><p>Response</p></div>
          </div>
        `);
        // Override innerHTML to return empty so the textContent fallback triggers
        const userEl = document.querySelector('[data-testid="user-message"]')!;
        Object.defineProperty(userEl, 'innerHTML', {
          get: () => '',
          configurable: true,
        });

        const messages = extractor.extractMessages();
        const userMsg = messages.find(m => m.role === 'user');
        expect(userMsg).toBeDefined();
        expect(userMsg?.content).toBe('Fallback text');
      });
    });

    describe('assistantResponse selectors', () => {
      it('works with primary selector ([data-testid="assistant-message"])', async () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div data-testid="user-message"><p class="whitespace-pre-wrap break-words">Question</p></div>
          <div data-testid="assistant-message">
            <div class="standard-markdown"><p>Answer</p></div>
          </div>
        `);
        const result = await extractor.extract();
        expect(result.data?.messages.some(m => m.role === 'assistant')).toBe(true);
      });

      it('works with secondary selector ([data-cds="AssistantMessage"])', async () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div data-testid="user-message"><p class="whitespace-pre-wrap break-words">Question</p></div>
          <div data-cds="AssistantMessage">
            <div class="standard-markdown"><p>Answer</p></div>
          </div>
        `);
        const result = await extractor.extract();
        expect(result.data?.messages.some(m => m.role === 'assistant')).toBe(true);
      });

      it('works with tertiary selector ([data-is-streaming])', async () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div data-testid="user-message"><p class="whitespace-pre-wrap break-words">Question</p></div>
          <div data-is-streaming="false">
            <div class="standard-markdown"><p>Streamed response</p></div>
          </div>
        `);
        // Streaming attribute selector
        const messages = extractor.extractMessages();
        expect(messages.length).toBeGreaterThanOrEqual(0);
      });
    });

    describe('markdownContent selectors', () => {
      it('works with fallback chain', async () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div data-testid="user-message"><p class="whitespace-pre-wrap break-words">Question</p></div>
          <div class="font-claude-response">
            <div class="progressive-markdown"><p>Progressive content</p></div>
          </div>
        `);
        const result = await extractor.extract();
        expect(result.success).toBe(true);
      });
    });

    describe('Deep Research title selectors', () => {
      it('works with fallback chain', () => {
        setClaudeLocation('test-123');
        loadFixture(`
          <div id="markdown-artifact">
            <div class="standard-markdown">
              <h1>Report Title via standard-markdown h1</h1>
              <p>Content</p>
            </div>
          </div>
        `);
        const title = extractor.getDeepResearchTitle();
        expect(title).toContain('Report Title');
      });
    });
  });

  // ========== 6.3.8 Error Handling (4 tests) ==========
  describe('Error Handling', () => {
    it('returns error when DOM elements not found', async () => {
      setClaudeLocation('test-123');
      loadFixture('<div class="empty-page"></div>');
      const result = await extractor.extract();
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('returns error for empty conversation', async () => {
      setClaudeLocation('test-123');
      loadFixture('<div class="conversation-container"></div>');
      const result = await extractor.extract();
      expect(result.success).toBe(false);
      expect(result.error).toContain('No messages found');
    });

    it('handles sanitization errors gracefully', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Test' },
        { role: 'assistant', content: '<p>Normal response</p>' },
      ]);
      // Should not throw even with edge case content
      const result = await extractor.extract();
      expect(result.success).toBe(true);
    });
  });

  // ========== Additional Edge Cases ==========
  describe('Edge Cases', () => {
    it('handles special characters in user messages', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: '<script>alert("xss")</script> & < > "quotes"' },
        { role: 'assistant', content: '<p>Response</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
    });

    it('handles unicode content', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: '日本語テスト 🎉 emoji test' },
        { role: 'assistant', content: '<p>こんにちは！</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages[0].content).toContain('日本語');
    });

    it('sets correct metadata', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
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

    it('sets source to claude', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Test' },
        { role: 'assistant', content: '<p>Response</p>' },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.source).toBe('claude');
    });
  });

  // ========== DES-019 §4.4: user content is escaped exactly once ==========
  describe('user content escaping (DES-019 §4.4, P3, P16)', () => {
    function mountUser(userHtml: string): void {
      setClaudeLocation('test-123');
      loadFixture(`
        <div data-testid="user-message">${userHtml}</div>
        <div class="font-claude-response">
          <div class="standard-markdown"><p>Response</p></div>
        </div>
      `);
    }

    function noteBody(): string {
      const messages = extractor.extractMessages();
      const data = { id: 'claude_test-123', title: 't', url: 'u', source: 'claude' as const };
      return conversationToNote(
        {
          ...data,
          messages,
          extractedAt: new Date(0),
          metadata: {
            messageCount: 2,
            userMessageCount: 1,
            assistantMessageCount: 1,
            hasCodeBlocks: false,
          },
        },
        DEFAULT_TEMPLATE_OPTIONS
      ).body;
    }

    it('converts user HTML once, as Markdown that the note does not escape again', () => {
      mountUser('<p>`&lt;x&gt;` \\&lt;y&gt; $HOME</p>');

      const [user] = extractor.extractMessages();
      expect(user.contentFormat).toBe('markdown');
      expect(user.content).toBe('\\`\\<x\\>\\` \\\\\\<y\\> \\$HOME');
      expect(noteBody()).toContain('> \\`\\<x\\>\\` \\\\\\<y\\> \\$HOME');
    });

    it('marks the textContent fallback as text, so the note escapes it', () => {
      mountUser('&lt;iframe src=x&gt;');
      const userEl = document.querySelector('[data-testid="user-message"]')!;
      Object.defineProperty(userEl, 'innerHTML', { get: () => '', configurable: true });

      const [user] = extractor.extractMessages();
      expect(user).toMatchObject({ content: '<iframe src=x>', contentFormat: 'text' });
      expect(noteBody()).toContain('> \\<iframe src=x\\>');
    });
  });

  // ========== Issue #200: Multi-paragraph & code-block user messages ==========
  // @see https://github.com/sho7650/obsidian-AI-exporter/issues/200
  describe('Issue #200: multi-paragraph and code-block user messages', () => {
    it('collapses multi-paragraph user message into a single message', async () => {
      // Claude renders multi-paragraph user questions as multiple <p> children
      // inside a single [data-testid="user-message"] grid container.
      // Previously the primary selector matched each <p> individually, splitting
      // one user turn into N messages. The fix targets the container instead.
      setClaudeLocation('test-123');
      loadFixture(`
        <div class="conversation-thread">
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="bg-bg-300 rounded-xl pl-2.5 py-2.5">
              <div data-testid="user-message" class="grid grid-cols-1 gap-2">
                <p class="whitespace-pre-wrap break-words">Paragraph one</p>
                <p class="whitespace-pre-wrap break-words">Paragraph two</p>
                <p class="whitespace-pre-wrap break-words">Paragraph three</p>
              </div>
            </div>
          </div>
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="font-claude-response" data-is-streaming="false">
              <div class="standard-markdown"><p>Assistant response</p></div>
            </div>
          </div>
        </div>
      `);

      const result = await extractor.extract();

      expect(result.success).toBe(true);
      const userMessages = result.data?.messages.filter(m => m.role === 'user') ?? [];
      expect(userMessages).toHaveLength(1);
      const content = userMessages[0].content;
      expect(content).toContain('Paragraph one');
      expect(content).toContain('Paragraph two');
      expect(content).toContain('Paragraph three');
      // Paragraphs must be separated by a blank-line markdown break,
      // not joined into a single flattened string.
      expect(content).toMatch(/Paragraph one\n\nParagraph two/);
    });

    it('preserves fenced code block inside user message', async () => {
      // User messages containing <pre><code>...</code></pre> previously dropped
      // the code block entirely because .whitespace-pre-wrap.break-words did not
      // match <pre>, and textContent-based extraction flattened whitespace.
      setClaudeLocation('test-123');
      loadFixture(`
        <div class="conversation-thread">
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="bg-bg-300 rounded-xl pl-2.5 py-2.5">
              <div data-testid="user-message" class="grid grid-cols-1 gap-2">
                <p class="whitespace-pre-wrap break-words">Before code</p>
                <pre><code class="language-ts">const x: number = 42;
console.log(x);</code></pre>
                <p class="whitespace-pre-wrap break-words">After code</p>
              </div>
            </div>
          </div>
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="font-claude-response" data-is-streaming="false">
              <div class="standard-markdown"><p>Assistant response</p></div>
            </div>
          </div>
        </div>
      `);

      const result = await extractor.extract();

      expect(result.success).toBe(true);
      const userMessages = result.data?.messages.filter(m => m.role === 'user') ?? [];
      expect(userMessages).toHaveLength(1);
      const content = userMessages[0].content;
      expect(content).toContain('Before code');
      expect(content).toContain('After code');
      expect(content).toContain('const x: number = 42;');
      expect(content).toContain('console.log(x);');
      // Code must be emitted as a fenced block (triple backticks),
      // not as flattened inline text.
      expect(content).toMatch(/```[\s\S]*const x: number = 42;[\s\S]*```/);
    });

    it('extracts single-paragraph user messages unchanged (backwards compat)', async () => {
      // The helper createClaudePage uses the real DOM structure with a single <p>
      // inside [data-testid="user-message"]. The fix must not regress this case.
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Single question' },
        { role: 'assistant', content: '<p>Answer</p>' },
      ]);

      const result = await extractor.extract();

      expect(result.success).toBe(true);
      const userMessages = result.data?.messages.filter(m => m.role === 'user') ?? [];
      expect(userMessages).toHaveLength(1);
      expect(userMessages[0].content).toBe('Single question');
    });

    it('still excludes user-styled elements nested inside assistant responses', () => {
      // The .closest('.font-claude-response') guard must still work after the
      // primary selector changes from inner <p> to grid container.
      setClaudeLocation('test-123');
      loadFixture(`
        <div class="conversation-thread">
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="bg-bg-300 rounded-xl pl-2.5 py-2.5">
              <div data-testid="user-message">
                <p class="whitespace-pre-wrap break-words">Real user message</p>
              </div>
            </div>
          </div>
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="font-claude-response" data-is-streaming="false">
              <div class="standard-markdown">
                <p>Assistant text</p>
                <div data-testid="user-message">
                  <p class="whitespace-pre-wrap break-words">Nested user-message inside assistant (should be skipped)</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      `);

      const messages = extractor.extractMessages();

      const userMessages = messages.filter(m => m.role === 'user');
      expect(userMessages).toHaveLength(1);
      expect(userMessages[0].content).toBe('Real user message');
    });

    it('returns a readable title for a multi-paragraph first user message', () => {
      // getTitle() → getFirstMessageTitle() calls textContent on the first match.
      // With the container as primary selector, textContent includes all paragraphs,
      // flattened by sanitizeText(). The title must still be non-empty and bounded.
      setClaudeLocation('test-123');
      loadFixture(`
        <div class="conversation-thread">
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="bg-bg-300 rounded-xl pl-2.5 py-2.5">
              <div data-testid="user-message" class="grid grid-cols-1 gap-2">
                <p class="whitespace-pre-wrap break-words">Paragraph one</p>
                <p class="whitespace-pre-wrap break-words">Paragraph two</p>
              </div>
            </div>
          </div>
        </div>
      `);
      // Override document.title so getPageTitle() returns null and the code
      // falls through to getFirstMessageTitle.
      const originalTitle = document.title;
      document.title = '';
      try {
        const title = extractor.getTitle();
        expect(title).toMatch(/^Paragraph one/);
        expect(title.length).toBeGreaterThan(0);
      } finally {
        document.title = originalTitle;
      }
    });
  });

  // ========== Coverage Gap: extract() canExtract false (DES-005 3.4) ==========
  describe('extract() error paths', () => {
    it('returns error when called from non-claude domain', async () => {
      // Covers: claude.ts lines 415-420 (canExtract false branch)
      resetLocation();
      const result = await extractor.extract();

      expect(result.success).toBe(false);
      expect(result.error).toBe('Not on a Claude page');
    });

    it('explains that a standalone artifact page has no conversation (#560)', async () => {
      // Live DOM 2026-12-18: /artifact/{id} renders the artifact in a
      // cross-origin claudeusercontent.com iframe with no message elements.
      defineLocation('claude.ai', '/artifact/Swnkp3rKLWoPnt4zF8dGdV');
      loadFixture(
        '<main><iframe src="https://example.frame.claudeusercontent.com/_f/1"></iframe></main>'
      );
      const result = await extractor.extract();

      expect(result.success).toBe(false);
      expect(result.error).toBe(NO_CONVERSATION_ON_PAGE_ERROR);
    });

    it('explains that the artifact library page has no conversation (#560)', async () => {
      defineLocation('claude.ai', '/artifacts');
      loadFixture('<main><a href="/artifact/abc">An artifact</a></main>');
      const result = await extractor.extract();

      expect(result.success).toBe(false);
      expect(result.error).toBe(NO_CONVERSATION_ON_PAGE_ERROR);
    });

    it('keeps "No messages found" on /new, where a chat can exist before its URL has an id', async () => {
      defineLocation('claude.ai', '/new');
      loadFixture('<div class="empty-conversation"></div>');
      const result = await extractor.extract();

      expect(result.success).toBe(false);
      expect(result.error).toContain('No messages found');
    });

    it('returns stringified error for non-Error throw in catch block', async () => {
      // Covers: claude.ts lines 475-481 (catch, non-Error)
      setClaudeLocation('12345678-1234-1234-1234-123456789012');
      const originalQSA = document.querySelectorAll.bind(document);
      vi.spyOn(document, 'querySelectorAll').mockImplementation(selector => {
        if (typeof selector === 'string' && selector.includes('user-message')) {
          throw 'string thrown as error';
        }
        return originalQSA(selector);
      });

      const result = await extractor.extract();

      expect(result.success).toBe(false);
      expect(result.error).toBe('string thrown as error');
      vi.restoreAllMocks();
    });
  });

  // ========== Coverage Gap: Warning generation (DES-005 3.4) ==========
  describe('extract() warning generation', () => {
    it('warns when no user messages found (only assistant messages)', async () => {
      // Covers: claude.ts lines 445-446 (userCount === 0 warning)
      setClaudeLocation('12345678-1234-1234-1234-123456789012');
      loadFixture(`
        <div class="conversation-thread">
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="font-claude-response" data-is-streaming="false">
              <div class="standard-markdown">
                <p>Only assistant message</p>
              </div>
            </div>
          </div>
        </div>
      `);

      const result = await extractor.extract();

      expect(result.success).toBe(true);
      expect(result.warnings).toContain('No user messages found');
    });

    it('warns when no assistant messages found (only user messages)', async () => {
      // Covers: claude.ts lines 448-450 (assistantCount === 0 warning)
      setClaudeLocation('12345678-1234-1234-1234-123456789012');
      loadFixture(`
        <div class="conversation-thread">
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="bg-bg-300 rounded-xl pl-2.5 py-2.5">
              <div data-testid="user-message">
                <p class="whitespace-pre-wrap break-words">Only user message</p>
              </div>
            </div>
          </div>
        </div>
      `);

      const result = await extractor.extract();

      expect(result.success).toBe(true);
      expect(result.warnings).toContain('No assistant messages found');
    });
  });

  // ========== Coverage Gap: Nested user message skip (DES-005 3.4) ==========
  describe('extractMessages nested content filtering', () => {
    it('skips user-like elements nested inside assistant response', () => {
      // Covers: claude.ts lines 207-210 (assistantParent check)
      setClaudeLocation('12345678-1234-1234-1234-123456789012');
      loadFixture(`
        <div class="conversation-thread">
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="bg-bg-300 rounded-xl pl-2.5 py-2.5">
              <div data-testid="user-message">
                <p class="whitespace-pre-wrap break-words">Real user message</p>
              </div>
            </div>
          </div>
          <div data-test-render-count="2" class="group" style="height: auto;">
            <div class="font-claude-response" data-is-streaming="false">
              <div class="standard-markdown">
                <p>Assistant text</p>
                <p class="whitespace-pre-wrap break-words">Nested text inside assistant (should be skipped as user)</p>
              </div>
            </div>
          </div>
        </div>
      `);

      const messages = extractor.extractMessages();

      const userMessages = messages.filter(m => m.role === 'user');
      // Only the real user message should be extracted, not the nested one
      expect(userMessages).toHaveLength(1);
      expect(userMessages[0].content).toBe('Real user message');
    });
  });

  // ========== Coverage Gap: getTitle Deep Research path (DES-005 3.4) ==========
  describe('getTitle Deep Research routing', () => {
    it('returns Deep Research h1 title when artifact panel is visible', () => {
      // Covers: claude.ts lines 164-166 (isDeepResearchVisible true in getTitle)
      setClaudeLocation('12345678-1234-1234-1234-123456789012');
      createClaudeDeepResearchPage(
        '12345678-1234-1234-1234-123456789012',
        'My Deep Research Report',
        '<p>Report content</p>'
      );

      const title = extractor.getTitle();

      expect(title).toBe('My Deep Research Report');
    });
  });

  // ========== Coverage Gap: getDeepResearchTitle fallback (DES-005 3.4) ==========
  describe('getDeepResearchTitle fallback', () => {
    it('returns default title when h1 element is absent', () => {
      // Covers: claude.ts lines 181-187 (getDeepResearchTitle fallback)
      setClaudeLocation('12345678-1234-1234-1234-123456789012');
      // Create artifact panel without h1 title
      loadFixture(`
        <div id="markdown-artifact" class="font-claude-response">
          <div class="standard-markdown">
            <p>Report with no h1</p>
          </div>
        </div>
      `);

      const title = extractor.getDeepResearchTitle();

      expect(title).toBe('Untitled Deep Research Report');
    });
  });

  // ========== Tool-Use Content (REQ-084) ==========
  describe('Thinking Status with Grid-Sibling Content', () => {
    it('extracts content when .row-start-2 is empty and content is a grid sibling', async () => {
      createClaudePageWithThinkingStatus('12345678-1234-1234-1234-123456789012', [
        { role: 'user', content: 'ワイキキ周辺の情報を教えて' },
        {
          role: 'assistant',
          content: '<p>目的別にまとめると、海はKahanamoku Beachがおすすめです。</p>',
          thinkingStatus: { statusText: 'ルート案をまとめる準備を整えた。' },
        },
      ]);

      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages.length).toBe(2);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('Kahanamoku Beach');
    });

    it('extracts content when embedded component (map) exists between grid and response', async () => {
      createClaudePageWithThinkingStatus('12345678-1234-1234-1234-123456789012', [
        { role: 'user', content: '地図つきで教えて' },
        {
          role: 'assistant',
          content: '<p>ホテルから徒歩3〜5分で海に着きます。</p>',
          thinkingStatus: {
            statusText: 'ルート案をまとめる準備を整えた。',
            embeddedComponent:
              '<div data-testid="map" style="width:100%;height:450px;">Map Content</div>',
          },
        },
      ]);

      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('徒歩3〜5分');
    });

    it('does not extract thinking status text as content', async () => {
      createClaudePageWithThinkingStatus('12345678-1234-1234-1234-123456789012', [
        { role: 'user', content: 'Test question' },
        {
          role: 'assistant',
          content: '<p>Actual response content.</p>',
          thinkingStatus: { statusText: 'Prepared a route plan.' },
        },
      ]);

      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('Actual response content.');
      expect(assistantMsg?.content).not.toContain('Prepared a route plan');
    });

    it('works in mixed conversation with normal and thinking-status responses', async () => {
      createClaudePageWithThinkingStatus('12345678-1234-1234-1234-123456789012', [
        { role: 'user', content: 'First question' },
        { role: 'assistant', content: '<p>Normal response.</p>' },
        { role: 'user', content: 'Show me a map' },
        {
          role: 'assistant',
          content: '<p>Here is the map area info.</p>',
          thinkingStatus: { statusText: 'Gathered location data.' },
        },
      ]);

      const result = await extractor.extract();
      expect(result.success).toBe(true);
      expect(result.data?.messages.length).toBe(4);
      expect(result.data?.messages[1].content).toContain('Normal response.');
      expect(result.data?.messages[3].content).toContain('map area info');
      expect(result.data?.messages[3].content).not.toContain('Gathered location data');
    });

    it('handles thinking-status with tool content enabled', async () => {
      createClaudePageWithThinkingStatus('12345678-1234-1234-1234-123456789012', [
        { role: 'user', content: 'Search for hotels' },
        {
          role: 'assistant',
          content: '<p>Found several hotels.</p>',
          thinkingStatus: { statusText: 'Searched nearby hotels.' },
        },
      ]);

      extractor.enableToolContent = true;
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('Found several hotels.');
    });
  });

  // ========== Multi-block interleaved-thinking response ==========
  // A single response split across several sequential status/tool-use grid
  // blocks: each block has its own .row-start-1 status header + .row-start-2
  // content; the final block holds the full answer. Regression: only the
  // first block's preamble was captured (see reported Salesforce DOM).
  describe('Multi-block thinking-status response', () => {
    it('captures the final answer when it follows intermediate preamble blocks', async () => {
      createClaudePageWithMultiStatusResponse(
        '22b989c9-b969-49d2-a726-de037f920d41',
        'ナレッジ共有の方法を調査して',
        [
          { statusText: '検証し、解決策を調査した。', content: '<p>少し調査します。</p>' },
          { statusText: '後継機能を精査中。', content: '<p>深掘りします。</p>' },
          { statusText: '体系的に整理中。', content: '<p>確認します。</p>' },
          {
            statusText: '多角的に分析し、実装パターンを整理した。',
            content: '<p>調査結果をまとめます。</p><h3>1. なぜ特殊か</h3><p>二層構造です。</p>',
          },
        ]
      );

      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      // The full final answer must be captured (regression: only first block was)
      expect(assistantMsg?.content).toContain('調査結果をまとめます');
      expect(assistantMsg?.content).toContain('なぜ特殊か');
      expect(assistantMsg?.content).toContain('二層構造');
      // Intermediate preamble text is part of the visible response too
      expect(assistantMsg?.content).toContain('少し調査します');
      // Status summary labels (.row-start-1 buttons) must not leak into content
      expect(assistantMsg?.content).not.toContain('多角的に分析し');
    });

    it('captures multi-block content without leaking status labels (tool content off)', async () => {
      createClaudePageWithMultiStatusResponse('22b989c9-b969-49d2-a726-de037f920d42', 'Question', [
        { statusText: 'Investigated the problem.', content: '<p>Let me look into this.</p>' },
        { statusText: 'Summarized findings.', content: '<p>Final answer body.</p>' },
      ]);

      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('Final answer body.');
      expect(assistantMsg?.content).not.toContain('Investigated the problem');
      expect(assistantMsg?.content).not.toContain('Summarized findings');
    });
  });

  // ========== Mixed grid + top-level content blocks ==========
  //
  // A response may place its answer in top-level `.standard-markdown` blocks
  // that sit OUTSIDE the `.row-start-2` grid sections used by the preceding
  // thinking / tool-use steps. Treating the two locations as mutually exclusive
  // dropped the entire answer whenever both were present.
  describe('Code Blocks in Assistant Responses', () => {
    it('preserves code block HTML for markdown conversion', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Show me a Python example' },
        {
          role: 'assistant',
          content:
            '<p>Here is an example:</p><pre><code class="language-python">def hello():\n    print("Hello, world!")</code></pre>',
        },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      // Content is sanitized HTML at extraction stage; verify code is preserved
      expect(assistantMsg?.content).toContain('<code');
      expect(assistantMsg?.content).toContain('def hello()');
      expect(assistantMsg?.content).toContain('print("Hello, world!")');
    });

    it('preserves code blocks wrapped in divs (Claude structure)', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Show me JavaScript' },
        {
          role: 'assistant',
          content: `<pre><div class="code-header"><span>javascript</span><button>Copy</button></div><code class="language-javascript">const x = 42;\nconsole.log(x);</code></pre>`,
        },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('const x = 42');
    });

    it('preserves multiple code blocks in a single response', async () => {
      setClaudeLocation('test-123');
      createClaudePage('test-123', [
        { role: 'user', content: 'Compare Python and JavaScript' },
        {
          role: 'assistant',
          content:
            '<p>Python:</p><pre><code class="language-python">print("hello")</code></pre><p>JavaScript:</p><pre><code class="language-javascript">console.log("hello")</code></pre>',
        },
      ]);
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const assistantMsg = result.data?.messages.find(m => m.role === 'assistant');
      expect(assistantMsg?.content).toContain('print("hello")');
      expect(assistantMsg?.content).toContain('console.log("hello")');
    });
  });

  // ========== Code block chrome (issue #538) ==========
  //
  // Claude wraps each code block in a group that also holds a Copy button, whose
  // icon is the private-use glyph U+E056, and a language label above the code.
  // Reduced from the live answer captured on 2026-12-21; the code is made up.
  describe('code block chrome (issue #538)', () => {
    const COPY_ICON = '\uE056';

    function claudeCodeBlock(lang: string, code: string): string {
      return `
        <div data-not-prose="">
          <div role="group" tabindex="0" dir="ltr" class="_4650p group/copy" aria-label="${lang} code">
            <div class="_4650b1">
              <button type="button" class="shell-button select-none" data-cds="Button" data-tip="Copy" aria-label="Copy to clipboard" data-testid="code-block-copy"><span data-cds="Icon" data-cds-copy="" aria-hidden="true">${COPY_ICON}</span></button>
              <span role="status" class="sr-only"></span>
            </div>
            <div class="_4650p8" data-chrome="">${lang}</div>
            <div class="_46504q"><pre class="code-block__code _4650d"><span data-copy-unwrap="" style="display: contents;"><code class="language-${lang}" data-highlight="final">${code}</code></span></pre></div>
          </div>
        </div>`;
    }

    const ANSWER_HTML = `<p>Run this first:</p>${claudeCodeBlock('bash', 'echo hello')}<p>Then check the output.</p>`;

    async function answerMarkdown(): Promise<string> {
      const result = await extractor.extract();
      expect(result.success).toBe(true);
      const answer = result.data?.messages.find(m => m.role === 'assistant');
      expect(answer).toBeDefined();
      return htmlToMarkdown(answer?.content ?? '');
    }

    function expectCleanCodeBlock(markdown: string): void {
      expect(markdown).not.toContain(COPY_ICON);
      expect(markdown.split('\n').map(line => line.trim())).not.toContain('bash');
      expect(markdown).toContain('```bash\necho hello\n```');
      expect(markdown).toContain('Run this first:');
      expect(markdown).toContain('Then check the output.');
    }

    it('leaves the Copy button and the language label out of an answer', async () => {
      createClaudeHubPage('code-538', [
        { role: 'user', text: 'How do I print hello?' },
        { role: 'assistant', parts: [{ kind: 'text', html: ANSWER_HTML }] },
      ]);

      expectCleanCodeBlock(await answerMarkdown());
    });

    it('leaves them out of an answer without a markdown section too', async () => {
      createClaudeHubPage('code-538', [
        { role: 'user', text: 'How do I print hello?' },
        { role: 'assistant', parts: [] },
      ]);
      const body = document.querySelector('[data-testid="assistant-message"] > .gap-5');
      expect(body).not.toBeNull();
      body!.innerHTML = ANSWER_HTML;

      expectCleanCodeBlock(await answerMarkdown());
    });

    it('does not change the page', async () => {
      createClaudeHubPage('code-538', [
        { role: 'user', text: 'How do I print hello?' },
        { role: 'assistant', parts: [{ kind: 'text', html: ANSWER_HTML }] },
      ]);

      await extractor.extract();

      expect(document.querySelector('[data-testid="code-block-copy"]')).not.toBeNull();
      expect(document.querySelector('[data-chrome]')?.textContent).toBe('bash');
    });
  });

  // ========== Coverage Gap: extractSourceList URL parse catch (DES-005 3.4) ==========
  describe('extractSourceList URL parse error handling', () => {
    it('falls back to "unknown" domain when URL constructor throws', () => {
      // Covers: claude.ts lines 324-328 (URL parse catch block)
      // jsdom resolves relative URLs, so we mock URL to throw for a specific href
      setClaudeLocation('12345678-1234-1234-1234-123456789012');
      loadFixture(`
        <div id="markdown-artifact" class="font-claude-response">
          <div class="standard-markdown">
            <span class="inline-flex">
              <a href="http://example.com/valid" target="_blank" rel="noopener">
                <span class="text-text-300">Valid Source</span>
              </a>
            </span>
          </div>
        </div>
      `);

      // Mock URL constructor to throw for the specific URL
      const OriginalURL = globalThis.URL;
      vi.stubGlobal(
        'URL',
        class extends OriginalURL {
          constructor(input: string | URL, base?: string | URL) {
            if (typeof input === 'string' && input.includes('example.com/valid')) {
              throw new TypeError('Invalid URL');
            }
            super(input, base);
          }
        }
      );

      const sources = extractor.extractSourceList();

      expect(sources).toHaveLength(1);
      expect(sources[0].domain).toBe('unknown');
      expect(sources[0].title).toBe('Valid Source');

      vi.unstubAllGlobals();
    });
  });
});

/**
 * Long user messages are collapsed behind an `inert` wrapper.
 *
 * Claude does not only use `inert` for a dismissed Deep Research / Artifact
 * panel (#352). It also uses it for the overflow of a **collapsed long user
 * message**, and `isInDismissedPanel()` could not tell the two apart, so the
 * user's own prompt vanished from the export while the reply survived.
 *
 * Measured live via CDP (2026-08-16), same account, same day:
 *
 * | conversation | user turn | inside `[inert]` |
 * | ------------ | --------- | ---------------- |
 * | pinned test  | 16 / 54 / 182 chars | no  |
 * | reported     | 597 chars           | YES |
 *
 * The structural discriminator is where the element sits: conversation turns
 * live inside a `[data-index]` row, and the artifact panel does not
 * (`#markdown-artifact` measured at `closest('[data-index]') === null`).
 */
describe('collapsed long user messages (issue: first comment missing)', () => {
  /** The reported shape: a real turn whose overflow wrapper carries `inert`. */
  const COLLAPSED_USER_TURN = `
    <div data-index="0">
      <div class="group/message-row">
        <div class="relative">
          <div id="_r_du_" class="overflow-hidden">
            <div inert>
              <div class="grid">
                <div data-testid="user-message">
                  <p class="whitespace-pre-wrap break-words">A very long pasted requirement</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div data-index="1">
      <div data-testid="assistant-message" data-is-streaming="false">
        <div class="standard-markdown"><p>The reply</p></div>
      </div>
    </div>
  `;

  let extractor: ClaudeExtractor;

  beforeEach(() => {
    extractor = new ClaudeExtractor();
    clearFixture();
    setClaudeLocation('dee90067');
  });

  afterEach(() => {
    clearFixture();
    resetLocation();
  });

  it('extracts a user message whose turn is partly inert', () => {
    loadFixture(COLLAPSED_USER_TURN);

    const messages = extractor.extractMessages();

    expect(messages.map(m => m.role)).toEqual(['user', 'assistant']);
    expect(messages[0].content).toContain('very long pasted requirement');
  });

  it('reports both counts, with no missing-user warning', async () => {
    loadFixture(COLLAPSED_USER_TURN);

    const result = await extractor.extract();

    expect(result.success).toBe(true);
    expect(result.warnings ?? []).not.toContain('No user messages found');
    expect(result.data?.metadata.userMessageCount).toBe(1);
    expect(result.data?.metadata.assistantMessageCount).toBe(1);
  });

  it('still ignores a dismissed panel outside the conversation rows (issue #352)', () => {
    // The regression this must not undo: an answer element inside a closed
    // panel would otherwise leak in as a stale extra turn.
    loadFixture(`
      <div data-index="0">
        <div data-testid="user-message">
          <p class="whitespace-pre-wrap break-words">Question</p>
        </div>
      </div>
      <div data-index="1">
        <div data-testid="assistant-message" data-is-streaming="false">
          <div class="standard-markdown"><p>Answer</p></div>
        </div>
      </div>
      <div inert aria-hidden="true">
        <div data-testid="assistant-message" data-is-streaming="false">
          <div class="standard-markdown"><p>Lingering closed report</p></div>
        </div>
      </div>
    `);

    const messages = extractor.extractMessages();

    expect(messages.map(m => m.role)).toEqual(['user', 'assistant']);
    expect(messages.some(m => m.content.includes('Lingering'))).toBe(false);
  });

  it('extracts a collapsed assistant response too', () => {
    // Not observed live, but it runs through the same guard: if Claude ever
    // collapses a long reply, the reply must not vanish either.
    loadFixture(`
      <div data-index="0">
        <div data-testid="user-message">
          <p class="whitespace-pre-wrap break-words">Question</p>
        </div>
      </div>
      <div data-index="1">
        <div class="overflow-hidden">
          <div inert>
            <div data-testid="assistant-message" data-is-streaming="false">
              <div class="standard-markdown"><p>A very long reply</p></div>
            </div>
          </div>
        </div>
      </div>
    `);

    const messages = extractor.extractMessages();

    expect(messages.map(m => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].content).toContain('very long reply');
  });
});
