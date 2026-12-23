# Lanes and Proof Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `mirofy lanes` reports, for two or more git refs or planned scopes, which changes collide (text conflicts, breaks that exist only in the merge, import coupling, unproven pairs, hub files), a merge order and a heads-up note per side; `--prove` runs a user-given command on each side and on the merge.

**Architecture:** Each side (merge base, every ref, every clean pairwise merge) is scanned once as a commit through the existing temporary-checkout helper and read into the same "side" shape `impact` uses. A pure function compares sides; coupling reuses `analyseImpact` on in-memory sides. The pairwise merge is a dangling commit built from `git merge-tree --write-tree` and `git commit-tree`, never referenced by a ref. Proof runs commands in temporary checkouts only.

**Tech Stack:** Node 20.12+, ESM, zero runtime dependencies, `node:test`, git 2.38+ (`merge-tree --write-tree`).

**Spec:** `docs/superpowers/specs/2026-12-23-mirofy-proof-design.md` (sections 1, 2 and 3; the HTML map and MCP tools are a later plan).

## Global Constraints

- Zero runtime dependencies; Node 20.12 or later; ESM; deterministic output for the same inputs.
- Every reported item carries its citation (`path:line@sha`); gaps are reported, never dropped; "independent" only when nothing in either side's relevant files is unread.
- Never run a command the user did not pass. Proof commands run only from `--prove` / `--setup`, only in temporary checkouts.
- Never touch the user's branches, index or working tree. The merge commit is a dangling object; no ref is created.
- Every new CLI command is in `usage()`, in `WALK` in `scripts/prepublish-guard.mjs`, and has conformance rows whose `testTitle` equals the test titles exactly.
- `npm run check` stays green; any re-baseline (`npm run check:drift -- --update`, `npm run test:golden -- --update`) is explained in the commit body.
- Commits: author Hasan-Laraib <lxh417bham@gmail.com> (already set in this worktree); no co-author trailer; no mention of AI tools anywhere. Do not push.
- Conformance row ids for this plan: 6.80 to 6.86. Test file titles carry the row id in brackets, as existing tests do (`[6.80] ...`).

## Review Focus

1. `--share node_modules` on Windows makes a junction inside a temporary checkout; cleanup removing the checkout must never delete the shared directory's contents. Pinned in Task 6.
2. A ref that does not exist, or two refs with no common history, must fail with exit 2 and a message naming the ref, leaving no worktree behind. Pinned in Task 5.
3. A run must leave no trace: after it, `git worktree list` shows only the user's worktrees and no ref under `refs/mirofy/` exists. Pinned in Task 4.
4. A pair with a text conflict has no merge state: its structural merge checks are `unproven` (with the reason), while coupling between the two sides is still reported. Pinned in Task 3.
5. `--prove "node test/run.js {tests}"` when a side reaches no test files must report `skipped`, never run the command with an empty list. Pinned in Task 6.

---

## Fixture (used by Tasks 2 to 6)

Create `packages/conformance/test/helpers/lanes-fixture.mjs` exporting `makeLanesFixture(tmpDir) -> {dir, refs: Record<string,string>}`. It builds a real repository with fixed author, committer and dates (copy the `GIT_ENV` pattern from `packages/conformance/test/impact.test.mjs`), `core.autocrlf=false`.

Base (`main`), after 10 commits so history exists (at least 4 of the 10 touch `CHANGELOG.md`):
- `src/lib/math.js`: `export const add = (a, b) => a + b;`
- `src/lib/util.js`: `export const id = (x) => x;`
- `src/fmt/pad.js`: `export const pad = (s) => ` + '`' + " ${s}" + '`' + `;` (a separate component, so a cycle between `src/lib` and `src/fmt` is a component cycle)
- `src/app.js`: line 1 `import { add } from './lib/math.js';`, line 2 `export const total = add(1, 2);`
- `test/run.js`: imports every `.js` file under `src/` given as arguments (or all of them when none are given) with dynamic `import()`, exits 1 on the first failure, 0 otherwise.
- `package.json` `{"type":"module"}`; `CHANGELOG.md` with 20 lines; `architecture-rules.json`: `{"rules":[{"kind":"no-cycles","scope":"*"}]}` (use the exact rule shape `assert.mjs` accepts).

