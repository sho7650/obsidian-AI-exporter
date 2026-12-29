# ADR-054: A capture with a collapsed report may not overwrite what it lacks

- Status: Accepted
- Date: 2026-12-28
- Related: [ADR-033](033-truncated-capture-may-not-overwrite.md) (truncated-overwrite guard),
  [ADR-050](050-append-by-content-anchor.md) (matching messages by content),
  [ADR-053](053-perplexity-slot-accumulation.md), issue #463

## Context

Perplexity keeps a Deep Research report's body in the page only while the report is open. After a
reload it is collapsed again, so the next sync lacks it. The extension warned about that, but it
still replaced the note, and the report saved earlier was gone.

ADR-033 does not catch this. The capture is not truncated, and when the conversation has grown the
message count goes up although the report is lost (5 messages became 6 in the reproduction).

## Decision

1. **Pass the fact on as a value.** `hasCollapsedReport` travels from `ConversationData` to
   `ObsidianNote`, like `truncated`. It is never written to frontmatter.
2. **Compare content, not counts.** `hasMessageMissingFrom()` looks up the note's messages in the
   capture, in order, by the ADR-050 fingerprint. If one is missing, nothing is written, and the
   message says to open the report and sync again, or to delete the note to replace it.
3. **Only when a report is collapsed.** Otherwise ADR-033 still holds: a conversation may get
   shorter through edits and forks, and that is not blocked.
4. **When in doubt, refuse.** ADR-033 lets every unknown pass because the capture may be complete.
   Here it is known to be incomplete.
5. **In append mode, ask only when the append cannot be placed.** An append that works loses
   nothing. When it cannot be placed, the usual message advises a full save, which would lose the
   report.

A report is saved under the same label as an answer. So text after an answer counts as the user's
own only when the answer directly follows the previous match. Further on, a report could match a
short new answer that equals its first words.

## Alternatives considered

- **Set `truncated`.** It blocks only when the count drops.
- **Never write while a report is collapsed.** Users who never saved the report could not sync.
- **Carry the old report over into the new note.** Nothing in a note marks which message is one.
- **Record the report in frontmatter.** Existing notes would stay unprotected.
- **Save under another name.** That makes the duplicates ADR-033 rejected.

## Consequences

- Some saves are refused although no report is at stake: a note edited inside a message, or text
  after an answer when its question is not in the note or is asked again later. The question is
  judged without looking at the messages after it, to keep the rule small. Opening the report
  resolves all of these.
- If the user rewrote the report's label, the report looks like text after the previous answer and
  can still be overwritten.
- If the interface is not in English, the card is not detected and nothing is protected (#463).
- If two reports cannot be open at once, saving the second needs the note deleted first. Whether
  Perplexity allows it is not known.
