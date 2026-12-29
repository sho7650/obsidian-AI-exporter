/**
 * Append anchor: deciding which extracted messages are new by content, not by
 * position (issue #528, ADR-050).
 *
 * Append mode used to count the messages already in the note and append every
 * extracted message past that count. That is right only when the note is an
 * exact prefix of the extraction; a note that holds a window of the
 * conversation, or one the user removed a message from, re-appended old
 * messages. The anchor finds the note's last messages inside the extraction
 * and appends only what follows them — or refuses when it cannot tell.
 */
import { describe, it, expect } from 'vitest';
import { formatMessage } from '../../src/content/markdown-formatting';
import { findAppendAnchor, hasMessageMissingFrom } from '../../src/lib/append-anchor';
import { flattenLargeCallouts } from '../../src/lib/callout-flatten';
import { parseFrontmatter } from '../../src/lib/frontmatter-parser';
import { neutralizeLiveHtml } from '../../src/lib/html-gate';
import { generateNoteContent } from '../../src/lib/note-generator';
import { DEFAULT_SYNC_SETTINGS } from '../../src/lib/settings-schema';
import type { TemplateOptions } from '../../src/lib/types';

/** Message `key` as the writer emits it: odd keys are the user, even keys Gemini. */
function msg(key: string, lines: readonly string[] = [`text of ${key}`]): string {
  const header = key.startsWith('Q') ? '> [!QUESTION] User' : '> [!NOTE] Gemini';
  return [header, ...lines.map(l => `> ${l}`)].join('\n');
}

function body(keys: readonly string[]): string {
  return keys.map(k => msg(k)).join('\n\n');
}