Branches, each one commit on `main`:
- `rename`: `git mv src/lib/math.js src/lib/arith.js`; `src/app.js` line 1 now imports `./lib/arith.js`.
- `report`: adds `src/report.js` line 1 `import { add } from './lib/math.js';`.
- `conflict`: changes `src/app.js` line 1 to import `./lib/math.js` with a different import list (`import { add as plus } ...`) so it conflicts with `rename`.
- `docs`: edits `README.md` only.
- `body`: changes the body of `add` in `src/lib/math.js`.
- `cyc-a`: `src/lib/util.js` gains line 1 `import { pad } from '../fmt/pad.js';`.
- `cyc-b`: `src/fmt/pad.js` gains line 1 `import { id } from '../lib/util.js';`.
- `hub-a` / `hub-b`: each edits a different line of `CHANGELOG.md` (line 2 and line 19), nothing else.

Expected pair verdicts (the tests assert these):
| Pair | Verdict | Why |
|---|---|---|
| rename, report | breaks-together | `src/report.js:1` import of `./lib/math.js` resolves to no file only in the merge |
| rename, conflict | conflict | text conflict in `src/app.js` |
| report, docs | independent | nothing shared, nothing unread |
| body, report | coupled | `src/report.js:1` imports `src/lib/math.js`, which `body` changes; merge order `body` before `report` |
| cyc-a, cyc-b | breaks-together | cycle `src/fmt/pad.js` and `src/lib/util.js` (components `src/fmt` and `src/lib`) exists only in the merge; rule `no-cycles` passes on each side and fails on the merge |
| hub-a, hub-b | independent, with `CHANGELOG.md` listed as a hub file | touched by at least 20% of base history |

---

### Task 1: Read a revision into an impact side; expose rule outcomes

**Files:**
- Modify: `packages/explain/src/impact-repo.mjs`, `packages/explain/src/impact.mjs`
- Test: `packages/conformance/test/lanes.test.mjs` (new)

**Interfaces:**
- Produces: `readRevisionSide(dir: string, revision: string, {rulesPath?: string, warnings?: string[]}) -> Promise<{side: ImpactSide, ruleFile: object|null, scannedAt: string}>` in `impact-repo.mjs` (the existing internal scan-and-read path, scanning a clean temporary checkout of `revision`; reuse `sideFrom`, do not duplicate it). `impactForRepository` keeps its behaviour and calls the shared code.
- Produces: `ruleOutcomes(side: ImpactSide, ruleFile: object|null) -> Map<string, {outcome: 'pass'|'fail'|'unproven'|'not-evaluable', reason: string|null, violations: number}>` in `impact.mjs`, keyed by the ids `ruleIds` gives; extracted from the per-side evaluation `rulesTouched` already does. Empty map when `ruleFile` is null.

