/**
 * Popup Settings Application
 *
 * Manages the extension settings UI. All logic lives here so tests can
 * import it without import-time DOM lookups; the DOMContentLoaded wiring
 * is confined to the index.ts entry shim, and DOM elements are queried
 * inside initPopup() rather than at module scope.
 */

import { getSettingsOrThrow, saveSettings } from '../lib/storage';
import type { ExtensionSettings, TemplateOptions, OutputOptions } from '../lib/types';
import {
  validateCalloutType,
  validateVaultPath,
  validateApiKey,
  validateObsidianUrl,
} from '../lib/validation';
import {
  DEFAULT_CONVERSATION_TAGS,
  DEFAULT_DEEP_RESEARCH_TAGS,
  formatTagList,
  parseTagList,
} from '../lib/tag-template';
import {
  DEFAULT_OBSIDIAN_URL,
  DEFAULT_MAX_CALLOUT_LINES,
  VALID_MESSAGE_FORMATS,
  DEFAULT_SCROLL_IDLE_TIMEOUT_SEC,
  DEFAULT_SCROLL_MAX_TIMEOUT_SEC,
  DEFAULT_SYNC_BUTTON_SIZE_PX,
  MIN_SYNC_BUTTON_SIZE_PX,
  MAX_SYNC_BUTTON_SIZE_PX,
  DEFAULT_SYNC_BUTTON_OFFSET_PX,
  MIN_SYNC_BUTTON_OFFSET_PX,
  MAX_SYNC_BUTTON_OFFSET_PX,
  DEFAULT_NOTE_SIZE_MIB,
  MIN_NOTE_SIZE_MIB,
  MAX_NOTE_SIZE_MIB,
  MIN_SCROLL_IDLE_TIMEOUT_SEC,
  MAX_SCROLL_IDLE_TIMEOUT_SEC,
  MIN_SCROLL_MAX_TIMEOUT_SEC,
  MAX_SCROLL_MAX_TIMEOUT_SEC,
} from '../lib/constants';
import { DEFAULT_SYNC_SETTINGS } from '../lib/settings-schema';
import { getMessage } from '../lib/i18n';
import { sendMessage } from '../lib/messaging';

/**
 * Initialize i18n for all elements with data-i18n attributes
 */
function initializeI18n(): void {
  // Translate elements with data-i18n attribute. The selector guarantees the
  // attribute is present, so getAttribute() returns a non-null string.
  document.querySelectorAll('[data-i18n]').forEach(element => {
    const key = element.getAttribute('data-i18n')!;
    const message = getMessage(key);
    if (message && message !== key) {
      element.textContent = message;
    }
  });

  // Translate placeholders on inputs carrying data-i18n-placeholder.
  document.querySelectorAll('[data-i18n-placeholder]').forEach(element => {
    if (!(element instanceof HTMLInputElement)) return;
    const key = element.getAttribute('data-i18n-placeholder')!;
    const message = getMessage(key);
    if (message && message !== key) {
      element.placeholder = message;
    }
  });

  // Update document title
  const titleElement = document.querySelector('title');
  if (titleElement) {
    const key = titleElement.getAttribute('data-i18n');
    if (key) {
      const message = getMessage(key);
      if (message && message !== key) {
        document.title = message;
      }
    }
  }
}

/**
 * Type-safe DOM element getter
 * Reduces repetitive getElementById + type assertion boilerplate
 */
function getElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`[G2O Popup] Missing element: #${id}`);
  return el as T;
}

