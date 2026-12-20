import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  extractIdSuffix,
  lookupExistingFile,
  buildAppendContent,
} from '../../src/lib/append-utils';
import type { ObsidianNote, ExtensionSettings, NoteFrontmatter } from '../../src/lib/types';
import { SCAN_MAX_REQUESTS } from '../../src/lib/constants';
import { applyLineEnding } from '../../src/lib/frontmatter-parser';

// ========== extractIdSuffix ==========

describe('extractIdSuffix', () => {
  it('extracts ID suffix from standard filename', () => {
    expect(extractIdSuffix('my-chat-abc12345.md')).toBe('abc12345');
  });

  it('extracts suffix from filename with multiple hyphens', () => {
    expect(extractIdSuffix('this-is-a-long-title-xyz99.md')).toBe('xyz99');
  });

  it('returns empty string for filename without hyphens', () => {
    expect(extractIdSuffix('conversation.md')).toBe('');
  });

  it('handles filename without .md extension', () => {
    expect(extractIdSuffix('test-abc')).toBe('abc');
  });

  it('extracts from simple two-part filename', () => {
    expect(extractIdSuffix('hello-world.md')).toBe('world');
  });
});

// ========== lookupExistingFile ==========

describe('lookupExistingFile', () => {
  let mockClient: {
    getFile: ReturnType<typeof vi.fn>;
    listFiles: ReturnType<typeof vi.fn>;
    listEntries: ReturnType<typeof vi.fn>;
    findNotesByFrontmatterId: ReturnType<typeof vi.fn>;
  };
  let testNote: ObsidianNote;

  beforeEach(() => {
    mockClient = {
      getFile: vi.fn(),
      listFiles: vi.fn(),
      listEntries: vi.fn(),
      // Default: the search finds nothing, so lookups fall back to the scan.
      findNotesByFrontmatterId: vi.fn().mockResolvedValue([]),
    };

    testNote = createTestNote({
      fileName: 'my-chat-abc12345.md',
      frontmatter: createTestFrontmatter({ id: 'claude_abc-def-123' }),
    });
  });

  it('returns direct match when file exists at exact path with matching ID', async () => {
    const existingContent = '---\nid: claude_abc-def-123\n---\nBody';
    mockClient.getFile.mockResolvedValue(existingContent);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(true);
    expect(result.matchType).toBe('direct');
    expect(result.content).toBe(existingContent);
  });

  it('returns not found when direct path has different ID', async () => {
    mockClient.getFile.mockResolvedValueOnce('---\nid: different_id\n---\nBody');
    mockClient.listFiles.mockResolvedValue([]);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(false);
    expect(result.matchType).toBe('none');
  });

  it('falls back to ID scan when direct path does not exist', async () => {
    const existingContent = '---\nid: claude_abc-def-123\n---\nBody';
    mockClient.getFile.mockResolvedValueOnce(null); // direct miss
    mockClient.listFiles.mockResolvedValue(['old-title-abc12345.md', 'other-file.md']);
    mockClient.getFile.mockResolvedValueOnce(existingContent); // ID scan match

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(true);
    expect(result.matchType).toBe('id-scan');
    expect(result.path).toBe('AI/claude/old-title-abc12345.md');
  });

  it('returns not found when no files match ID suffix', async () => {
    mockClient.getFile.mockResolvedValue(null);
    mockClient.listFiles.mockResolvedValue(['unrelated-file.md']);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(false);
    expect(result.matchType).toBe('none');
  });

  it('returns not found when directory listing is empty', async () => {
    mockClient.getFile.mockResolvedValue(null);
    mockClient.listFiles.mockResolvedValue([]);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(false);
  });

  it('skips direct path in ID scan to avoid double check', async () => {
    mockClient.getFile.mockResolvedValueOnce(null); // direct miss
    mockClient.listFiles.mockResolvedValue(['my-chat-abc12345.md']); // same filename

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    // Should not call getFile again for the same path
    expect(mockClient.getFile).toHaveBeenCalledTimes(1);
    expect(result.found).toBe(false);
  });

  it('handles ID scan with multiple suffix matches, uses first valid', async () => {
    mockClient.getFile.mockResolvedValueOnce(null); // direct miss
    mockClient.listFiles.mockResolvedValue(['wrong-id-abc12345.md', 'correct-abc12345.md']);
    mockClient.getFile
      .mockResolvedValueOnce('---\nid: wrong_id\n---\nBody') // first scan miss
      .mockResolvedValueOnce('---\nid: claude_abc-def-123\n---\nBody'); // second scan hit

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(true);
    expect(result.path).toBe('AI/claude/correct-abc12345.md');
  });

  // ----- Recursive scan when date variables produce a different searchBasePath -----

  it('finds file in a sibling date folder when searchBasePath differs from resolvedPath', async () => {
    // Save target: AI/claude/2026/06/my-chat-abc12345.md (June)
    // Existing file lives in AI/claude/2026/05/old-title-abc12345.md (May)
    const existingContent = '---\nid: claude_abc-def-123\n---\nBody';

    // Direct path miss (June folder doesn't have it yet)
    mockClient.getFile.mockResolvedValueOnce(null);
    // listEntries from searchBasePath (AI/claude) returns the year folder
    mockClient.listEntries.mockResolvedValueOnce(['2026/']);
    // listEntries from AI/claude/2026 returns month folders
    mockClient.listEntries.mockResolvedValueOnce(['05/', '06/']);
    // listEntries from AI/claude/2026/05 returns the file
    mockClient.listEntries.mockResolvedValueOnce(['old-title-abc12345.md', 'unrelated.md']);
    // listEntries from AI/claude/2026/06 returns empty (current month, file not yet there)
    mockClient.listEntries.mockResolvedValueOnce([]);
    // getFile for the matched candidate
    mockClient.getFile.mockResolvedValueOnce(existingContent);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/2026/06/my-chat-abc12345.md', // resolvedPath = full path with date
      'AI/claude/2026/06', // resolvedPath dir
      testNote,
      { searchBasePath: 'AI/claude' } // template stripped of date variables
    );

    expect(result.found).toBe(true);
    expect(result.matchType).toBe('id-scan');
    expect(result.path).toBe('AI/claude/2026/05/old-title-abc12345.md');
  });

  it('falls back to current-folder ID scan when searchBasePath equals resolvedPath', async () => {
    // No date variables — searchBasePath === resolvedPath
    // Should NOT call listEntries at all (only listFiles, like current behavior)
    const existingContent = '---\nid: claude_abc-def-123\n---\nBody';
    mockClient.getFile.mockResolvedValueOnce(null);
    mockClient.listFiles.mockResolvedValueOnce(['old-title-abc12345.md']);
    mockClient.getFile.mockResolvedValueOnce(existingContent);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote,
      { searchBasePath: 'AI/claude' } // identical to resolvedPath
    );

    expect(result.found).toBe(true);
    expect(result.matchType).toBe('id-scan');
    expect(mockClient.listEntries).not.toHaveBeenCalled();
  });

  it('returns not found when recursive scan exhausts all subdirectories', async () => {
    mockClient.getFile.mockResolvedValueOnce(null); // direct miss
    mockClient.listEntries.mockResolvedValueOnce(['2025/']);
    mockClient.listEntries.mockResolvedValueOnce(['12/']);
    mockClient.listEntries.mockResolvedValueOnce(['unrelated.md']); // no ID match

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/2026/06/my-chat-abc12345.md',
      'AI/claude/2026/06',
      testNote,
      { searchBasePath: 'AI/claude' }
    );

    expect(result.found).toBe(false);
    expect(result.matchType).toBe('none');
  });

  it('skips the direct fullPath candidate during recursive scan', async () => {
    // The recursive scan must not double-fetch the same file already checked at step 1.
    mockClient.getFile.mockResolvedValueOnce(null); // direct miss for fullPath
    mockClient.listEntries.mockResolvedValueOnce(['2026/']);
    mockClient.listEntries.mockResolvedValueOnce(['06/']);
    // Only the same filename at the same path appears
    mockClient.listEntries.mockResolvedValueOnce(['my-chat-abc12345.md']);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/2026/06/my-chat-abc12345.md',
      'AI/claude/2026/06',
      testNote,
      { searchBasePath: 'AI/claude' }
    );

    // getFile must have been called exactly once (the direct check at step 1).
    expect(mockClient.getFile).toHaveBeenCalledTimes(1);
    expect(result.found).toBe(false);
  });

  // ----- filenameScheme: 'title-date' -----
  // The file name embeds the SAVE date, not the conversation id, so a note
  // re-saved on a later day has neither a matching direct path nor a usable
  // id suffix. Without a scheme-aware scan every day produces a duplicate note.

  it('finds a file saved on an earlier day when the scheme is title-date', async () => {
    const existingContent = '---\nid: claude_abc-def-123\n---\nBody';
    const dateNote = createTestNote({
      fileName: 'my-chat-2026-07-10.md',
      frontmatter: createTestFrontmatter({ id: 'claude_abc-def-123' }),
    });

    mockClient.getFile.mockResolvedValueOnce(null); // direct miss: today's name
    mockClient.listFiles.mockResolvedValue(['my-chat-2026-07-03.md', 'unrelated-2026-07-05.md']);
    mockClient.getFile.mockResolvedValueOnce(existingContent);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-2026-07-10.md',
      'AI/claude',
      dateNote,
      { filenameScheme: 'title-date' }
    );

    expect(result.found).toBe(true);
    expect(result.matchType).toBe('id-scan');
    expect(result.path).toBe('AI/claude/my-chat-2026-07-03.md');
  });

  it('does not match a foreign conversation when the scheme is title-date', async () => {
    const dateNote = createTestNote({
      fileName: 'my-chat-2026-07-10.md',
      frontmatter: createTestFrontmatter({ id: 'claude_abc-def-123' }),
    });

    mockClient.getFile.mockResolvedValueOnce(null); // direct miss
    mockClient.listFiles.mockResolvedValue(['someone-elses-2026-07-03.md']);
    mockClient.getFile.mockResolvedValueOnce('---\nid: claude_other-id\n---\nBody');

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-2026-07-10.md',
      'AI/claude',
      dateNote,
      { filenameScheme: 'title-date' }
    );

    expect(result.found).toBe(false);
    expect(result.matchType).toBe('none');
  });

  it('finds a title-date file in a previous month folder (recursive scan)', async () => {
    const existingContent = '---\nid: claude_abc-def-123\n---\nBody';
    const dateNote = createTestNote({
      fileName: 'my-chat-2026-07-10.md',
      frontmatter: createTestFrontmatter({ id: 'claude_abc-def-123' }),
    });

    mockClient.getFile.mockResolvedValueOnce(null); // direct miss
    mockClient.listEntries.mockResolvedValueOnce(['2026/']);
    mockClient.listEntries.mockResolvedValueOnce(['06/', '07/']);
    mockClient.listEntries.mockResolvedValueOnce(['my-chat-2026-06-28.md']); // June
    mockClient.listEntries.mockResolvedValueOnce([]); // July, still empty
    mockClient.getFile.mockResolvedValueOnce(existingContent);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/2026/07/my-chat-2026-07-10.md',
      'AI/claude/2026/07',
      dateNote,
      { searchBasePath: 'AI/claude', filenameScheme: 'title-date' }
    );

    expect(result.found).toBe(true);
    expect(result.path).toBe('AI/claude/2026/06/my-chat-2026-06-28.md');
  });

  // ----- Request budget -----

  // ===== miss diagnostics (issue #365) =====
  //
  // When append mode finds nothing, the save path forks a new note. Three
  // rounds of correspondence on #365 failed to pin down which negative had
  // occurred, because every one of them produced the same silent `found:
  // false`. These pin the reason down without changing any behaviour.

  it('reports missReason no-candidate-suffix when the file name carries no id suffix', async () => {
    const noSuffix = createTestNote({
      fileName: 'conversation.md',
      frontmatter: createTestFrontmatter({ id: 'claude_abc-def-123' }),
    });
    mockClient.getFile.mockResolvedValue(null);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/conversation.md',
      'AI/claude',
      noSuffix
    );

    expect(result.found).toBe(false);
    expect(result.missReason).toBe('no-candidate-suffix');
    expect(mockClient.listFiles).not.toHaveBeenCalled();
  });

  it('reports missReason empty-directory when the listing comes back empty', async () => {
    // listEntries maps a 404 to [] (obsidian-api.ts), so "the folder is gone",
    // "the folder is empty" and "the request failed" are indistinguishable to
    // the scan — worth separating from "the folder had files, none matched".
    mockClient.getFile.mockResolvedValue(null);
    mockClient.listFiles.mockResolvedValue([]);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(false);
    expect(result.missReason).toBe('empty-directory');
  });

  it('reports missReason no-candidate-file when the folder holds no same-suffix file', async () => {
    mockClient.getFile.mockResolvedValue(null);
    mockClient.listFiles.mockResolvedValue(['unrelated-file.md', 'another-note-99999999.md']);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(false);
    expect(result.missReason).toBe('no-candidate-file');
  });

  it('reports missReason candidate-id-mismatch when a same-suffix file holds another conversation', async () => {
    mockClient.listFiles.mockResolvedValue(['other-chat-abc12345.md']);
    mockClient.getFile.mockImplementation((path: string) =>
      Promise.resolve(
        path === 'AI/claude/other-chat-abc12345.md'
          ? '---\nid: claude_someone-else\n---\nBody'
          : null
      )
    );

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(false);
    expect(result.missReason).toBe('candidate-id-mismatch');
  });

  it('records what the direct-path probe saw when it holds a different conversation', async () => {
    mockClient.listFiles.mockResolvedValue([]);
    mockClient.getFile.mockResolvedValue('---\nid: claude_someone-else\n---\nBody');

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(false);
    expect(result.directProbe).toEqual({
      state: 'different-id',
      foundId: 'claude_someone-else',
    });
  });

  it('records an empty direct-path file as empty rather than as another conversation', async () => {
    // A 0-byte note is a legitimate 200 with an empty body, not evidence that
    // someone else owns the name.
    mockClient.listFiles.mockResolvedValue([]);
    mockClient.getFile.mockResolvedValue('');

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-abc12345.md',
      'AI/claude',
      testNote
    );

    expect(result.found).toBe(false);
    expect(result.directProbe).toEqual({ state: 'empty' });
  });

  // ----- title-date: frontmatter-id search before the scan (issue #561) -----
  // The scan reads files in name order and stops at SCAN_MAX_REQUESTS, so a
  // note sorted behind ~200 others was never reached and every day forked a
  // new file. The server-side search finds it in one request.

  describe('title-date search (issue #561)', () => {
    const OURS = '---\nid: claude_abc-def-123\n---\nBody';
    const dateNote = () =>
      createTestNote({
        fileName: 'zz-chat-2026-07-10.md',
        frontmatter: createTestFrontmatter({ id: 'claude_abc-def-123' }),
      });
    const crowd = (n: number) =>
      Array.from({ length: n }, (_, i) => `note-${String(i).padStart(4, '0')}-2026-07-01.md`);

    it('finds a note sorted behind more files than the scan budget allows', async () => {
      mockClient.findNotesByFrontmatterId.mockResolvedValue(['AI/claude/zz-chat-2026-07-03.md']);
      mockClient.listFiles.mockResolvedValue([...crowd(250), 'zz-chat-2026-07-03.md']);
      mockClient.getFile.mockImplementation(async (p: string) =>
        p === 'AI/claude/zz-chat-2026-07-03.md' ? OURS : null
      );

      const result = await lookupExistingFile(
        mockClient as never,
        'AI/claude/zz-chat-2026-07-10.md',
        'AI/claude',
        dateNote(),
        { filenameScheme: 'title-date' }
      );

      expect(result.found).toBe(true);
      expect(result.matchType).toBe('id-search');
      expect(result.path).toBe('AI/claude/zz-chat-2026-07-03.md');
      expect(mockClient.findNotesByFrontmatterId).toHaveBeenCalledWith('claude_abc-def-123');
      expect(mockClient.listFiles).not.toHaveBeenCalled();
    });

    it('verifies the frontmatter id itself and skips a search hit that is not ours', async () => {
      mockClient.findNotesByFrontmatterId.mockResolvedValue([
        'AI/claude/a-stale-2026-07-01.md',
        'AI/claude/zz-chat-2026-07-03.md',
      ]);
      mockClient.getFile.mockImplementation(async (p: string) => {
        if (p === 'AI/claude/a-stale-2026-07-01.md') return '---\nid: claude_other\n---\nX';
        if (p === 'AI/claude/zz-chat-2026-07-03.md') return OURS;
        return null;
      });

      const result = await lookupExistingFile(
        mockClient as never,
        'AI/claude/zz-chat-2026-07-10.md',
        'AI/claude',
        dateNote(),
        { filenameScheme: 'title-date' }
      );

      expect(result.path).toBe('AI/claude/zz-chat-2026-07-03.md');
      expect(result.matchType).toBe('id-search');
    });

    it('ignores search hits outside the folder the scan would cover', async () => {
      mockClient.findNotesByFrontmatterId.mockResolvedValue([
        'Archive/zz-chat-2026-07-03.md', // elsewhere in the vault
        'AI/claude/sub/zz-chat-2026-07-03.md', // flat scan covers direct children only
      ]);
      mockClient.listFiles.mockResolvedValue([]);
      mockClient.getFile.mockResolvedValue(OURS);

      const result = await lookupExistingFile(
        mockClient as never,
        'AI/claude/zz-chat-2026-07-10.md',
        'AI/claude',
        dateNote(),
        { filenameScheme: 'title-date' }
      );

      // Only the direct-path GET ran; neither out-of-scope hit was read.
      expect(mockClient.getFile).toHaveBeenCalledTimes(1);
      expect(result.matchType).not.toBe('id-search');
    });

    it('accepts hits in subfolders of the search base for date-templated paths', async () => {
      mockClient.findNotesByFrontmatterId.mockResolvedValue([
        'AI/claude/2026/06/zz-chat-2026-06-28.md',
      ]);
      mockClient.getFile.mockImplementation(async (p: string) =>
        p === 'AI/claude/2026/06/zz-chat-2026-06-28.md' ? OURS : null
      );

      const result = await lookupExistingFile(
        mockClient as never,
        'AI/claude/2026/07/zz-chat-2026-07-10.md',
        'AI/claude/2026/07',
        dateNote(),
        { searchBasePath: 'AI/claude', filenameScheme: 'title-date' }
      );

      expect(result.matchType).toBe('id-search');
      expect(result.path).toBe('AI/claude/2026/06/zz-chat-2026-06-28.md');
      expect(mockClient.listEntries).not.toHaveBeenCalled();
    });

    it('falls back to the directory scan when the search fails', async () => {
      mockClient.findNotesByFrontmatterId.mockRejectedValue(new Error('400 Bad Request'));
      mockClient.listFiles.mockResolvedValue(['zz-chat-2026-07-03.md']);
      mockClient.getFile.mockImplementation(async (p: string) =>
        p === 'AI/claude/zz-chat-2026-07-03.md' ? OURS : null
      );

      const result = await lookupExistingFile(
        mockClient as never,
        'AI/claude/zz-chat-2026-07-10.md',
        'AI/claude',
        dateNote(),
        { filenameScheme: 'title-date' }
      );

      expect(result.found).toBe(true);
      expect(result.matchType).toBe('id-scan');
    });

    it('falls back to the directory scan when the search returns nothing (index not caught up)', async () => {
      mockClient.findNotesByFrontmatterId.mockResolvedValue([]);
      mockClient.listFiles.mockResolvedValue(['zz-chat-2026-07-03.md']);
      mockClient.getFile.mockImplementation(async (p: string) =>
        p === 'AI/claude/zz-chat-2026-07-03.md' ? OURS : null
      );

      const result = await lookupExistingFile(
        mockClient as never,
        'AI/claude/zz-chat-2026-07-10.md',
        'AI/claude',
        dateNote(),
        { filenameScheme: 'title-date' }
      );

      expect(result.matchType).toBe('id-scan');
    });

    it('does not search for title-id notes (the id suffix already narrows the scan)', async () => {
      mockClient.getFile.mockResolvedValueOnce(null);
      mockClient.listFiles.mockResolvedValue([]);

      await lookupExistingFile(
        mockClient as never,
        'AI/claude/my-chat-abc12345.md',
        'AI/claude',
        testNote
      );

      expect(mockClient.findNotesByFrontmatterId).not.toHaveBeenCalled();
    });
  });

  it('stops scanning once the request budget is exhausted', async () => {
    const dateNote = createTestNote({
      fileName: 'my-chat-2026-07-10.md',
      frontmatter: createTestFrontmatter({ id: 'claude_abc-def-123' }),
    });

    // Far more candidates than the budget allows; none of them match.
    const candidates = Array.from(
      { length: SCAN_MAX_REQUESTS + 50 },
      (_, i) => `note-${i}-2026-07-01.md`
    );
    mockClient.getFile.mockResolvedValue(null);
    mockClient.listFiles.mockResolvedValue(candidates);

    const result = await lookupExistingFile(
      mockClient as never,
      'AI/claude/my-chat-2026-07-10.md',
      'AI/claude',
      dateNote,
      { filenameScheme: 'title-date' }
    );

    expect(result.found).toBe(false);
    // The direct-path GET plus at most the budgeted scan requests.
    expect(mockClient.getFile.mock.calls.length).toBeLessThanOrEqual(SCAN_MAX_REQUESTS + 1);
    // …and it must not have walked the whole candidate list.
    expect(mockClient.getFile.mock.calls.length).toBeLessThan(candidates.length);
  });
});

