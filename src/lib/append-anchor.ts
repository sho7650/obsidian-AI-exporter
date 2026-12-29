/**
 * Decide which extracted messages are new by their content (issue #528,
 * ADR-050).
 *
 * Append mode used to count the messages in the note and append every
 * extracted message past that count. That is right only when the note is an
 * exact prefix of the extraction. A note that holds a later window of the
 * conversation, or one the user removed a message from, had old messages
 * appended a second time. Here the note's last messages are found inside the
 * extraction, and only what follows them is new.
 *
 * A note message matches an extracted one when it starts with it, so notes the
 * user wrote after a message keep working; text written before or inside a
 * message makes the append refuse instead of guess.
 */
import { splitMessages } from './message-counter';
import { neutralizePluginSyntax } from './plugin-syntax-gate';

/** How many of the note's last messages the search starts with. */
const INITIAL_ANCHOR_SIZE = 3;

/** `> [!TYPE]` (and a fold marker) before the label of a callout header. */
const CALLOUT_PREFIX = /^> \[![^\]]*\][+-]?/;

/**
 * Image embeds: `![[file]]` in a saved note, `![alt](url)` in Markdown. Append
 * mode strips image placeholders from the extraction, so a note that carries
 * the image would never match without this.
 */
const IMAGE_EMBED = /!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g;

/** A `## ` question header the writer puts before a user message (#187). */
const QUESTION_HEADER = /^## /;

const NOT_LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/gu;

export type AppendAnchor =
  /** The first `skip` extracted messages are already in the note. */
  | { readonly kind: 'found'; readonly skip: number }
  /**
   * The note's last `anchorSize` messages occur `matches` times in the
   * extraction: never (`not-found`) or more than once (`ambiguous`).
   */
  | {
      readonly kind: 'mismatch';
      readonly reason: 'not-found' | 'ambiguous';
      readonly anchorSize: number;
      readonly matches: number;
    };

/**
 * Drop the blank lines and `## ` headers at the end of a message. A header
 * belongs to the next message but sits before its start, so it ends up in
 * this one.
 */
function withoutTrailingHeaders(lines: readonly string[]): readonly string[] {
  let end = lines.length;
  while (end > 1 && (lines[end - 1].trim() === '' || QUESTION_HEADER.test(lines[end - 1]))) end--;
  return lines.slice(0, end);
}

/**
 * The role label and the letters and digits of a message, and nothing else.
 *
 * What the save step changes in a note is left out on purpose: blockquote
 * markers and the callout type (flattening turns `> [!NOTE] Gemini` into
 * `**Gemini:**`, #406), the backslash the HTML gate puts before `<`
 * (ADR-044), whitespace, and image embeds.
 */
function fingerprint(message: readonly string[]): string {
  const [start, ...rest] = withoutTrailingHeaders(message);
  return [start.replace(CALLOUT_PREFIX, ''), ...rest]
    .join('\n')
    .replace(IMAGE_EMBED, '')
    .replace(NOT_LETTER_OR_DIGIT, '');
}

/**
 * Whether the note's messages `noteMessages` are the extracted messages from
 * `offset` on. A note message matches when it starts with the extracted one,
 * so text the user wrote after a message (and at the end of the note, which
 * belongs to the last message) does not break the match. Text written before
 * or inside a message does.
 */
function sameAt(
  noteMessages: readonly string[],
  extracted: readonly string[],
  offset: number
): boolean {
  return noteMessages.every((value, i) => {
    const message = extracted[offset + i];
    return message !== undefined && value.startsWith(message);
  });
}

/** Index of the last extracted message of every place `anchor` matches. */
function matchEnds(anchor: readonly string[], extracted: readonly string[]): number[] {
  const ends: number[] = [];
  for (let offset = 0; offset + anchor.length <= extracted.length; offset++) {
    if (sameAt(anchor, extracted, offset)) ends.push(offset + anchor.length - 1);
  }
  return ends;
}

