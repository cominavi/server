# Agent notes for cominavi/server

Product and security constraints that apply across ComiNavi repositories live
in the `cominavi` meta repository's `AGENTS.md`. Many tests here guard those
constraints (auth, deletion, idempotency, concurrency); keep them unless a
behavioural test already covers the same invariant.

## Verify a change

Use Node.js from `.node-version` (26.3.0) first, e.g. `fnm use` or `nvm use`.
Every test script checks the version and exits with one clear message if it is
wrong; other versions produce misleading failures. Then
`pnpm install --frozen-lockfile`.

| Change                                                    | Run                                                       |
| :-------------------------------------------------------- | :-------------------------------------------------------- |
| Anything, quick loop on one area                          | `pnpm test:agent <name>` e.g. `pnpm test:agent favorites` |
| One test by name                                          | `pnpm test:agent <name> --test-name-pattern="<regex>"`    |
| Before you finish any code change                         | `pnpm test:agent` (whole suite, ~30-60s)                  |
| `src/lib/server/plan-document.ts` or Automerge validation | also `pnpm test:perf` (serial wall-clock budget)          |
| oRPC contracts, routes, or Zod schemas                    | also `pnpm openapi:check`                                 |
| Types, `.astro` files, or build config                    | also `pnpm check`                                         |
| Suspected order dependence                                | `pnpm test:agent --test-randomize`                        |

- `pnpm test:agent` prints only failures and one summary line
  (`PASS tests N, pass N, fail 0, ...`). A file that crashes outside a test
  shows its stderr under the failure.
- `<name>` is a path or a bare file name: `favorites` means
  `tests/favorites.test.ts`. Several names may be given.
- Any other `--test-*` flag goes to `node --test` unchanged.
- `pnpm test` is the same run with Node's full spec reporter. PRs and deployments
  run eight test shards in parallel with `pnpm build` via `checks.yml`. Each shard
  runs serially. Reproduce one with `pnpm test:ci --test-shard=1/8` or run the
  whole suite serially with `pnpm test:ci`.
- Each test has a 180s timeout, so a hang fails with the test's name.

## Writing tests

- Tests use `node:test` through `tsx`; files are `tests/*.test.ts`. Helpers
  that are not tests (`tests/sqlite-d1.ts`, `tests/plan-history-fixture.ts`)
  must not end in `.test.ts`.
- Files run in parallel processes. Do not assert wall-clock durations in the
  default suite; put timing budgets in `tests/perf/` (`pnpm test:perf`).
- Wait for the event under test (a promise, a callback) instead of sleeping or
  polling with a fixed bound. Pass an explicit `now` where the code accepts one.
- Use `mkdtempSync(join(tmpdir(), ...))` for files and remove the directory in
  `finally`; use an in-memory `SQLiteD1Database` per test.