- [ ] **Step 1: Write the failing tests** `'[6.80] readRevisionSide scans a revision as a clean checkout, whatever the working tree holds'` (dirty the fixture's working tree by editing `src/app.js`; reading `main` still shows line 1 importing `./lib/math.js` in `side.model.relationships`) and `'[6.80] ruleOutcomes judges each side by the rule file it is given'` (`cyc-a` side: `no-cycles` is `pass`).
- [ ] **Step 2: Run** `node --test packages/conformance/test/lanes.test.mjs` and see both fail (not exported).
- [ ] **Step 3: Implement both, then run** `node --test packages/conformance/test/impact.test.mjs packages/conformance/test/lanes.test.mjs`. Expected: all pass, impact unchanged.
- [ ] **Step 4: Commit** `refactor(explain): read any revision into an impact side, and expose per-side rule outcomes`.

### Task 2: Merge two commits without touching anything

**Files:**
- Modify: `packages/explain/src/git-history.mjs`
- Test: `packages/conformance/test/lanes.test.mjs`

**Interfaces:**
- Produces: `mergeTrees(dir: string, a: string, b: string) -> {tree: string, clean: boolean, conflicts: string[]}` running `git merge-tree --write-tree --name-only --no-messages <a> <b>`. Exit 0: clean. Exit 1: `clean: false`, `conflicts` are the listed paths, sorted, deduplicated. Any other exit, or git older than 2.38 (`merge-tree` rejects `--write-tree`), throws `ChangeSetError` saying git 2.38 or later is needed.
- Produces: `mergeCommit(dir: string, tree: string, a: string, b: string) -> string` running `git commit-tree <tree> -p <a> -p <b> -m "mirofy lanes: merge of <a12> and <b12>"` with author and committer fixed to `Mirofy Lanes <lanes@mirofy.invalid>` and both dates fixed to `1970-01-01T00:00:00Z`, so the same inputs give the same sha. No ref is written.

- [ ] **Step 1: Write the failing tests** `'[6.81] mergeTrees reports a clean merge and a text conflict without changing any ref or file'` (rename+report clean; rename+conflict lists `['src/app.js']`; `git status --porcelain` and `git for-each-ref` output identical before and after) and `'[6.81] mergeCommit gives the same sha for the same merge every time'`.
- [ ] **Step 2: Run** and see them fail.
- [ ] **Step 3: Implement** with the module's existing git runner.
- [ ] **Step 4: Run** `node --test packages/conformance/test/lanes.test.mjs`; expected PASS.
- [ ] **Step 5: Commit** `feat(explain): build a two-way merge as a dangling commit, for lanes`.

### Task 3: The lanes analysis (pure)

**Files:**
- Create: `packages/explain/src/lanes.mjs`
- Test: `packages/conformance/test/lanes.test.mjs`

**Interfaces:**
- Consumes: `analyseImpact` (impact.mjs), `ruleOutcomes` (Task 1), sides from `readRevisionSide`.
- Produces: `analyseLanes(input) -> LanesReport`, where
  `input = { base: {sha, side, ruleFile}, lanes: Array<{name, ref, sha, changes, side, ruleFile}>, merges: Array<{a: string, b: string, clean: boolean, conflicts: string[], sha: string|null, side: ImpactSide|null}>, history: {commits: number, touches: Map<string, number>}, options?: {hubShare?: number} }`
  and `LanesReport = { schemaVersion: 1, base, lanes: [{name, sha, changed: string[]}], hubs: [{path, share, commits, lanes: string[]}], pairs: [Pair], order: string[], notes: Record<string, string>, gaps: [...], claim: string }`,
  `Pair = { a, b, verdict: 'conflict'|'breaks-together'|'coupled'|'independent'|'unproven', overlap: string[], conflicts: string[], together: {unresolved: [{path, line, specifier, cite}], cycles: [{files: string[], chain, cite}], rules: [{id, outcomes: {a, b, merge}}]} | null, coupling: [{from: lane, to: lane, importer, imported, chain, cite}], unproven: [{path, reason}], proof: null }`.
- Exports `HUB_SHARE = 0.2`, `MAX_LANES = 8`, `NOTE_MAX_WORDS = 130`.

Rules the tests pin:
- Verdict precedence: `conflict` > `breaks-together` > `coupled` > `unproven` > `independent`.
- `together` is `null` when the merge is not clean; its absence adds `{path: null, reason: 'the two sides do not merge cleanly, so the merged state was not scanned'}` to `unproven`, and coupling is still computed (at side A's and side B's own states).
- Unresolved-only-together: scan gaps whose reason matches `import of "<spec>" at line <n> resolves to no file` (the same pattern `impact.mjs` reads) in the merge whose `(path, spec)` key is absent from both sides.
- Cycles-only-together: `analyseImpact` cycles through the union of both sides' changed files at the merge, keyed by sorted file set, minus those found through each side's own changes at its own state.
- Rules-only-together: outcome `fail` at the merge and `pass` at both sides.
- Coupling: `analyseImpact({changes: A.changes, head: merge.side ?? B.side})` reached files intersected with B's changed paths, each with its chain and cite; and the converse. Direction: the lane whose files import the other's change is the consumer.
- Unproven: changed files of either side not in that side's `analysed` list, plus impact gaps reported for those changes.
- Hubs: paths changed by at least two lanes whose touch count over `history.commits` is at least `hubShare`.
- Order: producers before consumers; among unordered lanes, fewer changed files first, then name. A cycle in the order is broken at the lane with fewer changed files, and the pair is noted.
- Note per lane: plain sentences naming the other lanes' changed files this lane imports or is imported by, with `path:line`, at most `NOTE_MAX_WORDS` words, truncated with "and N more".

- [ ] **Step 1: Write the failing tests**, one per fixture row in the table above, titled `'[6.82] <pair>: <verdict>'` (e.g. `'[6.82] rename and report break together: an import resolves to no file only in the merge'`), asserting verdict, the cited `src/report.js:1@<merge sha>`, the cycle file set `['src/fmt/pad.js','src/lib/util.js']`, rule outcomes `{a:'pass', b:'pass', merge:'fail'}`, coupling chain, hub `CHANGELOG.md`, order `['body','report']` for that pair set, and `'[6.82] a pair that conflicts is still checked for coupling and its merge checks are unproven'` (Review Focus 4). Build inputs with Task 1 and Task 2 helpers inside the test.
- [ ] **Step 2: Run** and see them fail.
- [ ] **Step 3: Implement `analyseLanes`.**
- [ ] **Step 4: Run** `node --test packages/conformance/test/lanes.test.mjs`; expected PASS.
- [ ] **Step 5: Commit** `feat(explain): lanes analysis — conflicts, breaks that exist only together, coupling, hubs, order and notes`.

### Task 4: Lanes against a repository, and planned scopes

**Files:**
- Create: `packages/explain/src/lanes-repo.mjs`
- Test: `packages/conformance/test/lanes.test.mjs`

**Interfaces:**
- Consumes: Tasks 1 to 3, `resolveCommit`, `mergeBase`, `defaultBranchRef`, `diffChanges`, `readChangeHistory`.
- Produces: `lanesForRepository(dir, {refs: string[], base?: string, scopes?: Array<{name, globs: string[]}>, prove?: ProveOptions|null}) -> Promise<{report: LanesReport, warnings: string[]}>`.
  - Refs mode: 2 to `MAX_LANES` refs (else `ChangeSetError`); duplicate shas refused. Base = `base` ref if given, else the default branch; the common base is the merge base of the base and every ref (octopus: fold `mergeBase`). Each lane's changes are `diffChanges(base, lane)`. Scan the base, each lane and each clean pairwise merge exactly once (cache by sha). History: `readChangeHistory(dir, {revision: base, maxCommits: 200})` reduced to touch counts.
  - Scope mode (no refs, 2 or more `scopes`): files at the base matching each scope's globs (`globToRegExp` from impact.mjs) are that lane's `changes` with status `given`; no merges; verdicts limited to `coupled`, `unproven`, `independent`, plus `overlap` paths listed (a file in two scopes makes the pair `conflict` with reason "both scopes own this file").

- [ ] **Step 1: Write the failing tests** `'[6.83] lanesForRepository compares refs against their merge base and leaves no worktree or ref behind'` (all fixture branches in pairs used above; after the run `git worktree list --porcelain` lists one worktree and `git for-each-ref refs/mirofy` is empty — Review Focus 3) and `'[6.83] planned scopes report overlap and coupling at the base'` (scopes `lib=src/lib/**` and `app=src/app.js`: coupled, app imports lib).
- [ ] **Step 2: Run** and see them fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run**; expected PASS.
- [ ] **Step 5: Commit** `feat(explain): lanes over a repository's refs, and over planned scopes`.

### Task 5: `mirofy lanes` on the command line

**Files:**
- Create: `packages/explain/src/lanes-view.mjs`
- Modify: `packages/core/bin/mirofy.mjs` (usage line, `case 'lanes'`, `commandLanes`), `scripts/prepublish-guard.mjs` (`WALK.lanes`), `packages/conformance/src/matrix.mjs` (rows 6.80 to 6.84)
- Test: `packages/conformance/test/lanes.test.mjs`

**Interfaces:**
- Produces: `renderLanesText(report) -> string`, `renderLanesMarkdown(report) -> string` (a pairs table, hubs, order, then one collapsed `<details>` per lane with its note). JSON is `JSON.stringify(report, null, 2)`.
- CLI: `mirofy lanes [ref...] [--repo path] [--base ref] [--scope name=glob,glob]... [--prove cmd] [--setup cmd] [--share dir]... [--timeout seconds] [--format text|json|markdown] [--json] [--ci]`. Exit 0 normally; with `--ci`, exit 1 when any pair is `conflict` or `breaks-together`; exit 2 on bad input (unknown flag, fewer than 2 lanes, unknown ref, no common history, refs mixed with scopes) with a one-line message naming the problem. Follow `commandImpact`'s flag parsing pattern.

- [ ] **Step 1: Write the failing tests** `'[6.84] mirofy lanes prints the pairs in text, JSON and Markdown, deterministically, and exits 0'` (run twice, identical output), `'[6.84] mirofy lanes --ci exits 1 when a pair conflicts or breaks together'` and `'[6.84] mirofy lanes refuses bad input with exit 2 and leaves nothing behind'` (unknown ref `nope`; refs from an unrelated orphan branch — Review Focus 2).
- [ ] **Step 2: Run** and see them fail.
- [ ] **Step 3: Implement**, add the usage line, `WALK.lanes` (a run on a two-branch repository the guard builds the way its other entries do), and conformance rows 6.80 to 6.84 (`origin: 'N'`, `phase: 'P5'`, `proof: 'lanes.test.mjs'`, `testTitle` copied exactly from the test titles).
- [ ] **Step 4: Run** `node --test packages/conformance/test/lanes.test.mjs && npm run test:conformance && node scripts/prepublish-guard.mjs`; expected PASS.
- [ ] **Step 5: Commit** `feat(cli): mirofy lanes — which parallel changes collide, in what order to merge them`.

### Task 6: Proof mode

**Files:**
- Create: `packages/explain/src/proof.mjs`
- Modify: `packages/explain/src/lanes-repo.mjs`, `packages/explain/src/lanes-view.mjs`, `packages/core/bin/mirofy.mjs`, `packages/conformance/src/matrix.mjs` (rows 6.85, 6.86)
- Test: `packages/conformance/test/lanes-proof.test.mjs` (new)

**Interfaces:**
- Produces: `ProveOptions = {command: string, setup?: string|null, share?: string[], timeoutSeconds?: number}` (default timeout 600).
- Produces: `runProof(dir, revision, options: ProveOptions, {tests: string[]|null}) -> Promise<{outcome: 'pass'|'fail'|'timeout'|'skipped'|'setup-failed', exitCode: number|null, durationMs: number, command: string, ran: boolean, tail: string[]}>`. Inside `withRevisionCheckout`: link each `share` directory (resolved against the user's checkout root; must exist, else `ChangeSetError`) into the same relative path of the checkout (`fs.symlinkSync(target, link, 'junction')` on Windows, `'dir'` elsewhere); run `setup` then `command` with `shell: true`, `cwd` the checkout, the user's environment, stdout and stderr captured, last 40 lines kept; kill the process tree on timeout. In a `finally` that runs before the checkout is removed, unlink every link it made (`fs.unlinkSync`; on Windows a junction is removed with `fs.rmdirSync` if unlink refuses), so removing the checkout can never reach the shared contents. `{tests}` in the command expands to the given test paths, each quoted for the platform shell; with `{tests}` present and the list empty, return `skipped` without running anything.
- Lanes: with `prove`, each pair runs proof on lane A, lane B and the merge (when clean), with tests = test files each state reaches from its changes (impact `tests`; for the merge, the union). `Pair.proof = {a, b, merge}`. A pair whose sides pass and whose merge fails becomes `breaks-together` with `together.proof = true`. Runs are cached per (sha, tests) so a lane is run once across pairs.
- Report states every command run and where (`ran: true`, the checkout description, never a path inside the user's checkout).

- [ ] **Step 1: Write the failing tests** `'[6.85] proof shows rename and report break together: each passes alone, the merge fails'` (`--prove "node test/run.js {tests}"`), `'[6.85] proof skips a side that reaches no tests instead of running the command with no arguments'` (Review Focus 5: `docs` lane), `'[6.86] a shared directory survives the run with its contents intact'` (Review Focus 1: create `vendor-share/keep.txt` in the fixture checkout, run with `--share vendor-share`, then `keep.txt` still exists with the same bytes) and `'[6.86] a command that runs past --timeout is stopped and reported as timeout'` (`node -e "setTimeout(()=>{}, 60000)"`, `--timeout 2`).
- [ ] **Step 2: Run** and see them fail.
- [ ] **Step 3: Implement**; wire `--prove`, `--setup`, `--share`, `--timeout` into the CLI; text and Markdown views show the A / B / merge matrix and the exact commands run.
- [ ] **Step 4: Run** `node --test packages/conformance/test/lanes-proof.test.mjs packages/conformance/test/lanes.test.mjs`; expected PASS.
- [ ] **Step 5: Commit** `feat(lanes): --prove runs your command on each side and on the merge`.

### Task 7: Documentation and the full gate

**Files:**
- Create: `docs/lanes.md`
- Modify: `CHANGELOG.md` (Unreleased section), CLI usage already done
- Test: `npm run check`

- [ ] **Step 1: Write `docs/lanes.md`**: what each verdict means and its evidence, the fixture example as a worked walk-through with real output pasted from a run, Proof mode with the safety rules (only your commands, only in temporary checkouts, shared directories linked and unlinked), the limits (imports, not calls; text conflicts block merge checks; replay results pending).
- [ ] **Step 2: Add the Unreleased CHANGELOG entry** in the style of existing entries.
- [ ] **Step 3: Run** `npm run check`. Fix anything it reports; re-baselines explained in the commit body.
- [ ] **Step 4: Commit** `docs: mirofy lanes and proof mode`.