// DOM Elements — queried inside initPopup() (not at module scope) so that
// importing this module has no side effects and tests can build the DOM first
function queryElements() {
  return {
    // Output destinations
    outputObsidian: getElement<HTMLInputElement>('outputObsidian'),
    outputFile: getElement<HTMLInputElement>('outputFile'),
    outputClipboard: getElement<HTMLInputElement>('outputClipboard'),
    obsidianSettings: getElement<HTMLElement>('obsidianSettings'),
    // Obsidian settings
    apiKey: getElement<HTMLInputElement>('apiKey'),
    obsidianUrl: getElement<HTMLInputElement>('obsidianUrl'),
    vaultPath: getElement<HTMLInputElement>('vaultPath'),
    messageFormat: getElement<HTMLSelectElement>('messageFormat'),
    filenameScheme: getElement<HTMLSelectElement>('filenameScheme'),
    calloutSettingsGroup: getElement<HTMLElement>('calloutSettingsGroup'),
    userCallout: getElement<HTMLInputElement>('userCallout'),
    assistantCallout: getElement<HTMLInputElement>('assistantCallout'),
    includeQuestionHeaders: getElement<HTMLInputElement>('includeQuestionHeaders'),
    includeId: getElement<HTMLInputElement>('includeId'),
    includeTitle: getElement<HTMLInputElement>('includeTitle'),
    includeTags: getElement<HTMLInputElement>('includeTags'),
    conversationTags: getElement<HTMLInputElement>('conversationTags'),
    deepResearchTags: getElement<HTMLInputElement>('deepResearchTags'),
    includeSource: getElement<HTMLInputElement>('includeSource'),
    includeDates: getElement<HTMLInputElement>('includeDates'),
    includeMessageCount: getElement<HTMLInputElement>('includeMessageCount'),
    enableAutoScroll: getElement<HTMLInputElement>('enableAutoScroll'),
    enableAppendMode: getElement<HTMLInputElement>('enableAppendMode'),
    enableToolContent: getElement<HTMLInputElement>('enableToolContent'),
    enableImageExport: getElement<HTMLInputElement>('enableImageExport'),
    imageVaultPath: getElement<HTMLInputElement>('imageVaultPath'),
    flattenLargeCallouts: getElement<HTMLInputElement>('flattenLargeCallouts'),
    maxCalloutLines: getElement<HTMLInputElement>('maxCalloutLines'),
    scrollIdleTimeoutSec: getElement<HTMLInputElement>('scrollIdleTimeoutSec'),
    scrollMaxTimeoutSec: getElement<HTMLInputElement>('scrollMaxTimeoutSec'),
    scrollTimeoutGroup: getElement<HTMLElement>('scrollTimeoutGroup'),
    maxNoteSizeMiB: getElement<HTMLInputElement>('maxNoteSizeMiB'),
    maxNoteSizeMiBValue: getElement<HTMLOutputElement>('maxNoteSizeMiBValue'),
    showSyncButtonLabel: getElement<HTMLInputElement>('showSyncButtonLabel'),
    syncButtonSizeGroup: getElement<HTMLElement>('syncButtonSizeGroup'),
    syncButtonSizePx: getElement<HTMLInputElement>('syncButtonSizePx'),
    syncButtonSizePxValue: getElement<HTMLOutputElement>('syncButtonSizePxValue'),
    syncButtonOffsetPx: getElement<HTMLInputElement>('syncButtonOffsetPx'),
    syncButtonOffsetPxValue: getElement<HTMLOutputElement>('syncButtonOffsetPxValue'),
    timezone: getElement<HTMLSelectElement>('timezone'),
    timezoneGroup: getElement<HTMLElement>('timezoneGroup'),
    testBtn: getElement<HTMLButtonElement>('testBtn'),
    saveBtn: getElement<HTMLButtonElement>('saveBtn'),
    status: getElement<HTMLDivElement>('status'),
  };
}

type PopupElements = ReturnType<typeof queryElements>;

// Assigned by initPopup() before any UI handler can run
let elements: PopupElements;

/**
 * Initialize popup — queries the DOM and wires the UI.
 * Called by the index.ts entry shim on DOMContentLoaded.
 */
export async function initPopup(): Promise<void> {
  elements = queryElements();
  try {
    initializeI18n();
    // Strict read: a form filled with defaults after a failed read would be
    // saved back over the user's real settings (DES-018 M-2).
    const settings = await getSettingsOrThrow();
    populateForm(settings);
    setupEventListeners();
    setupToggleSwitchAccessibility();
  } catch (error) {
    elements.saveBtn.disabled = true;
    elements.testBtn.disabled = true;
    showStatus(getMessage('toast_error_connectionFailed'), 'error');
    console.error('[G2O Popup] Init error:', error);
  }
}

/**
 * Populate form with current settings.
 *
 * One section per helper: each holds a handful of defaults, which keeps every
 * function under the complexity limit (the flat version scored 29 — every
 * `??` / `||` counts as a branch).
 */
