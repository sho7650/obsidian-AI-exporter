/**
 * Content script bootstrap tests
 *
 * Drives the REAL src/content/bootstrap.ts module (initialize, handleSync,
 * getExtractor, startContentScript) with mocked ui/messaging layers and
 * fixture DOM. The index.ts entry shim stays a 3-line side effect.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ContentScriptSettings, MultiOutputResponse } from '../../src/lib/types';
import {
  loadFixture,
  clearFixture,
  createGeminiConversationDOM,
  createDeepResearchDOM,
  setGeminiLocation,
  setClaudeLocation,
  defineLocation,
  resetLocation,
} from '../fixtures/dom-helpers';

vi.mock('../../src/content/ui', () => ({
  injectSyncButton: vi.fn(),
  keepSyncButtonMounted: vi.fn(),
  setButtonLoading: vi.fn(),
  applySyncButtonAppearance: vi.fn(),
  showSuccessToast: vi.fn(),
  showErrorToast: vi.fn(),
  showWarningToast: vi.fn(),
  showToast: vi.fn(),
}));

// Mock only the transport: the response guards are the code under test in
// "save response validation" and must stay real.
vi.mock('../../src/lib/messaging', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/lib/messaging')>()),
  sendMessage: vi.fn(),
}));

const watcherState = vi.hoisted(() => ({
  stops: [] as Array<() => void>,
  messageStops: [] as Array<() => void>,
}));

vi.mock('../../src/content/ui-badge', () => ({
  showSyncBadge: vi.fn(),
  clearSyncBadge: vi.fn(),
}));

vi.mock('../../src/content/conversation-watcher', () => ({
  startConversationWatcher: vi.fn(() => {
    const stop = vi.fn();
    watcherState.stops.push(stop);
    return stop;
  }),
}));

vi.mock('../../src/content/message-watcher', () => ({
  startNewMessageWatcher: vi.fn(() => {
    const stop = vi.fn();
    watcherState.messageStops.push(stop);
    return stop;
  }),
}));

import {
  injectSyncButton,
  keepSyncButtonMounted,
  setButtonLoading,
  applySyncButtonAppearance,
  showSuccessToast,
  showErrorToast,
  showWarningToast,
  showToast,
} from '../../src/content/ui';
import { sendMessage } from '../../src/lib/messaging';
import { showSyncBadge, clearSyncBadge } from '../../src/content/ui-badge';
import { startConversationWatcher } from '../../src/content/conversation-watcher';
import { startNewMessageWatcher } from '../../src/content/message-watcher';
import { GeminiExtractor } from '../../src/content/extractors/gemini';
import { NO_CONVERSATION_ON_PAGE_ERROR } from '../../src/content/extractors/base';
import {
  initialize,
  handleSync,
  getExtractor,
  startContentScript,
} from '../../src/content/bootstrap';

const baseSettings: ContentScriptSettings = {
  obsidianUrl: 'http://127.0.0.1:27123',
  vaultPath: 'AI/{platform}',
  isApiKeyConfigured: true,
  enableAutoScroll: false,
  enableAppendMode: false,
  enableToolContent: false,
  outputOptions: { obsidian: true, file: false, clipboard: false },
  templateOptions: {
    includeId: true,
    includeTitle: true,
    includeTags: true,
    includeSource: true,
    includeDates: true,
    includeMessageCount: true,
    messageFormat: 'callout',
    userCalloutType: 'QUESTION',
    assistantCalloutType: 'NOTE',
  },
};

const okSave: MultiOutputResponse = {
  results: [{ destination: 'obsidian', success: true }],
  allSuccessful: true,
  anySuccessful: true,
  messagesAppended: undefined,
};

/** Route mocked sendMessage responses by action */
function mockMessaging(overrides: {
  settings?: Partial<ContentScriptSettings>;
  connection?: { success: boolean; error?: string };
  save?: MultiOutputResponse;
}): void {
  vi.mocked(sendMessage).mockImplementation(message => {
    switch ((message as { action: string }).action) {
      case 'getSettings':
        return Promise.resolve({ ...baseSettings, ...overrides.settings });
      case 'testConnection':
        return Promise.resolve(overrides.connection ?? { success: true });
      case 'saveToOutputs':
        return Promise.resolve(overrides.save ?? okSave);
      default:
        return Promise.reject(new Error('unexpected action'));
    }
  });
}

