import { describe, it, expect, vi } from 'vitest';
import {
  normalizeSyncSettings,
  DEFAULT_SYNC_SETTINGS,
  DEFAULT_TEMPLATE_OPTIONS,
  DEFAULT_OUTPUT_OPTIONS,
} from '../../src/lib/settings-schema';

describe('normalizeSyncSettings', () => {
  it('returns full defaults for an empty object', () => {
    expect(normalizeSyncSettings({})).toEqual(DEFAULT_SYNC_SETTINGS);
  });

  it('returns full defaults for a non-object input', () => {
    expect(normalizeSyncSettings(null)).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(normalizeSyncSettings('corrupt')).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(normalizeSyncSettings(undefined)).toEqual(DEFAULT_SYNC_SETTINGS);
  });

  it('preserves valid custom values', () => {
    const raw = {
      obsidianUrl: 'https://192.168.1.5:27123',
      vaultPath: 'Custom/Path',
      enableAppendMode: true,
      maxCalloutLines: 50,
    };
    const result = normalizeSyncSettings(raw);
    expect(result.obsidianUrl).toBe('https://192.168.1.5:27123');
    expect(result.vaultPath).toBe('Custom/Path');
    expect(result.enableAppendMode).toBe(true);
    expect(result.maxCalloutLines).toBe(50);
  });

  it('resets only the corrupted boolean field to its default', () => {
    const result = normalizeSyncSettings({
      enableAppendMode: 'yes',
      enableImageExport: false,
    });
    expect(result.enableAppendMode).toBe(DEFAULT_SYNC_SETTINGS.enableAppendMode); // false
    expect(result.enableImageExport).toBe(false); // valid → preserved
  });

  it('resets an out-of-range or non-integer maxCalloutLines to default', () => {
    expect(normalizeSyncSettings({ maxCalloutLines: 'abc' }).maxCalloutLines).toBe(200);
    expect(normalizeSyncSettings({ maxCalloutLines: -5 }).maxCalloutLines).toBe(200);
    expect(normalizeSyncSettings({ maxCalloutLines: 0 }).maxCalloutLines).toBe(200);
    expect(normalizeSyncSettings({ maxCalloutLines: 1.5 }).maxCalloutLines).toBe(200);
  });

  it('resets an invalid messageFormat enum but keeps sibling template fields', () => {
    const result = normalizeSyncSettings({
      templateOptions: { messageFormat: 'weird', userCalloutType: 'TIP' },
    });
    expect(result.templateOptions.messageFormat).toBe('callout');
    expect(result.templateOptions.userCalloutType).toBe('TIP');
  });

  it('resets an invalid filenameScheme enum to default', () => {
    const result = normalizeSyncSettings({ templateOptions: { filenameScheme: 'bogus' } });
    expect(result.templateOptions.filenameScheme).toBe('title-id');
  });

  it('falls back to default templateOptions when the value is not an object', () => {
    const result = normalizeSyncSettings({ templateOptions: 'corrupt' });
    expect(result.templateOptions).toEqual(DEFAULT_TEMPLATE_OPTIONS);
  });

  it('coerces corrupted outputOptions booleans to defaults', () => {
    const result = normalizeSyncSettings({ outputOptions: { obsidian: 'true', file: 1 } });
    expect(result.outputOptions).toEqual(DEFAULT_OUTPUT_OPTIONS);
  });

  it('migrates legacy obsidianPort into obsidianUrl', () => {
    const result = normalizeSyncSettings({ obsidianPort: 27124 });
    expect(result.obsidianUrl).toBe('http://127.0.0.1:27124');
  });

  it('preserves a valid optional timezone but drops a non-string one', () => {
    expect(
      normalizeSyncSettings({ templateOptions: { timezone: 'Asia/Tokyo' } }).templateOptions
        .timezone
    ).toBe('Asia/Tokyo');
    expect(
      normalizeSyncSettings({ templateOptions: { timezone: 123 } }).templateOptions.timezone
    ).toBeUndefined();
  });
});

/**
 * User-settable auto-scroll deadlines (issue #449, ADR-032).
 *
 * A 446-message conversation stopped at 27 turns. Rather than guess at the
 * cause, the two deadlines become settings the user can raise. Sync storage is
 * cross-device and therefore untrusted at load time, so the schema clamps —
 * and clamps rather than rejects, because this is the migration boundary.
 */
