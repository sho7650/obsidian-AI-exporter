/**
 * Every output path carries the body after the plugin-syntax gate (DES-020
 * C2): the gate sits in `renderNote()`, which the Obsidian, file and clipboard
 * outputs all go through.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import type { ObsidianNote } from '../../src/lib/types';

const ZWSP = '\u200B';

const mockClient = {
  testConnection: vi.fn(),
  getFile: vi.fn(),
  putFile: vi.fn(),
  putBinaryFile: vi.fn(),
  listFiles: vi.fn(),
};

const defaultSettings = {
  obsidianApiKey: 'test-api-key',
  obsidianUrl: 'http://127.0.0.1:27123',
  vaultPath: 'AI/Gemini',
  templateOptions: {
    includeId: true,
    includeTitle: true,
    includeTags: true,
    includeSource: true,
    includeDates: true,
    includeMessageCount: true,
    messageFormat: 'callout' as const,
    userCalloutType: 'QUESTION' as const,
    assistantCalloutType: 'NOTE' as const,
  },
  enableImageExport: true,
  imageVaultPath: 'AI/{platform}/images',
  flattenLargeCallouts: true,
  maxCalloutLines: 200,
};

let capturedListener: (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void
) => boolean | undefined;

const validSender = { url: `chrome-extension://${chrome.runtime.id}/popup.html` };

const note: ObsidianNote = {
  fileName: 'test.md',
  body: '> [!NOTE] Gemini\n> ```dataviewjs\n> dv.paragraph(1)\n> ```\n> `$=1` <% tp.x %>',
  contentHash: 'abc123',
  frontmatter: {
    id: 'test-id',
    title: 'Title <%* y %>',
    source: 'gemini',
    url: 'https://gemini.google.com/app/123',
    created: '2024-01-01',
    modified: '2024-01-01',
    tags: ['test'],
    message_count: 1,
  },
};

const GATED_BODY = `> [!NOTE] Gemini\n> \`\`\`text-dataviewjs\n> dv.paragraph(1)\n> \`\`\`\n> \`$${ZWSP}=1\` <${ZWSP}% tp.x %>`;

async function save(outputs: string[]): Promise<{ allSuccessful: boolean }> {
  const sendResponse = vi.fn();
  capturedListener(
    { action: 'saveToOutputs', data: note, outputs },
    validSender as chrome.runtime.MessageSender,
    sendResponse
  );
  await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
  return sendResponse.mock.calls[0][0] as { allSuccessful: boolean };
}

function downloadedNote(): string {
  const [options] = vi.mocked(chrome.downloads.download).mock.calls[0];
  const base64 = options.url.split('base64,')[1];
  return new TextDecoder().decode(Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
}

function clipboardContent(): string {
  const call = vi
    .mocked(chrome.runtime.sendMessage)
    .mock.calls.find(([message]) => (message as { action?: string }).action === 'clipboardWrite');
  return (call?.[0] as { content: string }).content;
}

beforeEach(async () => {
  vi.clearAllMocks();
  for (const fn of Object.values(mockClient)) fn.mockReset();
  mockClient.getFile.mockResolvedValue(null);
  mockClient.putFile.mockResolvedValue(undefined);
  vi.mocked(chrome.runtime.sendMessage).mockResolvedValue({ success: true });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(listener => {
    capturedListener = listener;
  });

  vi.resetModules();
  vi.doMock('../../src/lib/obsidian-api', () => ({
    ObsidianApiClient: class {
      testConnection = mockClient.testConnection;
      getFile = mockClient.getFile;
      putFile = mockClient.putFile;
      putBinaryFile = mockClient.putBinaryFile;
      listFiles = mockClient.listFiles;
    },
    isObsidianApiError: () => false,
  }));
  vi.doMock('../../src/lib/storage', () => ({
    getSettings: () => Promise.resolve(defaultSettings),
    migrateSettings: vi.fn(() => Promise.resolve()),
  }));
  await import('../../src/background/service-worker');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('plugin-syntax gate on every output', () => {
  it('sends the neutralised body and title to Obsidian, the file and the clipboard', async () => {
    const response = await save(['obsidian', 'file', 'clipboard']);

    expect(response.allSuccessful).toBe(true);
    const sent = [
      mockClient.putFile.mock.calls[0][1] as string,
      downloadedNote(),
      clipboardContent(),
    ];
    for (const content of sent) {
      expect(content.endsWith(GATED_BODY)).toBe(true);
      expect(content).toContain(`title: "Title <${ZWSP}%* y %>"`);
      expect(content).not.toContain('<%');
      expect(content).not.toContain('```dataviewjs');
    }
  });
});