function loadGeminiConversation(): void {
  setGeminiLocation('abc123def456');
  loadFixture(
    createGeminiConversationDOM([
      { role: 'user', content: 'Hello Gemini' },
      { role: 'assistant', content: '<p>Hi there!</p>' },
    ])
  );
}

describe('content/bootstrap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    watcherState.stops.length = 0;
    watcherState.messageStops.length = 0;
  });

  afterEach(() => {
    clearFixture();
    resetLocation();
  });

  describe('getExtractor', () => {
    it('returns the Gemini extractor on gemini.google.com', () => {
      setGeminiLocation('abc123');
      expect(getExtractor()?.platform).toBe('gemini');
    });

    it('returns null on unsupported hostnames', () => {
      defineLocation('example.com');
      expect(getExtractor()).toBeNull();
    });

    it('rejects malicious subdomains embedding a platform hostname', () => {
      defineLocation('gemini.google.com.attacker.com');
      expect(getExtractor()).toBeNull();
    });
  });

  describe('initialize', () => {
    it('skips initialization on unsupported pages', async () => {
      defineLocation('example.com');
      await initialize();
      expect(injectSyncButton).not.toHaveBeenCalled();
    });

    it('injects the sync button on a Gemini conversation page', async () => {
      loadGeminiConversation();
      await initialize();
      expect(injectSyncButton).toHaveBeenCalledTimes(1);
      expect(injectSyncButton).toHaveBeenCalledWith(expect.any(Function));
    });
  });

  describe('sync button label setting', () => {
    type StorageListener = (changes: Record<string, unknown>) => void;

    function storageListener(): StorageListener {
      return vi.mocked(chrome.storage.sync.onChanged.addListener).mock
        .calls[0][0] as unknown as StorageListener;
    }

    it.each([true, false])('applies showSyncButtonLabel=%s on load', async visible => {
      mockMessaging({ settings: { showSyncButtonLabel: visible } });
      loadGeminiConversation();
      await initialize();
      expect(applySyncButtonAppearance).toHaveBeenLastCalledWith(expect.objectContaining({ labelVisible: visible }));
    });

    it('still injects the button, with its label, when settings cannot be read', async () => {
      vi.mocked(sendMessage).mockRejectedValue(new Error('worker gone'));
      loadGeminiConversation();
      await initialize();
      expect(injectSyncButton).toHaveBeenCalledTimes(1);
      expect(applySyncButtonAppearance).toHaveBeenLastCalledWith(expect.objectContaining({ labelVisible: true }));
    });

    it('applies a saved change to an open tab', async () => {
      mockMessaging({ settings: { showSyncButtonLabel: true } });
      loadGeminiConversation();
      await initialize();

      mockMessaging({ settings: { showSyncButtonLabel: false } });
      storageListener()({ settings: {} });
      await vi.waitFor(() => expect(applySyncButtonAppearance).toHaveBeenLastCalledWith(expect.objectContaining({ labelVisible: false })));
    });

    it('uses the latest settings when a save overlaps the initial read', async () => {
      mockMessaging({ settings: { showSyncButtonLabel: false } });
      let finishInitialRead!: () => void;
      vi.mocked(sendMessage).mockImplementationOnce(() => new Promise(resolve => {
        finishInitialRead = () => resolve({ showSyncButtonLabel: true } as never);
      }));
      loadGeminiConversation();
      const initialized = initialize();
      storageListener()({ settings: {} });
      finishInitialRead();
      await initialized;

      expect(injectSyncButton).toHaveBeenCalledTimes(1);
      expect(applySyncButtonAppearance).toHaveBeenCalledTimes(1);
      expect(applySyncButtonAppearance).toHaveBeenCalledWith(expect.objectContaining({ labelVisible: false }));
    });

    it('passes the stored size and height through', async () => {
      mockMessaging({
        settings: { showSyncButtonLabel: false, syncButtonSizePx: 28, syncButtonOffsetPx: 150 },
      });
      loadGeminiConversation();
      await initialize();
      expect(applySyncButtonAppearance).toHaveBeenLastCalledWith({
        labelVisible: false,
        sizePx: 28,
        offsetPx: 150,
      });
    });

    it('uses the defaults when the worker rejects the request', async () => {
      vi.mocked(sendMessage).mockResolvedValue({ success: false, error: 'Unauthorized' } as never);
      loadGeminiConversation();
      await initialize();
      expect(applySyncButtonAppearance).toHaveBeenLastCalledWith({
        labelVisible: true,
        sizePx: 32,
        offsetPx: 20,
      });
    });

    it('ignores unrelated storage changes', async () => {
      mockMessaging({});
      loadGeminiConversation();
      await initialize();
      vi.mocked(sendMessage).mockClear();

      storageListener()({ other: {} });
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('never subscribes to local-area changes, which carry the API key', async () => {
      mockMessaging({});
      loadGeminiConversation();
      await initialize();

      expect(chrome.storage.sync.onChanged.addListener).toHaveBeenCalledTimes(1);
      expect(chrome.storage.onChanged.addListener).not.toHaveBeenCalled();
    });

    it('keeps the current look when the re-read fails', async () => {
      mockMessaging({ settings: { showSyncButtonLabel: false } });
      loadGeminiConversation();
      await initialize();
      vi.mocked(applySyncButtonAppearance).mockClear();

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.mocked(sendMessage).mockRejectedValue(new Error('worker gone'));
      storageListener()({ settings: {} });
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      await Promise.resolve();
      expect(applySyncButtonAppearance).not.toHaveBeenCalled();
      warn.mockRestore();
    });
  });

  describe('without a rendered conversation (ADR-052)', () => {
    it('injects the button at once instead of waiting for a conversation', async () => {
      vi.useFakeTimers(); // any timer-based wait would hang here
      try {
        mockMessaging({});
        setGeminiLocation('abc123def456');
        loadFixture('<main></main>');
        await initialize();
        expect(injectSyncButton).toHaveBeenCalledTimes(1);
        expect(keepSyncButtonMounted).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('explains an early sync and saves nothing', async () => {
      mockMessaging({});
      setGeminiLocation('abc123def456');
      loadFixture('<main></main>');
      await handleSync();
      expect(showErrorToast).toHaveBeenCalledWith('error_noConversationYet');
      expect(sendMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: 'saveToOutputs' })
      );
    });

    it('keeps the original error when a turn is on screen but unreadable', async () => {
      mockMessaging({});
      setGeminiLocation('abc123def456');
      loadFixture('<main><div class="conversation-container"></div></main>');
      await handleSync();
      expect(showErrorToast).toHaveBeenCalledWith('No messages found in conversation');
    });

    describe('and an output that is not ready (#686)', () => {
      const API_KEY_ERROR = 'Please configure your Obsidian API key in the extension settings';
      const noApiKey = { settings: { isApiKeyConfigured: false } };
      const notRunning = { connection: { success: false, error: 'Obsidian is not running' } };
      const noOutput = {
        settings: { outputOptions: { obsidian: false, file: false, clipboard: false } },
      };

      const sentActions = (): string[] =>
        vi
          .mocked(sendMessage)
          .mock.calls.map(call => (call[0] as unknown as { action: string }).action);

      it.each([
        ['no API key', noApiKey],
        ['Obsidian not running', notRunning],
        ['no output selected', noOutput],
      ])('explains the empty chat rather than the output problem: %s', async (_name, overrides) => {
        mockMessaging(overrides);
        setGeminiLocation('abc123def456');
        loadFixture('<main></main>');

        await handleSync();

        expect(vi.mocked(showErrorToast).mock.calls).toEqual([['error_noConversationYet']]);
        expect(sentActions()).toEqual(['getSettings']);
        expect(setButtonLoading).toHaveBeenLastCalledWith(false);
      });

      it('still reports the output problem when a report is open without any turn', async () => {
        mockMessaging(noApiKey);
        setGeminiLocation('abc123def456');
        loadFixture(createDeepResearchDOM('Report', '<p>Body</p>'));

        await handleSync();

        expect(vi.mocked(showErrorToast).mock.calls).toEqual([[API_KEY_ERROR]]);
        expect(sentActions()).not.toContain('saveToOutputs');
      });

      it('saves a report that is open without any turn, extracting it once', async () => {
        const extract = vi.spyOn(GeminiExtractor.prototype, 'extract');
        try {
          mockMessaging({});
          setGeminiLocation('abc123def456');
          loadFixture(createDeepResearchDOM('Report', '<p>Body</p>'));

          await handleSync();

          expect(sentActions().filter(action => action === 'saveToOutputs')).toHaveLength(1);
          expect(showErrorToast).not.toHaveBeenCalled();
          expect(extract).toHaveBeenCalledTimes(1);
        } finally {
          extract.mockRestore();
        }
      });

      it.each([
        ['the output problem first', noApiKey, API_KEY_ERROR],
        ['its own message when the output is ready', {}, NO_CONVERSATION_ON_PAGE_ERROR],
      ])('shows a page without a conversation %s', async (_name, overrides, expected) => {
        mockMessaging(overrides);
        defineLocation('claude.ai', '/artifact/Swnkp3rKLWoPnt4zF8dGdV');
        loadFixture('<main></main>');

        await handleSync();

        expect(vi.mocked(showErrorToast).mock.calls).toEqual([[expected]]);
      });

      it('reports the output problem before extracting when a turn is on screen', async () => {
        const extract = vi.spyOn(GeminiExtractor.prototype, 'extract');
        try {
          mockMessaging(notRunning);
          loadGeminiConversation();

          await handleSync();

          expect(vi.mocked(showErrorToast).mock.calls).toEqual([['Obsidian is not running']]);
          expect(extract).not.toHaveBeenCalled();
        } finally {
          extract.mockRestore();
        }
      });
    });
  });

  describe('startContentScript', () => {
    it('initializes immediately when the DOM is already ready', async () => {
      loadGeminiConversation();
      startContentScript();
      await vi.waitFor(() => expect(injectSyncButton).toHaveBeenCalled());
    });

    it('waits for DOMContentLoaded while the document is loading', async () => {
      loadGeminiConversation();
      Object.defineProperty(document, 'readyState', {
        value: 'loading',
        configurable: true,
      });
      try {
        startContentScript();
        expect(injectSyncButton).not.toHaveBeenCalled();

        document.dispatchEvent(new Event('DOMContentLoaded'));
        await vi.waitFor(() => expect(injectSyncButton).toHaveBeenCalled());
      } finally {
        Object.defineProperty(document, 'readyState', {
          value: 'complete',
          configurable: true,
        });
      }
    });

    it('logs initialization failures instead of throwing', async () => {
      loadGeminiConversation();
      vi.mocked(injectSyncButton).mockImplementation(() => {
        throw new Error('inject failed');
      });
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      startContentScript();
      await vi.waitFor(() =>
        expect(errorSpy).toHaveBeenCalledWith(
          '[G2O] Content script initialization failed:',
          expect.any(Error)
        )
      );
      errorSpy.mockRestore();
    });
  });

  describe('handleSync', () => {
    it('shows an error when no output destination is enabled', async () => {
      loadGeminiConversation();
      mockMessaging({
        settings: { outputOptions: { obsidian: false, file: false, clipboard: false } },
      });

      await handleSync();

      expect(showErrorToast).toHaveBeenCalledWith(
        'Please select at least one output destination in settings'
      );
      expect(setButtonLoading).toHaveBeenLastCalledWith(false);
    });

    it('shows an error when Obsidian is enabled without an API key', async () => {
      loadGeminiConversation();
      mockMessaging({ settings: { isApiKeyConfigured: false } });

      await handleSync();

      expect(showErrorToast).toHaveBeenCalledWith(
        'Please configure your Obsidian API key in the extension settings'
      );
    });

    it('shows the connection error when the connection test fails', async () => {
      loadGeminiConversation();
      mockMessaging({ connection: { success: false, error: 'Obsidian is not running' } });

      await handleSync();

      expect(showErrorToast).toHaveBeenCalledWith('Obsidian is not running');
    });

    it('skips the connection test when Obsidian output is disabled', async () => {
      loadGeminiConversation();
      mockMessaging({
        settings: { outputOptions: { obsidian: false, file: true, clipboard: false } },
      });

      await handleSync();

      const actions = vi
        .mocked(sendMessage)
        .mock.calls.map(call => (call[0] as { action: string }).action);
      expect(actions).not.toContain('testConnection');
      expect(showSuccessToast).toHaveBeenCalled();
    });

    it('shows an error on unsupported pages', async () => {
      defineLocation('example.com');
      mockMessaging({});

      await handleSync();

      expect(showErrorToast).toHaveBeenCalledWith('Not on a valid conversation page');
    });

    it('shows an error when the page has no extractable conversation', async () => {
      setGeminiLocation('abc123def456');
      loadFixture('<div id="empty"></div>');
      mockMessaging({});

      await handleSync();

      expect(showErrorToast).toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: 'saveToOutputs' })
      );
    });

    it('extracts, saves, and shows success on the happy path', async () => {
      loadGeminiConversation();
      mockMessaging({});

      await handleSync();

      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'saveToOutputs',
          outputs: ['obsidian'],
          data: expect.objectContaining({ fileName: expect.stringMatching(/\.md$/) }),
        })
      );
      expect(showSuccessToast).toHaveBeenCalledWith(expect.stringMatching(/\.md$/), true);
      expect(setButtonLoading).toHaveBeenNthCalledWith(1, true);
      expect(setButtonLoading).toHaveBeenLastCalledWith(false);
    });

    it('shows the ACTUAL file name when a collision forced a rename (issue #327)', async () => {
      loadGeminiConversation();
      mockMessaging({
        save: {
          results: [{ destination: 'obsidian', success: true, savedAs: 'hello-a1b2c3d4.md' }],
          allSuccessful: true,
          anySuccessful: true,
        },
      });

      await handleSync();

      expect(showSuccessToast).toHaveBeenCalledWith('hello-a1b2c3d4.md', true);
    });

    it('shows the appended-message toast when messages were appended', async () => {
      loadGeminiConversation();
      mockMessaging({ save: { ...okSave, messagesAppended: 2 } });

      await handleSync();

      expect(showToast).toHaveBeenCalledWith('2 new message(s) appended', 'success');
    });

    it('shows the no-new-messages toast when nothing was appended', async () => {
      loadGeminiConversation();
      mockMessaging({ save: { ...okSave, messagesAppended: 0 } });

      await handleSync();

      expect(showToast).toHaveBeenCalledWith(
        'No new messages to append',
        'info',
        expect.any(Number)
      );
    });

    it('shows a warning when only some outputs succeed', async () => {
      loadGeminiConversation();
      mockMessaging({
        save: {
          results: [
            { destination: 'obsidian', success: true },
            { destination: 'clipboard', success: false, error: 'copy failed' },
          ],
          allSuccessful: false,
          anySuccessful: true,
        },
      });

      await handleSync();

      expect(showWarningToast).toHaveBeenCalledWith(
        'Saved to: obsidian. Failed: clipboard: copy failed'
      );
    });

    it('surfaces a save warning after the success toast (issue #376)', async () => {
      vi.useFakeTimers();
      try {
        loadGeminiConversation();
        mockMessaging({
          save: {
            results: [
              {
                destination: 'obsidian',
                success: true,
                warning: '1 image could not be saved: img-note-img-1.png',
              },
            ],
            allSuccessful: true,
            anySuccessful: true,
          },
        });

        const pending = handleSync();
        await vi.advanceTimersByTimeAsync(10_000);
        await pending;

        expect(showSuccessToast).toHaveBeenCalled();
        expect(showWarningToast).toHaveBeenCalledWith(
          '1 image could not be saved: img-note-img-1.png'
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('shows an error when every output fails', async () => {
      loadGeminiConversation();
      mockMessaging({
        save: {
          results: [{ destination: 'obsidian', success: false, error: 'disk full' }],
          allSuccessful: false,
          anySuccessful: false,
        },
      });

      await handleSync();

      expect(showErrorToast).toHaveBeenCalledWith('disk full');
    });

    it('shows a generic error when failures carry no message', async () => {
      loadGeminiConversation();
      mockMessaging({
        save: {
          results: [{ destination: 'obsidian', success: false }],
          allSuccessful: false,
          anySuccessful: false,
        },
      });

      await handleSync();

      expect(showErrorToast).toHaveBeenCalledWith('Failed to save');
    });

    it('catches messaging errors and resets the button state', async () => {
      loadGeminiConversation();
      vi.mocked(sendMessage).mockRejectedValue(new Error('Extension context invalidated.'));
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await handleSync();

      expect(showErrorToast).toHaveBeenCalledWith('Extension context invalidated.');
      expect(setButtonLoading).toHaveBeenLastCalledWith(false);
      errorSpy.mockRestore();
    });
  });
});