// ========== buildAppendContent ==========

describe('buildAppendContent', () => {
  let testSettings: ExtensionSettings;
  let testNote: ObsidianNote;

  beforeEach(() => {
    testSettings = createTestSettings();
    testNote = createTestNote({
      frontmatter: createTestFrontmatter({ message_count: 4 }),
      body: [
        '> [!QUESTION] User',
        '> Hello',
        '',
        '> [!NOTE] Claude',
        '> Hi there!',
        '',
        '> [!QUESTION] User',
        '> New question',
        '',
        '> [!NOTE] Claude',
        '> New answer',
      ].join('\n'),
    });
  });

  it('returns null when existing content has no frontmatter', () => {
    const result = buildAppendContent('No frontmatter here', testNote, testSettings);
    expect(result).toBeNull();
  });

  // ADR-029 / ADR-025 style: a note whose body ends inside a fenced code block
  // is the one shape that can make the count wrong in a way that produces no
  // other signal — an overcount returns null here and the caller reports a
  // successful no-op. Name it, so a field report is actionable.
  describe('unterminated code fence diagnostic', () => {
    const F3 = '`'.repeat(3);

    function existingWith(bodyLines: readonly string[]): string {
      return [
        '---',
        'id: claude_test',
        'message_count: 2',
        'modified: "2026-01-01"',
        '---',
        ...bodyLines,
      ].join('\n');
    }

    it('reports the open fence when the body ends inside a code block', () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const existing = existingWith([
        '> [!QUESTION] User',
        '> Hello',
        '',
        '> [!NOTE] Claude',
        '> Here:',
        '',
        `${F3}markdown`,
        'unterminated',
      ]);

      buildAppendContent(existing, testNote, testSettings);

      expect(info).toHaveBeenCalledWith(
        '[G2O] Existing note body ends inside a fenced code block',
        expect.objectContaining({
          id: testNote.frontmatter.id,
          fence: { char: '`', length: 3 },
        })
      );
      info.mockRestore();
    });

    it('stays quiet when every fence is closed', () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      const existing = existingWith([
        '> [!QUESTION] User',
        '> Hello',
        '',
        '> [!NOTE] Claude',
        '> Here:',
        '',
        `${F3}markdown`,
        'closed',
        F3,
      ]);

      buildAppendContent(existing, testNote, testSettings);

      expect(info).not.toHaveBeenCalled();
      info.mockRestore();
    });
  });

  it('returns null when existing body has no detectable messages', () => {
    const existing = '---\nid: test\nmessage_count: 2\n---\nJust some text';
    const result = buildAppendContent(existing, testNote, testSettings);
    expect(result).toBeNull();
  });

  it('returns null when the note already holds every extracted message', () => {
    const existing = [
      '---',
      'id: claude_test',
      'message_count: 4',
      'modified: "2026-01-01"',
      '---',
      testNote.body,
    ].join('\n');

    // Note has 4 messages, existing has the same 4 → no new messages
    const result = buildAppendContent(existing, testNote, testSettings);
    expect(result).toBeNull();
  });

  it('appends new messages and updates frontmatter', () => {
    const existing = [
      '---',
      'id: claude_test',
      'message_count: 2',
      'modified: "2026-01-01"',
      '---',
      '> [!QUESTION] User',
      '> Hello',
      '',
      '> [!NOTE] Claude',
      '> Hi there!',
    ].join('\n');

    const result = buildAppendContent(existing, testNote, testSettings);

    expect(result).not.toBeNull();
    expect(result!.messagesAppended).toBe(2);
    expect(result!.frontmatter).toContain('message_count: 4');
    expect(result!.tail).toContain('New question');
    expect(result!.tail).toContain('New answer');
    // Preserves existing content
    expect(result!.existingBody).toContain('> Hello');
    expect(result!.existingBody).toContain('> Hi there!');
  });

  // ===== line endings (issue #365) =====
  //
  // An append must not rewrite the line endings of a file the user (or their
  // tooling) maintains as CRLF. Normalising for processing is fine; writing the
  // normalised form back is not — it would touch every line of a file we were
  // only asked to add to.

  it('reports the file CRLF ending instead of restoring it early (#406)', () => {
    // The restore moved to the write site: the caller may still transform the
    // body (callout flattening), and every such transform is written against
    // LF (ADR-026). Restoring here handed flattening lines ending in '\r',
    // whose header pattern then failed to match — dropping the callout label
    // and, with it, the message's visibility to countExistingMessages().
    // The end-to-end guarantee (the written file stays CRLF) is asserted in
    // test/background/index.test.ts, which covers the flatten step too.
    const existingLines = [
      '---',
      'id: claude_test',
      'message_count: 2',
      'modified: "2026-01-01T00:00:00.000Z"',
      '---',
      '> [!QUESTION] User',
      '> Hello',
      '',
      '> [!NOTE] Claude',
      '> Hi there!',
    ];
    const existing = existingLines.join('\r\n');

    const result = buildAppendContent(existing, testNote, testSettings);

    expect(result).not.toBeNull();
    expect(result!.messagesAppended).toBe(2);
    // The file's own ending is reported, not applied.
    expect(result!.eol).toBe('\r\n');
    for (const part of [result!.frontmatter, result!.existingBody, result!.tail]) {
      expect(part).not.toContain('\r');
    }
    expect(result!.tail).toContain('New question');
    // Applying it reproduces the byte-preservation guarantee of #365.
    const written = applyLineEnding(result!.existingBody, result!.eol);
    expect(written).not.toMatch(/(?<!\r)\n/);
    expect(written).toContain(['> [!QUESTION] User', '> Hello'].join('\r\n'));
  });

  it('keeps an LF file on LF', () => {
    const existing = [
      '---',
      'id: claude_test',
      'message_count: 2',
      '---',
      '> [!QUESTION] User',
      '> Hello',
      '',
      '> [!NOTE] Claude',
      '> Hi there!',
    ].join('\n');

    const result = buildAppendContent(existing, testNote, testSettings);

    expect(result).not.toBeNull();
    for (const part of [result!.frontmatter, result!.existingBody, result!.tail]) {
      expect(part).not.toContain('\r');
    }
  });

  it('updates modified timestamp in frontmatter', () => {
    const existing = [
      '---',
      'id: claude_test',
      'message_count: 2',
      'modified: "2026-01-01T00:00:00.000Z"',
      '---',
      '> [!QUESTION] User',
      '> Hello',
      '',
      '> [!NOTE] Claude',
      '> Hi there!',
    ].join('\n');

    const result = buildAppendContent(existing, testNote, testSettings);
    expect(result).not.toBeNull();
    // Should have a new modified date (not the old one)
    expect(result!.frontmatter).not.toContain('2026-01-01T00:00:00.000Z');
  });

  it('uses timezone setting for modified timestamp in frontmatter', () => {
    const settingsWithTz = {
      ...testSettings,
      templateOptions: { ...testSettings.templateOptions, timezone: 'Asia/Tokyo' },
    };
    const existing = [
      '---',
      'id: claude_test',
      'message_count: 2',
      'modified: "2026-01-01T00:00:00.000Z"',
      '---',
      '> [!QUESTION] User',
      '> Hello',
      '',
      '> [!NOTE] Claude',
      '> Hi there!',
    ].join('\n');

    const result = buildAppendContent(existing, testNote, settingsWithTz);
    expect(result).not.toBeNull();
    // Modified timestamp should have JST offset
    expect(result!.frontmatter).toMatch(/modified: .*\+09:00/);
  });

  // ========== Issue #187: Question headers in append mode ==========
  it('preserves `## ` question headers when appending new messages', () => {
    const settingsWithHeaders: ExtensionSettings = {
      ...testSettings,
      templateOptions: {
        ...testSettings.templateOptions,
        includeQuestionHeaders: true,
      },
    };

    // Existing file: 2 messages with their `##` header from a prior sync
    const existing = [
      '---',
      'id: claude_test-id',
      'message_count: 2',
      'modified: "2026-01-01"',
      '---',
      '## Hello',
      '',
      '> [!QUESTION] User',
      '> Hello',
      '',
      '> [!NOTE] Claude',
      '> Hi there!',
    ].join('\n');

    // New note has 4 messages; rebuilt body should also include headers
    const noteWithHeaders: ObsidianNote = {
      ...testNote,
      body: [
        '## Hello',
        '',
        '> [!QUESTION] User',
        '> Hello',
        '',
        '> [!NOTE] Claude',
        '> Hi there!',
        '',
        '## New question',
        '',
        '> [!QUESTION] User',
        '> New question',
        '',
        '> [!NOTE] Claude',
        '> New answer',
      ].join('\n'),
    };

    const result = buildAppendContent(existing, noteWithHeaders, settingsWithHeaders);

    expect(result).not.toBeNull();
    expect(result!.messagesAppended).toBe(2);
    // Header for the new question must be carried into the appended tail
    expect(result!.tail).toContain('## New question');
    // Existing header should not be duplicated
    const headerCount = (`${result!.existingBody}\n${result!.tail}`.match(/^## Hello$/gm) ?? [])
      .length;
    expect(headerCount).toBe(1);
    // Existing content preserved
    expect(result!.existingBody).toContain('> Hello');
    expect(result!.existingBody).toContain('> Hi there!');
    expect(result!.tail).toContain('New answer');
  });

  it('preserves user-added notes in existing body', () => {
    const existing = [
      '---',
      'id: claude_test',
      'message_count: 2',
      'modified: "2026-01-01"',
      '---',
      '> [!QUESTION] User',
      '> Hello',
      '',
      'My personal note about this conversation',
      '',
      '> [!NOTE] Claude',
      '> Hi there!',
    ].join('\n');

    const result = buildAppendContent(existing, testNote, testSettings);
    expect(result).not.toBeNull();
    expect(result!.existingBody).toContain('My personal note about this conversation');
  });
});

