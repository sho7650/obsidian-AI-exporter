# ADR-047: Force minimatch 11 through an npm override until the lint toolchain moves to it

- Status: Accepted
- Date: 2026-12-07
- Related: [ADR-011](011-nix-task-surface.md) (the other `overrides` entries),
  [ADR-012](012-fitness-functions.md) (the ts-archunit fitness functions)

## Context

Two Dependabot alerts are open against `minimatch@10.2.6`:

- GHSA-g3hv-75wg-m249 (medium): denial of service through glob-part amplification, fixed in 11.0.1.
- GHSA-c859-jr93-m5j4 (medium): `minimatch.escape()` output matches more or less than the
  literal input, fixed in 11.0.8.

No 10.x release carries either fix. minimatch is a development-only, transitive dependency.
Every consumer pins the 10 major:

| Consumer                                           | Range     |
| -------------------------------------------------- | --------- |
| `eslint`                                           | `^10.2.5` |
| `@eslint/config-array`                             | `^10.2.4` |
| `@typescript-eslint/typescript-estree`             | `^10.2.2` |
| `@ts-morph/common` (via `@nielspeter/ts-archunit`) | `^10.0.1` |

So neither a lockfile refresh nor Dependabot can resolve the alerts. The patterns these tools
match are this repository's own globs, so the practical exposure is low, but the alerts would
otherwise stay open until every consumer moves to 11.

## Decision

**Add `"minimatch": "^11.0.10"` to `package.json` `overrides`.** npm then resolves one
`minimatch@11.0.10` for all four consumers. It requires Node `20 || >=22` (the project runs
Node 24) and ships both ESM and CommonJS entry points, so no consumer's import style breaks.

The override crosses a major version its consumers did not ask for, so it is accepted only with
evidence that their behaviour is unchanged (2026-12-07, minimatch 11.0.10):

- `npm run lint` passes, and ESLint lints **74 of 74** source files under `src/`. A changed glob
  match would make lint pass while silently linting fewer files, so the count is the check, not
  the exit code.
- The ts-archunit fitness functions still bite: a planted `src/lib -> src/content` import makes
  `test/arch/layering.test.ts` fail (RED), which proves the tsconfig globs still load files.
  An empty file set would pass vacuously.
- `npm run test:coverage` (106 files, 4138 tests), `format:check` and `build` pass.
- The lockfile change is limited to minimatch and its new dependency
  `@isaacs/nonrecursive-glob-match`. minimatch is not part of the extension bundle.

## Consequences

- Both advisories no longer apply to the installed tree.
- **Remove the override** once every consumer in the table above accepts minimatch 11 on its
  own (check with `npm ls minimatch` after removing it). Leaving it in place after that only
  hides future version drift.
- If a consumer misbehaves with minimatch 11 (for example, an ESLint `files`/`ignores` pattern
  or a ts-archunit glob that stops matching), revert this override and dismiss the alerts as a
  tolerable development-only risk instead of patching around the consumer.
