import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  ObsidianApiClient,
  ObsidianApiError,
  isObsidianApiError,
  classifyNetworkError,
  encodeVaultPath,
} from '../../src/lib/obsidian-api';
import { getErrorMessage } from '../../src/lib/error-utils';

/**
 * Local REST API 4.1.3+ (GHSA-62gx-5q78-wrvx) splits the request path on
 * literal `/` and only then decodes each segment, so `%2F` is no longer a
 * directory separator. Paths must therefore be encoded per segment.
 */
describe('encodeVaultPath (issue #377)', () => {
  it('keeps directory separators literal', () => {
    expect(encodeVaultPath('AI/gemini/note.md')).toBe('AI/gemini/note.md');
  });

  it('percent-encodes spaces within a segment', () => {
    expect(encodeVaultPath('AI/Gemini/test file.md')).toBe('AI/Gemini/test%20file.md');
  });

  it('percent-encodes URL syntax characters that encodeURI would leave raw', () => {
    // encodeURI does not escape # ? & — they would truncate or corrupt the URL.
    expect(encodeVaultPath('AI/Q&A/notes#draft?x.md')).toBe('AI/Q%26A/notes%23draft%3Fx.md');
  });

  it('percent-encodes non-ASCII segments', () => {
    expect(encodeVaultPath('AI/ジェミニ/メモ.md')).toBe(
      `AI/${encodeURIComponent('ジェミニ')}/${encodeURIComponent('メモ')}.md`
    );
  });

  it('percent-encodes a literal % so the server round-trips it', () => {
    expect(encodeVaultPath('AI/100%/note.md')).toBe('AI/100%25/note.md');
  });

  it('passes through a bare filename with no separators', () => {
    expect(encodeVaultPath('note.md')).toBe('note.md');
  });

  it('returns an empty string unchanged', () => {
    expect(encodeVaultPath('')).toBe('');
  });
});

