# Gate and Guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One repository-owned policy (`mirofy-gate.json`) checked by `mirofy gate` (a cited pass/block/unproven verdict for a change) and by `mirofy guard` (the same policy as a coding-agent hook), plus two new detectors: weakening and package reality.

**Architecture:** Pure modules in `packages/explain/src/` (weakening, packages-check, gate-policy, gate, guard) with thin repo readers (`gate-repo.mjs`) that reuse receipt, PR facts and the autorun reader; views in `gate-view.mjs`; CLI wiring in `packages/core/bin/mirofy.mjs`; MCP tool in `packages/mcp/src/server.mjs`; Action inputs in `action.yml`.

**Tech Stack:** Node 20+ ESM, zero runtime dependencies, `node:test`.

**Spec:** `docs/superpowers/specs/2027-01-01-gate-guard-design.md` (read its "Settled after the builder check" section: it overrides earlier text). Hook formats: `L:/Projects/mirofy-reports/2027-01-01-agent-hook-protocols.md`.

## Global Constraints

- Zero runtime dependencies; Node 20+; must pass on Windows, macOS, Linux.
- Deterministic output for the same inputs; registry results carry their fetch time.
- Repository text is made inert in every format (reuse `inert`, `inertJson`, `jsonQuote` from `packages/explain/src/autorun.mjs`).
- Nothing from the repository is run. The only network access is the registry read, and only with `--registry` / `registry: true`.
- A check that had input and could not read it is `checked: false`; at block level that makes the verdict `unproven`, never `pass`. A check with no input by design is `applicable: false` and never makes it `unproven`.
- No mention of AI products in code, docs, identifiers, comments or commits; say "coding agents". Product names appear only as hook targets (`--agent claude|codex|cursor|gemini|copilot|antigravity`) and config paths Mirofy writes or reads.
- Commits: `git -c user.name=Hasan-Laraib -c user.email=lxh417bham@gmail.com commit`, no trailers.
- Tests live in `packages/conformance/test/<name>.test.mjs`; run one with `node --test packages/conformance/test/<name>.test.mjs`.
- Repository size limit 12 MB (raise by at most 1 MB, recorded in the ledger); CI time limit 45 minutes.
- New shipped files in `packages/core` go through `scripts/core-manifest.json` / `node scripts/check-core-drift.mjs --update`, as existing commands do.

## Review Focus

1. Windows paths: agent hooks send absolute paths with backslashes; protect/test matching must use repo-relative forward-slash paths (guard tests use `C:\\repo\\src\\a.test.ts` with cwd `C:\\repo`).
2. A path outside the repository (agent writes `/etc/x` or `..\\x`) must be allowed by the guard (not our business) and never crash it.
3. Huge inputs: a 5 MB `content` on stdin, a 10,000-line diff; guard stays under 300 ms for ≤200 KB content, gate never holds more than one file's diff text at a time beyond the findings.
4. A malformed or empty hook payload, or an unknown tool name: guard allows, exits 0, writes one stderr line (fail open), unless `guard.failClosed`.
5. A policy file that is invalid JSON or names an unknown check id: exit 2 with the file and the bad id; the guard in that case follows `failClosed` of the default policy (fail open) and says why on stderr.

---

### Task 1: Diff lines and the weakening detector

**Files:**
- Modify: `packages/explain/src/git-history.mjs` (add `diffLines`)
- Create: `packages/explain/src/weakening.mjs`
- Test: `packages/conformance/test/weakening.test.mjs`

**Interfaces:**
- Produces: `diffLines(dir, { from, to, cached = false, worktree = false }): Array<{ path: string, from?: string, status: 'added'|'modified'|'deleted'|'renamed', added: Array<{line: number, text: string}>, removed: Array<{line: number, text: string}> }>` using `git diff -U0 --no-color --no-ext-diff --no-renames=false -M` with the same range semantics as `diffChanges` (same flags for `worktree` / `cached`); binary files have empty arrays.
- Produces: `WEAKENING_CHECKS = ['test-skipped','assertions-removed','checks-silenced','ci-loosened','scripts-loosened','config-loosened']` (frozen).
- Produces: `weakening({ files, baseSha, headSha, testPatterns }): Array<{ id, checked: true, items: Array<{ path, line, side: 'base'|'head', matched: string, text: string, cite: string }> }>` in WEAKENING_CHECKS order. `files` is `diffLines` output. `cite` uses `autorunCite(path, line, sha)`.
- Produces: `weakeningInText({ path, text, testPatterns }): Array<{ id, line, matched }>` for the guard: added-text-only checks (`test-skipped`, `checks-silenced`, `ci-loosened`, `config-loosened` for lines that set strict flags false, `scripts-loosened` for package.json lines) applied to a block of added lines.

