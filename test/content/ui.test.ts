/**
 * UI component tests
 *
 * Tests the sync button injection, loading states, and toast notifications.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  injectSyncButton,
  keepSyncButtonMounted,
  setButtonLoading,
  applySyncButtonAppearance,
  showToast,
  showSuccessToast,
  showErrorToast,
  showWarningToast,
} from '../../src/content/ui';

describe('ui', () => {
  beforeEach(() => {
    // Clean up any existing UI elements
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    vi.clearAllMocks();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  describe('injectSyncButton', () => {
    it('creates a button with correct id', () => {
      const onClick = vi.fn();
      const button = injectSyncButton(onClick);

      expect(button.id).toBe('g2o-sync-button');
      expect(document.getElementById('g2o-sync-button')).toBe(button);
    });

    it('injects styles into document head', async () => {
      // Reset the module to clear the injected style reference
      vi.resetModules();
      const { injectSyncButton: freshInjectSyncButton } = await import(
        '../../src/content/ui'
      );

      document.body.innerHTML = '';
      document.head.innerHTML = '';

      const onClick = vi.fn();
      freshInjectSyncButton(onClick);

      const styleElement = document.getElementById('g2o-styles');
      expect(styleElement).not.toBeNull();
      expect(styleElement?.tagName).toBe('STYLE');
    });

    it('button is appended to document body', () => {
      const onClick = vi.fn();
      injectSyncButton(onClick);

      expect(document.body.querySelector('#g2o-sync-button')).not.toBeNull();
    });

    it('calls onClick when button is clicked', () => {
      const onClick = vi.fn();
      injectSyncButton(onClick);

      const button = document.getElementById('g2o-sync-button');
      button?.click();

      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('removes existing button before creating new one', () => {
      const onClick1 = vi.fn();
      const onClick2 = vi.fn();

      injectSyncButton(onClick1);
      injectSyncButton(onClick2);

      // Should only have one button
      const buttons = document.querySelectorAll('#g2o-sync-button');
      expect(buttons.length).toBe(1);

      // New button should have the new handler
      const button = document.getElementById('g2o-sync-button');
      button?.click();
      expect(onClick1).not.toHaveBeenCalled();
      expect(onClick2).toHaveBeenCalledTimes(1);
    });

    it('button contains icon and text spans', () => {
      const onClick = vi.fn();
      injectSyncButton(onClick);

      const button = document.getElementById('g2o-sync-button');
      const icon = button?.querySelector('.icon');
      const text = button?.querySelector('.text');

      expect(icon).not.toBeNull();
      expect(text).not.toBeNull();
    });

    it('only injects styles once', async () => {
      // Reset the module to clear the injected style reference
      vi.resetModules();
      const { injectSyncButton: freshInjectSyncButton } = await import(
        '../../src/content/ui'
      );

      document.body.innerHTML = '';
      document.head.innerHTML = '';

      const onClick = vi.fn();
      freshInjectSyncButton(onClick);
      freshInjectSyncButton(onClick);
      freshInjectSyncButton(onClick);

      const styles = document.querySelectorAll('#g2o-styles');
      expect(styles.length).toBe(1);
    });
  });

  describe('applySyncButtonAppearance', () => {
    const look = (labelVisible: boolean, sizePx = 32, offsetPx = 20) => ({
      labelVisible,
      sizePx,
      offsetPx,
    });

    it('publishes size and height once, replacing the previous values', () => {
      injectSyncButton(vi.fn());
      applySyncButtonAppearance(look(false, 24, 120));
      applySyncButtonAppearance(look(false, 40, 200));

      const styles = document.querySelectorAll('#g2o-appearance');
      expect(styles).toHaveLength(1);
      expect(styles[0].textContent).toContain('--g2o-user-size: 40px');
      expect(styles[0].textContent).toContain('--g2o-user-offset: 200px');
      expect(styles[0].textContent).not.toContain('120px');
    });

    it('hides the label visually but keeps it as the accessible name', () => {
      const button = injectSyncButton(vi.fn());
      const label = button.querySelector('.text')?.textContent;
      applySyncButtonAppearance(look(false));

      expect(button.classList.contains('g2o-icon-only')).toBe(true);
      expect(button.querySelector('.text')?.textContent).toBe(label);
      expect(button.title).toBe(label);
    });

    it('restores the label and drops the tooltip', () => {
      const button = injectSyncButton(vi.fn());
      applySyncButtonAppearance(look(false));
      applySyncButtonAppearance(look(true));

      expect(button.classList.contains('g2o-icon-only')).toBe(false);
      expect(button.hasAttribute('title')).toBe(false);
    });

    it('stays icon-only through a sync, with the tooltip following the state', () => {
      const button = injectSyncButton(vi.fn());
      applySyncButtonAppearance(look(false));
      const idleTitle = button.title;

      setButtonLoading(true);
      expect(button.classList.contains('g2o-icon-only')).toBe(true);
      expect(button.querySelector('.spinner')).not.toBeNull();
      expect(button.title).toBe(button.querySelector('.text')?.textContent);
      expect(button.title).not.toBe(idleTitle);

      setButtonLoading(false);
      expect(button.title).toBe(idleTitle);
    });

    it('does nothing when the button does not exist', () => {
      expect(() => applySyncButtonAppearance(look(false))).not.toThrow();
    });
  });

  describe('keepSyncButtonMounted', () => {
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    let stop: () => void = () => {};
    afterEach(() => stop());

    it('restores the same button and styles after the page is re-rendered', async () => {
      const onClick = vi.fn();
      const button = injectSyncButton(onClick);
      applySyncButtonAppearance({ labelVisible: false, sizePx: 32, offsetPx: 20 });
      stop = keepSyncButtonMounted();

      document.head.innerHTML = '';
      document.body.innerHTML = '<main></main>';
      await settle();

      expect(document.getElementById('g2o-sync-button')).toBe(button);
      expect(document.getElementById('g2o-styles')).not.toBeNull();
      expect(document.getElementById('g2o-appearance')).not.toBeNull();
      button.click();
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    it('follows a replaced body', async () => {
      const button = injectSyncButton(vi.fn());
      stop = keepSyncButtonMounted();
      for (let i = 0; i < 2; i++) {
        document.body.replaceWith(document.createElement('body'));
        await settle();
        expect(button.isConnected).toBe(true);
      }
    });

    it('gives up when the page keeps removing it', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      injectSyncButton(vi.fn());
      stop = keepSyncButtonMounted();
      for (let i = 0; i < 25; i++) {
        document.getElementById('g2o-sync-anchor')?.remove();
        await settle();
      }
      expect(document.getElementById('g2o-sync-anchor')).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });
  });

  describe('setButtonLoading', () => {
    beforeEach(() => {
      const onClick = vi.fn();
      injectSyncButton(onClick);
    });

    it('disables button when loading', () => {
      setButtonLoading(true);

      const button = document.getElementById('g2o-sync-button') as HTMLButtonElement;
      expect(button.disabled).toBe(true);
    });

    it('enables button when not loading', () => {
      setButtonLoading(true);
      setButtonLoading(false);

      const button = document.getElementById('g2o-sync-button') as HTMLButtonElement;
      expect(button.disabled).toBe(false);
    });

    it('shows spinner when loading', () => {
      setButtonLoading(true);

      const button = document.getElementById('g2o-sync-button');
      const spinner = button?.querySelector('.spinner');

      expect(spinner).not.toBeNull();
    });

    it('removes spinner when not loading', () => {
      setButtonLoading(true);
      setButtonLoading(false);

      const button = document.getElementById('g2o-sync-button');
      const spinner = button?.querySelector('.spinner');
      const icon = button?.querySelector('.icon');

      expect(spinner).toBeNull();
      expect(icon).not.toBeNull();
    });

    it('does nothing when button does not exist', () => {
      document.body.innerHTML = '';

      // Should not throw
      expect(() => setButtonLoading(true)).not.toThrow();
      expect(() => setButtonLoading(false)).not.toThrow();
    });
  });

  describe('showToast', () => {
    it('creates toast element in document body', () => {
      showToast('Test message', 'info', 0);

      const toast = document.querySelector('.g2o-toast');
      expect(toast).not.toBeNull();
    });

    it('displays the message', () => {
      showToast('Test message', 'info', 0);

      const message = document.querySelector('.g2o-toast .message');
      expect(message?.textContent).toBe('Test message');
    });

    it('applies correct class for success type', () => {
      showToast('Success!', 'success', 0);

      const toast = document.querySelector('.g2o-toast');
      expect(toast?.classList.contains('success')).toBe(true);
    });

    it('applies correct class for error type', () => {
      showToast('Error!', 'error', 0);

      const toast = document.querySelector('.g2o-toast');
      expect(toast?.classList.contains('error')).toBe(true);
    });

    it('applies correct class for warning type', () => {
      showToast('Warning!', 'warning', 0);

      const toast = document.querySelector('.g2o-toast');
      expect(toast?.classList.contains('warning')).toBe(true);
    });

    it('applies correct class for info type', () => {
      showToast('Info!', 'info', 0);

      const toast = document.querySelector('.g2o-toast');
      expect(toast?.classList.contains('info')).toBe(true);
    });

    it('shows correct icon for each type', () => {
      showToast('Test', 'success', 0);
      let icon = document.querySelector('.g2o-toast .icon');
      expect(icon?.textContent).toBe('✅');

      document.body.innerHTML = '';
      showToast('Test', 'error', 0);
      icon = document.querySelector('.g2o-toast .icon');
      expect(icon?.textContent).toBe('❌');

      document.body.innerHTML = '';
      showToast('Test', 'warning', 0);
      icon = document.querySelector('.g2o-toast .icon');
      expect(icon?.textContent).toBe('⚠️');

      document.body.innerHTML = '';
      showToast('Test', 'info', 0);
      icon = document.querySelector('.g2o-toast .icon');
      expect(icon?.textContent).toBe('ℹ️');
    });

    it('removes existing toasts before showing new one', () => {
      showToast('First', 'info', 0);
      showToast('Second', 'success', 0);

      const toasts = document.querySelectorAll('.g2o-toast');
      expect(toasts.length).toBe(1);
      expect(document.querySelector('.g2o-toast .message')?.textContent).toBe('Second');
    });

    it('close button removes toast', () => {
      showToast('Test', 'info', 0);

      const closeBtn = document.querySelector('.g2o-toast .close') as HTMLButtonElement;
      closeBtn?.click();

      const toast = document.querySelector('.g2o-toast');
      expect(toast).toBeNull();
    });

    it('escapes HTML in message to prevent XSS', () => {
      showToast('<script>alert("xss")</script>', 'info', 0);

      const message = document.querySelector('.g2o-toast .message');
      expect(message?.innerHTML).not.toContain('<script>');
      expect(message?.textContent).toContain('<script>');
    });

    it('auto-dismisses after duration', async () => {
      vi.useFakeTimers();

      showToast('Test', 'info', 1000);

      expect(document.querySelector('.g2o-toast')).not.toBeNull();

      // Fast-forward past the duration + animation
      vi.advanceTimersByTime(1300);

      expect(document.querySelector('.g2o-toast')).toBeNull();

      vi.useRealTimers();
    });

    it('does not auto-dismiss when duration is 0', async () => {
      vi.useFakeTimers();

      showToast('Test', 'info', 0);

      vi.advanceTimersByTime(10000);

      expect(document.querySelector('.g2o-toast')).not.toBeNull();

      vi.useRealTimers();
    });

    it('injects styles if not already injected', async () => {
      // Reset the module to clear the injected style reference
      vi.resetModules();
      const { showToast: freshShowToast } = await import('../../src/content/ui');

      document.body.innerHTML = '';
      document.head.innerHTML = '';

      freshShowToast('Test', 'info', 0);

      const styleElement = document.getElementById('g2o-styles');
      expect(styleElement).not.toBeNull();
    });
  });

  describe('showSuccessToast', () => {
    it('shows success toast for new file', () => {
      showSuccessToast('test.md', true);

      const toast = document.querySelector('.g2o-toast');
      expect(toast?.classList.contains('success')).toBe(true);
    });

    it('shows success toast for updated file', () => {
      showSuccessToast('test.md', false);

      const toast = document.querySelector('.g2o-toast');
      expect(toast?.classList.contains('success')).toBe(true);
    });
  });

  describe('showErrorToast', () => {
    it('shows error toast', () => {
      showErrorToast('Something went wrong');

      const toast = document.querySelector('.g2o-toast');
      expect(toast?.classList.contains('error')).toBe(true);
      expect(document.querySelector('.g2o-toast .message')?.textContent).toBe(
        'Something went wrong'
      );
    });
  });

  describe('showWarningToast', () => {
    it('shows warning toast', () => {
      showWarningToast('This is a warning');

      const toast = document.querySelector('.g2o-toast');
      expect(toast?.classList.contains('warning')).toBe(true);
      expect(document.querySelector('.g2o-toast .message')?.textContent).toBe(
        'This is a warning'
      );
    });
  });

  describe('getMessage error fallback', () => {
    it('returns raw key when chrome.i18n.getMessage throws', () => {
      vi.mocked(chrome.i18n.getMessage).mockImplementation(() => {
        throw new Error('i18n not available');
      });

      const button = injectSyncButton(() => {});
      expect(button).toBeDefined();
      expect(button.id).toBe('g2o-sync-button');
    });
  });
});