/**
 * Find where the note `existingBody` ends inside the extraction `freshBody`.
 *
 * A note that matches the start of the extraction is taken as is, which is
 * the case the count-based append already handled. Otherwise the note's last
 * three messages (fewer if it has fewer) are searched for; while they match in
 * more than one place, the anchor grows by one message, up to the whole note.
 * The result is a mismatch rather than a guess when the anchor never matches
 * or still matches more than once.
 */
export function findAppendAnchor(existingBody: string, freshBody: string): AppendAnchor {
  const existing = splitMessages(existingBody).map(fingerprint);
  const extracted = splitMessages(freshBody).map(fingerprint);
  const total = existing.length;
  if (total === 0) return { kind: 'mismatch', reason: 'not-found', anchorSize: 0, matches: 0 };

  if (total <= extracted.length && sameAt(existing, extracted, 0)) {
    return { kind: 'found', skip: total };
  }

  let size = Math.min(INITIAL_ANCHOR_SIZE, total);
  for (;;) {
    const ends = matchEnds(existing.slice(total - size), extracted);
    if (ends.length === 1) return { kind: 'found', skip: ends[0] + 1 };
    if (ends.length === 0 || size >= total) {
      return {
        kind: 'mismatch',
        reason: ends.length === 0 ? 'not-found' : 'ambiguous',
        anchorSize: size,
        matches: ends.length,
      };
    }
    size++;
  }
}

/** Whether a fingerprint is a question: the writer labels only those `User`. */
function isQuestion(message: string): boolean {
  return message.startsWith('User');
}

/** Fingerprints of a body, after the one change the save step makes to letters. */
function comparableMessages(body: string): readonly string[] {
  return splitMessages(neutralizePluginSyntax(body)).map(fingerprint);
}

/**
 * Index in `extracted`, from `next` on, of the note message `message`, or -1.
 *
 * A message the user wrote after starts with the extracted one. For an answer
 * that is accepted only at `next`: further on, a saved report would match any
 * short later answer that equals its first words. A message that is contained
 * in the extracted one loses nothing wherever it is.
 */
function indexOfSaved(
  message: string,
  extracted: readonly string[],
  next: number,
  allowTextAfter: boolean
): number {
  if (allowTextAfter && next < extracted.length && message.startsWith(extracted[next])) {
    return next;
  }
  const contained = extracted.findIndex((m, i) => i >= next && m.startsWith(message));
  if (contained >= 0 || !isQuestion(message)) return contained;
  return extracted.findIndex((m, i) => i >= next && message.startsWith(m));
}

/** Whether `question` could also be an extracted message after `index`. */
function isRepeatedAfter(question: string, extracted: readonly string[], index: number): boolean {
  return extracted.some((m, i) => i > index && (m.startsWith(question) || question.startsWith(m)));
}

/**
 * Whether the note `existingBody` holds a message that the extraction
 * `freshBody` does not, so that writing the extraction over it loses content
 * (ADR-054).
 *
 * The note's messages are looked up in order. When the place of a question is
 * a guess (it is the note's first message, or messages before it are not in
 * the note, and it is asked again later), text after its answer is not taken
 * for the user's: the "answer" could be a report. When in doubt the result is
 * true, also for a note with text but no readable message.
 */
export function hasMessageMissingFrom(existingBody: string, freshBody: string): boolean {
  const existing = comparableMessages(existingBody);
  const extracted = comparableMessages(freshBody);
  if (existing.length === 0) return existingBody.trim() !== '';

  let next = 0;
  let isPlaceCertain = true;
  for (const [position, message] of existing.entries()) {
    const index = indexOfSaved(message, extracted, next, isPlaceCertain);
    if (index < 0) return true;
    const isGuess = isQuestion(message) && (position === 0 || index > next);
    isPlaceCertain = !isGuess || !isRepeatedAfter(message, extracted, index);
    next = index + 1;
  }
  return false;
}