describe('sync status badge wiring (issue #458)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    watcherState.stops.length = 0;
    watcherState.messageStops.length = 0;
  });

  afterEach(() => {
    clearFixture();
    resetLocation();
  });

  it('shows a success badge for the synced conversation', async () => {
    mockMessaging({});
    loadGeminiConversation();

    await handleSync();

    expect(showSyncBadge).toHaveBeenCalledTimes(1);
    const [status] = vi.mocked(showSyncBadge).mock.calls[0];
    expect(status.kind).toBe('success');
    expect(status.conversationKey).toBe('abc123def456');
    expect(status.at).toBeInstanceOf(Date);
  });

  it('shows an error badge when the sync never reached a destination', async () => {
    // Obsidian unreachable: the six-second toast is gone long before the user
    // looks back at the tab.
    mockMessaging({ connection: { success: false, error: 'Cannot connect to Obsidian' } });
    loadGeminiConversation();

    await handleSync();

    const [status] = vi.mocked(showSyncBadge).mock.calls[0];
    expect(status.kind).toBe('error');
    expect(status.error).toBe('Cannot connect to Obsidian');
  });

  it('watches for a conversation change starting from the synced key', async () => {
    mockMessaging({});
    loadGeminiConversation();

    await handleSync();

    expect(startConversationWatcher).toHaveBeenCalledTimes(1);
    const [params] = vi.mocked(startConversationWatcher).mock.calls[0];
    expect(params.initialKey).toBe('abc123def456');
    expect(params.getKey()).toBe('abc123def456');
  });

  it('clears the badge and stops watching once the conversation changes', async () => {
    mockMessaging({});
    loadGeminiConversation();
    await handleSync();

    const [params] = vi.mocked(startConversationWatcher).mock.calls[0];
    params.onChanged(null);

    expect(clearSyncBadge).toHaveBeenCalledTimes(1);
    expect(watcherState.stops[0]).toHaveBeenCalled();
  });

  it('stops watching when the user dismisses the badge', async () => {
    mockMessaging({});
    loadGeminiConversation();
    await handleSync();

    const [, handlers] = vi.mocked(showSyncBadge).mock.calls[0];
    handlers?.onDismiss?.();

    expect(watcherState.stops[0]).toHaveBeenCalled();
  });

  it('does not leave the previous watcher running after a second sync', async () => {
    mockMessaging({});
    loadGeminiConversation();

    await handleSync();
    await handleSync();

    expect(watcherState.stops[0]).toHaveBeenCalled();
    expect(startConversationWatcher).toHaveBeenCalledTimes(2);
  });
});

