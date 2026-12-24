import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getSettings,
  getSettingsOrThrow,
  saveSettings,
  migrateSettings,
} from '../../src/lib/storage';

describe('storage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset storage state
    const localStore: Record<string, unknown> = {};
    const syncStore: Record<string, unknown> = {};

    vi.mocked(chrome.storage.local.get).mockImplementation(
      (keys: string | string[] | Record<string, unknown> | null) => {
        if (typeof keys === 'string') {
          return Promise.resolve({ [keys]: localStore[keys] });
        }
        return Promise.resolve(localStore);
      }
    );

    vi.mocked(chrome.storage.local.set).mockImplementation((items: Record<string, unknown>) => {
      Object.assign(localStore, items);
      return Promise.resolve();
    });

    vi.mocked(chrome.storage.sync.get).mockImplementation(
      (keys: string | string[] | Record<string, unknown> | null) => {
        if (typeof keys === 'string') {
          return Promise.resolve({ [keys]: syncStore[keys] });
        }
        return Promise.resolve(syncStore);
      }
    );

    vi.mocked(chrome.storage.sync.set).mockImplementation((items: Record<string, unknown>) => {
      Object.assign(syncStore, items);
      return Promise.resolve();
    });
  });

  describe('getSettings', () => {
    it('returns default settings when storage is empty', async () => {
      const settings = await getSettings();

      expect(settings.obsidianApiKey).toBe('');
      expect(settings.obsidianUrl).toBe('http://127.0.0.1:27123');
      expect(settings.vaultPath).toBe('AI/{platform}');
      expect(settings.templateOptions.messageFormat).toBe('callout');
      expect(settings.enableImageExport).toBe(true);
      expect(settings.imageVaultPath).toBe('AI/{platform}/images');
      expect(settings.flattenLargeCallouts).toBe(true);
      expect(settings.maxCalloutLines).toBe(200);
    });

    it('persists image export settings via saveSettings', async () => {
      await saveSettings({ enableImageExport: false, imageVaultPath: 'Attachments/{platform}' });
      expect(chrome.storage.sync.set).toHaveBeenCalledWith({
        settings: expect.objectContaining({
          enableImageExport: false,
          imageVaultPath: 'Attachments/{platform}',
        }),
      });
    });

    it('persists the sync button settings via saveSettings', async () => {
      await saveSettings({
        showSyncButtonLabel: false,
        syncButtonSizePx: 28,
        syncButtonOffsetPx: 90,
      });
      expect(chrome.storage.sync.set).toHaveBeenCalledWith({
        settings: expect.objectContaining({
          showSyncButtonLabel: false,
          syncButtonSizePx: 28,
          syncButtonOffsetPx: 90,
        }),
      });
    });

    it('returns stored secure settings from local storage', async () => {
      vi.mocked(chrome.storage.local.get).mockResolvedValue({
        secureSettings: { obsidianApiKey: 'test-api-key' },
      });

      const settings = await getSettings();
      expect(settings.obsidianApiKey).toBe('test-api-key');
    });

    it('returns stored sync settings from sync storage', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianUrl: 'https://192.168.1.5:27123', vaultPath: 'Custom/Path' },
      });

      const settings = await getSettings();
      expect(settings.obsidianUrl).toBe('https://192.168.1.5:27123');
      expect(settings.vaultPath).toBe('Custom/Path');
    });

    it('migrates legacy obsidianPort to obsidianUrl', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianPort: 28000 },
      });

      const settings = await getSettings();
      expect(settings.obsidianUrl).toBe('http://127.0.0.1:28000');
    });

    it('prefers obsidianUrl over legacy obsidianPort', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianUrl: 'https://127.0.0.1:27123', obsidianPort: 28000 },
      });

      const settings = await getSettings();
      expect(settings.obsidianUrl).toBe('https://127.0.0.1:27123');
    });

    it('merges template options with defaults', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: {
          templateOptions: { messageFormat: 'blockquote' },
        },
      });

      const settings = await getSettings();
      expect(settings.templateOptions.messageFormat).toBe('blockquote');
      expect(settings.templateOptions.includeId).toBe(true); // default preserved
    });

    it('defaults filenameScheme to title-id (#328)', async () => {
      const settings = await getSettings();
      expect(settings.templateOptions.filenameScheme).toBe('title-id');
    });

    it('normalizes corrupted sync values to defaults (L-1)', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: {
          maxCalloutLines: 'not-a-number',
          enableAppendMode: 'yes',
          templateOptions: { messageFormat: 'weird' },
        },
      });

      const settings = await getSettings();
      expect(settings.maxCalloutLines).toBe(200);
      expect(settings.enableAppendMode).toBe(false);
      expect(settings.templateOptions.messageFormat).toBe('callout');
    });

    it('falls back to the legacy sync API key before migration completes (L-2)', async () => {
      // Simulate the race: migration has not yet moved the key to local storage.
      vi.mocked(chrome.storage.local.get).mockResolvedValue({ secureSettings: undefined });
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianApiKey: 'legacy-sync-key' },
      });

      const settings = await getSettings();
      expect(settings.obsidianApiKey).toBe('legacy-sync-key');
    });

    it('prefers the migrated local API key over any legacy sync value (L-2)', async () => {
      vi.mocked(chrome.storage.local.get).mockResolvedValue({
        secureSettings: { obsidianApiKey: 'local-key' },
      });
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianApiKey: 'legacy-sync-key' },
      });

      const settings = await getSettings();
      expect(settings.obsidianApiKey).toBe('local-key');
    });

    it('returns an empty API key when neither store has one (L-2)', async () => {
      vi.mocked(chrome.storage.local.get).mockResolvedValue({ secureSettings: undefined });
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({ settings: {} });

      const settings = await getSettings();
      expect(settings.obsidianApiKey).toBe('');
    });

    it('round-trips a stored title-date filenameScheme (#328)', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { templateOptions: { filenameScheme: 'title-date' } },
      });
      const settings = await getSettings();
      expect(settings.templateOptions.filenameScheme).toBe('title-date');
      expect(settings.templateOptions.messageFormat).toBe('callout'); // default preserved
    });

    it('returns default enableToolContent false when empty', async () => {
      const settings = await getSettings();
      expect(settings.enableToolContent).toBe(false);
    });

    it('returns default settings on error', async () => {
      vi.mocked(chrome.storage.local.get).mockRejectedValue(new Error('Storage error'));

      const settings = await getSettings();
      expect(settings.obsidianApiKey).toBe('');
      expect(settings.obsidianUrl).toBe('http://127.0.0.1:27123');
    });
  });

  // The popup must not mistake a failed read for a fresh install: a form filled
  // with defaults and then saved overwrites the user's real settings (DES-018 M-2).
  describe('getSettingsOrThrow', () => {
    it('rejects when storage cannot be read, instead of returning defaults', async () => {
      vi.mocked(chrome.storage.sync.get).mockRejectedValue(new Error('storage down'));

      await expect(getSettingsOrThrow()).rejects.toThrow('storage down');
    });

    it('leaves getSettings falling back to defaults, which the service worker relies on', async () => {
      vi.mocked(chrome.storage.sync.get).mockRejectedValue(new Error('storage down'));
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const settings = await getSettings();

      expect(settings.obsidianApiKey).toBe('');
      expect(settings.vaultPath).toBe('AI/{platform}');
      expect(errorSpy).toHaveBeenCalled();
      errorSpy.mockRestore();
    });
  });

  describe('saveSettings', () => {
    it('saves API key to local storage', async () => {
      await saveSettings({ obsidianApiKey: 'new-api-key' });

      expect(chrome.storage.local.set).toHaveBeenCalledWith({
        secureSettings: { obsidianApiKey: 'new-api-key' },
      });
    });

    it('saves obsidianUrl and vaultPath to sync storage', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({ settings: {} });

      await saveSettings({ obsidianUrl: 'https://127.0.0.1:27123', vaultPath: 'New/Path' });

      expect(chrome.storage.sync.set).toHaveBeenCalledWith({
        settings: { obsidianUrl: 'https://127.0.0.1:27123', vaultPath: 'New/Path' },
      });
    });

    it('merges template options with current settings', async () => {
      vi.mocked(chrome.storage.local.get).mockResolvedValue({});
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: {
          templateOptions: { includeId: true, messageFormat: 'callout' },
        },
      });

      await saveSettings({
        templateOptions: { messageFormat: 'blockquote' } as never,
      });

      expect(chrome.storage.sync.set).toHaveBeenCalled();
      const callArgs = vi.mocked(chrome.storage.sync.set).mock.calls[0][0];
      expect(callArgs.settings.templateOptions.messageFormat).toBe('blockquote');
    });

    it('does not save to sync if only API key is provided', async () => {
      await saveSettings({ obsidianApiKey: 'key' });

      expect(chrome.storage.local.set).toHaveBeenCalled();
      expect(chrome.storage.sync.set).not.toHaveBeenCalled();
    });

    it('throws error on save failure', async () => {
      vi.mocked(chrome.storage.local.set).mockRejectedValue(new Error('Save failed'));

      await expect(saveSettings({ obsidianApiKey: 'key' })).rejects.toThrow('Save failed');
    });

    it('round-trips enableToolContent true', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({ settings: {} });

      await saveSettings({ enableToolContent: true });

      expect(chrome.storage.sync.set).toHaveBeenCalled();
      const callArgs = vi.mocked(chrome.storage.sync.set).mock.calls[0][0];
      expect(callArgs.settings.enableToolContent).toBe(true);
    });

    it('merges outputOptions with current settings', async () => {
      vi.mocked(chrome.storage.local.get).mockResolvedValue({});
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: {
          outputOptions: { obsidian: true, file: false, clipboard: false },
        },
      });

      await saveSettings({
        outputOptions: { file: true } as never,
      });

      expect(chrome.storage.sync.set).toHaveBeenCalled();
      const callArgs = vi.mocked(chrome.storage.sync.set).mock.calls[0][0];
      expect(callArgs.settings.outputOptions.file).toBe(true);
      expect(callArgs.settings.outputOptions.obsidian).toBe(true);
    });
  });

  describe('migrateSettings', () => {
    it('migrates API key from sync to local storage', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianApiKey: 'old-key', obsidianUrl: 'http://127.0.0.1:27123' },
      });
      vi.mocked(chrome.storage.local.get).mockResolvedValue({
        secureSettings: { obsidianApiKey: 'old-key' },
      });

      await migrateSettings();

      expect(chrome.storage.local.set).toHaveBeenCalledWith({
        secureSettings: { obsidianApiKey: 'old-key' },
      });
    });

    it('removes API key from sync after successful migration', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianApiKey: 'old-key', obsidianUrl: 'http://127.0.0.1:27123' },
      });
      vi.mocked(chrome.storage.local.get).mockResolvedValue({
        secureSettings: { obsidianApiKey: 'old-key' },
      });

      await migrateSettings();

      expect(chrome.storage.sync.set).toHaveBeenCalledWith({
        settings: { obsidianUrl: 'http://127.0.0.1:27123' },
      });
    });

    it('does nothing if no API key in sync storage', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianUrl: 'http://127.0.0.1:27123' },
      });

      await migrateSettings();

      expect(chrome.storage.local.set).not.toHaveBeenCalled();
    });

    it('does not throw on migration failure', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianApiKey: 'old-key' },
      });
      vi.mocked(chrome.storage.local.set).mockRejectedValue(new Error('Write failed'));

      // Should not throw
      await expect(migrateSettings()).resolves.toBeUndefined();
    });

    it('does not remove from sync if verification fails', async () => {
      vi.mocked(chrome.storage.sync.get).mockResolvedValue({
        settings: { obsidianApiKey: 'old-key' },
      });
      vi.mocked(chrome.storage.local.set).mockResolvedValue(undefined);
      vi.mocked(chrome.storage.local.get).mockResolvedValue({
        secureSettings: { obsidianApiKey: 'different-key' },
      });

      await migrateSettings();

      // Should not remove from sync if verification fails
      expect(chrome.storage.sync.set).not.toHaveBeenCalled();
    });
  });
});