function populateForm(settings: ExtensionSettings): void {
  populateOutputOptions(settings);
  populateExtractionOptions(settings);
  populateDisplayOptions(settings);

  // Update Obsidian settings section visibility
  updateObsidianSettingsVisibility();

  populateObsidianSettings(settings);
  populateTemplateOptions(settings.templateOptions);
  populateFrontmatterOptions(settings.templateOptions);
  populateTimezone(settings.templateOptions);

  // Sync aria-checked for toggle switches after setting checked state
  syncAllAriaChecked();
}

/** Output destinations */
function populateOutputOptions(settings: ExtensionSettings): void {
  const { outputOptions } = settings;
  elements.outputObsidian.checked = outputOptions?.obsidian ?? true;
  elements.outputFile.checked = outputOptions?.file ?? false;
  elements.outputClipboard.checked = outputOptions?.clipboard ?? false;
}

/** Extraction options */
function populateExtractionOptions(settings: ExtensionSettings): void {
  elements.enableAutoScroll.checked = settings.enableAutoScroll ?? false;
  elements.enableAppendMode.checked = settings.enableAppendMode ?? false;
  elements.enableToolContent.checked = settings.enableToolContent ?? false;
  elements.enableImageExport.checked = settings.enableImageExport ?? true;
  elements.imageVaultPath.value = settings.imageVaultPath || '';
  elements.flattenLargeCallouts.checked = settings.flattenLargeCallouts ?? true;
  elements.maxCalloutLines.value = String(settings.maxCalloutLines ?? DEFAULT_MAX_CALLOUT_LINES);
  populateScrollTimeouts(settings);
  elements.maxNoteSizeMiB.value = String(settings.maxNoteSizeMiB ?? DEFAULT_NOTE_SIZE_MIB);
  updateNoteSizeLabel();
}

/** Floating sync button: label, size and height (ADR-051) */
function populateDisplayOptions(settings: ExtensionSettings): void {
  elements.showSyncButtonLabel.checked = settings.showSyncButtonLabel ?? true;
  elements.syncButtonSizePx.value = String(
    settings.syncButtonSizePx ?? DEFAULT_SYNC_BUTTON_SIZE_PX
  );
  elements.syncButtonOffsetPx.value = String(
    settings.syncButtonOffsetPx ?? DEFAULT_SYNC_BUTTON_OFFSET_PX
  );
  updateSyncButtonControls();
}

/** The size only governs the icon-only button, so it is hidden with the label on. */
function updateSyncButtonControls(): void {
  setGroupVisible(elements.syncButtonSizeGroup, !elements.showSyncButtonLabel.checked);
  elements.syncButtonSizePxValue.textContent = `${elements.syncButtonSizePx.value} px`;
  elements.syncButtonOffsetPxValue.textContent = `${elements.syncButtonOffsetPx.value} px`;
}

/** Obsidian API settings */
function populateObsidianSettings(settings: ExtensionSettings): void {
  elements.apiKey.value = settings.obsidianApiKey || '';
  elements.obsidianUrl.value = settings.obsidianUrl || DEFAULT_OBSIDIAN_URL;
  elements.vaultPath.value = settings.vaultPath || '';
}

/** Message format, filename scheme and callout types */
function populateTemplateOptions(templateOptions: ExtensionSettings['templateOptions']): void {
  elements.messageFormat.value = templateOptions.messageFormat || 'callout';
  elements.filenameScheme.value = templateOptions.filenameScheme || 'title-id';
  elements.userCallout.value = templateOptions.userCalloutType || 'QUESTION';
  elements.assistantCallout.value = templateOptions.assistantCalloutType || 'NOTE';
  updateCalloutSettingsVisibility();
  elements.includeQuestionHeaders.checked = templateOptions.includeQuestionHeaders ?? false;
}

/** Frontmatter field toggles */
function populateFrontmatterOptions(templateOptions: ExtensionSettings['templateOptions']): void {
  elements.includeId.checked = templateOptions.includeId ?? true;
  elements.includeTitle.checked = templateOptions.includeTitle ?? true;
  elements.includeTags.checked = templateOptions.includeTags ?? true;
  elements.conversationTags.value = formatTagList(
    templateOptions.conversationTags ?? DEFAULT_CONVERSATION_TAGS
  );
  elements.deepResearchTags.value = formatTagList(
    templateOptions.deepResearchTags ?? DEFAULT_DEEP_RESEARCH_TAGS
  );
  elements.includeSource.checked = templateOptions.includeSource ?? true;
  elements.includeDates.checked = templateOptions.includeDates ?? true;
  elements.includeMessageCount.checked = templateOptions.includeMessageCount ?? true;
}