describe('findAppendAnchor', () => {
  it('treats a note that is an exact prefix of the extraction as before', () => {
    const anchor = findAppendAnchor(body(['Q1', 'A1', 'Q2']), body(['Q1', 'A1', 'Q2', 'A2', 'Q3']));
    expect(anchor).toEqual({ kind: 'found', skip: 3 });
  });

  it('finds the note when it held only a later window of the conversation', () => {
    // The #528 shape: an earlier save captured [Q2, A2]; the extraction now
    // has the whole conversation. Positionally, A2 and Q3 would be re-appended.
    const anchor = findAppendAnchor(body(['Q2', 'A2']), body(['Q1', 'A1', 'Q2', 'A2', 'Q3']));
    expect(anchor).toEqual({ kind: 'found', skip: 4 });
  });

  it('finds the note after the user removed a message from it', () => {
    const anchor = findAppendAnchor(
      body(['Q1', 'Q2', 'A2', 'Q3', 'A3']),
      body(['Q1', 'A1', 'Q2', 'A2', 'Q3', 'A3', 'Q4'])
    );
    expect(anchor).toEqual({ kind: 'found', skip: 6 });
  });

  it('refuses when the removed message was among the last three', () => {
    // The anchor is the note's last three messages; with a gap in them they
    // occur nowhere in the extraction.
    const anchor = findAppendAnchor(body(['Q1', 'Q2', 'A2']), body(['Q1', 'A1', 'Q2', 'A2', 'Q3']));
    expect(anchor).toMatchObject({ kind: 'mismatch', reason: 'not-found' });
  });

  it('reports nothing new when the note already ends with the last message', () => {
    const anchor = findAppendAnchor(body(['A1', 'Q2', 'A2']), body(['Q1', 'A1', 'Q2', 'A2']));
    expect(anchor).toEqual({ kind: 'found', skip: 4 });
  });

  describe('survives what the save step does to a note', () => {
    it('a callout flattened to **Label:** plain text (#406)', () => {
      const long = Array.from({ length: 12 }, (_, i) => `long line ${i}`);
      const fresh = [msg('Q1'), msg('A1', long), msg('Q2'), msg('A2')].join('\n\n');
      const onDisk = flattenLargeCallouts([msg('Q1'), msg('A1', long)].join('\n\n'), 5);
      expect(onDisk).toContain('**Gemini:**');

      expect(findAppendAnchor(onDisk, fresh)).toEqual({ kind: 'found', skip: 2 });
    });

    it('HTML escaped by the gate (ADR-044)', () => {
      const html = ['<div>raw</div>'];
      const fresh = [msg('Q1', html), msg('A1'), msg('Q2')].join('\n\n');
      const onDisk = neutralizeLiveHtml([msg('Q1', html), msg('A1')].join('\n\n'));
      expect(onDisk).toContain('\\<div>');

      expect(findAppendAnchor(onDisk, fresh)).toEqual({ kind: 'found', skip: 2 });
    });

    it('an image embedded in the note but stripped from the extraction', () => {
      const fresh = [msg('Q1'), msg('A1', ['Here it is:', '']), msg('Q2')].join('\n\n');
      const onDisk = [msg('Q1'), msg('A1', ['Here it is:', '![[gemini-image-1.png]]'])].join(
        '\n\n'
      );

      expect(findAppendAnchor(onDisk, fresh)).toEqual({ kind: 'found', skip: 2 });
    });

    it('a ## question header between messages (#187)', () => {
      const withHeaders = (keys: readonly string[]): string =>
        keys.map(k => (k.startsWith('Q') ? `## text of ${k}\n\n${msg(k)}` : msg(k))).join('\n\n');

      const anchor = findAppendAnchor(
        withHeaders(['Q2', 'A2']),
        withHeaders(['Q1', 'A1', 'Q2', 'A2', 'Q3'])
      );
      expect(anchor).toEqual({ kind: 'found', skip: 4 });
    });

    it('whitespace differences inside a message', () => {
      const fresh = [msg('Q1', ['a  b']), msg('A1'), msg('Q2')].join('\n\n');
      const onDisk = [msg('Q1', ['a b']), msg('A1')].join('\n\n');
      expect(findAppendAnchor(onDisk, fresh)).toEqual({ kind: 'found', skip: 2 });
    });
  });

  describe('notes the user wrote in the saved note', () => {
    it('at the end of the note', () => {
      const onDisk = `${body(['Q1', 'A1'])}\n\nMy own note about this answer.`;
      expect(findAppendAnchor(onDisk, body(['Q1', 'A1', 'Q2']))).toEqual({
        kind: 'found',
        skip: 2,
      });
    });

    it('between two messages', () => {
      const onDisk = [msg('Q1'), 'My own note.', msg('A1')].join('\n\n');
      expect(findAppendAnchor(onDisk, body(['Q1', 'A1', 'Q2']))).toEqual({
        kind: 'found',
        skip: 2,
      });
    });

    it('refuses when the note was written inside a message', () => {
      const onDisk = [msg('Q1'), msg('A1', ['My own note.', 'text of A1'])].join('\n\n');
      expect(findAppendAnchor(onDisk, body(['Q1', 'A1', 'Q2']))).toMatchObject({
        kind: 'mismatch',
        reason: 'not-found',
      });
    });
  });

  describe('repeated messages', () => {
    // "continue" and its answers repeat, so a short anchor matches in more
    // than one place. The anchor grows until it is unique.
    const fresh = body(['Q1', 'A1', 'Qc', 'Ar', 'Qc', 'Ar', 'Qc', 'Ar', 'Q2', 'A2']);

    it('grows the anchor until it matches in one place', () => {
      const anchor = findAppendAnchor(body(['A1', 'Qc', 'Ar', 'Qc', 'Ar']), fresh);
      expect(anchor).toEqual({ kind: 'found', skip: 6 });
    });

    it('refuses when even the whole note matches in more than one place', () => {
      const anchor = findAppendAnchor(body(['Qc', 'Ar']), fresh);
      expect(anchor).toMatchObject({ kind: 'mismatch', reason: 'ambiguous', anchorSize: 2 });
    });
  });

  it('refuses when the note does not match the extraction', () => {
    // The user rewrote a message in Obsidian.
    const onDisk = [msg('Q1'), msg('A1', ['edited by hand'])].join('\n\n');
    const anchor = findAppendAnchor(onDisk, body(['Q1', 'A1', 'Q2']));
    expect(anchor).toMatchObject({ kind: 'mismatch', reason: 'not-found', matches: 0 });
  });

  it('refuses when the note holds an answer saved while it was still being written', () => {
    const onDisk = [msg('Q1'), msg('A1', ['first half'])].join('\n\n');
    const fresh = [msg('Q1'), msg('A1', ['first half', 'second half']), msg('Q2')].join('\n\n');
    expect(findAppendAnchor(onDisk, fresh)).toMatchObject({
      kind: 'mismatch',
      reason: 'not-found',
    });
  });

  it('refuses a note with no messages to anchor on', () => {
    expect(findAppendAnchor('just my notes', body(['Q1']))).toMatchObject({
      kind: 'mismatch',
      reason: 'not-found',
      anchorSize: 0,
    });
  });

  it('starts from the last three messages', () => {
    const onDisk = [msg('Q1', ['edited by hand']), msg('A1'), msg('Q2'), msg('A2')].join('\n\n');
    const anchor = findAppendAnchor(onDisk, body(['Q1', 'A1', 'Q2', 'A2', 'Q3']));
    // Only the last three messages anchor, so an edit further up does not block.
    expect(anchor).toEqual({ kind: 'found', skip: 4 });
  });
});

