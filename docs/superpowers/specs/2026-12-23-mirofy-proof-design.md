# Mirofy Proof: evidence for parallel and agent-written change

Status: approved to build (the owner asked to proceed without further questions, 2026-12-23).
Scope: built on branch `feat/proof`; steps 1 and 2 (Lanes and Proof mode) were pushed and opened as a pull request at the owner's request on 2026-12-23. Nothing is published to npm until the owner asks.

## Intent

AI agents now open about a third of public pull requests, and teams run several agents at once. Three things hurt and no tool answers them with proof:

1. **Two changes that each pass, and break together.** Git catches same-line edits. Nothing catches an import that stops resolving, a cycle, a broken rule or a failing test that exists only in the merged result, before both are merged.
2. **An agent's account of its own change.** Reviewers read a prose summary. They want a receipt: what changed in the architecture, what it reaches, which rules and tests ran, and which claims hold.
3. **What a repository runs by itself, and diagrams that lie.** Agent hooks, editor tasks and CI triggers execute on open or on push; architecture diagrams in READMEs and AI answers drift from the code. Both are trusted without being checked.

Mirofy Proof answers all three with the same rule Mirofy already keeps: no model inside, every statement cited to file, line and commit, and anything unread recorded as a gap. The hard part, and the part nobody ships, is **execution evidence on the merged result**: Lanes builds the merge two changes would produce, scans it, and (when asked) runs the tests each change reaches on each side alone and on the merge, so "breaks only together" is shown, not guessed.

## Goals

- Lanes: for two or more branches, commits or planned scopes, report hub files, same-file overlap, textual conflicts, structural breaks that exist only in the merge, import coupling between the changes, unproven pairs, a merge order and a heads-up note per side.
- Proof mode: with a command the user gives, run it on each side and on the merge and report the outcome matrix with captured output.
- Replay: a benchmark that rebuilds concurrent pull-request pairs from real project history and measures what Lanes and Proof catch beyond a same-file check. It is the gate for calling Lanes the headline.
- Receipts: an MCP server on the 2026-07-28 specification with resources, the viewer served as an MCP App, a `check` tool for structured claims and a `receipt` tool returning the change card.
- Autorun map: every automatic trigger and permission grant in a repository as cited facts, with a map, commit attribution, a hidden-Unicode check, a rule against new triggers, and a pull-request section.
- Verify: grade any Mermaid diagram arrow by arrow against the code, redraw it with verdicts, and fail CI when a committed diagram stops matching.
- PR facts: the pull-request comment gains reach, hotspots touched, red flags, autorun changes and collisions with other open pull requests.

## Non-goals

- No call graph. Claims are about imports, dependency paths, cycles, routes, packages, Compose services and the files that hold them. "X calls Y" stays out of scope and is answered as unproven, never guessed.
- No risk score, grade or percentage that the evidence does not compute. Counts and cited items only.
- No language model in any path.
- No hosted service, no telemetry, no network access except reading git remotes the user points at and, in the replay only, reading public pull-request metadata through the GitHub CLI.

## Anti-goals (failure even if it works)

- Running any command the user did not type. Proof mode runs exactly the commands passed on the command line or in a config file the user wrote. Mirofy never infers `npm test` and runs it.
- Calling a pair "independent" when part of either side could not be read. Unreadable means unproven.
- A Lanes headline without replay numbers behind it. The replay result is published in the docs either way.
- Leaving anything behind: scratch checkouts, worktrees and temporary commits are removed or never referenced by a ref, on success, failure and interruption alike.

## Constraints

- Zero runtime dependencies; Node 20.12 or later; ESM; deterministic output for the same inputs.
- Every reported item carries its citation; gaps are reported, never dropped; rules keep three outcomes (pass, fail, unproven).
- New viewer strings are added to all 12 locales in `packages/core/renderers/shared/i18n.mjs`.
- Every new CLI command is exercised by `scripts/prepublish-guard.mjs` WALK, appears in the CLI usage, has conformance rows whose `testTitle` equals the test title, and README claims stay true under `npm run check:readme`.
- `npm run check` stays green, including the 10 MB size budget; every re-baseline is explained in its commit body.
- Commits are authored as Hasan-Laraib <lxh417bham@gmail.com> with no co-author trailer and no mention of AI tools.
- Git operations that create objects use only dangling objects or temporary refs under `refs/mirofy/tmp/` that are deleted afterwards; the user's branches, index and working tree are never touched.

## Approaches considered

1. **Static only (light path).** Same-file overlap plus import coupling from the graph. Cheap, but it cannot tell a real break from a harmless edge, and it is what the plan called the weak point.
2. **Merge-and-scan.** Build the real merge with `git merge-tree --write-tree`, scan base, each side and the merge, and diff the structural facts. Finds unresolved imports, new cycles and rule failures that exist only together, with no code executed.
3. **Merge-scan-and-run (chosen).** Approach 2 plus opt-in execution of a user-given command on each side and on the merge, scoped to the tests each change reaches. Structural results come for free; execution turns "coupled" into "proven to break together" or "proven fine". This is the hardest path and the one the owner chose.

