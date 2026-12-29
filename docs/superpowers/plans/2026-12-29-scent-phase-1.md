# Scent phase 1 Implementation Plan

**Goal:** Fading, evidence-cited alarm marks derived from git reverts, stored per repository on the machine, readable by `mirofy scent --why` and the read-only MCP tool `scent_smell`. No hooks yet.

**Architecture:** A pure core (`scent.mjs`: record shape, strength, tidy, parse) with no I/O; a git reader (`scent-repo.mjs`: store location, backfill from reverts, the one-hop import spread through the existing scan); a renderer (`scent-view.mjs`); the CLI command `scent` in `packages/core/bin/mirofy.mjs`; the MCP tool in `packages/mcp/src/server.mjs`. Marks never enter the evidence graph, rules, claims or receipts.

**Tech Stack:** Node ESM, zero dependencies, `node:test`, git CLI.

**Spec:** `docs/superpowers/specs/2026-12-27-scent-design.md` (build-order items 1 and 2), inside `docs/superpowers/specs/2026-12-23-mirofy-proof-design.md` step 11.

## Global Constraints

- Store: `$(git rev-parse --git-common-dir)/mirofy/scent.jsonl`, append-only JSON lines, shared by every worktree, never committed, never inside the working tree.
- Strength: `Σ deposit × 0.5^((now − t)/half_life)`, a pure function of the marks and `now`. Below `0.05` a mark is removed at the next tidy-up. `--now <ISO time>` makes every output deterministic.
- Half-lives (starting values): failure alarms 7 days (phase 3), **revert alarms 30 days** (ruling, see Decisions), occupied 20 minutes (phase 3). Phase 1 writes only revert alarms.
- A mark on a file reaches the files that import it at half strength, one hop only, from the existing scan's import edges.
- Every mark cites evidence: a revert mark cites the reverted commit and the reverting commit (full 40-hex shas), the path, and the reverting commit's committer time.
- Never store full commands, prompts, file contents or commit messages. A record holds only: `v`, `kind`, `source`, `path`, `t`, `deposit`, `halfLife`, `evidence` (shas only for reverts). Record line at most 1024 bytes; longer lines are refused on write and read as gaps.
- Every string that reaches output (text, Markdown, JSON, MCP) goes through `inert` / `inertJson` from `packages/explain/src/autorun.mjs`.
- `scent --why` and `scent_smell` never write. `scent backfill` and `scent tidy` are the only writers.
- The note for one file is at most 8 lines in text and Markdown; JSON carries everything.
- Gaps: an unreadable line, a reverted sha not in history, a revert of a merge, a file git could not list — each is a gap with a reason, never a silent omission.
- No claim of benefit anywhere (README, docs, help) — "saves", "prevents", percentages — until the paired study (build-order item 6).
- No mention of AI or any AI product in code, comments, identifiers, docs, commits. Agents are "coding agents".
- Commits: `git -c user.name=Hasan-Laraib -c user.email=lxh417bham@gmail.com commit`, no trailer. CHANGELOG entries go under the commit's date heading.
- Windows, macOS and Linux; Node at the repo's engines floor.

## Decisions (controller rulings)

