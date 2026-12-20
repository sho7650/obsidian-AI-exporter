/**
 * Append mode utilities
 *
 * Core logic for looking up existing files and building appended content.
 * Combines frontmatter-parser, message-counter, and obsidian-api.
 */

import type { ObsidianApiClient } from './obsidian-api';
import type { ObsidianNote, ExtensionSettings, FilenameScheme } from './types';
import { SCAN_MAX_REQUESTS } from './constants';
import { parseFrontmatter, updateFrontmatter, type LineEnding } from './frontmatter-parser';
import { classifyNoteProbe, isSameConversation, type NoteProbe } from './note-identity';
import { countExistingMessages, extractTailMessages, unterminatedFence } from './message-counter';
import { formatDateWithTimezone } from './date-utils';
import { findAppendAnchor } from './append-anchor';
import { getErrorMessage } from './error-utils';

/**
 * Why a lookup failed to find the conversation's existing note (issue #365).
 *
 * A miss makes the save path fork a new file, so when a duplicate turns up in
 * the wild this is the single most useful thing to know. Reported, never acted
 * on — the lookup's behaviour is unchanged.
 *
 * - `no-candidate-suffix` — a `title-id` file name with no id suffix, so no
 *   directory scan is possible at all.
 * - `empty-directory` — the listing returned nothing. `listEntries()` maps a
 *   404 to `[]`, and the Local REST API documents both "directory does not
 *   exist" (404) and that empty directories are not returned, so a missing
 *   folder, an empty one and a swallowed error all look identical here.
 * - `no-candidate-file` — the folder had files, none carrying our id suffix.
 * - `candidate-id-mismatch` — same-suffix files existed but none were ours.
 * - `budget-exhausted` — the scan hit {@link SCAN_MAX_REQUESTS} first, so the
 *   note may well exist beyond the point the scan stopped.
 */
type LookupMissReason =
  | 'no-candidate-suffix'
  | 'empty-directory'
  | 'no-candidate-file'
  | 'candidate-id-mismatch'
  | 'budget-exhausted';

/**
 * Result of file lookup for append mode
 */
interface FileLookupResult {
  found: boolean;
  path: string;
  content: string;
  matchType: 'direct' | 'memo' | 'id-search' | 'id-scan' | 'none';
  /** Only on a miss: which negative occurred (issue #365). */
  missReason?: LookupMissReason;
  /** What the direct-path GET saw. Absent when a memo hit short-circuited it. */
  directProbe?: NoteProbe;
}

/**
 * The note's messages could not be placed in the extraction, so which
 * messages are new is unknown and nothing should be written (issue #528,
 * ADR-050). The counts are for the diagnostic log.
 */
export interface AppendMismatch {
  readonly mismatch: true;
  readonly reason: 'not-found' | 'ambiguous';
  /** Messages in the existing note. */
  readonly existingMessages: number;
  /** Messages in the extraction. */
  readonly extractedMessages: number;
  /** How many of the note's last messages were searched for. */
  readonly anchorSize: number;
  /** How many places they matched. */
  readonly matches: number;
}

/**
 * Result of building appended content
 */
interface AppendResult {
  /**
   * The parts of the rebuilt file, **LF-normalised**: the updated frontmatter
   * block (`---` … `---`), the existing body exactly as it was, and the new
   * messages. They are returned apart, not joined, because the caller gates
   * the joined body with the existing part as read-only context (DES-019
   * §4.0) and flattens the two parts separately.
   *
   * The file's own ending is NOT restored here: the caller may still transform
   * the body (callout flattening), and those transforms are written against LF
   * per ADR-026. Restoring early left them matching against a trailing `\r` —
   * see {@link eol}.
   */
  frontmatter: string;
  existingBody: string;
  tail: string;
  /** Number of new messages appended */
  messagesAppended: number;
  /**
   * The line ending the existing file used. The caller must apply this as the
   * LAST step before writing, after any body transform (ADR-026).
   */
  eol: LineEnding;
}

/**
 * Extract ID suffix from filename.
 * Extracts the portion after the last hyphen, excluding ".md" extension.
 *
 * @example extractIdSuffix("my-chat-abc12345.md") → "abc12345"
 * @example extractIdSuffix("conversation.md") → ""
 */