describe.each(['callout', 'blockquote', 'plain'] as const)(
  'hasMessageMissingFrom, %s format (ADR-054)',
  messageFormat => {
    const templateOptions: TemplateOptions = {
      ...DEFAULT_SYNC_SETTINGS.templateOptions,
      messageFormat,
    };

    /** Messages as the extraction formats them; the user asks the ones starting with Q. */
    const fresh = (...texts: string[]): string =>
      texts
        .map(text =>
          formatMessage(
            text,
            text.startsWith('Q') ? 'user' : 'assistant',
            templateOptions,
            'perplexity'
          )
        )
        .join('\n\n');

    /** The same messages after the save step changed what it changes. */
    const saved = (...texts: string[]): string => {
      const content = generateNoteContent(
        {
          fileName: 'n.md',
          frontmatter: {
            id: 'x',
            title: 't',
            source: 'perplexity',
            url: 'https://www.perplexity.ai/session/x',
            created: '2026-12-28',
            modified: '2026-12-28',
            tags: [],
            message_count: texts.length,
          },
          body: flattenLargeCallouts(fresh(...texts), 200),
          contentHash: 'h',
          images: [],
        },
        { ...DEFAULT_SYNC_SETTINGS, obsidianApiKey: '', templateOptions }
      );
      return parseFrontmatter(content)?.body ?? '';
    };

    // Tall enough to be flattened, with HTML the gate escapes.
    const REPORT = [
      '# Findings',
      '',
      ...Array.from({ length: 300 }, (_, i) => `row ${i} <b>x`),
    ].join('\n');
    const CODE = 'Example:\n\n```dataviewjs\ndv.pages()\n```\n\nDone';
    const MEMO = '\n\nmy memo';
    const BASE = ['Q1', 'A1', 'Q2', 'A2'];

    it.each<[string, string, string]>([
      ['the report', saved(...BASE, REPORT), fresh(...BASE)],
      ['the report, in a grown conversation', saved(...BASE, REPORT), fresh(...BASE, 'Q3', 'A3')],
      [
        'the report, when a new answer equals its first words',
        saved(...BASE, REPORT),
        fresh(...BASE, 'Q3', 'Findings'),
      ],
      [
        'the same, when the report is the whole answer',
        saved('Q1', REPORT),
        fresh('Q1', 'Q2', 'Findings'),
      ],
      [
        'the same, when the question is repeated',
        saved('Q1', REPORT),
        fresh('Q1', 'Q1', 'Findings'),
      ],
      [
        'the report, after an answer without letters',
        saved('Q1', '---', REPORT),
        fresh('Q1', '---'),
      ],
      ['two reports', saved(...BASE, REPORT, `${REPORT} two`), fresh(...BASE, 'Q3', 'Findings')],
      ['a message edited inside', saved(...BASE).replace('A1', 'Z1'), fresh(...BASE)],
      [
        'whatever a note without a readable message holds',
        saved(...BASE, REPORT).replace(/^.*(?:User|Perplexity).*$/gm, 'heading'),
        fresh(...BASE),
      ],
      [
        'a memo on an answer whose question was removed',
        saved('Q1', 'A1', 'A2') + MEMO,
        fresh(...BASE),
      ],
      [
        'memos on a repeated question and its answer',
        saved(`Q again${MEMO}`, `Answer${MEMO}`),
        fresh('Q0', 'A0', 'Q again', 'Answer', 'Q again', 'Answer'),
      ],
      [
        'the report, when a repeated question got its first words as an answer',
        saved('Q again', REPORT),
        fresh('Q again', 'Findings', 'Q again'),
      ],
      [
        // Accepted: REQ requirement 5, second exception.
        'a memo on the first answer, when the first question is repeated',
        saved('Q again', `First${MEMO}`, 'Q again', 'Second'),
        fresh('Q again', 'First', 'Q again', 'Second'),
      ],
    ])('misses %s', (_name, existing, extraction) => {
      expect(hasMessageMissingFrom(existing, extraction)).toBe(true);
    });

    it.each<[string, string, string]>([
      ['the same conversation', saved(...BASE), fresh(...BASE)],
      ['a grown conversation', saved(...BASE), fresh(...BASE, 'Q3', 'A3')],
      ['a report that was captured again', saved(...BASE, REPORT), fresh(...BASE, REPORT)],
      ['a code block the save step renamed', saved('Q1', CODE), fresh('Q1', CODE)],
      ['a code block saved before it was renamed', fresh('Q1', CODE), fresh('Q1', CODE)],
      ['a memo at the end', saved(...BASE) + MEMO, fresh(...BASE)],
      ['a memo after a message', saved(...BASE).replace('A1', `A1${MEMO}`), fresh(...BASE)],
      ['an answer saved half-written', saved('Q1', 'half an'), fresh('Q1', 'half an answer')],
      ['a later window', saved('Q2', 'A2'), fresh(...BASE)],
      ['a later window that starts with an answer', saved('A1', 'Q2', 'A2'), fresh(...BASE)],
      ['a later window, memo on its question', saved(`Q2${MEMO}`, 'A2'), fresh(...BASE)],
      ['a later window, memos on both', saved(`Q2${MEMO}`, `A2${MEMO}`), fresh(...BASE)],
      ['a message removed from the note', saved('Q1', 'A1', 'A2'), fresh(...BASE)],
      [
        'an answer removed, memo on the next question',
        saved('Q1', `Q2${MEMO}`, 'A2'),
        fresh(...BASE),
      ],
      [
        'a memo on a repeated question only',
        saved(`Q again${MEMO}`, 'Answer'),
        fresh('Q0', 'A0', 'Q again', 'Answer', 'Q again', 'Answer'),
      ],
      [
        'a whole note whose first question is repeated',
        saved('Q again', 'First', 'Q again', 'Second'),
        fresh('Q again', 'First', 'Q again', 'Second'),
      ],
      [
        'a whole note, memo on the answer to a later repeated question',
        saved('Q0', 'A0', 'Q again', `First${MEMO}`, 'Q again', 'Second'),
        fresh('Q0', 'A0', 'Q again', 'First', 'Q again', 'Second'),
      ],
      ['an empty note', '\n', fresh(...BASE)],
    ])('misses nothing for %s', (_name, existing, extraction) => {
      expect(hasMessageMissingFrom(existing, extraction)).toBe(false);
    });
  }
);