describe('ObsidianApiClient', () => {
  let client: ObsidianApiClient;
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    client = new ObsidianApiClient('http://127.0.0.1:27123', 'test-api-key');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('constructor', () => {
    it('constructs with base URL and API key', () => {
      const client = new ObsidianApiClient('http://127.0.0.1:28000', 'my-key');
      mockFetch.mockResolvedValue({ ok: true, status: 200 });
      void client.testConnection();
      expect(mockFetch).toHaveBeenCalledWith('http://127.0.0.1:28000/vault/', expect.any(Object));
    });

    it('strips trailing slash from base URL', () => {
      const client = new ObsidianApiClient('https://192.168.1.5:27123/', 'my-key');
      mockFetch.mockResolvedValue({ ok: true, status: 200 });
      void client.testConnection();
      expect(mockFetch).toHaveBeenCalledWith(
        'https://192.168.1.5:27123/vault/',
        expect.any(Object)
      );
    });

    it('works with https URL', () => {
      const client = new ObsidianApiClient('https://127.0.0.1:27123', 'my-key');
      mockFetch.mockResolvedValue({ ok: true, status: 200 });
      void client.testConnection();
      expect(mockFetch).toHaveBeenCalledWith('https://127.0.0.1:27123/vault/', expect.any(Object));
    });
  });

  describe('testConnection', () => {
    it('returns success when connection and authentication succeed', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 200 });

      const result = await client.testConnection();

      expect(result).toEqual({
        reachable: true,
        authenticated: true,
      });
      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/vault/',
        expect.objectContaining({
          method: 'GET',
          headers: { Authorization: 'Bearer test-api-key' },
        })
      );
    });

    it('returns authenticated:false when API key is invalid (401)', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 401 });

      const result = await client.testConnection();

      expect(result).toEqual({
        reachable: true,
        authenticated: false,
        error: 'Invalid API key',
      });
    });

    it('returns authenticated:false when API key is forbidden (403)', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 403 });

      const result = await client.testConnection();

      expect(result).toEqual({
        reachable: true,
        authenticated: false,
        error: 'Invalid API key',
      });
    });

    it('returns authenticated:false for other server errors', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 500 });

      const result = await client.testConnection();

      expect(result).toEqual({
        reachable: true,
        authenticated: false,
        error: 'Server error: 500',
      });
    });

    it('returns reachable:false when network error occurs', async () => {
      mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

      const result = await client.testConnection();

      expect(result).toEqual({
        reachable: false,
        authenticated: false,
        error: 'Cannot reach Obsidian. Is it running?',
      });
    });

    it('returns timeout error when request times out', async () => {
      const timeoutError = new DOMException('The operation timed out', 'TimeoutError');
      mockFetch.mockRejectedValue(timeoutError);

      const result = await client.testConnection();

      expect(result).toEqual({
        reachable: false,
        authenticated: false,
        error: 'Connection timed out',
      });
    });
  });

  describe('getFile', () => {
    it('returns file content when file exists', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.resolve('# File Content'),
      });

      const content = await client.getFile('path/to/file.md');

      expect(content).toBe('# File Content');
      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/vault/path/to/file.md',
        expect.any(Object)
      );
    });

    it('returns null when file does not exist (404)', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 404 });

      const content = await client.getFile('non-existent.md');

      expect(content).toBeNull();
    });

    it('throws error for other status codes', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      });

      await expect(client.getFile('path/to/file.md')).rejects.toMatchObject({
        status: 500,
        message: 'Failed to get file: Internal Server Error',
      });
    });

    it('throws connection error for TypeError (connection refused)', async () => {
      mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(client.getFile('path/to/file.md')).rejects.toMatchObject({
        status: 0,
        message: 'Cannot reach Obsidian. Is it running?',
      });
    });

    it('throws abort error for AbortError', async () => {
      const abortError = new DOMException('The operation was aborted', 'AbortError');
      mockFetch.mockRejectedValue(abortError);

      await expect(client.getFile('path/to/file.md')).rejects.toMatchObject({
        status: 0,
        message: 'Request was cancelled.',
      });
    });

    it('encodes path correctly', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        text: () => Promise.resolve('content'),
      });

      await client.getFile('AI/Gemini/test file.md');

      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/vault/AI/Gemini/test%20file.md',
        expect.any(Object)
      );
    });
  });

  describe('putFile', () => {
    it('creates or updates file successfully', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 200 });

      await client.putFile('path/to/file.md', '# New Content');

      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/vault/path/to/file.md',
        expect.objectContaining({
          method: 'PUT',
          headers: {
            Authorization: 'Bearer test-api-key',
            'Content-Type': 'text/markdown',
          },
          body: '# New Content',
        })
      );
    });

    it('throws error for failed response', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 403,
        statusText: 'Forbidden',
      });

      await expect(client.putFile('path/to/file.md', 'content')).rejects.toMatchObject({
        status: 403,
        message: 'Failed to save file: Forbidden',
      });
    });

    it('throws connection error for TypeError (connection refused)', async () => {
      mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(client.putFile('path/to/file.md', 'content')).rejects.toMatchObject({
        status: 0,
        message: 'Cannot reach Obsidian. Is it running?',
      });
    });

    it('throws timeout error for TimeoutError', async () => {
      const timeoutError = new DOMException('The operation timed out', 'TimeoutError');
      mockFetch.mockRejectedValue(timeoutError);

      await expect(client.putFile('path/to/file.md', 'content')).rejects.toMatchObject({
        status: 0,
        message: 'Request timed out. Please check your connection.',
      });
    });
  });

  describe('putBinaryFile', () => {
    it('PUTs binary bytes with the given content type', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 200 });
      const bytes = new Uint8Array([0x50, 0x4e, 0x47]);

      await client.putBinaryFile('AI/gemini/images/a-img-1.png', bytes, 'image/png');

      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/vault/AI/gemini/images/a-img-1.png',
        expect.objectContaining({
          method: 'PUT',
          headers: {
            Authorization: 'Bearer test-api-key',
            'Content-Type': 'image/png',
          },
          body: bytes,
        })
      );
    });

    it('throws error for failed response', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 500, statusText: 'Server Error' });

      await expect(
        client.putBinaryFile('x.png', new Uint8Array([1]), 'image/png')
      ).rejects.toMatchObject({ status: 500 });
    });
  });

  describe('listFiles', () => {
    it('returns file list for existing directory', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ files: ['note1.md', 'note2.md', 'subdir/'] }),
      });

      const files = await client.listFiles('AI/claude');

      expect(files).toEqual(['note1.md', 'note2.md']);
      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/vault/AI/claude/',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            Accept: 'application/json',
          }),
        })
      );
    });

    it('returns empty array for non-existent directory (404)', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 404 });

      const files = await client.listFiles('nonexistent');

      expect(files).toEqual([]);
    });

    it('filters out directories from response', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ files: ['note.md', 'images/', 'another.md', 'docs/'] }),
      });

      const files = await client.listFiles('AI');

      expect(files).toEqual(['note.md', 'another.md']);
    });

    it('throws error for server errors', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      });

      await expect(client.listFiles('AI')).rejects.toMatchObject({
        status: 500,
        message: 'Failed to list files: Internal Server Error',
      });
    });

    it('throws connection error for TypeError (connection refused)', async () => {
      mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

      await expect(client.listFiles('AI')).rejects.toMatchObject({
        status: 0,
        message: 'Cannot reach Obsidian. Is it running?',
      });
    });

    it('filters out non-string elements from files array (Q1)', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ files: ['note.md', 42, null, 'other.md', true] }),
      });

      const files = await client.listFiles('AI');

      expect(files).toEqual(['note.md', 'other.md']);
    });
  });

  describe('listEntries', () => {
    it('returns files AND directory markers (no filtering)', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({ files: ['2026/', '2025/', 'README.md', 'old-chat-abc12345.md'] }),
      });

      const entries = await client.listEntries('AI/gemini');

      expect(entries).toEqual(['2026/', '2025/', 'README.md', 'old-chat-abc12345.md']);
      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/vault/AI/gemini/',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            Accept: 'application/json',
          }),
        })
      );
    });

    it('returns empty array for non-existent directory (404)', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 404 });

      const entries = await client.listEntries('nonexistent');

      expect(entries).toEqual([]);
    });

    it('throws error for server errors', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      });

      await expect(client.listEntries('AI')).rejects.toMatchObject({
        status: 500,
      });
    });

    it('filters out non-string elements but preserves directory entries', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ files: ['2026/', 42, null, 'note.md', true] }),
      });

      const entries = await client.listEntries('AI');

      expect(entries).toEqual(['2026/', 'note.md']);
    });
  });

  // Issue #561: a `title-date` note carries no id in its file name, so append
  // mode asks the server for it by frontmatter id instead of reading every file.
  describe('findNotesByFrontmatterId', () => {
    it('POSTs a JsonLogic query on frontmatter.id and returns the matching paths', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            { filename: 'AI/gemini/b-chat-2026-07-03.md', result: true },
            { filename: 'AI/gemini/a-chat-2026-07-01.md', result: true },
          ]),
      });

      const paths = await client.findNotesByFrontmatterId('gemini_abc123');

      expect(paths).toEqual(['AI/gemini/a-chat-2026-07-01.md', 'AI/gemini/b-chat-2026-07-03.md']);
      expect(mockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/search/',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/vnd.olrapi.jsonlogic+json',
          }),
          body: JSON.stringify({ '==': [{ var: 'frontmatter.id' }, 'gemini_abc123'] }),
        })
      );
    });

    it('drops malformed result entries', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve([{ filename: 'AI/gemini/ok.md' }, { filename: 42 }, null, 'x']),
      });

      expect(await client.findNotesByFrontmatterId('gemini_abc123')).toEqual(['AI/gemini/ok.md']);
    });

    it('returns an empty list when the body is not an array', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 200, json: () => Promise.resolve({}) });

      expect(await client.findNotesByFrontmatterId('gemini_abc123')).toEqual([]);
    });

    it('throws on a non-2xx response so the caller can fall back', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 400, statusText: 'Bad Request' });

      await expect(client.findNotesByFrontmatterId('gemini_abc123')).rejects.toMatchObject({
        status: 400,
      });
    });
  });

  describe('AbortSignal.timeout fallback', () => {
    it('uses fallback when AbortSignal.timeout is not available', async () => {
      // Save original AbortSignal.timeout
      const originalTimeout = AbortSignal.timeout;

      // Remove AbortSignal.timeout to trigger fallback
      // @ts-expect-error - intentionally removing for test
      delete AbortSignal.timeout;

      // Re-import the module to use the fallback path
      vi.resetModules();
      const { ObsidianApiClient: FreshClient } = await import('../../src/lib/obsidian-api');

      const freshMockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
      vi.stubGlobal('fetch', freshMockFetch);

      const freshClient = new FreshClient('http://127.0.0.1:27123', 'test-key');
      await freshClient.testConnection();

      // Verify fetch was called with an AbortSignal to /vault/ endpoint
      expect(freshMockFetch).toHaveBeenCalledWith(
        'http://127.0.0.1:27123/vault/',
        expect.objectContaining({
          signal: expect.any(AbortSignal),
        })
      );

      // Restore AbortSignal.timeout
      AbortSignal.timeout = originalTimeout;
    });
  });
});

