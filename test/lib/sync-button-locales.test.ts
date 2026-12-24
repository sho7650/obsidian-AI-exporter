/**
 * Every string added for the sync button settings (ADR-051) and the early-sync
 * message (ADR-052) exists in both shipped locales. Chrome falls back to
 * English silently, so a missing translation is otherwise invisible.
 */
import { describe, it, expect } from 'vitest';
import en from '../../src/_locales/en/messages.json';
import ja from '../../src/_locales/ja/messages.json';

const KEYS = [
  'settings_display',
  'settings_showSyncButtonLabel',
  'settings_showSyncButtonLabelHelp',
  'settings_syncButtonSize',
  'settings_syncButtonOffset',
  'settings_syncButtonOffsetHelp',
  'error_noConversationYet',
  'ui_syncButton',
  'ui_syncing',
] as const;

describe('sync button strings', () => {
  it.each(KEYS)('%s is translated in English and Japanese', key => {
    expect(en[key].message).toMatch(/^[\x20-\x7e]+$/);
    expect(ja[key].message).toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
  });
});
