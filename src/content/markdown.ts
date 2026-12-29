/**
 * HTML to Markdown conversion — barrel re-export + orchestrator
 *
 * Internal modules:
 * - markdown-rules.ts      — Turndown engine (leaf, no internal deps)
 * - markdown-deep-research.ts — Citation → footnote pipeline
 * - markdown-formatting.ts — Message formatting templates
 */

import { formatMessage, formatToolContent } from './markdown-formatting';
import { convertDeepResearchContent } from './markdown-deep-research';
import { generateHash } from '../lib/hash';
import { MAX_FILENAME_BASE_LENGTH, FILENAME_ID_SUFFIX_LENGTH } from '../lib/constants';
import type {
  ConversationData,
  ObsidianNote,
  NoteFrontmatter,
  TemplateOptions,
  FilenameScheme,
} from '../lib/types';
import { formatDateWithTimezone } from '../lib/date-utils';
import { getDateVariables } from '../lib/path-utils';
import {
  DEFAULT_CONVERSATION_TAGS,
  DEFAULT_DEEP_RESEARCH_TAGS,
  resolveTags,
} from '../lib/tag-template';

// Re-exports (preserve existing import paths)
export { htmlToMarkdown, escapeUserText } from './markdown-rules';
export { convertDeepResearchContent } from './markdown-deep-research';

/**
 * Generate a sanitized note filename from the title, per the chosen scheme.
 *
 * The title is always slugified (lowercased, non-alphanumeric runs \u2192 `-`,
 * CJK/Hangul preserved) and truncated. The suffix depends on `scheme`:
 * - `title-id`   \u2192 the first 8 chars of the conversation id (default).
 * - `title-date` \u2192 the local `YYYY-MM-DD` of `date` (save date), matching the
 *   vault-path date tokens.
 *
 * @param title           Conversation title.
 * @param conversationId  Raw conversation id (used by the `title-id` scheme).
 * @param scheme          Naming scheme (default `title-id`).
 * @param date            Date for the `title-date` scheme (default: now).
 */
export function generateFileName(
  title: string,
  conversationId: string,
  scheme: FilenameScheme = 'title-id',
  date: Date = new Date()
): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9\u3000-\u9fff\uac00-\ud7af]+/g, '-') // Keep Japanese/Korean chars
      .replace(/^-+|-+$/g, '')
      .substring(0, MAX_FILENAME_BASE_LENGTH) || 'conversation';

  const suffix =
    scheme === 'title-date'
      ? dateSuffix(date)
      : conversationId.substring(0, FILENAME_ID_SUFFIX_LENGTH);
  return `${slug}-${suffix}.md`;
}

/** Local `YYYY-MM-DD` suffix for the `title-date` scheme. */
function dateSuffix(date: Date): string {
  const { YYYY, MM, DD } = getDateVariables(date);
  return `${YYYY}-${MM}-${DD}`;
}

/**
 * Generate content hash for deduplication
 */
export function generateContentHash(content: string): string {
  return generateHash(content);
}

/** Frontmatter for a note, with dates in the configured time zone. */
function buildFrontmatter(data: ConversationData, options: TemplateOptions): NoteFrontmatter {
  const timezone = options.timezone ?? 'UTC';
  return {
    id: `${data.source}_${data.id}`,
    title: data.title,
    source: data.source,
    ...(data.type && { type: data.type }),
    url: data.url,
    created: formatDateWithTimezone(data.extractedAt, timezone),
    modified: formatDateWithTimezone(new Date(), timezone),
    tags: resolveTags(
      data.type === 'deep-research'
        ? (options.deepResearchTags ?? DEFAULT_DEEP_RESEARCH_TAGS)
        : (options.conversationTags ?? DEFAULT_CONVERSATION_TAGS),
      data.source
    ),
    message_count: data.messages.length,
  };
}

/** Note body: the report for Deep Research, callouts for a conversation. */
function buildBody(data: ConversationData, options: TemplateOptions): string {
  if (data.type === 'deep-research') {
    // Deep Research: convert with links support (footnotes + References)
    return data.messages.length === 0
      ? ''
      : convertDeepResearchContent(data.messages[0].content, data.links);
  }

  // Normal conversation format (callout style). Tool content renders as its
  // own collapsible callout before the assistant message it belongs to.
  return data.messages
    .flatMap(message => [
      ...(message.toolContent
        ? [formatToolContent(toLineFeeds(message.toolContent), options)]
        : []),
      formatMessage(
        toLineFeeds(message.content),
        message.role,
        options,
        data.source,
        message.contentFormat
      ),
    ])
    .join('\n\n');
}

/**
 * Page text with every line break as LF. The formatters split on LF to quote
 * and escape line by line, while Markdown also breaks lines at a lone CR or
 * CRLF, so a CR left in would put a line outside its callout (DES-019 §4.4).
 */
function toLineFeeds(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/**
 * Convert conversation data to Obsidian note
 */
export function conversationToNote(data: ConversationData, options: TemplateOptions): ObsidianNote {
  const frontmatter = buildFrontmatter(data, options);
  const body = buildBody(data, options);

  // Generate filename and content hash
  const fileName = generateFileName(data.title, data.id, options.filenameScheme);
  const contentHash = generateContentHash(body);

  return {
    ...(data.truncated ? { truncated: true } : {}),
    ...(data.hasCollapsedReport ? { hasCollapsedReport: true } : {}),
    fileName,
    frontmatter,
    body,
    contentHash,
    images: data.images ?? [],
  };
}
