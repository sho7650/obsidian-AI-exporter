# ADR-050: Decide what append mode adds by content, and refuse when it cannot tell

- Status: Accepted
- Date: 2026-12-19
- Related: [ADR-028](028-message-count-survives-callout-flattening.md) (flattening must not change the count),
  [ADR-033](033-truncated-capture-may-not-overwrite.md) (truncated-overwrite guard),
  [ADR-044](044-note-body-html-boundary.md) (HTML gate), [ADR-025](025-note-identity-probe-and-fork-diagnostics.md)
  (diagnostic logs), issue #528

## Context

Append mode counted the messages already in the note and appended every extracted message past
that count (`extractTailMessages(note.body, existingCount)`). That is right only when the note is
an exact prefix of the extraction. Reproduced on main (88d6e2a):

- A note that holds a later window of the conversation (`[M3, M4]`, saved while the page showed
  only those) with the extraction `M1..M5` gets `M3, M4` appended again.
- A note the user removed `M2` from (`[M1, M3, M4]`) gets `M4` appended again.

The note and the extraction are not textually comparable as they stand: the save step flattens
long callouts to `**Label:**` plain text (#406), the HTML gate puts `\` before `<`, the plugin
gate renames executable fence languages, saved notes carry `![[image]]` embeds that append mode
strips from the extraction, and users add their own notes to saved conversations (covered by
existing tests).

## Decision

1. **Fingerprint each message.** Both bodies are split at the same message starts that the count
   uses (`splitMessages()` in `message-counter.ts`). A message's fingerprint is its role label and
   its letters and digits (`\p{L}\p{N}`) only, after removing image embeds and the trailing `## `
   question header that belongs to the next message (#187). Blockquote markers, the callout type,
   the HTML gate's backslash and whitespace drop out.
2. **A note message matches when it starts with the extracted one.** Text the user wrote after a
   message, including at the end of the note (which falls into the last message), keeps matching.
3. **Anchor on the note's last messages.** A note that matches the start of the extraction is taken
   as is (the old behaviour for the case it handled). Otherwise the note's last
   `min(3, messages)` messages are searched for in the extraction; while they match in more than
   one place (a repeated "continue" and its answer), the anchor grows by one message up to the
   whole note. Exactly one match decides: only what follows it is appended. A match at the last
   extracted message means nothing is new, which stays a successful no-op.
4. **Refuse rather than guess.** No match, or more than one match with the whole note, returns an
   `AppendMismatch`. The handler writes nothing and returns `success: false` with a message that
   names the causes and the way out (turn off append mode for one save, which replaces the user's
   edits), and logs `reason`, both counts, the anchor size and the match count (ADR-025).
5. **`message_count` keeps the conversation's total**, as before, because the truncation guard
   compares a later capture with it (ADR-033).

## Alternatives considered

- **Keep the count.** Duplicates whenever the note is not an exact prefix.
- **Overwrite on a mismatch.** Discards the user's edits and works against ADR-033, which exists to
  stop a partial capture replacing a complete note.
- **Exact fingerprint equality.** Breaks notes the user added after a message, which existing tests
  require to keep working.

## Consequences

- The two reproduced cases append only the new messages.
- Some saves that used to append (and may have duplicated) now fail with an explanation. The limits,
  also stated in the README and in the error:
  - Text changed, or written before or inside a message, in the note.
  - A message removed from the note when it is among the note's last three (further up, the anchor
    does not see it).
  - A message that changed in the chat since the note was saved, including an answer that was
    still being written at the time: the note holds the shorter text, which does not start with
    the full answer, so it does not match. The count-based append left such an answer cut short
    without saying so.
  - A message whose text the save step changes beyond what the fingerprint ignores: the plugin gate
    renames a `dataviewjs` (or other executable) fence language to `text-…`, which adds letters.
  - A conversation whose last messages repeat as a whole (the whole note matches in two places).
- A short message that is a prefix of another (`ok`, `okay`) can match it. A wrong placement needs
  every message of the anchor to match that way, in exactly one place; when such matches occur in
  more than one place the result is a refusal. Not covered by a test beyond the uniqueness rule.