1. Revert alarms use a 30-day half-life, not the 7 days the spec names for alarms: a revert is a stronger, rarer signal than one failed command, and "day-one alarms" needs recent history to show. Cost if wrong: one constant.
2. Revert detection: a commit whose message body has a line `This reverts commit <40-hex>.` (git's own `git revert` text, optionally with the trailing period). A revert of a revert ("Reapply"/"Revert \"Revert ...\"") is an alarm like any other: the code was unstable either way. Subject-only "revert" without a sha is not used (no evidence).
3. Files of an alarm: the files the reverted commit changed (`git diff-tree --no-commit-id -r --name-only -M <sha>` against its first parent), as they are named at the reverting commit (renames followed with `-M`). A reverted merge commit is a gap ("reverts a merge; no single change set").
4. Backfill is idempotent: a record's key is `kind|source|path|evidence.revert`; backfill appends only keys not already in the store. Order of appended records: reverting commit time ascending, then path.
5. Backfill window: `--since` (default `12.months`, through `resolveSince` from `git-history.mjs`), anchored to HEAD's committer date so output is deterministic.
6. Concurrent writers: appends use one `fs.appendFileSync` per batch of whole lines; tidy writes a temp file in the same directory then renames. A torn last line is a gap on read and dropped at the next tidy.

## Review Focus

1. A repository with no reverts, and a repository that is not a git repository: `--why` says "no marks" / a clear error, exit codes per Task 4.
2. A revert whose reverted commit is outside the shallow history: a gap naming the sha, not a crash.
3. A store with a hostile line (control characters, bidi, a 1 MB line, invalid JSON, a path with `../`): read as a gap or inert text; never echoed raw.
4. Two worktrees of one repository: both see the same store (git-common-dir), and `--why` from a linked worktree resolves paths relative to that worktree's top.
5. `--now` before a mark's time (clock skew): strength is clamped to the deposit (never above it), and the output says nothing negative.

---

### Task 1: Pure core — record, strength, tidy, parse

**Files:** Create `packages/explain/src/scent.mjs`; Test `packages/conformance/test/scent.test.mjs`.

**Produces:**
- `SCENT_VERSION = 1`, `REMOVE_BELOW = 0.05`, `MAX_RECORD_BYTES = 1024`, `HALF_LIVES = Object.freeze({ 'alarm:revert': 30 * 86400e3 })` (ms).
- `/** @typedef {{v:1, kind:'alarm', source:'revert', path:string, t:string, deposit:number, halfLife:number, evidence:{reverted:string, revert:string}}} ScentRecord */`
- `recordKey(record): string` — `kind|source|path|evidence.revert`.
- `validRecord(value): {ok:true, record:ScentRecord} | {ok:false, reason:string}` — exact keys, 40-hex shas, `path` relative POSIX with no `..` segment and no leading `/`, `t` ISO-8601, finite deposit in (0, 10], halfLife positive.
- `parseStore(text): {records: ScentRecord[], gaps: {line:number, reason:string}[]}` — one record per line, blank lines skipped, a line over `MAX_RECORD_BYTES` bytes or failing `validRecord` is a gap.
- `strengthOf(record, nowMs): number` — `deposit × 0.5^(max(0, now − t)/halfLife)` (clamped: never above deposit).
- `tidy(records, nowMs): {kept: ScentRecord[], removed: number}` — drops strength `< REMOVE_BELOW`, drops duplicate keys keeping the first, stable order.
- `serialise(record): string` — one line, keys in the typedef order, refuses (throws `ScentError`) over `MAX_RECORD_BYTES`.
- `class ScentError extends Error`.

- [ ] Step 1: tests — `strengthOf` at t=now is the deposit; one half-life later is half; 30 days later for a revert record is 0.5; `now` before `t` returns the deposit; `tidy` removes a record at 0.049 and keeps 0.051; duplicates by key keep the first; `parseStore` returns gaps for invalid JSON, a `../x` path, a 2 KB line, a short sha, with 1-based line numbers; `serialise` round-trips through `parseStore`.
- [ ] Step 2: run `node --test packages/conformance/test/scent.test.mjs`, expect failure.
- [ ] Step 3: implement.
- [ ] Step 4: tests pass; `npm run lint` and `npm run typecheck` clean.
- [ ] Step 5: commit `feat(scent): marks that fade, as pure functions`.

### Task 2: Store and backfill from reverts

**Files:** Create `packages/explain/src/scent-repo.mjs`; Test `packages/conformance/test/scent-repo.test.mjs` (fixture repositories built in the test with git, under the system temp dir, removed in `finally`).

**Consumes:** Task 1; `resolveSince`, `repositoryTop`, `resolveCommit` from `git-history.mjs`.

**Produces:**
- `scentStorePath(dir): string` — `<git-common-dir>/mirofy/scent.jsonl`, absolute (resolve `git rev-parse --git-common-dir` relative to `dir`).
- `readStore(dir): {records, gaps, path}` — missing file is `{records: [], gaps: []}`.
- `revertsSince(dir, {since = '12.months'} = {}): {alarms: ScentRecord[], gaps: {commit:string, reason:string}[]}` — Decisions 2, 3, 5. Paths are repository-relative POSIX.
- `backfill(dir, {since, now} = {}): {added: number, already: number, gaps, path}` — Decision 4; creates `<common>/mirofy/` if missing; appends only new keys; never rewrites existing lines.
- `tidyStore(dir, {now}): {kept: number, removed: number, gaps: number}` — Decision 6.

- [ ] Step 1: tests on fixtures — a commit changing `a.js` and `b.js`, then `git revert` of it → two alarms citing both shas with the revert's committer time; running backfill twice adds 0 the second time; a reverted commit that renamed `old.js`→`new.js` names the path at the revert; reverting a merge → a gap "reverts a merge"; a message naming a sha not in the repository → a gap naming it; a linked worktree (`git worktree add`) shares the same store path; `tidyStore` with `now` 200 days later removes the records; a torn last line in the store is one gap and is dropped by tidy.
- [ ] Step 2: run, expect failure. Step 3: implement. Step 4: pass, lint, typecheck.
- [ ] Step 5: commit `feat(scent): alarms backfilled from reverts into a shared store`.

### Task 3: Reading marks for a file, with the one-hop spread

**Files:** Modify `packages/explain/src/scent-repo.mjs`; Create `packages/explain/src/scent-view.mjs`; Tests in `scent-repo.test.mjs` and `packages/conformance/test/scent-view.test.mjs`.

**Consumes:** Tasks 1-2; `readWorkingSide(dir)` from `impact-repo.mjs` for the scan, and the importer index the way `impact.mjs` `reverseIndex` builds it (export a small helper from `impact.mjs` if needed rather than copying it).

**Produces:**
- `smell(dir, paths, {now, spread = true}): Promise<{marks: Smell[], gaps, store}>` where `Smell = {path, record, strength, via: null | {file:string}}` — direct marks on each path, plus marks on files that `path` imports reaching it at half strength (`via` names the imported file). Paths are given relative to `dir`'s repository top. Only strength `>= REMOVE_BELOW` after halving is shown. Sorted by strength descending, then path, then `evidence.revert`. When the scan fails, direct marks still show and the spread is a gap with the reason.
- `scentText(result, {limit = 8})`, `scentMarkdown(result, {limit = 8})`, `scentJson(result)` in `scent-view.mjs` — each line: strength to two decimals, kind, path, "reverted in `<revert7>` (reverts `<reverted7>`)", age in days, and "through an import of `<file>`" for spread marks; at most `limit` lines, then "…and N more"; gaps listed after. Every string through `inert`/`inertJson`.

Note on direction: a mark on `token.ts` reaches the files that **import** `token.ts`. So for a queried path P, spread marks come from files P imports (P is an importer of the marked file).

- [ ] Step 1: tests — fixture: `b.js` imports `a.js`; a revert alarm on `a.js` shows on `a.js` at full strength and on `b.js` at half with `via: a.js`; `spread:false` shows only direct; a hostile path in the store renders inert (no raw bidi or control characters); 12 marks render 8 lines plus "…and 4 more"; JSON has all 12; output is identical across two runs with the same `now`.
- [ ] Step 2-4: fail, implement, pass, lint, typecheck.
- [ ] Step 5: commit `feat(scent): read a file's marks, and its imports' at half strength`.

### Task 4: CLI `mirofy scent`

**Files:** Modify `packages/core/bin/mirofy.mjs` (command, usage text); Test `packages/conformance/test/scent-cli.test.mjs`, following how `autorun.test.mjs` runs the CLI.

**Produces:**
- `mirofy scent backfill [dir] [--since <spec>] [--json]` → prints "added N, already N, gaps N" and the store path; exit 0; exit 2 on a usage error or not-a-repository.
- `mirofy scent tidy [dir] [--now <iso>] [--json]` → "kept N, removed N".
- `mirofy scent --why <path> [--why <path>…] [dir] [--now <iso>] [--no-spread] [--format text|markdown|json] [--json]` → Task 3 renderers; exit 0 whether or not marks exist (a mark is a fact, never a gate).
- `--now` must parse as an ISO time, else exit 2 with the reason. Unknown flags exit 2 with usage.
- Help text and `mirofy help` list the command in one line: "scent — marks that fade, from reverts: which files were reverted recently, and which files import them".

- [ ] Step 1: tests run the CLI on a fixture: backfill then `--why`, JSON shape, exit codes, `--now` determinism, `--why` from a linked worktree, a non-repository directory.
- [ ] Step 2-4: fail, implement, pass; run the prepublish guard (`node scripts/prepublish-guard.mjs`) so the packaged CLI includes the new modules (update `scripts/core-manifest.json` / drift with `node scripts/check-core-drift.mjs --update` as other features did).
- [ ] Step 5: commit `feat(scent): mirofy scent backfill, tidy and --why`.

### Task 5: MCP `scent_smell` (read-only)

**Files:** Modify `packages/mcp/src/server.mjs`; Test `packages/conformance/test/mcp-server.test.mjs` (or a new scent MCP test alongside).

**Produces:** tool `scent_smell` with `inputSchema` `{paths: string[] (1-50 items, each maxLength 1024), spread?: boolean}`, `additionalProperties: false`. Description says it reads marks left by reverts, never writes, and that a mark is a fact about history, not a judgement. It calls `smell` with `now` = the server's clock (MCP has no `--now`); output is `scentText` with every string inert. Unknown arguments and a session without repository access answer `unavailable(...)` the way `autorun` does. It never calls backfill or tidy.

- [ ] Step 1: tests — the tool is listed; a call on a fixture after backfill returns the mark line; a `paths` item with `..` is refused; extra argument refused; no write to the store (file mtime and size unchanged).
- [ ] Step 2-4: fail, implement, pass.
- [ ] Step 5: commit `feat(mcp): scent_smell reads a file's marks`.

### Task 6: Docs and full verification

**Files:** Create `docs/scent.md`; Modify `README.md` (one row in the "One tool, one question each" table and nothing more), `CHANGELOG.md` (under the commit's date), `SECURITY.md` (one sentence: the store lives in the git directory on this machine and holds only paths, commit shas and times), `packages/core/README.md` if it lists commands.

- `docs/scent.md`: what a mark is, the store location, the strength formula with the half-life values and that they are starting values, the one-hop spread and its direction, backfill rules (Decisions 2-5), what is never stored, the CLI and MCP usage, "phase 1: reverts only; hooks come later", and an explicit statement that no benefit is claimed until the paired study.
- Re-derive README totals with `npm run check:readme`; run `npm run check` in full and `node scripts/prepublish-guard.mjs`; both green.
- Commit `docs: scent, phase 1`.