## Design

### 1. Lanes engine (`packages/explain/src/lanes*.mjs`)

Inputs: two or more refs (`--base` defaults to the merge base of all of them with the default branch), or planned scopes (`--scope name=glob,glob`).

Per side: changed files from the merge base (`diffChanges`), a scan of the side's commit (`withRevisionCheckout`).

Per pair:
- **Text:** `git merge-tree --write-tree --name-only --no-messages A B`; exit 1 means conflicts, and the listed paths are the conflicted files. Same-file overlap is the intersection of changed paths.
- **Merge state:** when the text merge is clean, `git commit-tree <tree> -p A -p B` makes a dangling commit, scanned like any revision. With conflicts, structural merge checks are reported as unproven (the merge does not exist yet), and coupling still runs.
- **Breaks only together:** facts and rule outcomes in the merge compared with each side: imports that resolve on each side but not in the merge, cycles present only in the merge, rules failing only in the merge. Each cites the file and line in the merge commit.
- **Coupling:** the reverse import closure of A's changed files in the merge (reusing `analyseImpact`) intersected with B's changed files, and the converse; each link is a cited chain.
- **Unproven:** files of either side the scan could not analyse, and closures that hit a gap.
- Verdict per pair: `conflict` (text), `breaks-together` (structural or proof), `coupled`, `independent` (only when nothing above and no relevant gap), `unproven`.

Across all sides:
- **Hub files:** files changed by both sides of a pair that appear in at least 20% of the last 200 commits (`readChangeHistory`), named as merge-last or single-owner files.
- **Merge order:** a producer goes before its consumer (A before B when B's changes import A's); ties by fewer changed files first; pairs that conflict or break together are marked "merge one, rebase the other, re-run".
- **Heads-up note per side:** at most 130 words, deterministic template naming the other side's changed files that this side imports or that import this side, with lines.

Planned scopes: no merge exists, so only hub files, overlap of globbed files and coupling at the base are reported.

### 2. Proof mode

`--prove "<command>"` with optional `--setup "<command>"`, `--share <dir>` (repeatable: link a directory such as `node_modules` from the main checkout into each scratch checkout as a junction or symlink) and `--timeout <seconds>` (default 600).

For each side and the merge: a scratch checkout, the shared directories linked, setup run, then the command. `{tests}` in the command expands to the test files the side reaches (from impact), space-separated and shell-quoted; with none reached the run is skipped and reported as such. The outcome matrix per pair is A, B, merge: pass, fail, timeout or skipped, with the exit code and the last 40 lines of output. `breaks-together` by proof means both sides pass and the merge fails.

Commands run with the user's shell and environment, in the scratch directory, never in the user's checkout. The report states exactly which commands ran where.

### 3. Lanes surfaces

- CLI `mirofy lanes <ref> <ref>... [--base ref] [--scope name=globs]... [--prove cmd] [--setup cmd] [--share dir]... [--timeout s] [--format text|json|markdown|html] [--out dir]`.
- HTML: the architecture diagram with each side's changed components tinted in its lane colour, collision edges marked, and a table of pairs; one offline file.
- MCP tools: `lanes` (refs) and `lanes_plan` (scopes).
- The pull-request comment gains a "Collisions with open pull requests" line in phase 5.

### 4. Replay (`packages/benchmark/src/replay*.mjs`, `scripts/replay.mjs`)

- Input: a list of public repositories, each with an optional setup and test command, in `benchmarks/replay/repos.json`.
- For each repository: clone into a scratch folder; list merged pull requests of the last N months through `gh api`; pair those whose open intervals overlapped and whose bases are within the window; fetch `refs/pull/<n>/head`.
- For each pair: run Lanes (and Proof when a test command is configured) on the two heads against their merge base.
- Ground truth: (A) rework signal: the later-merged pull request got commits touching flagged files after the earlier one merged, or the default branch got a commit touching files of both within 7 days of the second merge; (B) proof: the merge fails tests both sides pass; (C) a written hand-review sheet for a sample of 30 flagged pairs.
- Output: JSON results and a one-file HTML report under `benchmarks/replay/results/` (git-ignored), and a summary committed to `docs/replay.md`: pairs examined, same-file flags, extra Lanes flags, how many had each kind of ground truth.
- Safety: dependencies are installed with lifecycle scripts disabled (`npm ci --ignore-scripts` or the configured equivalent); only repositories listed in the file are run.

### 5. Receipts (`packages/mcp`)