describe('normalizeSyncSettings — auto-scroll deadlines', () => {
  it('defaults to the shipped 15s / 300s', () => {
    expect(DEFAULT_SYNC_SETTINGS.scrollIdleTimeoutSec).toBe(15);
    expect(DEFAULT_SYNC_SETTINGS.scrollMaxTimeoutSec).toBe(300);
  });

  it('preserves values inside the allowed range', () => {
    const result = normalizeSyncSettings({ scrollIdleTimeoutSec: 60, scrollMaxTimeoutSec: 1800 });
    expect(result.scrollIdleTimeoutSec).toBe(60);
    expect(result.scrollMaxTimeoutSec).toBe(1800);
  });

  it('falls back to the default for junk', () => {
    for (const bad of ['abc', null, undefined, 1.5, -1, 0, {}, []]) {
      const result = normalizeSyncSettings({ scrollIdleTimeoutSec: bad, scrollMaxTimeoutSec: bad });
      expect(result.scrollIdleTimeoutSec).toBe(15);
      expect(result.scrollMaxTimeoutSec).toBe(300);
    }
  });

  it('clamps out-of-range values instead of discarding them', () => {
    const low = normalizeSyncSettings({ scrollIdleTimeoutSec: 1, scrollMaxTimeoutSec: 5 });
    expect(low.scrollIdleTimeoutSec).toBe(5);
    expect(low.scrollMaxTimeoutSec).toBe(30);

    const high = normalizeSyncSettings({
      scrollIdleTimeoutSec: 100_000,
      scrollMaxTimeoutSec: 100_000,
    });
    expect(high.scrollIdleTimeoutSec).toBe(600);
    expect(high.scrollMaxTimeoutSec).toBe(3600);
  });

  it('migrates settings written before the fields existed, preserving the rest', () => {
    // The shape a v2.8.1 install has in sync storage: no deadline keys at all.
    const v281 = {
      obsidianUrl: 'http://127.0.0.1:27123',
      vaultPath: 'AI/{platform}',
      enableAutoScroll: true,
      enableAppendMode: true,
      maxCalloutLines: 50,
    };
    const result = normalizeSyncSettings(v281);

    expect(result.obsidianUrl).toBe('http://127.0.0.1:27123');
    expect(result.vaultPath).toBe('AI/{platform}');
    expect(result.enableAutoScroll).toBe(true);
    expect(result.enableAppendMode).toBe(true);
    expect(result.maxCalloutLines).toBe(50);
    expect(result.scrollIdleTimeoutSec).toBe(15);
    expect(result.scrollMaxTimeoutSec).toBe(300);
  });
});

describe('normalizeSyncSettings — note size cap (issue #467)', () => {
  it('defaults to 8 MiB', () => {
    expect(DEFAULT_SYNC_SETTINGS.maxNoteSizeMiB).toBe(8);
  });

  it('preserves a value inside 1–16', () => {
    expect(normalizeSyncSettings({ maxNoteSizeMiB: 12 }).maxNoteSizeMiB).toBe(12);
  });

  it('clamps out-of-range values instead of discarding them', () => {
    // Same migration-boundary rule as the scroll deadlines (ADR-032): a value
    // another device wrote is moved into range, not silently reset.
    expect(normalizeSyncSettings({ maxNoteSizeMiB: 32 }).maxNoteSizeMiB).toBe(16);
    expect(normalizeSyncSettings({ maxNoteSizeMiB: 1 }).maxNoteSizeMiB).toBe(1);
  });

  it('falls back to the default for junk', () => {
    for (const bad of ['8', null, undefined, 2.5, -1, 0, {}, []]) {
      expect(normalizeSyncSettings({ maxNoteSizeMiB: bad }).maxNoteSizeMiB).toBe(8);
    }
  });

  it('fills the field in for settings written before it existed', () => {
    const result = normalizeSyncSettings({ enableAppendMode: true, scrollIdleTimeoutSec: 60 });
    expect(result.maxNoteSizeMiB).toBe(8);
    expect(result.scrollIdleTimeoutSec).toBe(60);
  });
});

