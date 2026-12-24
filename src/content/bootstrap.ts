/**
 * Content Script Bootstrap
 *
 * All content-script logic lives here so tests can import it without
 * triggering initialization; the import-time side effect (auto-start on
 * page load) is confined to the index.ts entry shim.
 */

import { GeminiExtractor } from './extractors/gemini';
import { ClaudeExtractor } from './extractors/claude';
import { ChatGPTExtractor } from './extractors/chatgpt';
import { PerplexityExtractor } from './extractors/perplexity';
import { NotebookLMExtractor } from './extractors/notebooklm';
import { CONVERSATION_CONTAINER_SELECTOR } from './extractors/selectors/ready';
import { extractErrorMessage } from '../lib/error-utils';
import type { IConversationExtractor } from '../lib/types';
import { conversationToNote } from './markdown';
import {
  injectSyncButton,
  setButtonLoading,
  applySyncButtonAppearance,
  showSuccessToast,
  showErrorToast,
  showWarningToast,
  showToast,
  type SyncButtonAppearance,
} from './ui';
import { showSyncBadge, clearSyncBadge } from './ui-badge';
import { buildSyncStatus, buildFailedSyncStatus, type SyncStatus } from './sync-status';
import { startConversationWatcher, type StopWatching } from './conversation-watcher';
import { startNewMessageWatcher } from './message-watcher';
import { sendMessage, isMultiOutputResponse, describeUnexpectedResponse } from '../lib/messaging';
import {
  AUTO_SAVE_CHECK_INTERVAL,
  DEFAULT_SYNC_BUTTON_OFFSET_PX,
  DEFAULT_SYNC_BUTTON_SIZE_PX,
  EVENT_THROTTLE_DELAY,
  INFO_TOAST_DURATION,
  MUTATION_DEBOUNCE_DELAY,
} from '../lib/constants';
import type {
  AIPlatform,
  ContentScriptSettings,
  ConversationData,
  ExtractionResult,
  ObsidianNote,
  OutputDestination,
  OutputResult,
  MultiOutputResponse,
} from '../lib/types';
import { platformForHost } from '../lib/platform-registry';
import { throttle } from '../lib/throttle';

/**
 * Platform-specific main content container selectors for optimized observation.
 * Keyed by AIPlatform so the compiler enforces an entry per platform (ADR-014).
 *
 * Each list is tried in order, falling back to document.body. The former
 * second entries (`#app-container` for the Google properties, `#__next` for the
 * React ones) were verified absent on all five platforms in 2026-07 — and they
 * could only ever be consulted when `<main>` is missing, which is precisely
 * when they are missing too. They are dropped rather than left as reassurance
 * that does nothing; the document.body fallback below is the real safety net.
 */
const PLATFORM_ROOT_SELECTORS: Record<AIPlatform, string[]> = {
  gemini: ['main'],
  claude: ['main'],
  chatgpt: ['main'],
  perplexity: ['main'],
  notebooklm: ['main'],
};

/**
 * Extractor constructors per platform. Lives here (not in the lib registry)
 * so lib/ stays free of content-layer imports (ADR-014).
 */
const EXTRACTOR_CONSTRUCTORS: Record<AIPlatform, new () => IConversationExtractor> = {
  gemini: GeminiExtractor,
  claude: ClaudeExtractor,
  chatgpt: ChatGPTExtractor,
  perplexity: PerplexityExtractor,
  notebooklm: NotebookLMExtractor,
};

/**
 * Get the optimal observation root for the current platform
 * Falls back to document.body if no platform-specific root is found
 */
function getObservationRoot(): Element {
  const platform = platformForHost(window.location.hostname);
  const selectors = platform ? PLATFORM_ROOT_SELECTORS[platform] : undefined;

  if (selectors) {
    for (const selector of selectors) {
      const element = document.querySelector(selector);
      if (element) {
        console.debug(`[G2O] Using optimized observation root: ${selector}`);
        return element;
      }
    }
  }

  return document.body;
}