/**
 * Claude is the platform with a conversation-wide ordinal (`data-index`), so
 * the new-message half of the badge lifetime is exercised there.
 */
function loadClaudeConversation(turns = 4): void {
  setClaudeLocation('1fbb8252-2bec-4ef2-bf1f-88393dd9bb5f');
  const rows = Array.from({ length: turns }, (_, i) => {
    const body =
      i % 2 === 0
        ? '<div class="bg-bg-300 rounded-xl"><div data-testid="user-message">Q</div></div>'
        : '<div class="font-claude-response"><div class="standard-markdown"><p>A</p></div></div>';
    return `<div data-index="${i}"><div data-test-render-count="2">${body}</div></div>`;
  }).join('');
  loadFixture(rows);
}

describe('badge invalidation on new messages (issue #465)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    watcherState.stops.length = 0;
    watcherState.messageStops.length = 0;
  });

  afterEach(() => {
    clearFixture();
    resetLocation();
  });

  it('watches from the ordinal the sync covered, not from a post-sync DOM read', async () => {
    mockMessaging({});
    loadClaudeConversation(4);

    await handleSync();

    expect(startNewMessageWatcher).toHaveBeenCalledTimes(1);
    const [params] = vi.mocked(startNewMessageWatcher).mock.calls[0];
    expect(params.syncedWatermark).toBe(3);
    expect(params.getWatermark()).toBe(3);
  });

  it('reads the live DOM on every tick', async () => {
    mockMessaging({});
    loadClaudeConversation(4);
    await handleSync();

    const [params] = vi.mocked(startNewMessageWatcher).mock.calls[0];
    loadClaudeConversation(6); // the user asked a follow-up

    expect(params.getWatermark()).toBe(5);
  });

  it('clears the badge and stops both watchers once a newer message appears', async () => {
    mockMessaging({});
    loadClaudeConversation(4);
    await handleSync();

    const [params] = vi.mocked(startNewMessageWatcher).mock.calls[0];
    params.onNewMessage(4);

    expect(clearSyncBadge).toHaveBeenCalledTimes(1);
    expect(watcherState.stops[0]).toHaveBeenCalled();
    expect(watcherState.messageStops[0]).toHaveBeenCalled();
  });

  it('stops the new-message watcher when the conversation changes', async () => {
    mockMessaging({});
    loadClaudeConversation(4);
    await handleSync();

    const [params] = vi.mocked(startConversationWatcher).mock.calls[0];
    params.onChanged(null);

    expect(watcherState.messageStops[0]).toHaveBeenCalled();
  });

  it('stops the new-message watcher when the user dismisses the badge', async () => {
    mockMessaging({});
    loadClaudeConversation(4);
    await handleSync();

    const [, handlers] = vi.mocked(showSyncBadge).mock.calls[0];
    handlers?.onDismiss?.();

    expect(watcherState.messageStops[0]).toHaveBeenCalled();
  });

  it('does not leave the previous new-message watcher running after a second sync', async () => {
    mockMessaging({});
    loadClaudeConversation(4);

    await handleSync();
    await handleSync();

    expect(watcherState.messageStops[0]).toHaveBeenCalled();
    expect(startNewMessageWatcher).toHaveBeenCalledTimes(2);
  });

  it('arms nothing on a platform without a conversation-wide ordinal', async () => {
    // Gemini: a turn count grows when the user scrolls UP, so there is no
    // trustworthy baseline and the badge keeps its pre-#465 behaviour.
    mockMessaging({});
    loadGeminiConversation();

    await handleSync();

    const [params] = vi.mocked(startNewMessageWatcher).mock.calls[0];
    expect(params.syncedWatermark).toBeNull();
  });

  it('arms nothing when the sync failed before anything was extracted', async () => {
    mockMessaging({ connection: { success: false, error: 'Cannot connect to Obsidian' } });
    loadClaudeConversation(4);

    await handleSync();

    const [params] = vi.mocked(startNewMessageWatcher).mock.calls[0];
    expect(params.syncedWatermark).toBeNull();
  });
});