Signals are exactly the spec's table. `assertions-removed`: per modified test file, removed lines matching the assertion pattern (`\bassert\w*\s*[\(.]|\bexpect\s*\(|\.should\b|\bt\.(Error|Fatal|Fail)|\bassertEquals|\bassertThat|\bXCTAssert|\bassert!`) minus added ones > 0; items are the removed lines (side base). `config-loosened` for coverage: a removed line and an added line in the same file with the same key (`lines|branches|functions|statements|fail_under|--cov-fail-under`) where the added number is lower. ESLint: added line `"<rule>": "off"|0|"warn"` whose removed counterpart in the same hunk had `"error"|2`.

- [ ] **Step 1: Write failing tests** `weakening.test.mjs`, one per signal, building `files` literals; include:

```js
test('it.skip in a test file is test-skipped at the head', () => {
  const out = weakening({ files: [{ path: 'src/a.test.ts', status: 'modified', added: [{ line: 14, text: "  it.skip('adds', () => {" }], removed: [] }], baseSha: 'b'.repeat(40), headSha: 'h'.repeat(40), testPatterns: [] });
  const found = out.find((c) => c.id === 'test-skipped');
  assert.equal(found.items.length, 1);
  assert.equal(found.items[0].line, 14);
  assert.equal(found.items[0].matched, 'it.skip(');
});
test('it.skip in a non-test file is not test-skipped', ...);            // path src/a.ts → 0 items
test('@ts-ignore anywhere is checks-silenced', ...);                   // src/x.ts line 3
test('two removed expects and one added is assertions-removed with the two removed lines', ...);
test('continue-on-error: true in a workflow is ci-loosened', ...);     // .github/workflows/ci.yml
test('"test": "vitest run || true" is scripts-loosened', ...);         // package.json added+removed
test('coverage 80 → 60 is config-loosened; 60 → 80 is not', ...);
test('"strict": false in tsconfig.json is config-loosened', ...);
test('pytest.mark.skip, t.Skip(, @Disabled, #[ignore] each hit in test files', ...);
test('weakeningInText finds eslint-disable in an added block', ...);
```
Plus `diffLines` tests on a temp git repo (pattern of existing `pr-facts.test.mjs` helpers): a modified file reports added/removed line numbers; a rename keeps `from`.

- [ ] **Step 2:** `node --test packages/conformance/test/weakening.test.mjs` → FAIL (module missing).
- [ ] **Step 3:** Implement `diffLines` and `weakening.mjs` (pattern tables as frozen arrays of `{ id, pattern: RegExp, files: 'test'|'any'|'workflow'|'manifest'|'config' }`; tests use `DEFAULT_TEST_PATTERNS` plus `testPatterns` via `compileGlob`; workflow files via the CI matchers PR facts uses — export them from `pr-facts.mjs` if not exported).
- [ ] **Step 4:** run → PASS; run `node --test packages/conformance/test/pr-facts.test.mjs` → still PASS.
- [ ] **Step 5:** Commit `feat(gate): weakening detector and diff lines`.

### Task 2: Package reality

**Files:**
- Create: `packages/explain/src/popular-packages.mjs`, `packages/explain/src/packages-check.mjs`
- Test: `packages/conformance/test/packages-check.test.mjs`
- Scratch only (not committed): `<workspace>/verify-popular.mjs`