// ========== Test Helpers ==========

function createTestFrontmatter(overrides?: Partial<NoteFrontmatter>): NoteFrontmatter {
  return {
    id: 'claude_test-id',
    title: 'Test Conversation',
    source: 'claude',
    url: 'https://claude.ai/chat/test-id',
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-01T00:00:00.000Z',
    tags: ['ai-conversation', 'claude'],
    message_count: 2,
    ...overrides,
  };
}

function createTestNote(overrides?: Partial<ObsidianNote>): ObsidianNote {
  return {
    fileName: 'test-chat-abc12345.md',
    frontmatter: createTestFrontmatter(),
    body: ['> [!QUESTION] User', '> Hello', '', '> [!NOTE] Claude', '> Hi there!'].join('\n'),
    contentHash: 'testhash',
    ...overrides,
  };
}

function createTestSettings(): ExtensionSettings {
  return {
    obsidianApiKey: 'test-key',
    obsidianUrl: 'http://127.0.0.1:27123',
    vaultPath: 'AI/{platform}',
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
    outputOptions: {
      obsidian: true,
      file: false,
      clipboard: false,
    },
    enableAutoScroll: false,
    enableAppendMode: true,
  };
}

describe('buildAppendContent — frontmatter tags stay as the user left them (issue #493)', () => {
  it('appends new messages without touching an existing tags block that differs from the setting', () => {
    const existing = [
      '---',
      'id: claude_test-id',
      'tags:',
      '  - my/own-tag',
      '  - hand-edited',
      'message_count: 2',
      'modified: "2026-01-01"',
      '---',
      '> [!QUESTION] User',
      '> Hello',
      '',
      '> [!NOTE] Claude',
      '> Hi there!',
    ].join('\n');

    const note = createTestNote({
      frontmatter: createTestFrontmatter({ tags: ['ai/chat', 'claude'], message_count: 4 }),
      body: [
        '> [!QUESTION] User',
        '> Hello',
        '',
        '> [!NOTE] Claude',
        '> Hi there!',
        '',
        '> [!QUESTION] User',
        '> Second question',
        '',
        '> [!NOTE] Claude',
        '> Second answer',
      ].join('\n'),
    });
    const settings = {
      ...createTestSettings(),
      templateOptions: {
        ...createTestSettings().templateOptions,
        conversationTags: ['ai/chat', '{platform}'],
      },
    };

    const result = buildAppendContent(existing, note, settings);

    expect(result).not.toBeNull();
    expect(result!.messagesAppended).toBe(2);
    expect(result!.frontmatter).toContain('tags:\n  - my/own-tag\n  - hand-edited\n');
    expect(result!.frontmatter).not.toContain('ai/chat');
    expect(result!.frontmatter).toContain('message_count: 4');
    expect(result!.tail).toContain('Second answer');
  });
});