export function extractIdSuffix(fileName: string): string {
  const base = fileName.replace(/\.md$/, '');
  const parts = base.split('-');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

/** Maximum depth for the recursive ID-scan to bound API calls. */
const RECURSIVE_SCAN_MAX_DEPTH = 6;

/**
 * Options for {@link lookupExistingFile}.
 */
export interface LookupOptions {
  /**
   * When provided AND different from resolvedPath, triggers the recursive scan.
   * Defaults to resolvedPath (preserves the flat-scan behaviour for templates
   * without date variables).
   */
  searchBasePath?: string;
  /**
   * Path where this conversation's file was previously found (caller-memoized).
   * Tried before anything else so repeat appends after a calendar rollover cost
   * one GET instead of a directory scan.
   */
  hintPath?: string;
  /**
   * File-naming scheme in effect. Decides how scan candidates are pre-filtered;
   * see {@link createCandidateMatcher}. Defaults to `'title-id'`.
   */
  filenameScheme?: FilenameScheme;
}

/** Bounded request allowance shared by a single lookup's directory scan. */
interface ScanBudget {
  /** Consume one request. Returns false once the allowance is exhausted. */
  spend(): boolean;
  /** True once the allowance is used up; lets callers stop iterating early. */
  readonly exhausted: boolean;
}

function createScanBudget(max: number): ScanBudget {
  let used = 0;
  return {
    spend(): boolean {
      if (used >= max) return false;
      used++;
      return true;
    },
    get exhausted(): boolean {
      return used >= max;
    },
  };
}

/** Uniform "no existing file" result. */
function notFound(
  fullPath: string,
  missReason: LookupMissReason,
  directProbe?: NoteProbe
): FileLookupResult {
  return { found: false, path: fullPath, content: '', matchType: 'none', missReason, directProbe };
}

/**
 * What a directory scan saw, so the caller can name the miss.
 *
 * `entries`/`candidates` are counts, not data: they separate "the folder was
 * empty or unreadable" from "the folder had files but none carried our id
 * suffix" from "same-suffix files existed but none were ours".
 */
interface ScanResult {
  hit: FileLookupResult | null;
  entries: number;
  candidates: number;
}

/** No scan was possible (no directory to list). */
const NO_SCAN: ScanResult = { hit: null, entries: 0, candidates: 0 };

/** Name the negative a completed scan represents. */
function scanMissReason(scan: ScanResult, budget: ScanBudget): LookupMissReason {
  if (budget.exhausted) return 'budget-exhausted';
  if (scan.entries === 0) return 'empty-directory';
  if (scan.candidates === 0) return 'no-candidate-file';
  return 'candidate-id-mismatch';
}

/**
 * Build the file-name pre-filter used to pick scan candidates.
 *
 * `title-id` names end in `-{idPrefix}.md`, so the suffix narrows the candidate
 * set to (usually) a single file. `title-date` names end in the SAVE date and
 * carry no conversation identity at all — a note written on the 3rd and
 * re-saved on the 10th shares no file-name component beyond the title slug — so
 * every markdown file must be considered. In both cases the frontmatter id
 * comparison performed by the scan is what actually decides a match; this
 * predicate only avoids reading files that cannot possibly match.
 *
 * Returns null when no scan is possible (a `title-id` name with no suffix).
 */
function createCandidateMatcher(
  fileName: string,
  scheme: FilenameScheme
): ((entry: string) => boolean) | null {
  if (scheme === 'title-date') {
    return entry => entry.endsWith('.md');
  }
  const idSuffix = extractIdSuffix(fileName);
  if (!idSuffix) return null;
  return entry => entry.endsWith(`-${idSuffix}.md`);
}

/**
 * Read a candidate file and return a match result when its frontmatter id is
 * the one we are looking for. Returns null on a budget miss, a missing file, or
 * a different conversation.
 */
async function readCandidate(
  client: ObsidianApiClient,
  candidatePath: string,
  expectedId: string,
  budget: ScanBudget
): Promise<FileLookupResult | null> {
  if (!budget.spend()) return null;
  const content = await client.getFile(candidatePath);
  if (!isSameConversation(classifyNoteProbe(content, expectedId))) return null;
  return { found: true, path: candidatePath, content: content as string, matchType: 'id-scan' };
}

/**
 * True when `path` lies where the directory scan would look: a direct child of
 * `base` for the flat scan, or at most {@link RECURSIVE_SCAN_MAX_DEPTH} folders
 * below it for the recursive one. The search covers the whole vault, and an
 * append must not adopt a copy the user filed elsewhere.
 */
function isInScanScope(path: string, base: string, recursive: boolean): boolean {
  const prefix = base ? `${base}/` : '';
  if (!path.startsWith(prefix)) return false;
  const depth = path.slice(prefix.length).split('/').length - 1;
  return recursive ? depth <= RECURSIVE_SCAN_MAX_DEPTH : depth === 0;
}

/**
 * Step 2a of {@link lookupExistingFile} for `title-date` names: ask the server
 * for notes with our frontmatter id instead of reading every file in name
 * order. The scan stops at {@link SCAN_MAX_REQUESTS}, so a note sorted behind
 * ~200 others was never reached and each new day forked a file (issue #561,
 * ADR-049). Each hit is still read and its id verified, as in the scan.
 *
 * Returns null whenever the search cannot decide — another scheme, a scope
 * where no scan would run, an error (e.g. an older plugin), no hit, or no hit
 * inside the scan's scope — so the caller falls back to the scan; the metadata
 * cache behind the search can lag a new file.
 */
async function searchById(
  client: ObsidianApiClient,
  expectedId: string,
  scheme: FilenameScheme,
  scope: { base: string; recursive: boolean; skipPath: string; budget: ScanBudget }
): Promise<FileLookupResult | null> {
  const { base, recursive, skipPath, budget } = scope;
  // `title-id` names already narrow the scan by suffix; and the search mirrors
  // the scan's scope, so it runs only where a scan would.
  if (scheme !== 'title-date' || (!recursive && !base)) return null;
  if (!budget.spend()) return null;
  let paths: string[];
  try {
    paths = await client.findNotesByFrontmatterId(expectedId);
  } catch (error) {
    console.info('[G2O] Append search failed; falling back to the directory scan', {
      id: expectedId,
      error: getErrorMessage(error),
    });
    return null;
  }

  for (const path of paths) {
    if (budget.exhausted) break;
    if (path === skipPath || !isInScanScope(path, base, recursive)) continue;
    const hit = await readCandidate(client, path, expectedId, budget);
    if (hit) return { ...hit, matchType: 'id-search' };
  }
  return null;
}

/**
 * Step 0 of {@link lookupExistingFile}: try the caller-memoized path.
 * The id is re-verified because the memo may be stale.
 */
async function tryHintPath(
  client: ObsidianApiClient,
  hintPath: string | undefined,
  fullPath: string,
  expectedId: string
): Promise<FileLookupResult | null> {
  if (!hintPath || hintPath === fullPath) return null;
  const content = await client.getFile(hintPath);
  if (!isSameConversation(classifyNoteProbe(content, expectedId))) return null;
  return { found: true, path: hintPath, content: content as string, matchType: 'memo' };
}

/**
 * Look up an existing file for a conversation.
 *
 * Strategy (ordered by cost):
 * 1. Direct path: GET fullPath → verify frontmatter ID
 * 2. `title-date` only: frontmatter-id search ({@link searchById}); falls
 *    through to the scan when it cannot decide (issue #561)
 * 2a. ID scan (flat): listFiles(resolvedPath) → filter by ID suffix → verify frontmatter ID
 * 2b. ID scan (recursive): when {@link searchBasePath} differs from resolvedPath
 *     (i.e. the vault-path template contains date variables), walk subdirectories
 *     from searchBasePath looking for `-{idSuffix}.md` matches. This lets append-mode
 *     find a previous-month file even when the current resolved path points at a
 *     not-yet-existing folder.
 * 3. Not found
 *
 * @param searchBasePath - Optional. When provided AND different from resolvedPath,
 *   triggers the recursive scan. Defaults to resolvedPath (preserves the legacy
 *   flat-scan behaviour for templates without date variables).
 * @param hintPath - Optional. Path where this conversation's file was previously
 *   found (caller-memoized). Tried before anything else so repeat appends after
 *   a calendar rollover cost one GET instead of a directory scan.
 */
export async function lookupExistingFile(
  client: ObsidianApiClient,
  fullPath: string,
  resolvedPath: string,
  note: ObsidianNote,
  options: LookupOptions = {}
): Promise<FileLookupResult> {
  const { searchBasePath = resolvedPath, hintPath, filenameScheme = 'title-id' } = options;
  const expectedId = note.frontmatter.id;

  // Step 0: Caller-memoized hint
  const memoHit = await tryHintPath(client, hintPath, fullPath, expectedId);
  if (memoHit) return memoHit;

  // Step 1: Direct path match
  const directContent = await client.getFile(fullPath);
  const directProbe = classifyNoteProbe(directContent, expectedId);
  if (isSameConversation(directProbe)) {
    return {
      found: true,
      path: fullPath,
      content: directContent as string,
      matchType: 'direct',
      directProbe,
    };
  }

  // Step 2: Directory scan, bounded by a shared request budget
  const matches = createCandidateMatcher(note.fileName, filenameScheme);
  if (!matches) return notFound(fullPath, 'no-candidate-suffix', directProbe);

  const budget = createScanBudget(SCAN_MAX_REQUESTS);
  const useRecursive = searchBasePath !== resolvedPath && searchBasePath !== '';

  const searchHit = await searchById(client, expectedId, filenameScheme, {
    base: useRecursive ? searchBasePath : resolvedPath,
    recursive: useRecursive,
    skipPath: fullPath,
    budget,
  });
  if (searchHit) return { ...searchHit, directProbe };

  const scan = useRecursive
    ? await recursiveIdScan(client, searchBasePath, matches, expectedId, fullPath, budget)
    : resolvedPath
      ? await flatIdScan(client, resolvedPath, matches, expectedId, fullPath, budget)
      : NO_SCAN;
  if (scan.hit) return { ...scan.hit, directProbe };

  // Step 3: Not found
  return notFound(fullPath, scanMissReason(scan, budget), directProbe);
}

/**
 * Scan a single directory for a candidate `.md` file (per {@link matches})
 * whose frontmatter id equals expectedId. Returns the first match, or null.
 *
 * Non-recursive sibling of {@link recursiveIdScan}, used when the vault path
 * template has no date variables (legacy flat-scan behaviour).
 */
async function flatIdScan(
  client: ObsidianApiClient,
  dir: string,
  matches: (entry: string) => boolean,
  expectedId: string,
  skipPath: string,
  budget: ScanBudget
): Promise<ScanResult> {
  if (!budget.spend()) return NO_SCAN;
  const files = await client.listFiles(dir);
  let candidates = 0;

  for (const file of files) {
    if (budget.exhausted) break;
    if (!matches(file)) continue;
    const candidatePath = `${dir}/${file}`;
    if (candidatePath === skipPath) continue; // Already checked as direct match
    candidates++;
    const hit = await readCandidate(client, candidatePath, expectedId, budget);
    if (hit) return { hit, entries: files.length, candidates };
  }

  return { hit: null, entries: files.length, candidates };
}

/**
 * Walk subdirectories from baseDir up to {@link RECURSIVE_SCAN_MAX_DEPTH},
 * looking for a candidate `.md` file (per {@link matches}) whose frontmatter id
 * equals expectedId. Returns the first match, or null when exhausted.
 *
 * Depth is bounded by RECURSIVE_SCAN_MAX_DEPTH; total request count is bounded
 * by the shared {@link ScanBudget}, since breadth is not otherwise limited.
 */
async function recursiveIdScan(
  client: ObsidianApiClient,
  baseDir: string,
  matches: (entry: string) => boolean,
  expectedId: string,
  skipPath: string,
  budget: ScanBudget
): Promise<ScanResult> {
  type Frame = { dir: string; depth: number };
  const queue: Frame[] = [{ dir: baseDir, depth: 0 }];
  let seen = 0;
  let candidates = 0;

  while (queue.length > 0) {
    const { dir, depth } = queue.shift() as Frame;
    if (!budget.spend()) return { hit: null, entries: seen, candidates };
    const entries = await client.listEntries(dir);
    seen += entries.length;
    for (const entry of entries) {
      if (entry.endsWith('/')) {
        if (depth + 1 <= RECURSIVE_SCAN_MAX_DEPTH) {
          const subdir = entry.slice(0, -1);
          queue.push({ dir: `${dir}/${subdir}`, depth: depth + 1 });
        }
        continue;
      }
      if (!matches(entry)) continue;
      const candidatePath = `${dir}/${entry}`;
      if (candidatePath === skipPath) continue;
      candidates++;
      const hit = await readCandidate(client, candidatePath, expectedId, budget);
      if (hit) return { hit, entries: seen, candidates };
    }
  }

  return { hit: null, entries: seen, candidates };
}

/**
 * A body that ends inside a fenced code block hides every message after the
 * opening fence, so the count can be wrong while every other signal stays
 * clean: an overcount makes buildAppendContent() return null and the caller
 * reports a successful no-op. Name the condition rather than letting it vanish
 * (ADR-029, and the same reasoning as the append-lookup miss log in ADR-025).
 */
function logUnterminatedFence(body: string, note: ObsidianNote, countedMessages: number): void {
  const openFence = unterminatedFence(body);
  if (!openFence) return;
  console.info('[G2O] Existing note body ends inside a fenced code block', {
    id: note.frontmatter.id,
    fence: openFence,
    countedMessages,
    expectedMessages: note.frontmatter.message_count,
  });
}

/**
 * Build appended file content.
 * Returns null if there is nothing new to append or the existing content
 * cannot be parsed, and an {@link AppendMismatch} if the note cannot be placed
 * in the extraction.
 */
export function buildAppendContent(
  existingContent: string,
  note: ObsidianNote,
  settings: ExtensionSettings
): AppendResult | AppendMismatch | null {
  // 1. Parse existing frontmatter
  const parsed = parseFrontmatter(existingContent);
  if (!parsed) return null;

  // 2. Count existing messages
  const existingCount = countExistingMessages(parsed.body);

  logUnterminatedFence(parsed.body, note, existingCount);

  if (existingCount === 0) return null; // Cannot detect message boundaries

  // 3. Find where the note ends in the extraction, by content (issue #528).
  // Appending past the note's message count is right only when the note is an
  // exact prefix of the extraction; anything else re-appended old messages.
  // note.body is exactly what generateNoteContent would embed after the
  // frontmatter, so its messages are the extraction's.
  const anchor = findAppendAnchor(parsed.body, note.body);
  const extractedCount = countExistingMessages(note.body);
  if (anchor.kind === 'mismatch') {
    return {
      mismatch: true,
      reason: anchor.reason,
      existingMessages: existingCount,
      extractedMessages: extractedCount,
      anchorSize: anchor.anchorSize,
      matches: anchor.matches,
    };
  }

  // 4. Extract the messages after the anchor from the new formatted body
  const newMessages = extractTailMessages(note.body, anchor.skip);
  if (!newMessages) return null; // No new messages

  // 5. Update frontmatter fields. message_count stays the conversation's
  // total, as before: the truncation guard compares a later capture with it
  // (ADR-033).
  const timezone = settings.templateOptions.timezone ?? 'UTC';
  const updatedRaw = updateFrontmatter(parsed.raw, {
    modified: formatDateWithTimezone(new Date(), timezone),
    message_count: note.frontmatter.message_count,
  });

  // 6. Hand back updated frontmatter, existing body and new messages; the
  // caller joins them as frontmatter + '\n' + body + '\n\n' + new messages.
  //
  // Everything above works on the LF-normalised forms parseFrontmatter returns,
  // and the result stays LF here. The file's own ending is restored by the
  // caller as the last step before the write, so that any body transform it
  // still applies also sees LF (ADR-026). An append must add to the file, not
  // rewrite every line of it (#365).
  return {
    frontmatter: updatedRaw,
    existingBody: parsed.body,
    tail: newMessages,
    messagesAppended: extractedCount - anchor.skip,
    eol: parsed.eol,
  };
}