**Interfaces:**
- Produces: `POPULAR = { npm: Set<string>, pypi: Set<string> }` with header comment stating date and method (spec: "names chosen from well-known packages, then each confirmed to exist by a one-time registry read during the build"). ~1,000 per ecosystem; a name that does not resolve is dropped.
- Produces: `newDependencies({ changes, manifests }): Array<{ ecosystem: 'npm'|'pypi', name, path, line, field }>` and `notRead: string[]` — npm reuses `newPackages` from `pr-facts.mjs` (export it); PyPI reads `requirements*.txt` (name before `[`, `==`, `>=`, `~=`, `;`, spaces; skip `-r`, `-e`, comments, URLs) and `pyproject.toml` `[project] dependencies = [...]` and `[tool.poetry.dependencies]` keys (line scanner, no TOML library).
- Produces: `lookalike(name, ecosystem, declared: string[]): { target: string, reason: 'edit-distance'|'normalised'|'scope'|'declared' } | null` (spec rules: Damerau-Levenshtein 1, or 2 for names ≥ 8 chars; PyPI normalisation `[-_.]+` → `-` lowercase; `@scope/x` vs `x`).
- Produces: `notLocked({ dep, lockTexts: Map<path,string> }): boolean` — true when a lockfile from the spec's list exists at head in the manifest's directory or the repo root and its text does not contain the quoted name (`"name"`, `name@`, `/name/`, `name==`, `name = ` for poetry/uv).
- Produces: `registryCheck(deps, { fetch = globalThis.fetch, now = Date.now(), timeoutMs = 5000, max = 50 }): Promise<Array<{ ecosystem, name, status: 'found'|'not-found'|'error', created: string|null, reason?: string }>>` — npm `GET https://registry.npmjs.org/<encoded name>` → `time.created`; PyPI `GET https://pypi.org/pypi/<name>/json` → earliest `upload_time_iso_8601` across `releases`. At most 4 in flight. Over `max`: the rest `error` with reason `over the 50-name limit`.
- Produces: `packageChecks({ deps, declared, lockTexts, registry: null | results, now }): Array<{ id: 'package-lookalike'|'package-not-locked'|'package-not-found'|'package-brand-new', checked, applicable, reason, items }>`; brand-new = created within 30 days of `now`; with `registry: null` the two online checks are `applicable: false, reason: 'not run (offline); pass --registry to read the registries'`; with no lockfile `package-not-locked` is `applicable: false, reason: 'no lockfile'`.

- [ ] **Step 1: Failing tests**, including: `lookalike('expresss','npm',[])` → `{target:'express', reason:'edit-distance'}`; `lookalike('express','npm',[])` → null; `lookalike('Python_Dateutil','pypi',[])` → normalised target `python-dateutil` only if that normalised form differs from input as typed and is in the list — define: normalised equal but spelled differently → `{reason:'normalised'}`; `lookalike('@evil/react','npm',[])` → scope; requirements parsing of `requests[socks]>=2 ; python_version>'3'` → `requests`; `notLocked` true when package-lock.json lacks `"left-pad"`; `registryCheck` with a fake fetch returning 404 → not-found, 200 with created 3 days ago → brand-new item, a thrown fetch → `error` making `package-not-found` `checked:false`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Write `popular-packages.mjs`; write the scratch verifier (reads the list, HEADs each name on its registry, 4 at a time, prints names that 404); run it once; drop every 404 name; record the count kept in the file header and the ledger.
- [ ] **Step 4:** Implement `packages-check.mjs`; run tests → PASS.
- [ ] **Step 5:** Commit `feat(gate): package reality (look-alikes, unlocked, registry)`.

### Task 3: The policy and `gate init`

**Files:**
- Create: `packages/explain/src/gate-policy.mjs`
- Test: `packages/conformance/test/gate-policy.test.mjs`

