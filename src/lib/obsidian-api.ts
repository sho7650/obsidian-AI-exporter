/**
 * Obsidian Local REST API client
 * API docs: https://github.com/coddingtonbear/obsidian-local-rest-api
 */

import { DEFAULT_API_TIMEOUT } from './constants';

/**
 * Network error type classification
 */
type NetworkErrorType = 'connection' | 'timeout' | 'abort' | 'unknown';

/**
 * Classify the type of network error
 *
 * @param error - The caught error
 * @returns The classified error type
 */
export function classifyNetworkError(error: unknown): NetworkErrorType {
  // TypeError: Failed to fetch (Chrome)
  // TypeError: NetworkError when attempting to fetch resource (Firefox)
  if (error instanceof TypeError) {
    return 'connection';
  }

  // DOMException handling
  if (error instanceof DOMException) {
    // TimeoutError: AbortSignal.timeout() triggered
    if (error.name === 'TimeoutError') {
      return 'timeout';
    }
    // AbortError: User-initiated abort or AbortController.abort()
    if (error.name === 'AbortError') {
      return 'abort';
    }
  }

  return 'unknown';
}

/**
 * Create an AbortSignal with timeout
 * Polyfill for AbortSignal.timeout() (Chrome < 103 support)
 *
 * Memory safety: If fetch completes before the timer, the setTimeout
 * callback may remain pending, but the controller will be GC'd,
 * so no memory leak occurs.
 */
function createTimeoutSignal(ms: number): AbortSignal {
  // Use native API on Chrome 103+
  if ('timeout' in AbortSignal) {
    return AbortSignal.timeout(ms);
  }
  // Fallback for Chrome < 103
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

/**
 * Encode a vault path for the `/vault/{path}` endpoints.
 *
 * Directory separators MUST stay literal. Local REST API 4.1.3+ fixed a path
 * traversal vulnerability (GHSA-62gx-5q78-wrvx) by splitting the request path
 * on literal `/` and only then decoding each segment, so a percent-encoded
 * slash is no longer a separator — `AI%2Fgemini%2Fnote.md` is read as a single
 * file named `AI/gemini/note.md`, which 404s (issue #377).
 *
 * Each segment is still encoded with `encodeURIComponent`, not `encodeURI`:
 * vault paths are free-form user input and `encodeURI` leaves `#`, `?` and `&`
 * raw, which would truncate or corrupt the request URL.
 *
 * @param path - Path relative to vault root (e.g. `AI/gemini/note.md`)
 * @returns The same path with each segment percent-encoded
 */
export function encodeVaultPath(path: string): string {
  return path
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/');
}

export class ObsidianApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ObsidianApiError';
    this.status = status;
  }
}

/** Outcome of {@link ObsidianApiClient.testConnection}. */
interface ConnectionTestResult {
  /** Server is reachable */
  reachable: boolean;
  /** API Key is valid (authentication succeeded) */
  authenticated: boolean;
  /** Error message (when failed) */
  error?: string;
}

export class ObsidianApiClient {
  private baseUrl: string;
  private apiKey: string;

  constructor(baseUrl: string, apiKey: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
  }

  /**
   * Get authorization headers
   */
  private getHeaders(): HeadersInit {
    return {
      Authorization: `Bearer ${this.apiKey}`,
    };
  }