/** Populate timezone dropdown and set value */
function populateTimezone(templateOptions: ExtensionSettings['templateOptions']): void {
  populateTimezoneOptions();
  elements.timezone.value = templateOptions.timezone ?? 'UTC';
  updateTimezoneVisibility();
}

/**
 * Update Obsidian settings section visibility based on output selection
 */
function updateObsidianSettingsVisibility(): void {
  const obsidianSection = elements.obsidianSettings;
  if (elements.outputObsidian.checked) {
    obsidianSection.classList.remove('disabled');
    obsidianSection.removeAttribute('data-disabled-reason');
  } else {
    obsidianSection.classList.add('disabled');
    obsidianSection.setAttribute('data-disabled-reason', getMessage('tooltip_obsidianDisabled'));
  }
}

/**
 * Setup event listeners
 */
function setupEventListeners(): void {
  elements.saveBtn.addEventListener('click', handleSave);
  elements.maxNoteSizeMiB.addEventListener('input', updateNoteSizeLabel);
  elements.showSyncButtonLabel.addEventListener('change', updateSyncButtonControls);
  elements.syncButtonSizePx.addEventListener('input', updateSyncButtonControls);
  elements.syncButtonOffsetPx.addEventListener('input', updateSyncButtonControls);
  elements.testBtn.addEventListener('click', handleTest);

  // Output destination checkbox listeners
  elements.outputObsidian.addEventListener('change', updateObsidianSettingsVisibility);

  // Show/hide timezone when includeDates changes
  elements.includeDates.addEventListener('change', updateTimezoneVisibility);
  elements.enableAutoScroll.addEventListener('change', updateScrollTimeoutVisibility);

  // Show/hide callout settings based on message format
  elements.messageFormat.addEventListener('change', updateCalloutSettingsVisibility);

  // Setup API key visibility toggle
  setupApiKeyToggle();
}

/**
 * Setup API key visibility toggle button
 */
function setupApiKeyToggle(): void {
  const apiKeyInput = elements.apiKey;

  // Find the .api-key-wrapper container (defined in HTML)
  const wrapper = apiKeyInput.closest('.api-key-wrapper');
  if (!wrapper) return;

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'api-key-toggle';
  toggleBtn.textContent = '👁️';
  toggleBtn.title = getMessage('settings_showApiKey');

  toggleBtn.addEventListener('click', () => {
    if (apiKeyInput.type === 'password') {
      apiKeyInput.type = 'text';
      toggleBtn.textContent = '🙈';
      toggleBtn.title = getMessage('settings_hideApiKey');
    } else {
      apiKeyInput.type = 'password';
      toggleBtn.textContent = '👁️';
      toggleBtn.title = getMessage('settings_showApiKey');
    }
  });

  wrapper.appendChild(toggleBtn);
}

/**
 * Sync aria-checked attribute for all toggle switches with role="switch"
 */
function syncAllAriaChecked(): void {
  document.querySelectorAll<HTMLInputElement>('input[role="switch"]').forEach(input => {
    input.setAttribute('aria-checked', String(input.checked));
  });
}

/**
 * Setup accessibility for toggle switches (W3C APG Switch Pattern)
 * Syncs aria-checked on change events
 */
function setupToggleSwitchAccessibility(): void {
  document.querySelectorAll<HTMLInputElement>('input[role="switch"]').forEach(input => {
    input.addEventListener('change', () => {
      input.setAttribute('aria-checked', String(input.checked));
    });
  });
}

/**
 * Populate timezone select with IANA timezone names
 * Groups by region for easier navigation
 */