describe('normalizeSyncSettings — sync button label', () => {
  it('shows the label by default and for settings written before the field existed', () => {
    expect(DEFAULT_SYNC_SETTINGS.showSyncButtonLabel).toBe(true);
    expect(normalizeSyncSettings({ enableAppendMode: true }).showSyncButtonLabel).toBe(true);
  });

  it('preserves false and rejects non-booleans', () => {
    expect(normalizeSyncSettings({ showSyncButtonLabel: false }).showSyncButtonLabel).toBe(false);
    for (const bad of ['false', 0, null, {}]) {
      expect(normalizeSyncSettings({ showSyncButtonLabel: bad }).showSyncButtonLabel).toBe(true);
    }
  });
});

describe('normalizeSyncSettings — sync button size and height', () => {
  it('fills in the defaults and keeps values in range', () => {
    expect(normalizeSyncSettings({})).toMatchObject({
      syncButtonSizePx: 32,
      syncButtonOffsetPx: 20,
    });
    expect(
      normalizeSyncSettings({ syncButtonSizePx: 28, syncButtonOffsetPx: 300 })
    ).toMatchObject({ syncButtonSizePx: 28, syncButtonOffsetPx: 300 });
  });

  it('clamps out-of-range values and rejects junk', () => {
    expect(
      normalizeSyncSettings({ syncButtonSizePx: 24, syncButtonOffsetPx: 9999 })
    ).toMatchObject({ syncButtonSizePx: 28, syncButtonOffsetPx: 300 });
    for (const bad of ['1px;} body{display:none', null, NaN, 30.5, {}]) {
      expect(
        normalizeSyncSettings({ syncButtonSizePx: bad, syncButtonOffsetPx: bad })
      ).toMatchObject({ syncButtonSizePx: 32, syncButtonOffsetPx: 20 });
    }
  });
});

describe('normalizeSyncSettings — frontmatter tag lists (issue #493)', () => {
  it('defaults to the historical tag lists', () => {
    const t = normalizeSyncSettings({}).templateOptions;
    expect(t.conversationTags).toEqual(['ai-conversation', '{platform}']);
    expect(t.deepResearchTags).toEqual(['ai-research', 'deep-research', '{platform}']);
    expect(DEFAULT_TEMPLATE_OPTIONS.conversationTags).toEqual(['ai-conversation', '{platform}']);
  });

  it('preserves valid custom lists', () => {
    const t = normalizeSyncSettings({
      templateOptions: { conversationTags: ['ai/chat', '{platform}'], deepResearchTags: ['研究'] },
    }).templateOptions;
    expect(t.conversationTags).toEqual(['ai/chat', '{platform}']);
    expect(t.deepResearchTags).toEqual(['研究']);
  });

  it('applies the same normalisation as the popup to values written elsewhere', () => {
    const t = normalizeSyncSettings({
      templateOptions: { conversationTags: ['#Foo Bar', ' ai/chat '] },
    }).templateOptions;
    expect(t.conversationTags).toEqual(['Foo-Bar', 'ai/chat']);
  });

  it('falls back to the default list for junk or an invalid entry, keeping the sibling', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const bad of ['ai-chat', 42, null, ['ok', 'bad!'], ['123'], [''], [], [1, 2]]) {
      const t = normalizeSyncSettings({
        templateOptions: { conversationTags: bad, deepResearchTags: ['kept'] },
      }).templateOptions;
      expect(t.conversationTags, JSON.stringify(bad)).toEqual(['ai-conversation', '{platform}']);
      expect(t.deepResearchTags).toEqual(['kept']);
    }
    vi.restoreAllMocks();
  });

  it('fills the fields in for settings written before they existed', () => {
    const t = normalizeSyncSettings({
      templateOptions: { includeTags: false, userCalloutType: 'TIP' },
    }).templateOptions;
    expect(t.includeTags).toBe(false);
    expect(t.userCalloutType).toBe('TIP');
    expect(t.conversationTags).toEqual(['ai-conversation', '{platform}']);
    expect(t.deepResearchTags).toEqual(['ai-research', 'deep-research', '{platform}']);
  });

  it('returns fresh arrays so a caller cannot mutate the defaults', () => {
    const a = normalizeSyncSettings({}).templateOptions.conversationTags;
    const b = normalizeSyncSettings({}).templateOptions.conversationTags;
    expect(a).not.toBe(b);
    expect(a).not.toBe(DEFAULT_TEMPLATE_OPTIONS.conversationTags);
  });
});