  /**
   * Fetch with timeout and unified network error handling.
   * Wraps fetch() with AbortSignal.timeout and converts network errors
   * to ObsidianApiError. Used by getFile, putFile, listFiles.
   *
   * Not used by testConnection (which returns a result object instead of throwing).
   */
  private async fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...options,
        signal: createTimeoutSignal(DEFAULT_API_TIMEOUT),
      });
    } catch (error) {
      const errorType = classifyNetworkError(error);
      if (errorType !== 'unknown') {
        const message =
          errorType === 'timeout'
            ? 'Request timed out. Please check your connection.'
            : errorType === 'connection'
              ? 'Cannot reach Obsidian. Is it running?'
              : 'Request was cancelled.';
        throw this.createError(0, message);
      }
      throw error;
    }
  }

  /**
   * Test API connection with authentication verification
   *
   * Uses /vault/ endpoint which requires authentication.
   * This ensures the API key is validated, not just server reachability.
   */
  async testConnection(): Promise<ConnectionTestResult> {
    try {
      const response = await fetch(`${this.baseUrl}/vault/`, {
        method: 'GET',
        headers: this.getHeaders(),
        signal: createTimeoutSignal(DEFAULT_API_TIMEOUT),
      });

      // Authentication error
      if (response.status === 401 || response.status === 403) {
        return {
          reachable: true,
          authenticated: false,
          error: 'Invalid API key',
        };
      }

      // Other server errors
      if (!response.ok) {
        return {
          reachable: true,
          authenticated: false,
          error: `Server error: ${response.status}`,
        };
      }

      // Success
      return {
        reachable: true,
        authenticated: true,
      };
    } catch (error) {
      // Network error
      const errorType = classifyNetworkError(error);
      return {
        reachable: false,
        authenticated: false,
        error:
          errorType === 'timeout'
            ? 'Connection timed out'
            : 'Cannot reach Obsidian. Is it running?',
      };
    }
  }

  /**
   * Get file content from vault
   * @param path - Path relative to vault root (e.g., "AI/Gemini/conversation.md")
   * @returns File content as string, or null if file doesn't exist
   */
  async getFile(path: string): Promise<string | null> {
    const encodedPath = encodeVaultPath(path);
    const response = await this.fetchWithTimeout(`${this.baseUrl}/vault/${encodedPath}`, {
      method: 'GET',
      headers: this.getHeaders(),
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw this.createError(response.status, `Failed to get file: ${response.statusText}`);
    }

    return await response.text();
  }

  /**
   * Create or update file in vault
   * @param path - Path relative to vault root
   * @param content - File content (markdown)
   */
  async putFile(path: string, content: string): Promise<void> {
    const encodedPath = encodeVaultPath(path);
    const response = await this.fetchWithTimeout(`${this.baseUrl}/vault/${encodedPath}`, {
      method: 'PUT',
      headers: {
        ...this.getHeaders(),
        'Content-Type': 'text/markdown',
      },
      body: content,
    });

    if (!response.ok) {
      throw this.createError(response.status, `Failed to save file: ${response.statusText}`);
    }
  }

  /**
   * Create or update a binary file in the vault (e.g. an image).
   * @param path - Path relative to vault root
   * @param data - Raw bytes to write
   * @param contentType - MIME type (e.g. "image/png")
   */
  async putBinaryFile(path: string, data: Uint8Array, contentType: string): Promise<void> {
    const encodedPath = encodeVaultPath(path);
    const response = await this.fetchWithTimeout(`${this.baseUrl}/vault/${encodedPath}`, {
      method: 'PUT',
      headers: {
        ...this.getHeaders(),
        'Content-Type': contentType,
      },
      // Uint8Array is a valid BufferSource body; the cast placates the DOM
      // lib's narrower BodyInit typing across ArrayBufferLike variants.
      body: data as BodyInit,
    });

    if (!response.ok) {
      throw this.createError(response.status, `Failed to save image: ${response.statusText}`);
    }
  }

  /**
   * List files in a vault directory.
   * Uses GET /vault/{directory}/ endpoint.
   * Returns empty array if directory doesn't exist (404).
   *
   * @param directory - Directory path relative to vault root
   * @returns Array of filenames (directories filtered out)
   */
  async listFiles(directory: string): Promise<string[]> {
    const entries = await this.listEntries(directory);
    return entries.filter(f => !f.endsWith('/'));
  }

  /**
   * List entries in a vault directory, including subdirectory markers.
   * Subdirectory entries end with a trailing `/` (Obsidian Local REST API convention).
   *
   * Used by append-mode recursive scan when the vault path template contains
   * date variables — the scan walks subdirectories from the search base.
   *
   * @param directory - Directory path relative to vault root
   * @returns Array of entry names; directories carry a trailing `/`
   */
  async listEntries(directory: string): Promise<string[]> {
    const encodedDir = encodeVaultPath(directory);
    const response = await this.fetchWithTimeout(`${this.baseUrl}/vault/${encodedDir}/`, {
      method: 'GET',
      headers: {
        ...this.getHeaders(),
        Accept: 'application/json',
      },
    });

    if (response.status === 404) {
      return [];
    }

    if (!response.ok) {
      throw this.createError(response.status, `Failed to list files: ${response.statusText}`);
    }

    const data = (await response.json()) as Record<string, unknown>;
    const rawFiles = Array.isArray(data?.files) ? data.files : [];
    return rawFiles.filter((f): f is string => typeof f === 'string');
  }

  /**
   * Find notes whose frontmatter `id` equals `id`, anywhere in the vault.
   *
   * Uses `POST /search/` with a JsonLogic query (Local REST API 1.2.0+). The
   * server evaluates it against Obsidian's metadata cache, so one request
   * replaces reading files one by one — the only way to find a `title-date`
   * note, whose file name carries no id (issue #561, ADR-049). The cache can
   * lag a file written moments ago, so an empty result is not proof of absence.
   *
   * @param id - The conversation id (`frontmatter.id`) to look for
   * @returns Matching vault paths, sorted; malformed result entries are dropped
   * @throws ObsidianApiError on a non-2xx response (e.g. an older plugin)
   */
  async findNotesByFrontmatterId(id: string): Promise<string[]> {
    const response = await this.fetchWithTimeout(`${this.baseUrl}/search/`, {
      method: 'POST',
      headers: {
        ...this.getHeaders(),
        'Content-Type': 'application/vnd.olrapi.jsonlogic+json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ '==': [{ var: 'frontmatter.id' }, id] }),
    });

    if (!response.ok) {
      throw this.createError(response.status, `Failed to search notes: ${response.statusText}`);
    }

    const data: unknown = await response.json();
    if (!Array.isArray(data)) return [];
    return data
      .map(item =>
        item !== null && typeof item === 'object'
          ? (item as Record<string, unknown>).filename
          : undefined
      )
      .filter((f): f is string => typeof f === 'string')
      .sort();
  }

  /**
   * Create an API error
   */
  private createError(status: number, message: string): ObsidianApiError {
    return new ObsidianApiError(status, message);
  }
}

/**
 * Type guard for ObsidianApiError
 */
export function isObsidianApiError(error: unknown): error is ObsidianApiError {
  return error instanceof ObsidianApiError;
}

// getErrorMessage moved to src/lib/error-utils.ts for centralization
