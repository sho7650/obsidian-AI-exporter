# ADR-049: Find `title-date` notes for append mode with a frontmatter-id search

- Status: Accepted
- Date: 2026-12-19
- Related: [ADR-025](025-note-identity-probe-and-fork-diagnostics.md) (lookup miss diagnostics),
  issue #561, PR #369 (the `title-date` scan)

## Context

With the `title-date` file-name scheme (`{slug}-{YYYY}-{MM}-{DD}.md`), a note saved on one day and
synced again on a later day has a different expected file name, and the name carries no
conversation id. Since #369 the append lookup therefore treats every `.md` file in the folder as a
candidate and reads them one by one, comparing frontmatter ids.

That scan is capped at `SCAN_MAX_REQUESTS` (200): one request for the listing, then at most 199
file reads. The Local REST API returns directory listings sorted by name (`files.sort()` in
`listVaultDirectory`, `src/vaultOperations.ts`), so the note is reached only when fewer than 199
other notes sort before it. A reproduction against `lookupExistingFile` (2026-12-19) found the note
with 198 notes ahead of it and missed it with 199 or more (`missReason: budget-exhausted`). A miss
sends the save down the fresh-note path, which is the report in #561: append works within a day
(the direct path matches) and forks a new full file once the date changes.

Raising the cap only moves the threshold. `title-id` names are not affected: their id suffix
narrows the candidates to about one file.

## Decision

1. **Search by frontmatter id first, for `title-date` only.** After the direct-path miss, the lookup
   calls `POST /search/` with the JsonLogic query `{"==": [{"var": "frontmatter.id"}, id]}`
   (content type `application/vnd.olrapi.jsonlogic+json`). One request evaluates every note's
   metadata on the server. JsonLogic search exists since Local REST API 1.2.0 (checked against the
   tagged sources: absent in 1.1.0, present in 1.2.0; current release 5.6.0).
2. **Verify every hit as the scan does.** Each returned path is read and its frontmatter id checked
   with the same probe (`classifyNoteProbe`), in name order, within the same request budget. The
   result is reported as `matchType: 'id-search'`.
3. **Keep the scan's scope.** The search covers the whole vault, but only hits the scan could have
   reached are used: direct children of the resolved folder for a flat vault path, or up to
   `RECURSIVE_SCAN_MAX_DEPTH` folders below the search base for a date-templated one. An append must
   not adopt a copy the user filed elsewhere.
4. **Fall back to the scan whenever the search cannot decide.** A failed request (for example an
   older plugin or a timeout, logged with `console.info`), an empty result, or no in-scope hit
   continues to the existing directory scan. The search reads Obsidian's metadata cache, which can
   lag a file written moments ago, so an empty result is not proof of absence.

## Consequences

- A `title-date` note is found regardless of how many notes sort before it, as long as the search
  answers and the metadata cache has indexed it. Otherwise behaviour is exactly the previous scan,
  so no case gets worse than before.
- One extra request per `title-date` lookup that misses the direct path. The server evaluates the
  query over all notes; on a very large vault it may exceed the client timeout
  (`DEFAULT_API_TIMEOUT`, 5 s), in which case the scan runs as before.
- Not verified against a live vault in this change: the response shape was taken from the plugin's
  source (`searchJsonLogic` returns `{ filename, result }[]`) and is covered by unit tests with that
  shape.
- Notes already duplicated by #561 stay as they are. With several in-scope hits, the first in name
  order that verifies is used, the same rule as the scan.