- Protocol: answer requests that carry the protocol version, client identity and capabilities in `_meta` (2026-07-28) and keep accepting `initialize` (2024-11-05) for older clients; implement `server/discover`.
- Resources: `resources/list` and `resources/read`, including `ui://mirofy/viewer` (the one-file viewer) declared through `_meta.ui.resourceUri` on tools that return diagrams.
- `check` tool: structured claims, never prose. Kinds: `imports` (file or component A imports B), `depends-on`, `no-path`, `path-exists`, `no-cycle`, `route-exists`, `uses-package`, `service-exists`, `calls` (always unproven, with the reason). Each returns pass, fail or unproven with citations or the gaps that block it. Built on the rule evaluator, which already accepts ad-hoc rules.
- `receipt` tool and `mirofy receipt` command: for the working tree, staged changes or a range: before/after diagram (delta), reach (impact), rules crossed, claims checked, and Proof results when a command is given. Output as Markdown for a pull-request description, JSON, and the viewer page.
- Docs: hook recipes for agents that run a command when a turn ends.

### 6. Autorun map (`packages/scanner/src/adapters/autorun.mjs`)

- Reads: `.claude/settings.json` and `.claude/settings.local.json` (hooks, permissions allow-lists), `.gemini/settings.json`, `.cursor/rules/*.mdc` (alwaysApply), `.mcp.json`, `.vscode/tasks.json` (runOn folderOpen), `.vscode/settings.json` task auto-run settings, `package.json` lifecycle scripts (preinstall, install, postinstall, prepare, and test), `.github/workflows/*.yml` triggers (`pull_request_target`, `workflow_run`, schedules) and their `run` steps, `.devcontainer/devcontainer.json` commands, `.husky/*` and `.githooks/*`, `lefthook.yml`, `.pre-commit-config.yaml`.
- Facts: predicate `runs-automatically` (subject: the file's component, object: `trigger:<kind>`) and `grants-permission`, each with the command text and file and line. Anything the reader cannot parse is a gap.
- Attribution: `git blame --porcelain -L n,n` for each trigger line gives commit, author and date.
- Hidden Unicode: bidirectional controls, zero-width characters and Unicode tag characters (U+E0000 to U+E007F) in instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursor/rules`, `.github/copilot-instructions.md`, skills) reported with file, line and code point.
- Rule kind `no-new-autorun`, adoptable through the existing baseline mechanism.
- CLI `mirofy autorun [dir] [--format ...]`; map view; pull-request section in phase 5.

### 7. Verify (`packages/explain/src/verify*.mjs`)

- Input: a Markdown file (every `mermaid` block) or a `.mmd` file; graph and model of the repository.
- Matching box names to code: exact component id, normalised name (case, separators, plural `s`), path segment, then a mapping file `mirofy-verify.json`; ambiguous or unmatched boxes are unproven with the candidates listed.
- Verdict per arrow: `proven` (a dependency path of at most `--depth` hops, default 1, with the cited chain), `contradicted` (both ends matched, no path in the drawn direction, and no relevant gap), `unproven` (otherwise, with the reason).
- Output: the diagram redrawn with verdict colours, the list of real dependencies between drawn boxes that the diagram omits, JSON, and a badge SVG naming the commit last matched. `--ci` exits non-zero on any contradicted arrow.

### 8. PR facts (`packages/explain/src/pr-report.mjs`, the Action)

- Reach: changed files' reverse closure counts and tests reached (impact), with a collapsed cited list.
- Hotspots touched: changed files in the top 20 of `hotspots`.
- Red flags, each cited, never scored: more than 50 files changed, test files deleted, CI or workflow files edited, new external packages, autorun triggers added or changed, hidden Unicode added.
- Collisions: the Action lists other open pull requests' heads and runs Lanes on the pair; conflicts and breaks-together are listed with their notes.

## Build order

1. Lanes engine and CLI with text, JSON and Markdown output.
2. Proof mode.
3. Replay and its first results (the gate; results decide the README wording).
4. Lanes HTML map and MCP tools.
5. MCP protocol update, resources and MCP App.
6. `check` and `receipt`.
7. Autorun adapter, attribution, hidden Unicode, rule, CLI and map.
8. Verify.
9. PR facts and collisions in the Action.
10. README, docs, conformance, changelog entry (unreleased).
11. Scent: fading marks from what agents did, starting with alarms from reverts and repeated failures (`2026-12-27-scent-design.md`). After steps 8 and 9; no benefit is claimed before its paired study.

Each step lands as local commits on `feat/proof` after an independent review and a green `npm run check`.

## Left to the builder

File names inside packages, internal data shapes, exact wording of user-facing messages (plain, specific, consistent with existing commands), colours within the existing palette, and the choice of repositories for the first replay run (small, popular JavaScript or TypeScript projects with fast test suites).