// ========== buildAppendContent: content anchor (issue #528) ==========

describe('buildAppendContent appends by content, not by count (issue #528)', () => {
  const msg = (key: string): string =>
    key.startsWith('Q') ? `> [!QUESTION] User\n> ${key} text` : `> [!NOTE] Gemini\n> ${key} text`;
  const body = (keys: readonly string[]): string => keys.map(msg).join('\n\n');
  const existing = (keys: readonly string[]): string =>
    ['---', 'id: gemini_abc', `message_count: ${keys.length}`, '---', body(keys)].join('\n');
  const noteOf = (keys: readonly string[]): ObsidianNote =>
    createTestNote({
      frontmatter: createTestFrontmatter({ id: 'gemini_abc', message_count: keys.length }),
      body: body(keys),
    });

  it('appends only what follows a note that held a later window', () => {
    const result = buildAppendContent(
      existing(['Q2', 'A2']),
      noteOf(['Q1', 'A1', 'Q2', 'A2', 'Q3']),
      createTestSettings()
    );

    expect(result).toMatchObject({ messagesAppended: 1, tail: msg('Q3') });
  });

  it('appends only what follows after the user removed a message', () => {
    const result = buildAppendContent(
      existing(['Q1', 'Q2', 'A2', 'Q3', 'A3']),
      noteOf(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4']),
      createTestSettings()
    );

    expect(result).toMatchObject({ messagesAppended: 1, tail: msg('Q4') });
  });

  it('records the conversation total in message_count', () => {
    const result = buildAppendContent(
      existing(['Q2', 'A2']),
      noteOf(['Q1', 'A1', 'Q2', 'A2', 'Q3']),
      createTestSettings()
    );

    expect(result).not.toHaveProperty('mismatch');
    expect((result as { frontmatter: string }).frontmatter).toContain('message_count: 5');
  });

  it('returns null when the note already ends with the last message', () => {
    const result = buildAppendContent(
      existing(['A1', 'Q2']),
      noteOf(['Q1', 'A1', 'Q2']),
      createTestSettings()
    );

    expect(result).toBeNull();
  });

  it('reports a mismatch instead of guessing when the note does not match', () => {
    const edited = existing(['Q1', 'A1']).replace('A1 text', 'rewritten by hand');
    const result = buildAppendContent(edited, noteOf(['Q1', 'A1', 'Q2']), createTestSettings());

    expect(result).toEqual({
      mismatch: true,
      reason: 'not-found',
      existingMessages: 2,
      extractedMessages: 3,
      anchorSize: 2,
      matches: 0,
    });
  });
});