function populateTimezoneOptions(): void {
  const select = elements.timezone;
  // Only populate once
  if (select.options.length > 1) return;

  // Intl.supportedValuesOf is available in Chrome 99+
  // Falls back to UTC-only if unavailable (Chrome 96-98)
  let timezones: string[];
  try {
    timezones = Intl.supportedValuesOf('timeZone');
  } catch {
    // Chrome < 99: leave dropdown with just UTC
    return;
  }
  // Clear default UTC option, rebuild with full list
  select.innerHTML = '';

  const utcOption = document.createElement('option');
  utcOption.value = 'UTC';
  utcOption.textContent = 'UTC';
  select.appendChild(utcOption);

  for (const tz of timezones) {
    if (tz === 'UTC') continue;
    const option = document.createElement('option');
    option.value = tz;
    option.textContent = tz.replace(/_/g, ' ');
    select.appendChild(option);
  }
}

/** Toggle a settings group's visibility via inline display style. */
function setGroupVisible(group: HTMLElement, visible: boolean): void {
  group.style.display = visible ? '' : 'none';
}

/**
 * Show/hide timezone dropdown based on includeDates checkbox
 */
function updateTimezoneVisibility(): void {
  setGroupVisible(elements.timezoneGroup, elements.includeDates.checked);
}

/** Fill the auto-scroll deadline inputs and match their visibility to the toggle. */
/** The slider has no readout of its own; mirror its value beside it. */
function updateNoteSizeLabel(): void {
  elements.maxNoteSizeMiBValue.textContent = `${elements.maxNoteSizeMiB.value} MiB`;
}

function populateScrollTimeouts(settings: ExtensionSettings): void {
  elements.scrollIdleTimeoutSec.value = String(
    settings.scrollIdleTimeoutSec ?? DEFAULT_SCROLL_IDLE_TIMEOUT_SEC
  );
  elements.scrollMaxTimeoutSec.value = String(
    settings.scrollMaxTimeoutSec ?? DEFAULT_SCROLL_MAX_TIMEOUT_SEC
  );
  updateScrollTimeoutVisibility();
}

/**
 * The deadlines only govern auto-scroll, so showing them while it is off would
 * offer a control that does nothing (issue #449).
 */
function updateScrollTimeoutVisibility(): void {
  setGroupVisible(elements.scrollTimeoutGroup, elements.enableAutoScroll.checked);
}

function updateCalloutSettingsVisibility(): void {
  setGroupVisible(elements.calloutSettingsGroup, elements.messageFormat.value === 'callout');
}

/**
 * Collect output options from form
 */
function collectOutputOptions(): OutputOptions {
  return {
    obsidian: elements.outputObsidian.checked,
    file: elements.outputFile.checked,
    clipboard: elements.outputClipboard.checked,
  };
}

/**
 * Validate that at least one output is selected
 */
function validateOutputOptions(outputOptions: OutputOptions): boolean {
  return outputOptions.obsidian || outputOptions.file || outputOptions.clipboard;
}

/**
 * Collect settings from form
 * Normalizes all values at collection time to avoid downstream mutation
 */
function collectSettings(): ExtensionSettings {
  const formatValue = elements.messageFormat.value;
  const messageFormat = VALID_MESSAGE_FORMATS.includes(
    formatValue as (typeof VALID_MESSAGE_FORMATS)[number]
  )
    ? (formatValue as (typeof VALID_MESSAGE_FORMATS)[number])
    : 'callout';

  const templateOptions: TemplateOptions = {
    messageFormat,
    userCalloutType: validateCalloutType(elements.userCallout.value || 'QUESTION', 'QUESTION'),
    assistantCalloutType: validateCalloutType(elements.assistantCallout.value || 'NOTE', 'NOTE'),
    includeQuestionHeaders: elements.includeQuestionHeaders.checked,
    includeId: elements.includeId.checked,
    includeTitle: elements.includeTitle.checked,
    includeTags: elements.includeTags.checked,
    conversationTags: parseTagList(elements.conversationTags.value, DEFAULT_CONVERSATION_TAGS),
    deepResearchTags: parseTagList(elements.deepResearchTags.value, DEFAULT_DEEP_RESEARCH_TAGS),
    includeSource: elements.includeSource.checked,
    includeDates: elements.includeDates.checked,
    includeMessageCount: elements.includeMessageCount.checked,
    timezone: elements.timezone.value || undefined,
    filenameScheme: elements.filenameScheme.value === 'title-date' ? 'title-date' : 'title-id',
  };

  const outputOptions = collectOutputOptions();

  return {
    obsidianApiKey: elements.apiKey.value.trim(),
    obsidianUrl: elements.obsidianUrl.value.trim() || DEFAULT_OBSIDIAN_URL,
    vaultPath: elements.vaultPath.value.trim(),
    templateOptions,
    outputOptions,
    enableAutoScroll: elements.enableAutoScroll.checked,
    enableAppendMode: elements.enableAppendMode.checked,
    enableToolContent: elements.enableToolContent.checked,
    enableImageExport: elements.enableImageExport.checked,
    imageVaultPath: elements.imageVaultPath.value.trim() || DEFAULT_SYNC_SETTINGS.imageVaultPath,
    flattenLargeCallouts: elements.flattenLargeCallouts.checked,
    maxCalloutLines: parseCalloutLines(elements.maxCalloutLines.value),
    ...collectLimits(),
    showSyncButtonLabel: elements.showSyncButtonLabel.checked,
  };
}