/**
 * Wait for conversation container to appear (L-03)
 * Uses MutationObserver with debouncing instead of fixed timeout
 *
 * Performance optimizations:
 * - Observes platform-specific root instead of document.body (P-1)
 * - Debouncing prevents excessive DOM queries during rapid mutation bursts
 */
function waitForConversationContainer(): Promise<void> {
  return new Promise(resolve => {
    // Check if already exists
    const existing = document.querySelector(CONVERSATION_CONTAINER_SELECTOR);
    if (existing) {
      resolve();
      return;
    }

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    // Debounced check function
    const checkForContainer = (obs: MutationObserver) => {
      const container = document.querySelector(CONVERSATION_CONTAINER_SELECTOR);
      if (container) {
        obs.disconnect();
        if (debounceTimer) {
          window.clearTimeout(debounceTimer);
        }
        resolve();
      }
    };

    // Use MutationObserver to watch for container with debouncing
    const observer = new MutationObserver((_mutations, obs) => {
      // Clear previous debounce timer
      if (debounceTimer) {
        window.clearTimeout(debounceTimer);
      }
      // Schedule check after debounce delay
      debounceTimer = setTimeout(() => checkForContainer(obs), MUTATION_DEBOUNCE_DELAY);
    });

    // P-1: Observe platform-specific root instead of document.body for better performance
    const observationRoot = getObservationRoot();
    observer.observe(observationRoot, {
      childList: true,
      subtree: true,
    });

    // Fallback timeout
    setTimeout(() => {
      observer.disconnect();
      if (debounceTimer) {
        window.clearTimeout(debounceTimer);
      }
      resolve();
    }, AUTO_SAVE_CHECK_INTERVAL);
  });
}

/**
 * Get the appropriate extractor for the current page
 *
 * Uses strict hostname comparison to prevent subdomain attacks
 * @see CodeQL: js/incomplete-url-substring-sanitization
 */
export function getExtractor(): IConversationExtractor | null {
  // platformForHost uses strict hostname equality, which prevents attacks
  // like "evil-gemini.google.com.attacker.com"
  const platform = platformForHost(window.location.hostname);
  return platform ? new EXTRACTOR_CONSTRUCTORS[platform]() : null;
}

/**
 * Start the content script when the DOM is ready.
 * Called once by the index.ts entry shim; exported so tests can drive it.
 */