**Interfaces:**
- Produces: `GATE_CHECKS` (frozen, all ids in the spec: the weakening six, the four package ids, `many-files`, `tests-deleted`, `ci-edited`, `new-packages`, `autorun-added`, `hidden-unicode-added`, `protected-path`, `rule-violation`, `claim-contradicted`, `gate-edited`, `tests-missing`, `linked-issue-missing`, `disclosure-missing`), `POLICY_FILE = 'mirofy-gate.json'`, `DEFAULT_POLICY` (block/warn lists exactly as the spec's JSON; `protect: []`; `require: { linkedIssue: false, disclosure: null, testsWithSource: false }`; `allow: []`; `guard: { failClosed: false, shell: true, registry: false }`).
- Produces: `readPolicy(text: string|null, where: string): { policy, source: 'file'|'default', lines: Map<string, number> }` — throws `PolicyError` (exit 2) on bad JSON, unknown check id, an id in both lists, a protect/allow entry without `path` or `because`, a disclosure regex over 200 chars or with a backreference; `lines` maps `block:<id>`, `warn:<id>`, `protect:<i>`, `allow:<i>`, `require.<key>` to the 1-based line in the file text.
- Produces: `levelOf(policy, id): 'block'|'warn'|'off'`; `gate-edited` is always `block`.
- Produces: `allowed(policy, id, path): {because: string, index: number} | null` using `compileGlob`.
- Produces: `bodyChecks({ policy, body: string|null, changes, testPatterns }): Array<check>` for `linked-issue-missing`, `disclosure-missing`, `tests-missing` (body null → the two body checks `applicable: false, reason: 'no pull-request text given'`; a `require` field off → `applicable: false, reason: 'not required by the policy'`). Linked issue: `(^|\s)#\d+\b`, `\b[\w.-]+/[\w.-]+#\d+\b`, or `https://github.com/.+/issues/\d+`.
- Produces: `protectedPaths({ policy, changes }): check`.
- Produces: `draftPolicy(files: Array<{ path, text }>): { policy, drafted: Array<{ field, from: 'path:line', sentence }> }` — reads `CONTRIBUTING.md`, `.github/CONTRIBUTING.md`, `AI_POLICY.md`, `AGENTS.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `.github/pull_request_template.md`. Fixed, tested phrasings (case-insensitive, one sentence): linked issue — `(link|reference|open)\s+(an?\s+|the\s+)?(related\s+)?issue`, `fixes #`, `closes #`; disclosure — `(disclose|state|mention|note)\b.{0,60}\b(ai|llm|generated|assist|agent)`; tests — `(include|add|write|must have)\b.{0,30}\btests?\b`; workflows note — `workflow.{0,60}(maintainer|review|approval)` → adds a `$suggest` entry (not an active protect). Disclosure pattern drafted as `(?i)` is not valid JS: use `{ pattern: "(generated|assisted|written) (by|with)|\\bai\\b|\\bagent\\b", flags: "i" }` — so `require.disclosure` shape is `{ pattern, flags?: 'i', because }`.

- [ ] **Step 1: Failing tests**: default policy levels; `readPolicy` errors name the id (`unknown check "test-skiped"`); `lines` for a 3-line file; `allowed` on glob; body checks with/without body; `draftPolicy` on a CONTRIBUTING containing "Please link the related issue in your PR." at line 7 → `require.linkedIssue: true` with `from: 'CONTRIBUTING.md:7'`; unrelated text drafts nothing.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run → PASS.
- [ ] **Step 5:** Commit `feat(gate): the policy file, its checks and the drafter`.

### Task 4: The gate verdict, its views and `mirofy gate`

**Files:**
- Create: `packages/explain/src/gate.mjs` (pure: assemble + verdict), `packages/explain/src/gate-repo.mjs`, `packages/explain/src/gate-view.mjs`
- Modify: `packages/core/bin/mirofy.mjs` (command `gate`, `gate init`, help line), `scripts/core-manifest.json` via drift update if views ship under core like receipt's
- Test: `packages/conformance/test/gate.test.mjs`, `packages/conformance/test/gate-cli.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–3; `receiptForRepository` (for rules crossed, claims, gateChanges, change sides); `readRedFlagInputs` + `redFlags` (for many-files, tests-deleted, ci-edited, new-packages, autorun-added, hidden-unicode-added).
- Produces: `assembleGate({ policy, policySource, policyLines, change: { base, head, mode }, checks: Array<check>, warnings }): { kind: 'gate', verdict: 'pass'|'block'|'unproven', reasons: [], warnings: [], notApplicable: [], unproven: [], checks, policy: { source, path, revision } }` — each check gets `level` from the policy; items removed by `allowed` move to `allowedItems` with the `because`; each reason carries `{ id, title, fix, policyLine, items }`. Fix hints (exact copy):
  - test-skipped: "Fix the test instead of skipping it, or add an allow entry with a reason."
  - assertions-removed: "Restore the assertions, or explain the change in an allow entry."
  - checks-silenced: "Fix what the check reports instead of silencing it."
  - ci-loosened / scripts-loosened / config-loosened: "Keep the check as strict as the base had it."
  - package-lookalike: "Check the name: it looks like {target}."
  - package-not-locked: "Install it so the lockfile records it, or remove it."
  - package-not-found: "The registry has no such package: remove it."
  - package-brand-new: "First published {days} days ago: confirm it is the package you meant."
  - tests-deleted: "Keep the tests, or say why in the pull request."
  - autorun-added: "A maintainer should review new automatic triggers."
  - hidden-unicode-added: "Remove the hidden characters."
  - protected-path: "This path needs a maintainer: {because}"
  - rule-violation: "Change the code, or change the rule in its own pull request."
  - claim-contradicted: "The pull request says something the code does not do."
  - gate-edited: "Change the gate in its own pull request, run with --allow-gate-changes."
  - tests-missing / linked-issue-missing / disclosure-missing: "The policy asks for this: {because or the require key}."
- Produces: `gateForRepository(dir, { staged, range, body: string|null, policyPath = 'mirofy-gate.json', rulesPath, baseline, testPatterns, registry = false, allowGateChanges = false, fetch }): Promise<{ gate, warnings }>` — policy read from the base side (`storedText` at merge base / HEAD for working tree) unless the base has none (then the head's, said in `policy.source = 'head (base has none)'`, or default).
- Produces: `gateText(gate)`, `gateMarkdown(gate)`, `gateJson(gate)`, `gateSarif(gate)` (reuse `sarif.mjs` shape), `gateHtml(gate, { theme, lang })` reusing receipt's page shell.
- CLI: `mirofy gate [directory] [--staged | --range base..head] [--body file|-] [--policy file] [--rules path] [--baseline file|--no-baseline] [--test-pattern glob]... [--registry] [--allow-gate-changes] [--format text|json|markdown|html|sarif] [--out file] [--ci] [--allow-unproven]`; `mirofy gate init [directory] [--print] [--force]`.
- First text line: `BLOCK  3 reasons · 2 warnings · policy mirofy-gate.json@abc1234` (`PASS` / `UNPROVEN` likewise; `policy default` when none).

- [ ] **Step 1: Failing tests** in `gate.test.mjs` (pure): a block-level found check → block; a block-level `checked:false` → unproven with the reason; `applicable:false` at block → pass and listed in `notApplicable`; warn-level finds → pass with warnings; an allowed item does not block and is listed with its because; `gate-edited` blocks unless `allowGateChanges`. In `gate-cli.test.mjs` (temp git repo fixtures, pattern of `receipt.test.mjs`): a commit adding `it.skip(` → `--ci` exit 1 and text starts with `BLOCK`; a clean commit → exit 0 `PASS`; `--range` with a policy edited in head → policy read from base; `gate init --print` on a repo whose CONTRIBUTING asks to link an issue prints `"linkedIssue": true`; `--format json` parses and has `kind: 'gate'`; invalid policy → exit 2.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run both → PASS; `node packages/core/bin/mirofy.mjs gate --help` shows the line.
- [ ] **Step 5:** Commit `feat(gate): mirofy gate, one cited verdict for a change`.

### Task 5: The guard and its installer

**Files:**
- Create: `packages/explain/src/guard.mjs` (pure), `packages/explain/src/guard-agents.mjs` (adapters + install specs)
- Modify: `packages/core/bin/mirofy.mjs` (`guard`, `guard install`, `guard uninstall`)
- Test: `packages/conformance/test/guard.test.mjs`, `packages/conformance/test/guard-cli.test.mjs`

**Interfaces:**
- Produces: `AGENTS = ['claude','codex','cursor','gemini','copilot','antigravity']`.
- Produces: `readEvent(agent, json): { action: 'write'|'edit'|'shell'|'other', path: string|null, added: string, command: string|null }` per the protocol notes: claude `tool_input.{file_path, content | new_string, command}` with tool names Write/Edit/NotebookEdit/Bash/PowerShell; codex `tool_input.command` for Bash and for `apply_patch` (parse `*** Add File:` / `*** Update File:` / `*** Delete File:` headers and `+` lines; one event may touch several files → `readEvent` returns the first, and `readEvents` returns all); cursor `tool_input.{file_path, content}` (Write), top-level `command` (beforeShellExecution); gemini `tool_input.{file_path, content | new_string, command}` (write_file/replace/run_shell_command); copilot camelCase `toolArgs` (string → parse) and PascalCase `tool_input`, names create/edit/bash/powershell, path from `path`/`file_path`, text from `file_text`/`content`/`new_str`/`new_string`; antigravity `toolCall.args.{Path, Content | Replacement, CommandLine}`, names write_file/edit_file/run_command. Unknown shapes → `action: 'other'`.
- Produces: `guardDecision({ policy, events, repoRoot, testPatterns }): { decision: 'allow'|'deny', reasons: Array<{ id, path, line, matched, fix, policyLine }> }` — spec's guard rules + settled item 6 (writing operators naming protected/test paths). Paths made repo-relative (case-insensitive drive, backslashes → `/`); outside the repo → ignored.
- Produces: `denyOutput(agent, reasonText): { stdout: string, exitCode: number }` — claude/codex/copilot: stdout `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":...}}`, exit 0 (copilot camelCase event: `{"permissionDecision":"deny","permissionDecisionReason":...}`); cursor: `{"permission":"deny","user_message":...,"agent_message":...}` exit 0; gemini: `{"decision":"deny","reason":...}` exit 0; antigravity: `{"decision":"deny","reason":...}` exit 0. Allow: empty stdout, exit 0.
- Reason text (one string): `Mirofy guard: {title} — {matched} at {path}:{line}. {fix} (policy {policyFile}:{line})`.
- Produces: `installSpec(agent, { command }): { file: string, merge(existingText|null): string, remove(existingText): string }` — files: claude `.claude/settings.json` (PreToolUse, matcher `Write|Edit|NotebookEdit|Bash|PowerShell`, timeout 30); codex `.codex/hooks.json` (matcher `^(Bash|apply_patch)$`, `commandWindows`); cursor `.cursor/hooks.json` (`version:1`, preToolUse matcher `Write|Delete` + beforeShellExecution); gemini `.gemini/settings.json` (BeforeTool, matcher `write_file|replace|run_shell_command`, timeout 30000); copilot `.github/hooks/mirofy-guard.json` (version 1, preToolUse, `bash` + `powershell` fields, timeoutSec 30); antigravity `.agents/hooks.json` (`"mirofy-guard": { enabled, PreToolUse: [...] }`). Every entry it writes carries the marker command text `mirofy guard --agent <x>` so `remove` deletes only its own entries; `merge` never removes other hooks and is idempotent.
- CLI: `mirofy guard --agent <x> [--policy file]` (stdin → stdout/exit); `mirofy guard install --agent <x>[,<y>] [--git] [--command "<cmd>"]` (default command `npx -y mirofy-cli guard --agent <x>`; prints each file written); `--git` writes `.git/hooks/pre-push` running `npx -y mirofy-cli gate --range @{u}..HEAD --ci` unless a pre-push exists (then prints the line to add, writes nothing); `mirofy guard uninstall --agent <x>`.
- Fail open: any exception in `guard` → exit 0, empty stdout, stderr `mirofy guard: allowed because the guard failed: <first line>`; with `guard.failClosed` → deny with that reason.

- [ ] **Step 1: Failing tests**: each agent's fixture payload (built from the protocol notes) → expected `readEvent`; Windows path `C:\\repo\\src\\a.test.ts` with repoRoot `C:\\repo` and content containing `it.skip(` → deny, reason contains `src/a.test.ts:`; path outside repo → allow; codex apply_patch adding `@ts-ignore` to two files → two reasons; shell `rm tests/a.test.js` → deny; `git commit --no-verify` → deny; `npm install expresss` → deny with `express`; `sed -i s/x/y/ mirofy-gate.json` with the file protected by gate-edited semantics (policy file, rules file, baseline are always protected in the guard) → deny; malformed JSON stdin → exit 0 allow, stderr line; `denyOutput` exact JSON per agent; `installSpec('claude').merge` on a settings file with an existing PreToolUse hook keeps it and adds ours once (run twice → same text); `remove` restores the original. CLI test: 200 KB content decision in under 300 ms (measure `guardDecision` directly, budget asserted at 1,000 ms on CI to avoid flakes, 300 ms reported).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(guard): the policy as a coding-agent hook, for six agents`.

### Task 6: MCP tool and the Action

**Files:**
- Modify: `packages/mcp/src/server.mjs` (tool `gate`), `packages/core/bin/mirofy.mjs` (wire the tool's runner as other repo tools are), `action.yml`, `packages/explain/bin/pr-facts.mjs` or the Action's report step (verdict section first), `docs/github-action.md` inputs table
- Test: `packages/conformance/test/mcp-gate.test.mjs`, extend the existing Action tests (find them with `grep -l "action.yml" packages/conformance/test`)

**Interfaces:**
- MCP tool `gate`: input `{ directory?, staged?, range?, body?, policy?, registry? }`, read-only annotations as other repo tools; `registry: true` is refused with a tool error unless the server was started with `--allow-network` (new `mcp` flag); description starts "Check a change against the repository's gate policy before saying it is done". Tool count 21 → 22 (update every place that states the count; `grep -rn "21 tools" .`).
- Action inputs: `gate` (default `'true'`), `registry` (default `'false'`), `allow-gate-changes` (default `'false'`); `fail-on` accepts `gate-block` (fails on `block` or `unproven`). The PR body is written from `github.event.pull_request.body` through an `env:` variable to a file with `printf '%s'`, never interpolated into a script. The verdict markdown (`gateMarkdown`) is the first section of the sticky comment; if the gate step failed, the section says why and the rest of the comment is unchanged.

- [ ] **Step 1: Failing tests**: MCP `tools/list` has 22 tools including `gate`; `tools/call gate` on a fixture repo returns a text verdict and structured JSON with `kind: 'gate'`; `registry: true` without `--allow-network` → tool error. Action test: the rendered step for `fail-on: gate-block` exits 1 on a block verdict file and 0 on pass; an invalid `fail-on` still fails loudly.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS, plus `npm run check:server-json`.
- [ ] **Step 5:** Commit `feat(gate): the gate as an MCP tool and first in the pull-request comment`.

### Task 7: Replay the gate on real merged pull requests

**Files:**
- Create: `scripts/gate-replay.mjs` (dev script, not shipped), `docs/gate-replay.md` (results)
- Modify: `packages/explain/src/gate-policy.mjs` (`DEFAULT_POLICY`, only if a rate rule fires)

**Interfaces:**
- Consumes: `gateForRepository`.
- `node scripts/gate-replay.mjs --repo <clone dir> --limit 30` runs the gate with the default policy on the last 30 merged first-parent merges of the default branch (`--range <merge>^1..<merge>`), offline, and prints per-check fire counts and each found item's cite.

- [ ] **Step 1:** Clone (shallow-free, `--filter=blob:none`) 5 public repositories into the plan workspace: `honojs/hono`, `vitejs/vite`, `psf/requests`, `pallets/flask`, `sindresorhus/ky`. Nothing from them is run.
- [ ] **Step 2:** Run the replay on each; write `docs/gate-replay.md`: the repositories and commits, the fire rate per check, and every block-level hit with its cite and a one-line human judgement (real signal / deliberate / false hit).
- [ ] **Step 3:** Apply the spec's rule: a block-level check that fires on more than 5% of replayed merges moves to `warn` in `DEFAULT_POLICY`; update tests that pin the default lists; say each move in `docs/gate-replay.md`.
- [ ] **Step 4:** `node --test packages/conformance/test/gate-policy.test.mjs packages/conformance/test/gate.test.mjs` → PASS.
- [ ] **Step 5:** Commit `test(gate): replay on merged pull requests and the default policy it sets`.

### Task 8: Docs, this repository's own policy, and the checks

**Files:**
- Create: `docs/gate.md` (what it checks, the policy file, each check with its exact signals, the guard per agent with the config it writes, fail-open, the limits: line-based matching, shell parsing is best effort, hook shapes from vendor docs dated 2027-01-01 and not yet checked against live sessions, registry opt-in), `mirofy-gate.json` for this repository (default lists; `allow` entries for this repository's own test fixtures that contain skip markers and suppression comments, each with a because)
- Modify: `README.md` (a section "Gate and Guard" near the top of the command table, one example verdict block, the install one-liner), `SECURITY.md` (registry reads, hook installation writes agent config files, fail-open), `CHANGELOG.md` (entry under `## 2027-01-01`, marked unreleased), `packages/core/README.md`, `packages/core/SKILL.md` (command list), tool counts.
- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** Run `node packages/core/bin/mirofy.mjs gate --range origin/main..HEAD` in this worktree; the branch's own changes must give PASS or only allowed items; fix the repository policy if not, never the detector, unless a real detector bug (then fix with a test).
- [ ] **Step 3:** `npm run check:readme && npm run check:changelog && npm run check:drift && npm run check:diagram && npm run check:size` → all pass (raise size limit ≤1 MB if needed, in the ledger).
- [ ] **Step 4:** Full `npm run check` → exit 0.
- [ ] **Step 5:** Commit `docs(gate): gate and guard, the repository's own policy`.