describe('save response validation (issue #467)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    watcherState.stops.length = 0;
    watcherState.messageStops.length = 0;
  });

  afterEach(() => {
    clearFixture();
    resetLocation();
  });

  /** What the background actually sends when it rejects a message (service-worker.ts). */
  const rejection = { success: false, error: 'Invalid message content' };

  it('reports the rejection instead of crashing on the missing results array', async () => {
    // A 1,077-message note tripped the body-size check in the background, which
    // answered {success:false,error}. That envelope used to be handed to the
    // toast code as a save result: "Cannot read properties of undefined
    // (reading 'map')" — the exact text in the report.
    mockMessaging({ save: rejection as unknown as MultiOutputResponse });
    loadGeminiConversation();

    await handleSync();

    expect(showErrorToast).toHaveBeenCalledWith('Invalid message content');
    expect(vi.mocked(showErrorToast).mock.calls[0][0]).not.toContain('reading');
    const [status] = vi.mocked(showSyncBadge).mock.calls[0];
    expect(status.kind).toBe('error');
    expect(status.error).toBe('Invalid message content');
  });

  it('names the problem when the response is not a save result at all', async () => {
    mockMessaging({ save: {} as MultiOutputResponse });
    loadGeminiConversation();

    await handleSync();

    const [message] = vi.mocked(showErrorToast).mock.calls[0];
    expect(message).toMatch(/unexpected response/i);
    expect(message).not.toContain('reading');
  });

  it('still leaves the button usable after a rejected save', async () => {
    mockMessaging({ save: rejection as unknown as MultiOutputResponse });
    loadGeminiConversation();

    await handleSync();

    expect(setButtonLoading).toHaveBeenLastCalledWith(false);
  });
});