export function startContentScript(): void {
  const startInit = () => {
    initialize().catch(error => {
      console.error('[G2O] Content script initialization failed:', error);
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startInit);
  } else {
    startInit();
  }
}

/**
 * Initialize the content script
 */
export async function initialize(): Promise<void> {
  console.info('[G2O] Content script initializing on:', window.location.hostname);

  // Check if we have a valid extractor for this page
  const extractor = getExtractor();
  if (!extractor) {
    console.info('[G2O] No extractor available for this page, skipping initialization');
    return;
  }

  console.info(`[G2O] Using ${extractor.platform} extractor`);

  // Wait for conversation container (L-03)
  await waitForConversationContainer();

  // Apply throttle to sync handler (NEW-06)
  const throttledHandleSync = throttle(handleSync, EVENT_THROTTLE_DELAY);
  let mounted = false;
  await watchButtonAppearance(appearance => {
    if (!mounted) {
      injectSyncButton(throttledHandleSync);
      applySyncButtonAppearance(appearance ?? DEFAULT_APPEARANCE);
      mounted = true;
    } else if (appearance) {
      applySyncButtonAppearance(appearance);
    }
  });
  console.info('[G2O] Sync button injected');
}

/** Used when settings cannot be read. */
const DEFAULT_APPEARANCE: SyncButtonAppearance = {
  labelVisible: true,
  sizePx: DEFAULT_SYNC_BUTTON_SIZE_PX,
  offsetPx: DEFAULT_SYNC_BUTTON_OFFSET_PX,
};

/**
 * How the user wants the button to look, or null when settings cannot be
 * read — a cosmetic preference must never keep the button off the page.
 */
async function readButtonAppearance(): Promise<SyncButtonAppearance | null> {
  try {
    const settings = await getSettings();
    // The worker's rejection envelope carries none of the settings.
    if (typeof settings.showSyncButtonLabel !== 'boolean') return null;
    return {
      labelVisible: settings.showSyncButtonLabel,
      sizePx: settings.syncButtonSizePx,
      offsetPx: settings.syncButtonOffsetPx,
    };
  } catch (error) {
    console.warn('[G2O] Could not read the sync button settings:', error);
    return null;
  }
}

/**
 * Apply appearance changes to tabs that are already open (ADR-051).
 *
 * Listens on the sync area only. The global `chrome.storage.onChanged` also
 * delivers changes to the local area, whose payload carries the API key, and
 * this script shares a process with a third-party page.
 *
 * The event is only a signal: the value is re-read through the worker, which
 * normalizes the settings and redacts the API key.
 */
async function watchButtonAppearance(
  apply: (appearance: SyncButtonAppearance | null) => void
): Promise<void> {
  let reading = false;
  let changedDuringRead = false;

  async function refresh(): Promise<void> {
    if (reading) {
      changedDuringRead = true;
      return;
    }
    reading = true;
    try {
      do {
        changedDuringRead = false;
        const appearance = await readButtonAppearance();
        if (!changedDuringRead) apply(appearance);
      } while (changedDuringRead);
    } finally {
      reading = false;
    }
  }

  chrome.storage.sync.onChanged.addListener(changes => {
    if (changes.settings) void refresh();
  });
  await refresh();
}

/**
 * Stops every watcher that keeps the badge honest, or null when no badge is on
 * screen. Module-level because the badge outlives the `handleSync()` call that
 * created it, and composed because the two watchers share one lifetime: both
 * start with the badge and both must stop with it.
 */
let stopBadgeWatchers: StopWatching | null = null;

function stopWatchingBadge(): void {
  stopBadgeWatchers?.();
  stopBadgeWatchers = null;
}

/** The conversation the page is currently showing, or null. */
function currentConversationKey(): string | null {
  return getExtractor()?.getConversationId() ?? null;
}

/** The highest turn ordinal currently mounted, or null on platforms without one. */
function currentMessageWatermark(): number | null {
  return getExtractor()?.getMessageWatermark() ?? null;
}

/**
 * Show the persistent status badge and keep it honest (issues #458, #465).
 *
 * The badge describes one sync of one conversation, and is dropped as soon as
 * that stops being what the page shows — either because the user navigated to a
 * different conversation (every platform does that without reloading the
 * document, measured 2026-08-23) or because the conversation has grown past
 * what the sync covered. Neither is observable as an event, so both are polled,
 * and only while a badge is on screen.
 */
function presentSyncStatus(status: SyncStatus): void {
  stopWatchingBadge();

  showSyncBadge(status, { onDismiss: stopWatchingBadge });

  const invalidate = (): void => {
    clearSyncBadge();
    stopWatchingBadge();
  };

  const stops = [
    startConversationWatcher({
      initialKey: status.conversationKey,
      getKey: currentConversationKey,
      onChanged: invalidate,
    }),
    startNewMessageWatcher({
      syncedWatermark: status.messageWatermark,
      getWatermark: currentMessageWatermark,
      onNewMessage: invalidate,
    }),
  ];

  stopBadgeWatchers = () => stops.forEach(stop => stop());
}

/** Report a sync that failed before any destination ran. */
function presentSyncFailure(error: string): void {
  presentSyncStatus(
    buildFailedSyncStatus({
      error,
      conversationKey: currentConversationKey(),
      at: new Date(),
    })
  );
}

/**
 * Get enabled output destinations from settings
 */
function getEnabledOutputs(settings: ContentScriptSettings): OutputDestination[] {
  const outputs: OutputDestination[] = [];
  const { outputOptions } = settings;

  if (outputOptions?.obsidian) outputs.push('obsidian');
  if (outputOptions?.file) outputs.push('file');
  if (outputOptions?.clipboard) outputs.push('clipboard');

  return outputs;
}

/**
 * Validate output configuration before sync
 * @returns error message if invalid, null if valid
 */
async function validateOutputConfig(
  settings: ContentScriptSettings,
  enabledOutputs: OutputDestination[]
): Promise<string | null> {
  if (enabledOutputs.length === 0) {
    return 'Please select at least one output destination in settings';
  }

  if (enabledOutputs.includes('obsidian')) {
    if (!settings.isApiKeyConfigured) {
      return 'Please configure your Obsidian API key in the extension settings';
    }

    const connectionTest = await testConnection();
    if (!connectionTest.success) {
      return connectionTest.error || 'Cannot connect to Obsidian';
    }
  }

  return null;
}

/**
 * Display save results to the user via toasts
 */
function displaySaveResults(
  saveResult: MultiOutputResponse,
  fileName: string,
  extractionWarnings?: string[]
): void {
  showSaveOutcomeToast(saveResult, fileName);
  showDeferredWarnings(saveResult, extractionWarnings);
}

/** The one toast that says whether, and where, the note was saved. */
function showSaveOutcomeToast(saveResult: MultiOutputResponse, fileName: string): void {
  // Show append-specific messages when applicable
  if (saveResult.allSuccessful && saveResult.messagesAppended !== undefined) {
    if (saveResult.messagesAppended > 0) {
      showToast(`${saveResult.messagesAppended} new message(s) appended`, 'success');
    } else {
      showToast('No new messages to append', 'info', INFO_TOAST_DURATION);
    }
  } else if (saveResult.allSuccessful) {
    // A filename collision may have forced an alternative name (issue #327):
    // show the name the note was actually saved under.
    const savedAs = saveResult.results.find(
      (r: OutputResult) => r.destination === 'obsidian'
    )?.savedAs;
    showSuccessToast(savedAs ?? fileName, true);
  } else if (saveResult.anySuccessful) {
    const successList = saveResult.results
      .filter((r: OutputResult) => r.success)
      .map((r: OutputResult) => r.destination)
      .join(', ');
    const failedList = saveResult.results
      .filter((r: OutputResult) => !r.success)
      .map((r: OutputResult) => `${r.destination}: ${r.error}`)
      .join('; ');
    showWarningToast(`Saved to: ${successList}. Failed: ${failedList}`);
  } else {
    const errorMsg = saveResult.results
      .map((r: OutputResult) => r.error)
      .filter(Boolean)
      .join('; ');
    showErrorToast(errorMsg || 'Failed to save');
  }
}

/**
 * Warnings shown after the outcome toast, once a destination succeeded.
 */
function showDeferredWarnings(
  saveResult: MultiOutputResponse,
  extractionWarnings: string[] | undefined
): void {
  // Non-fatal problems reported by a destination that still succeeded — e.g.
  // images that could not be written (issue #376). Shown alongside extraction
  // warnings so a successful save never hides a partial failure.
  const saveWarnings = saveResult.results
    .map((r: OutputResult) => r.warning)
    .filter((w): w is string => Boolean(w));
  const warnings = [...saveWarnings, ...(extractionWarnings ?? [])];

  if (warnings.length > 0 && saveResult.anySuccessful) {
    setTimeout(() => {
      showWarningToast(warnings.join('. '));
    }, INFO_TOAST_DURATION);
  }
}

/**
 * Report a finished sync in both channels: the transient toast and the badge
 * that outlives it. Kept together so the two can never disagree.
 */
function reportSyncResult(
  saveResult: MultiOutputResponse,
  fileName: string,
  conversationKey: string | null,
  extraction: ExtractionResult
): void {
  displaySaveResults(saveResult, fileName, extraction.warnings);
  presentSyncStatus(
    buildSyncStatus({
      saveResult,
      fileName,
      warnings: extraction.warnings,
      conversationKey,
      // Taken from the extraction, never re-read from the DOM: the auto-scroll
      // pass ends pinned at the top of the conversation, where the newest turn
      // is unmounted and its ordinal is gone (issue #465).
      messageWatermark: extraction.data?.messageWatermark,
      at: new Date(),
    })
  );
}

/** Report a sync that never reached a destination, in both channels. */
function reportSyncFailure(message: string): void {
  showErrorToast(message);
  presentSyncFailure(message);
}

/** A validated extraction, or why there is none. */
type ConversationExtraction =
  | {
      ok: true;
      extractor: IConversationExtractor;
      result: ExtractionResult;
      data: ConversationData;
    }
  | { ok: false; error: string };

/**
 * Extract the current conversation and validate it, logging any warnings.
 */
async function extractConversation(
  settings: ContentScriptSettings
): Promise<ConversationExtraction> {
  const extractor = getExtractor();
  if (!extractor || !extractor.canExtract()) {
    return { ok: false, error: 'Not on a valid conversation page' };
  }

  showToast('Extracting conversation...', 'info', INFO_TOAST_DURATION);
  extractor.applySettings(settings);
  const result = await extractor.extract();

  const validation = extractor.validate(result);
  if (!validation.isValid) {
    return { ok: false, error: validation.errors.join(', ') || 'Extraction failed' };
  }

  validation.warnings.forEach(warning => {
    console.warn('[G2O] Warning:', warning);
  });

  if (!result.data) {
    return { ok: false, error: 'No conversation data extracted' };
  }
  return { ok: true, extractor, result, data: result.data };
}

/**
 * Handle sync button click
 */
export async function handleSync(): Promise<void> {
  console.info('[G2O] Sync initiated');
  setButtonLoading(true);

  try {
    // Get settings first (L-01: use type-safe messaging)
    const settings = await getSettings();
    const enabledOutputs = getEnabledOutputs(settings);

    // Validate output configuration
    const configError = await validateOutputConfig(settings, enabledOutputs);
    if (configError) {
      reportSyncFailure(configError);
      return;
    }

    const extraction = await extractConversation(settings);
    if (!extraction.ok) {
      reportSyncFailure(extraction.error);
      return;
    }
    const { extractor, result, data } = extraction;

    // Convert to Obsidian note
    const note = conversationToNote(data, settings.templateOptions);

    console.info('[G2O] Generated note:', {
      fileName: note.fileName,
      messageCount: data.messages.length,
      outputs: enabledOutputs,
    });

    // Save to enabled outputs
    showToast('Saving...', 'info', INFO_TOAST_DURATION);
    const saveResult = await saveToOutputs(note, enabledOutputs);

    reportSyncResult(saveResult, note.fileName, extractor.getConversationId(), result);
  } catch (error) {
    console.error('[G2O] Sync error:', error);
    reportSyncFailure(extractErrorMessage(error));
  } finally {
    setButtonLoading(false);
  }
}

/**
 * Get extension settings from background script (L-01)
 * Uses type-safe messaging utility
 */
function getSettings(): Promise<ContentScriptSettings> {
  return sendMessage({ action: 'getSettings' });
}

/**
 * Test connection to Obsidian (L-01)
 * Uses type-safe messaging utility
 */
function testConnection(): Promise<{ success: boolean; error?: string }> {
  return sendMessage({ action: 'testConnection' });
}

/**
 * Save note to multiple outputs via background script
 * Uses type-safe messaging utility
 *
 * A rejection envelope from the worker becomes an ordinary failure, reported
 * through the same toast and badge as any other (issue #467): it must never
 * reach displaySaveResults(), which reads `results`.
 */
async function saveToOutputs(
  note: ObsidianNote,
  outputs: OutputDestination[]
): Promise<MultiOutputResponse> {
  const response = await sendMessage({ action: 'saveToOutputs', data: note, outputs });
  if (isMultiOutputResponse(response)) return response;
  throw new Error(describeUnexpectedResponse(response));
}