/** The bounded numeric settings, each clamped to its own range. */
function collectLimits(): Pick<
  ExtensionSettings,
  | 'scrollIdleTimeoutSec'
  | 'scrollMaxTimeoutSec'
  | 'maxNoteSizeMiB'
  | 'syncButtonSizePx'
  | 'syncButtonOffsetPx'
> {
  return {
    scrollIdleTimeoutSec: parseIntInRange(
      elements.scrollIdleTimeoutSec.value,
      MIN_SCROLL_IDLE_TIMEOUT_SEC,
      MAX_SCROLL_IDLE_TIMEOUT_SEC,
      DEFAULT_SCROLL_IDLE_TIMEOUT_SEC
    ),
    scrollMaxTimeoutSec: parseIntInRange(
      elements.scrollMaxTimeoutSec.value,
      MIN_SCROLL_MAX_TIMEOUT_SEC,
      MAX_SCROLL_MAX_TIMEOUT_SEC,
      DEFAULT_SCROLL_MAX_TIMEOUT_SEC
    ),
    maxNoteSizeMiB: parseIntInRange(
      elements.maxNoteSizeMiB.value,
      MIN_NOTE_SIZE_MIB,
      MAX_NOTE_SIZE_MIB,
      DEFAULT_NOTE_SIZE_MIB
    ),
    syncButtonSizePx: parseIntInRange(
      elements.syncButtonSizePx.value,
      MIN_SYNC_BUTTON_SIZE_PX,
      MAX_SYNC_BUTTON_SIZE_PX,
      DEFAULT_SYNC_BUTTON_SIZE_PX
    ),
    syncButtonOffsetPx: parseIntInRange(
      elements.syncButtonOffsetPx.value,
      MIN_SYNC_BUTTON_OFFSET_PX,
      MAX_SYNC_BUTTON_OFFSET_PX,
      DEFAULT_SYNC_BUTTON_OFFSET_PX
    ),
  };
}

/** Parse the max-callout-lines input, clamping to a sane positive range. */
/**
 * Seconds from a number input: empty or unparseable falls back to the default,
 * out of range is clamped rather than rejected, so Save is never blocked by a
 * value the user can see and correct (ADR-032).
 */
function parseIntInRange(raw: string, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.max(n, min), max);
}

function parseCalloutLines(raw: string): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_MAX_CALLOUT_LINES;
  return Math.min(n, 100000);
}

/**
 * Result of Obsidian settings validation (DES-014 H-4: pure return, no mutation)
 */
interface ObsidianValidationResult {
  error: string | null;
  normalizedApiKey: string;
  normalizedUrl: string;
  normalizedVaultPath: string;
}

/**
 * Run a throwing validator and return the result or error message.
 */
function tryValidate(
  fn: () => string,
  fallbackMessage: string
): { ok: true; value: string } | { ok: false; error: string } {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : fallbackMessage };
  }
}

/**
 * Validate Obsidian-specific settings (API key, URL, vault path)
 * Returns normalized values without mutating the input (DES-014 H-4)
 */