describe('ObsidianApiError', () => {
  it('extends Error with name and status', () => {
    const error = new ObsidianApiError(404, 'Not found');
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(ObsidianApiError);
    expect(error.name).toBe('ObsidianApiError');
    expect(error.status).toBe(404);
    expect(error.message).toBe('Not found');
    expect(error.stack).toBeDefined();
  });
});

describe('isObsidianApiError', () => {
  it('returns true for ObsidianApiError instance', () => {
    expect(isObsidianApiError(new ObsidianApiError(404, 'Not found'))).toBe(true);
  });

  it('returns false for plain object with status and message', () => {
    expect(isObsidianApiError({ status: 404, message: 'Not found' })).toBe(false);
  });

  it('returns false for null', () => {
    expect(isObsidianApiError(null)).toBe(false);
  });

  it('returns false for non-object', () => {
    expect(isObsidianApiError('error')).toBe(false);
    expect(isObsidianApiError(123)).toBe(false);
  });

  it('returns false for generic Error', () => {
    expect(isObsidianApiError(new Error('test'))).toBe(false);
  });
});

describe('getErrorMessage', () => {
  it('returns message for network error (status 0)', () => {
    const error = new ObsidianApiError(0, 'Timeout');
    expect(getErrorMessage(error)).toBe(
      'Obsidian REST API is not running. Please ensure Obsidian is open and the Local REST API plugin is enabled.'
    );
  });

  it('returns message for auth error (status 401)', () => {
    const error = new ObsidianApiError(401, 'Unauthorized');
    expect(getErrorMessage(error)).toBe('Invalid API key. Please check your settings.');
  });

  it('returns message for auth error (status 403)', () => {
    const error = new ObsidianApiError(403, 'Forbidden');
    expect(getErrorMessage(error)).toBe('Invalid API key. Please check your settings.');
  });

  it('returns message for not found error (status 404)', () => {
    const error = new ObsidianApiError(404, 'Not Found');
    expect(getErrorMessage(error)).toBe('File not found in vault.');
  });

  it('returns original message for other status codes', () => {
    const error = new ObsidianApiError(500, 'Internal Server Error');
    expect(getErrorMessage(error)).toBe('Internal Server Error');
  });

  it('returns Error.message for Error instances', () => {
    const error = new Error('Something went wrong');
    expect(getErrorMessage(error)).toBe('Something went wrong');
  });

  it('returns stringified value for unknown error types', () => {
    // getErrorMessage now uses extractErrorMessage as fallback which stringifies the value
    expect(getErrorMessage('string error')).toBe('string error');
    expect(getErrorMessage(123)).toBe('123');
    expect(getErrorMessage(null)).toBe('null');
    expect(getErrorMessage(undefined)).toBe('undefined');
  });
});

describe('classifyNetworkError', () => {
  it('returns "abort" for DOMException with name AbortError', () => {
    const abortError = new DOMException('The operation was aborted', 'AbortError');
    const result = classifyNetworkError(abortError);
    expect(result).toBe('abort');
  });
});
