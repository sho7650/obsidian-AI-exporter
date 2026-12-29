/**
 * A Perplexity Deep Research report that is collapsed again must not vanish
 * from the note it was saved to (ADR-054).
 *
 * The page drops the report's body when it is reloaded, so the next sync lacks
 * it. The save used to replace the note anyway and report success, even when
 * the conversation had grown and the message count went up.
 *
 * The first save goes through the real writer, so the note on disk has the
 * exact shape the comparison meets in a vault.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { handleSave } from '../../src/background/obsidian-handlers';
import { formatMessage } from '../../src/content/markdown-formatting';
import { DEFAULT_SYNC_SETTINGS } from '../../src/lib/settings-schema';
import type { ExtensionSettings, ObsidianNote, SaveResponse } from '../../src/lib/types';

const vault = new Map<string, string>();
const putFile = vi.fn(async (path: string, content: string) => {
  vault.set(path, content);
});
const putBinaryFile = vi.fn(async () => undefined);

vi.mock('../../src/lib/obsidian-api', () => ({
  ObsidianApiClient: class {
    getFile = async (path: string) => vault.get(path) ?? null;
    listFiles = async () => [];
    putFile = (path: string, content: string) => putFile(path, content);
    putBinaryFile = () => putBinaryFile();
  },
  isApiError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e,
}));

type Turn = readonly ['user' | 'assistant', string];

const PATH = 'AI/perplexity/t-00000000.md';
const REPORT: Turn = ['assistant', '# Findings\n\nthe report body'];
const TURNS: readonly Turn[] = [
  ['user', 'Q1'],
  ['assistant', 'A1'],
  ['user', 'Q2'],
  ['assistant', 'A2'],
];
const GROWN: readonly Turn[] = [...TURNS, ['user', 'Q3'], ['assistant', 'A3']];

function note(turns: readonly Turn[], extra: Partial<ObsidianNote> = {}): ObsidianNote {
  const options = DEFAULT_SYNC_SETTINGS.templateOptions;
  return {
    fileName: 't-00000000.md',
    frontmatter: {
      id: 'perplexity_00000000',
      title: 'T',
      source: 'perplexity',
      url: 'https://www.perplexity.ai/session/00000000',
      created: '2026-12-28T00:00:00+09:00',
      modified: '2026-12-28T00:00:00+09:00',
      tags: ['ai-conversation'],
      message_count: turns.length,
    },
    body: turns
      .map(([role, text]) => formatMessage(text, role, options, 'perplexity'))
      .join('\n\n'),
    contentHash: 'abcd1234',
    images: [],
    ...extra,
  };
}

function save(n: ObsidianNote, enableAppendMode = false): Promise<SaveResponse> {
  const settings: ExtensionSettings = {
    ...DEFAULT_SYNC_SETTINGS,
    obsidianApiKey: 'key',
    vaultPath: 'AI/{platform}',
    enableAppendMode,
  };
  return handleSave(settings, n);
}

/** Save `turns` as the note already in the vault, then edit it as a user would. */
async function givenNote(
  turns: readonly Turn[],
  edit: (content: string) => string = c => c
): Promise<string> {
  await save(note(turns));
  const content = edit(vault.get(PATH) ?? '');
  vault.set(PATH, content);
  putFile.mockClear();
  return content;
}

const COLLAPSED = { hasCollapsedReport: true } as const;

/** The user rewrote every message label, so no message can be read. */
const withoutLabels = (content: string): string =>
  content.replace(/^> \[!\w+\] (?:User|Perplexity)$/gm, '> heading');

beforeEach(() => {
  vault.clear();
  vi.clearAllMocks();
});

describe('a collapsed report vs the note that holds it (ADR-054)', () => {
  const losses = [
    { name: 'the same conversation', turns: TURNS, edit: (c: string) => c },
    { name: 'a conversation that has grown', turns: GROWN, edit: (c: string) => c },
    { name: 'a note whose messages cannot be read', turns: TURNS, edit: withoutLabels },
  ];

  describe.each([
    { mode: 'append off', append: false },
    { mode: 'append on', append: true },
  ])('$mode', ({ append }) => {
    it.each(losses)('writes nothing for $name', async ({ turns, edit }) => {
      const before = await givenNote([...TURNS, REPORT], edit);
      const image = { id: 'i1', mimeType: 'image/png', data: 'UE5H', alt: 'a' };
      const fresh = note(turns, COLLAPSED);

      const result = await save(
        { ...fresh, body: `${fresh.body}\n\n![a](g2o-image://i1)`, images: [image] },
        append
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Open the report, then sync again');
      expect(result.error).toContain('delete it in Obsidian first');
      expect(result.error).not.toContain('append mode');
      expect(putFile).not.toHaveBeenCalled();
      expect(putBinaryFile).not.toHaveBeenCalled();
      expect(vault.get(PATH)).toBe(before);
    });
  });

  it('saves over a note that never held the report', async () => {
    const code: Turn = ['assistant', 'Example:\n\n```dataviewjs\ndv.pages()\n```\n\nDone'];
    await givenNote([...TURNS, ['user', 'Q3'], code]);

    const result = await save(
      note([...TURNS, ['user', 'Q3'], code, ['user', 'Q4'], ['assistant', 'A4']], COLLAPSED)
    );

    expect(result.success).toBe(true);
    expect(vault.get(PATH)).toContain('A4');
  });

  it('saves a new note', async () => {
    const result = await save(note(TURNS, COLLAPSED));

    expect(result).toMatchObject({ success: true, isNewFile: true });
  });

  it('reads a note with Windows line endings the same way', async () => {
    await givenNote(TURNS, c => c.replace(/\n/g, '\r\n'));

    expect((await save(note(GROWN, COLLAPSED))).success).toBe(true);
  });

  it('still replaces a longer note when no report is collapsed', async () => {
    await givenNote([...TURNS, REPORT]);

    const result = await save(note(TURNS));

    expect(result.success).toBe(true);
    expect(vault.get(PATH)).not.toContain('the report body');
  });

  it('still reports nothing to append for an edited note that is up to date', async () => {
    await givenNote(TURNS, c => c.replace('Q1', 'edited question'));

    expect(await save(note(TURNS, COLLAPSED), true)).toMatchObject({
      success: true,
      messagesAppended: 0,
    });
    expect(putFile).not.toHaveBeenCalled();
  });

  it('still appends to a note edited above its last messages', async () => {
    await givenNote(TURNS, c => c.replace('Q1', 'edited question'));

    const result = await save(note(GROWN, COLLAPSED), true);

    expect(result).toMatchObject({ success: true, messagesAppended: 2 });
    expect(vault.get(PATH)).toContain('edited question');
    expect(vault.get(PATH)).toContain('A3');
  });
});