function validateObsidianSettings(settings: ExtensionSettings): ObsidianValidationResult {
  const defaults = {
    normalizedApiKey: settings.obsidianApiKey,
    normalizedUrl: settings.obsidianUrl,
    normalizedVaultPath: settings.vaultPath,
  };

  const apiKey = tryValidate(() => validateApiKey(settings.obsidianApiKey), 'Invalid API key');
  if (!apiKey.ok) return { error: apiKey.error, ...defaults };

  const url = tryValidate(() => validateObsidianUrl(settings.obsidianUrl), 'Invalid URL');
  if (!url.ok) return { error: url.error, ...defaults, normalizedApiKey: apiKey.value };

  const vaultPath = tryValidate(() => validateVaultPath(settings.vaultPath), 'Invalid vault path');
  if (!vaultPath.ok) {
    return {
      error: vaultPath.error,
      ...defaults,
      normalizedApiKey: apiKey.value,
      normalizedUrl: url.value,
    };
  }

  return {
    error: null,
    normalizedApiKey: apiKey.value,
    normalizedUrl: url.value,
    normalizedVaultPath: vaultPath.value,
  };
}

/**
 * Validate and normalize Obsidian settings (API key, URL, vault path).
 * Returns normalized settings or an error message.
 */
function normalizeObsidianSettings(
  settings: ExtensionSettings
): { ok: true; settings: ExtensionSettings } | { ok: false; error: string } {
  const validation = validateObsidianSettings(settings);
  if (validation.error) {
    return { ok: false, error: validation.error };
  }
  return {
    ok: true,
    settings: {
      ...settings,
      obsidianApiKey: validation.normalizedApiKey,
      obsidianUrl: validation.normalizedUrl,
      vaultPath: validation.normalizedVaultPath,
    },
  };
}

/**
 * Handle save button click
 * Input validation using security utilities (NEW-03)
 */
async function handleSave(): Promise<void> {
  elements.saveBtn.disabled = true;
  clearStatus();

  try {
    const settings = collectSettings();

    // Validate output options - at least one must be selected
    if (!validateOutputOptions(settings.outputOptions)) {
      showStatus(getMessage('error_noOutputSelected'), 'error');
      return;
    }

    // Validate Obsidian-specific settings only if Obsidian output is enabled
    let settingsToSave = settings;
    if (settings.outputOptions.obsidian) {
      const result = normalizeObsidianSettings(settings);
      if (!result.ok) {
        showStatus(result.error, 'error');
        return;
      }
      settingsToSave = result.settings;
    }

    await saveSettings(settingsToSave);
    showStatus(getMessage('status_settingsSaved'), 'success');
  } catch (error) {
    showStatus(getMessage('toast_error_saveFailed', 'Unknown error'), 'error');
    console.error('[G2O Popup] Save error:', error);
  } finally {
    elements.saveBtn.disabled = false;
  }
}

/**
 * Handle test connection button click
 */
async function handleTest(): Promise<void> {
  elements.testBtn.disabled = true;
  clearStatus();
  showStatus(getMessage('status_testing'), 'info');

  try {
    // First save current settings
    const settings = collectSettings();

    if (!settings.obsidianApiKey) {
      showStatus(getMessage('toast_error_noApiKey'), 'warning');
      elements.testBtn.disabled = false;
      return;
    }

    // Validate Obsidian settings before saving (same as handleSave)
    const result = normalizeObsidianSettings(settings);
    if (!result.ok) {
      showStatus(result.error, 'error');
      elements.testBtn.disabled = false;
      return;
    }

    // Save validated and normalized settings for the test
    await saveSettings(result.settings);

    // Send test connection message to background script
    const response = await sendMessage({ action: 'testConnection' });

    if (response.success) {
      showStatus(getMessage('status_connectionSuccess'), 'success');
    } else {
      showStatus(response.error ?? getMessage('toast_error_connectionFailed'), 'error');
    }
  } catch (error) {
    const message =
      error instanceof Error ? error.message : getMessage('toast_error_connectionFailed');
    showStatus(message, 'error');
    console.error('[G2O Popup] Test error:', error);
  } finally {
    elements.testBtn.disabled = false;
  }
}

/**
 * Show status message
 */
function showStatus(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
  elements.status.textContent = message;
  elements.status.className = `status ${type}`;
}

/**
 * Clear status message
 */
function clearStatus(): void {
  elements.status.textContent = '';
  elements.status.className = 'status';
}
