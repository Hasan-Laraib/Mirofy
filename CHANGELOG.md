# Changelog

What changed, and why it was worth changing. Newest first.

Entries are dated rather than versioned, because most of what is worth
recording here does not line up with a version bump. Where an entry did ship
as one, it says so. Each one
records the decision, not only the diff — a line that says *what* a commit did
is already in `git log`, and a changelog that repeats it is a second copy of
something nobody was struggling to find.

`npm run check:changelog` fails when code has changed since the newest entry
here. A running record that anyone can forget to run is a record that quietly
stops being one.

---

## 2027-01-02

### Released as 0.18.0: Gate and Guard

`mirofy-cli` 0.18.0 ships Gate and Guard, described just below: `mirofy gate`,
`mirofy guard` with its agent hooks and the pre-push hook, the Action's `gate`,
`registry` and `allow-gate-changes` inputs with `fail-on: gate-block`, and the MCP
`gate` tool. The GitHub Action pins in the README, `docs/github-action.md` and the
example workflows move to v0.18.0, and this repository's own `mirofy-gate.json`
drops the allow entry that covered `action.yml` while its gate step was new.

### Gate and Guard: one policy, checked while the agent edits, at push and on the pull request

`mirofy gate` gives one verdict for a change (the working tree, `--staged`, or
`--range base..head`): `pass`, `block` or `unproven`, under the repository's
`mirofy-gate.json` read from the base side, every reason cited
`file:line@commit` with a one-line fix and the policy line that made it block.
Two detectors are new. **Weakening** reads the diff line by line for a change
that loosens its own checks: skipped or focused tests, removed assertions,
silencers, loosened CI, check scripts, strictness and coverage settings.
**Package reality** reads new npm and PyPI names for look-alikes of 1,384 npm
and 1,013 PyPI well-known names and for names the lockfile does not hold, and,
only with `--registry`, asks the registries whether a name exists or is days
old. That registry read is the only network access, and a name that a private
registry configured in the repository serves is never sent. The existing pull-request facts,
autorun, hidden Unicode, rules and claims are folded in as checks. `mirofy gate
init` drafts the policy's `require` fields from CONTRIBUTING, AGENTS.md and the
pull-request template, each citing its sentence.

`mirofy guard --agent <agent>` is the same policy as a coding agent's pre-edit
and pre-shell hook for six agents, installed with `mirofy guard install` (which
writes the agent's project configuration, merged) and, with `--git`, a
`pre-push` hook that reads the refs git passes it and runs the gate on each range
actually pushed (a new branch from its merge base with the default branch; a
deletion skipped). The hook entry runs `npx -y mirofy-cli@<the installing
version>` by default, so an agent never resolves an older or newer published
version: an older one answers `guard` with an error, which some agents read as a
deny. It fails open by default, because a guard
that stops a session when Mirofy itself breaks gets uninstalled; `guard.failClosed`
reverses that. It does so only for a failure after a valid policy is read: an unknown agent, a bad flag, a missing module or an invalid policy always allow. The hook shapes follow each vendor's documentation as of
2027-01-01 and have not been tried in live sessions; the allow form for `--agent cursor` in
particular needs that check. The MCP server gains a read-only `gate` tool (22
tools), and the Action gains the `gate`, `registry` and `allow-gate-changes`
inputs, `fail-on: gate-block` and the verdict as the comment's first section.

The default levels come from a replay on 150 merged changes of five public
repositories (`docs/gate-replay.md`): `checks-silenced` (14.7%) and
`autorun-added` (22.0%) fired on more than 5% of them and warn by default; the
guard still denies both at edit time. That measures noise on honest changes,
not how many bad changes the gate stops, and no such figure is claimed.

`docs/gate.md` describes every check with its signals, the policy, the guard per
agent and the limits (line-based matching, shell read word by word). This
repository gets its own `mirofy-gate.json`, allowing the skip markers and
silencers its tests and its detector quote, each with a reason; the branch's own
range passes under it, with `--allow-gate-changes` for the commit that adds it.
The `registry` input's description no longer lists the look-alike check, which
is offline. The README, `SECURITY.md`, the npm README, `SKILL.md` and the
example workflows describe all of it, and the README's self-scan figures and
`assets/pipeline.svg` move to 2,361 facts, 387 files and 51 gaps. The skill bundle (`npm run build:skill`) now ships `packages/core/gate`, the gate's page view, which it had refused to build without.

From the final review, before release: the Action's gate step now passes the
`rules` and `baseline` inputs, so a non-default rule file is judged, and a pull
request that empties it is the change editing its own gate; before, the gate
looked at the default path and passed it. The guard protects each agent's hook
file while it holds the guard's entry, for writes, edits (an empty one too),
deletes and shell writes, because an agent that can edit its own hook can turn
the guard off. A workflow change that sets `allow-gate-changes: true`, turns
`gate` or `registry` off, or moves `fail-on` off a failing value, in a step
using this Action, is `ci-loosened`; and the docs say plainly that workflow
files need guarding outside Mirofy, since on `pull_request` the pull request's
own workflow sets the inputs. With `--registry`, a name a private registry
serves is listed as not looked up instead of making the verdict unproven. The
pre-push hook reads `MIROFY_ALLOW_GATE_CHANGES=1`, a policy's `because` reaches
the agent inert, and a guard Edit on a file in the repository cites the file's
line.

## 2027-01-01

### Released as 0.17.0: MCP 2026-07-28 and the pages as an app

`mirofy-cli` 0.17.0 ships the MCP work described just below: the server answers
2026-07-28 requests (`server/discover`, per-request `_meta`) beside 2024-11-05
`initialize`, serves `resources/list` and `resources/read` with the
`ui://mirofy/viewer` page, and, for hosts that support MCP Apps, attaches the
`lanes`, `lanes_plan`, `receipt` and `autorun` pages to those tools' results. It
also carries the minimatch development-dependency update. The GitHub Action pins in
the README, `docs/github-action.md` and the example workflows move to v0.17.0, and
the README and `docs/mcp.md` stop calling the MCP work unreleased.

### MCP 2026-07-28, resources and the viewer as an app

The MCP server now answers MCP 2026-07-28 beside 2024-11-05 from one process. A request that names its version in `params._meta` is served statelessly, with `server/discover`, `resultType`, cache hints and the `-32022` and `-32602` errors; any other is answered as before. The era is decided per request because 2026-07-28 has no handshake to decide it at, and a modern-only server was rejected because clients still on `initialize` would break. What a 2024-11-05 client sees changes only in that `initialize` advertises `resources`, `resources/list` and `resources/read` answer, `server/discover` without `_meta` is `-32602` rather than an unknown method, and a client that advertises MCP Apps gets the page metadata. A modern `initialize` is still answered, since a client that tries both may send one. `server/discover` offers only `2026-07-28`, because a client retrying with `2024-11-05` in `_meta` would be refused again. A modern `tools/list` is cached `private` and the other three cacheable results `public`: the list names the viewer only for a client that can show it, so a shared cache could hand one client another's list.

`resources/list` and `resources/read` serve one resource, `ui://mirofy/viewer`. In a host that supports MCP Apps, `lanes`, `lanes_plan`, `receipt` and `autorun` show the same offline page `--format html` writes. The page travels in the result's `_meta`, never in `content`, so the model reads the same text as without it and is not sent tens to hundreds of kilobytes of markup. Pages over 4 MB are not attached and the text says to use `--format html`. The server renders them rather than the view drawing from JSON, which would be a second renderer to drift from the first. Only `mirofy mcp` can draw pages; the in-repo development host cannot, so it does not name the viewer on its tools.

In `packages/core`, the page building inside the `lanes`, `receipt` and `autorun` commands moved into `buildLanesPage`, `buildReceiptPage` and `buildAutorunPage`, shared by `--format html` and `mirofy mcp`; the commands still write the same files. The prepublish guard's `mcp` probe now sends a `server/discover` and a `resources/read`, and the core drift manifest is re-baselined.

Two limits are accepted for now: drawing a page is synchronous, so the server answers nothing else on that connection meanwhile, and a server killed mid-render can leave a temporary directory. Subscriptions, sampling, elicitation, prompts, the HTTP transport and calls from the view back to the server are not supported. The viewer has not been tried in a shipping MCP Apps host; it was checked against a stand-in host in a browser. `docs/mcp.md` describes all of it.

### Released as 0.16.0: Verify, pull-request facts and Scent

`mirofy-cli` 0.16.0 ships what landed from 2026-12-28 to 2027-01-01 after 0.15.0:
`mirofy verify` and the `verify_diagram` MCP tool (a Mermaid diagram checked arrow
by arrow against the code), the README's `check:diagram`, the pull-request facts in
the GitHub Action's comment (red flags, reach, hotspots touched and collisions with
the other open pull requests, with the `collisions`, `collisions-limit` and
`collisions-seconds` inputs and the `red-flags` and `collisions` outputs), and Scent
phase 1 (`mirofy scent backfill`, `tidy` and `--why`, and the read-only
`scent_smell` MCP tool), all described below. The GitHub Action pins in the README,
`docs/github-action.md` and the example workflows move to v0.16.0.

### Scent phase 1: marks that fade, from reverts

`mirofy scent backfill` reads git history and leaves an alarm on each file of a reverted change, cited by the reverted and the reverting commit. The store is one append-only file in the common git directory, so linked worktrees share it and nothing is committed. `mirofy scent --why <path>` and the read-only MCP tool `scent_smell` show a file's marks, and at half strength those on the files it imports; `mirofy scent tidy` drops the faded ones. The half-life is 30 days, not the 7 the design names for alarms: a revert is rarer and stronger evidence than a failed command, and the first run needs recent history to show. Only reverts are read, because they are evidence already in the repository; hooks come later. It never gates (exit 0 or 2), and no benefit is claimed until a paired study. `docs/scent.md` describes it. The README totals and `assets/pipeline.svg` are re-derived, and the npm README's MCP tool count is updated to twenty-one. A reverted rename marks both names, since the revert restores the old one, and `tidy` keeps records it does not know, because a store is shared by worktrees that may run different versions.

## 2026-12-29

### PR facts hardening

The comment's size loop keeps the shortest render it has seen, so a longer last render can no longer replace a shorter one when nothing fits, and the shortest collisions form shows at most ten conflict lines and counts the rest. Reasons drop the path of any `mirofy-*` scratch directory under the system temp directory, in either slash style and any letter case. The hotspots line prints the window's cutoff date, as `mirofy hotspots` does, instead of `12.months`. The Action's `collisions-limit` check in bash accepts only a whole number with no leading zero, so `08` takes the default page and the facts say why. When `--github-output` cannot be written after the facts were, the log says the facts were written and the outputs were not set. The sample comment in `docs/github-action.md` is a real render.

### PR facts documentation

`docs/github-action.md` describes the four new sections (red flags, collisions, reach, hotspots touched), the three inputs and two outputs, the trust model for other pull requests' text, a step that gates on the outputs for those who want one, and the local `pr-facts` run; the sample comment shows them. It states what the step needs: git 2.29 or later on a self-hosted runner (`--no-write-fetch-head`), and that the fetch has no timeout of its own because a composite step cannot set `timeout-minutes`, so the job's timeout is the bound. The README names the sections in one paragraph. The size budget in `scripts/check-size-budget.mjs` goes from 11 MB to 12 MB: main measured 10.88 MB, and the facts' source, tests and fixtures bring the tree to 11.12 MB. That is reviewed source, not build output, which is what the gate exists to catch. No behaviour change.

### The Action posts red flags, collisions, reach and hotspots

`action.yml` gains a `Gather PR facts` step after the architecture delta. It lists the open pull requests into the same base with `gh api` (one page, the most recently updated first, two more than the limit so a cut list is seen), turns that list into `refs/pull/<n>/head` refspecs with `pr-facts.mjs --refspecs`, and fetches those heads from the base repository with no destination, so the commits arrive and no ref is written; a fork's head comes from the same place. It then runs `pr-facts.mjs` with the base branch name, so a pull request into another base is skipped with its reason, and the report step reads the facts with `--facts`. The facts file goes into the workflow artifact. New inputs `collisions` (default `true`), `collisions-limit` (20) and `collisions-seconds` (300); new outputs `red-flags` and `collisions`, counts a caller may gate on in a step of their own. The Action has no gate on them: collisions change as strangers push.

The step cannot fail the job. Not a pull request, `collisions` off, an empty token (a fork's run gets no secrets), no `gh`, a shallow clone, a token that may not list pull requests (HTTP 403) and a failed listing are each a stated reason in the facts; a failed fetch leaves each missing head named as not compared, and a helper that wrote nothing is said in the comment as not gathered. The token reaches `gh` only through `GH_TOKEN`, which is unset once the listing is done, every workflow value reaches the script through its environment, and `gh`'s stderr is only searched for the 403, then deleted, never shown. The fetch fetches no submodule and never prompts for credentials. The step is marked `continue-on-error`, so even a step that dies leaves the report to say the facts were not gathered. The fork-safe read-only workflow and this repository's own workflow gain `pull-requests: read`, which is enough to list; `examples/workflows/mirofy-pr.yml` spells out the three inputs. `SECURITY.md` now says the Action, not the CLI, is what makes those requests.

### pr-facts and pr-report --facts

`packages/explain/bin/pr-facts.mjs` writes the pull-request facts the Action posts, and `pr-report --facts <file>` puts them in the comment. It is a helper beside `pr-report.mjs`, not a `mirofy` command. It takes a repository, a base and a head, and the list of open pull requests the Action fetched; it reaches no network. `--refspecs` turns that list into the `refs/pull/<n>/head` refspecs to fetch, and prints nothing when the file or the limit cannot be read, so the facts step states why collisions were not compared. `--base-ref` is the branch name the listed pull requests must target.

The file is written whole or not at all, with every character that could reorder or hide text escaped. The step outputs are two integers and one absolute path, each on one line, and a path that holds a line break is refused, so no value can forge another output. stderr holds counts only, because titles, branch names and paths come from people who are not the reader. It exits 0 whenever the facts were written, however many parts could not be checked, and 2 when it could not run. Given `--facts` and no readable facts file, `pr-report` says `PR facts were not gathered` and why; without `--facts` the comment is unchanged.

### Red flags, collisions, reach and hotspots in the pull-request comment

`prFactsSections` in `packages/explain/src/pr-facts-view.mjs` turns the pull-request facts into four sections of the comment `pr-report.mjs` builds, after the rules and before the drift: red flags, each with its cited items in a collapsed list; collisions with other open pull requests, conflicts and breaks-together first with the Lanes findings, a heads-up and the Lanes note, the rest collapsed, and every pull request not compared named with its reason; reach, with the files and tests reached by imports; and the base's hotspots this change touches, by rank. The summary line gains one entry per section and the footer says none of them fails a build. A part that could not be gathered says why, in its section and in the summary, and `factsUnreadable` says so for a facts file that could not be read. Given no sections, the comment is what it was, byte for byte.

Everything another pull request supplies is shown inert. Branch names, logins, paths and commands are code spans; titles, reasons and notes are escaped prose cut at 500 characters, which cannot ping, open a link, inject HTML or hide a character. A pull-request number is a code span, and a number, `GH-` reference or URL inside a title is broken with a joiner, because a bot comment that names `#34` posts a cross-reference into #34's timeline. A pull request the API listed twice was compared once, so its second listing is shown in its own list and not counted as one left out. Every list is cut to keep the comment under GitHub's limit, with the counts, the reasons and a pointer to `pr-facts.json` kept, and every collapsed list is closed. The files and links behind one collision are cut with the rest, so a pull request that shares thousands of files with this one cannot shorten the whole comment; in the shortest form every conflict and breaks-together keeps one line, and the reasons pull requests were not compared are grouped with how many each holds.

### Collisions with open pull requests

`collisionsForRepository` in `packages/explain/src/pr-collisions.mjs` compares this pull request with each other open pull request into the same base, through Lanes: the two heads as they would land on the base, and the merge git builds for the two, so a pair reads as a conflict, breaks together, coupled, unproven or independent, with the Lanes pair kept as its evidence. Conflicts and breaks-together come first. `prFactsForRepository` now fills its collisions part this way, under the base's rule file, with one scan cache for the run: the base and this head are scanned once, and each other pull request costs its own scan and one merge.

The list of open pull requests is given as data, in the REST API's shape; the package reaches no network, and nothing yet lists the pull requests or fetches their heads: a later step does that. The most recently updated are compared, ties by the higher number, up to a count limit (20 by default, at most 50), and a longer list says it was cut. A time budget (300 seconds by default) is read after each pair, so a pair already running finishes, and every pull request left is named as not compared with the budget as the reason. The budget is an input and the tests drive the clock, so the same budget outcome gives the same facts.

Every way a comparison cannot happen is a stated reason, never an omission: switched off, a gap the caller states, a budget that is not a whole number in range, a shallow clone (never a row of "independent"), no list, a list that is not an array, an entry with no number or no head commit, one listed twice (the most recently updated is kept), one into another base, a head this clone does not hold, a head that is this pull request's own, or a pair Lanes could not compare. Each comparison keeps Lanes' note for the other pull request and the count of acknowledged gaps behind it. No ref is written: the heads are compared by commit and the merges are dangling commits. Titles, logins and branch names stay raw in the data; the renderers make them inert.

### Reach and hotspots touched for a pull request

`prFactsForRepository` in `packages/explain/src/pr-facts-repo.mjs` now gathers what a change reaches by imports and which of the base's top 20 hotspots it changes, and joins them with the red flags into one facts object. Reach lists the files and tests the change reaches, each cited by the first link of its chain, with its gaps. Hotspots touched are named by rank and revision count only: the ranking is read in a temporary checkout of the base, so the pull request's own commits cannot make its files hotspots, and no score or factor is copied out. A shallow clone says so, as a gap.

The base's rule file judges every section. It is read from the base commit and handed to the scan as a file outside the repository, so a pull request that loosens, deletes or breaks its own rules is still measured by the rules it is merging into. Each part is caught on its own: one that fails becomes `{checked: false, reason}` and the others are kept as they were. Collisions arrive in a later step and say so until then.

A stated reason never carries the scratch path of the copied rule file: it names the rule file instead, and the scratch directory is also removed if the run is interrupted. When the base is its own merge base, one temporary checkout serves the hotspot ranking and the base's trigger read.

### Red flags for a pull request

`packages/explain/src/pr-facts.mjs` computes six red flags for a change, each a list of cited items and never a score: more than 50 files changed, test files deleted, CI or workflow files edited, new external packages, automatic triggers added or changed, and hidden Unicode added. The change set is read from the merge base, so the base's later commits never count as this change.

Nothing a pull request can edit decides what counts. Test files are matched by the default test patterns, CI files by a fixed list of paths (`CI_GLOBS`), and the file threshold is a constant. A rename is not a deleted test, and a renamed or moved workflow is still CI edited. Packages are read from `package.json` only, and a changed manifest of another ecosystem (`go.mod`, `Cargo.toml`, `requirements.txt` and the like) is listed on that flag as changed and not read, so the gap is said rather than hidden. Triggers and hidden Unicode are compared with the base by counting equal keys, so a changed command is a new trigger and a moved line is not. If the autorun reader cannot run, its two flags say why and the other four still answer.

A file that could not be read is a gap, never a clean answer: a `package.json` that is not valid JSON, or an autorun file that is too large or unreadable, is listed on the flag with its side; at the head, on a file the change touched, with nothing found, the flag is unchecked and says which path; a gap at the base, or on a file the change left alone, is only listed.

`packages/explain/src/pr-facts-repo.mjs` reads the inputs: the diff, `package.json` on each side from git, and the autorun reader on each side, in a temporary checkout unless the head is the checked-out commit. Item text such as paths and commands stays raw in the data; the renderers make it inert.

### README: the first screen shows what each command proves

The README opened with a tagline about diagrams and a picture, and a reader had to scroll past the install notes, the reader list and the pipeline to learn that Mirofy checks diagrams, claims, branches and instruction files. The first screen now says what it is for: proof, not prose, for code that agents and teammates write, every statement cited and anything unread a gap that never passes.

Below the tagline and the unchanged badges, a terminal block shows four commands, `verify`, `claims`, `lanes` and `autorun`, each run with `--ci` in a small repository with three source files, built for the purpose: a diagram arrow drawn backwards, a claim that one layer never reaches another, two branches that break only once merged, and tag characters hidden in an instruction file. The output is what the CLI printed, cut where marked with `…`; nothing in it is written by hand. A table follows with one row per command: the question it answers, and whether and when it exits 1 in CI.

Then Mirofy's own core packages as a Mermaid diagram (8 boxes, 11 arrows, each drawn from a relationship in the model the self-scan derives and each proven by `mirofy verify`). The hero picture moved below the 60-second start. "What it does that a diagram tool doesn't" moved up to follow "What it is", its subsections are reordered to match the table, and each opens with the question it answers in one bold line. The MCP subsection lists its tools as bullets; the receipt's full list of `--ci` cases moved to the receipt subsection. Product names of coding agents were removed from both READMEs in favour of "coding agents". No number, claim or command changed meaning.

`packages/core/README.md`, the npm page, gets the same tagline and a short "What it checks" block for `verify`, `claims`, `receipt`, `lanes` and `autorun`, each command checked against `--help` by `check:readme` as before. `scripts/core-manifest.json` is re-baselined for that file and nothing else.

`npm run check:diagram` runs `mirofy verify README.md . --ci` and is part of `npm run check`, after `check:readme`, so CI fails on every pull request and every push to `main` where the code contradicts an arrow of the README's own diagram. An arrow that becomes unproven (a renamed package, an unread file in the way) does not fail it: `--ci` fails only on a contradiction.


### Lanes options for comparing pull requests

`lanesForRepository` in `packages/explain/src/lanes-repo.mjs` takes three options, so a caller can run Lanes on one head against each open pull request. `names` gives each ref a display name (one per ref, unique, not empty; refused for planned scopes), so a pair reads `this pull request` and `#34` where it read a sha; a lane keeps its `ref` and `sha`. `rulesPath` is passed to every scan, so one rule file, kept outside the repository, judges every lane and every merge and a lane that deletes or loosens a rule cannot hide what breaks only together. `scans` is a caller's `Map` of scans by commit, used in place of a fresh one, so the base and a repeated lane are scanned once across calls. `pairFindings` in `lanes-view.mjs` is exported. The shared cache is keyed by absolute directory, absolute `rulesPath` and commit together, so a scan made under one rule file is never served to a call using another; the warnings a scan produced (a temporary checkout that could not be removed) are kept with it and replayed to each caller, and a scan that fails is dropped from the cache. Every option defaults to today's behaviour; `mirofy lanes` is unchanged.

## 2026-12-28

### Verify: fixes from the branch review

`mirofy verify` no longer calls an arrow contradicted over code the scan did not follow. Besides what the claims engine now counts (above), `verifyDiagram` takes the scan's unresolved imports (`readWorkingSide`'s `unresolved`, passed by `verifyForRepository`) and hands them to `checkClaims`: each one, but a workspace package imported by name, in a component the arrow's tail reaches is a gap at its line, so a bare name no manifest declares holds a contradiction back as an alias does. `--model`/`--graph` and `verify_diagram` have no such list and rely on the engine's reading of the facts.

A mermaid fence inside a block quote, or indented four spaces or more as in a list item (which GitHub draws), was skipped without a word; each is now a file gap naming its line (`verify-source.mjs`, found by one walk of the line), so the status cannot be `matches`, and a file with no other block says where the unread ones are when it exits 2. A line that goes on after an `accDescr` block is unread, never counted as display.

`--out` and `--badge` refuse the rule file the command reads (`architecture-rules.json` or `--rules`, present or not) and anything inside `.git`, with exit 2, and are written both or neither (`writeOutputs` in `packages/explain/src/verify-repo.mjs`): each to a temporary file beside its target, renamed into place once both are written, and a failed rename puts back what an earlier one replaced. Because they are renamed into place, a symbolic link at the `--out` or `--badge` path is replaced by a regular file rather than written through. The text report writes details and reasons as they read, `"` and `\` kept, with controls (a newline included) and bidirectional characters escaped (`terminalText`), where it used to show `\"` throughout; labels stay JSON-quoted. The `--out` summary line names the file relative to the directory, where it printed the absolute path. `docs/verify.md` no longer suggests committing a `matches @<sha7>` badge, whose bytes change with every commit.

An unresolved import that holds an arrow back is shown as such in the text and Markdown evidence (`src/util/a.ts:1 import "@/api/routes" not resolved`) instead of under its file's path as an unread file; the JSON keeps the gap as the claims engine gives it. The counts say lines and files apart: `counts.fileGaps` is new in the JSON, and the text and Markdown summaries say `line(s) not read` and `file gap(s)`, where a report listing a file gap used to end `0 not read`.

### Claims: a path between components waits on what no reader followed

A component `path-exists` or `no-path` claim, and `no-cycle`, said "No unread file could hide one" while a component owned a `.vue`, `.svelte`, `.astro` or `.mdx` file: `uses-package` already counted those as unread source, but the walk between components did not, so `mirofy verify` called `util --> api` contradicted when a `.vue` file in the util directory imported the api routes. The same answer came over an import the scan recorded as a package that names none: a path alias (`@/api/routes`, `~/api/routes`), a subpath import (`#lib/x`) or a path it could not resolve. `checkClaims` in `packages/explain/src/claims.mjs` now holds those answers back as unproven, naming each file no reader opens that a component owns and each such import at its line; a `file:` walk counts the unresolved imports in its reach. A file no component owns lies on no path between two, so it changes nothing, and a gap the caller passes that the scan finds again is named once.

Only the components the claim's tail reaches count (for `no-cycle`, those `among` reaches), the tail included: a hidden import can only add an edge out of a component already reached, so a `.vue` file or an alias anywhere else cannot open the path. Counted repository-wide, one template-only `.vue` file that nothing reaches held back every contradiction, and `mirofy verify --ci` could never fail in a Vue, Svelte, Astro or MDX repository. `checkClaims` also takes `unresolved`, a scan side's list of imports it did not resolve, scoped the same way. `mirofy assert`'s `no-cycles` and `no-path` rules do not yet wait on unread component source or unresolved imports, so in such a repository `assert` can pass where `claims` answers unproven.

### Verify documentation

`docs/verify.md` describes `mirofy verify` as built: what it reads (fences, `.mmd`, front matter, display lines, and the links and diagram kinds it does not), arrows as dependency claims, the matching order (mapping file, exact id, normalised name, path segment) and the `mirofy-verify.json` format with `null` for a box outside the code, every verdict with its reason, the dependencies a diagram leaves out, the four output formats with `--block`, `--badge` and `--out`, the exit codes, the files an output refuses to overwrite, why an uncommitted badge makes the next run cite `working-tree`, how diagram text is escaped, a GitHub Actions step that fails a pull request on a contradicted arrow, `verify_diagram` over MCP, and the limits: imports are not calls, only flowchart and graph diagrams are checked, and several candidates are never reduced to one. The README links it from the verify section. No behaviour change.

### verify_diagram over MCP

The `verify_diagram` tool in `packages/mcp` checks Mermaid text an agent sends against the scan the session already holds, with the arrow semantics of `mirofy verify`: `mermaid` (up to 200,000 characters, one diagram or, with `markdown`, a Markdown file's mermaid blocks), an optional `depth` (1 to 64) and an optional `mapping` of box to component id or null. It answers the text report and the JSON report, both with every label, id and link text escaped, so a diagram that carries an escape sequence, a bidi override or a quote meant to close a node cannot reach the reader raw. It is read-only: nothing is written and nothing is run. A command argument and any unknown argument are refused before anything else, a session without an evidence graph is a tool error rather than an answer of unproven arrows, and a mapping naming a component the model does not hold is refused by key, as the mapping file is. The tool takes Mermaid text and not a path, so an agent cannot point it at a file it was not given. Conformance row 6.117; the README totals move to 188 rows, 166 proved, and the MCP tool count to 20.

### Mermaid import reads every link, with its line

`importMermaid` now also returns `flow`, the positional read of a flowchart or graph that `mirofy verify` will judge: every node with the line it first appears on, every link with its line, its kind (directed, undirected or bidirectional) and the link as written, the direction from the header, and subgraphs nested with the nodes directly inside each. `flow` is `null` for sequence and state diagrams.

It also fixes what `mirofy import mermaid` dropped without saying so. A chain (`a --> b --> c`) and an `&` group (`d & e --> f & g`) used to keep only the first connection; each now gives one connection per pair. `<-->` was read through a mangled left id and `-.-` was a gap; undirected and bidirectional links are now connections, as `---` already was. An arrow inside a quoted label (`A["x --> y"] --> B`) cut the line in half and no longer does. `--x` and `--o` stay gaps with their line, while `a-->x` and `a-->o` are still an edge to a node called `x` or `o`. Text after a bare id (`a b --> c`) used to be read as the id `a`; the line is now a gap, as is a line whose node cannot be read (`A[it"s] --> B`), which used to vanish. A line with one unreadable end is a gap that records no half-read node. A multi-line accessibility description (`accDescr {` up to the line holding `}`) used to turn each line of its prose into a node and its `}` into a gap; its lines are now display text, listed in `flow.display`, with no node and no gap. An opener never closed is read as before, and single-line `accTitle:` and `accDescr:` are unchanged. `document` keeps its schema and every `[1.13]` test passes unchanged.

The reader is a character scanner and not one regular expression: a single expression splits at the first arrow it meets, which is exactly what loses the later ends of a chain and breaks quoted text, while a scanner can skip text inside quotes and node shapes and then try each link family, longest first, at every other position. Conformance row 6.112; the README totals move to 183 rows, 161 proved.

Fixed after the branch review: a statement may end with one `;` outside quotes and node shapes, the canonical `graph TD;` / `A-->B;` style, which read as nothing at all, and `A --> B ;` is an edge again rather than a gap. `&` groups are bounded, since a 27 KB line of them drew nine million links and 120 KB ran Node out of memory: a line that would draw more than 1,000 links (`MAX_LINE_LINKS`) is a gap saying how many, and once a diagram holds 20,000 (`MAX_DIAGRAM_LINKS`) every later line with a link is a gap; the count is taken before any endpoint is read. A shaped node whose id holds a space (`x --> evil stuff["y"]`) is a gap, as `a b --> c` already was, and text after the `}` that closes an `accDescr` block (`accDescr { x } --> api`) is a gap rather than display text that dropped the arrow. A node line whose `"` count is odd, or whose label holds quotes other than one quoted string (`x["a\"q"] --> y["b"]`), is a gap: it was read as one box whose label swallowed the link.

### Diagram blocks and box matching for verify

`verify-source` reads the Mermaid blocks of a file with the line each starts on, so an arrow can be cited as `<file>:<line>`: a Markdown file gives every fenced block whose info string begins `mermaid` (backtick or tilde fences of at most three spaces of indent, the closer at least as long as the opener, list indentation removed, front matter blanked with line numbers kept), a `.mmd` or `.mermaid` file is one block from line 1, and any other extension is refused. Every fence is tracked, so a mermaid fence quoted inside a `js` block is not a diagram. A fence never closed is read to the end of the file and reported as a gap.

`verify-match` matches each box to a component by the mapping file first (an explicit statement beats an inferred one), then the exact component id, then the normalised name, then a segment of the component's directory. The first rule that finds anything decides; two or more components by that rule is `ambiguous` with every candidate listed, none is `unmatched`, and a box the mapping sets to `null` is `outside` the code. Matching guesses nothing between candidates, because a wrong guess would turn an arrow into a verdict about the wrong module. A mapping file with an unknown field, another schema version, a value that is not a component id or null, or a component the model does not hold is refused by key. Both modules are linear in the input. Conformance row 6.113; the README totals move to 184 rows, 162 proved.

### Verify: arrows proven, contradicted or unproven

`verify` reads each arrow of a Mermaid flowchart as a dependency claim: `A --> B` says the component under box A depends on the component under box B, through a path of imports or model relationships. `verifyDiagram` in `packages/explain/src/verify.mjs` matches the boxes of every block and judges each arrow through the claims engine's own `path-exists`, two claims per distinct pair of components (one bounded by `--depth`, default 1, at most 64, and one unbounded), sent in sets of at most 200. An arrow is proven when a path exists within `--depth` hops, with the chain and one citation per hop. It is contradicted only when both boxes match a component, no path exists at any length, and no unread file in reach could hide one; a third claim then looks the other way, so an arrow drawn backwards names the path that does exist, with its citations. A contradiction that rests on an acknowledged gap says how many. Every other arrow is unproven with its reason: a box that matches no component (`unmatched`) or several (`ambiguous`, every candidate listed), both boxes on one component (`same-component`), a path only longer than `--depth` (`indirect`, which also names any unread file that could hide a path within `--depth`), unread files that block the answer (`blocked`, each named), or a component id a claim would read as a selector or refuse, such as one beginning `label:` (`unselectable`, never sent as a claim). An arrow with one box unmatched and the other ambiguous still lists the ambiguous box's candidates.

A path longer than `--depth` is unproven rather than contradicted: the arrow draws a direct dependency and the code holds an indirect one, which is neither what the diagram says nor its opposite. Undirected links (`---`, `-.-`, `===`, `~~~`) and bidirectional ones (`<-->`) state no direction, so they are listed as not a dependency arrow and never judged, as are arrows touching a box the mapping file places outside the code. The report also lists what the diagram leaves out: each model relationship between two drawn components that no directed arrow shows, with its citations. Every block is reported with its starting line; a block that is not a flowchart or graph is not checkable, lines the importer cannot read are unread lines cited at their file line, and styling lines (`style`, `classDef`, `class`, `linkStyle`, `click`, `accTitle`, `accDescr`) are counted as display. The status is contradicted when any arrow is, matches only when every judged arrow is proven and nothing went unread, and unproven otherwise. A Markdown file with no mermaid block is refused. `MAX_HOPS` is now exported from `claims.mjs`. Conformance row 6.114; the README totals move to 185 rows, 163 proved.

### Verify output: text, Markdown, the redrawn diagram and the badge

`verify-view` turns a verify report into four outputs, each a pure function of the report. The text lists every arrow with its verdict, its diagram line (`docs/architecture.md:9`) and its code citations, then the links not judged, the dependencies the diagram leaves out and the lines not read. The Markdown starts with a marker, draws each checkable block again in a `mermaid` fence and gives a table of arrows; it is fitted to the pull-request body limit by shrinking the rows per block, never by dropping the counts or the claim. The Mermaid output redraws one block with the diagram's own node ids, shapes and subgraphs, labels each arrow with a glyph and a word (`✓ proven`, `✗ contradicted`, `? unproven`, `not judged`), colours it from the viewer's palette, and adds each omitted dependency as a dashed `+ omitted` arrow; the importer reads the result back to the same boxes. The badge is an SVG naming the commit last matched, or how many arrows are contradicted, in the same bytes for the same report.

A label, a node id, link text and a source path come from a repository, so every format escapes them its own way. In Mermaid a label is entity-escaped inside its quotes, controls become `#<decimal>;`, invisible and bidirectional characters are written `\u{XXXX}`, a backtick becomes `#96;`, and a comment line percent-encodes `%`, `{` and `}`; braces in a label are entity-escaped too, and a node whose id the flow lexer reads as a keyword (`click`, `accDescr`, `href`, `call`, `class` and the like, in any case) is renamed, because `accDescr {` opens a description that the first `}` closes. No emitted line starts with `click`, `style` or `classDef`, and `%%{` appears nowhere. `escapeMermaid` and the id rules moved to `packages/import/src/mermaid-syntax.mjs` because the import package ships and the export package does not; the Mermaid export imports them back and writes what it wrote before. Conformance row 6.115; the README totals move to 186 rows, 164 proved.

### mirofy verify

`mirofy verify <diagram.md|diagram.mmd> [directory]` checks each arrow of a Mermaid flowchart against the code and prints every arrow with its verdict, its diagram line and its code citations. It scans the working tree in place (`readWorkingSide` in `packages/explain/src/impact-repo.mjs`, through the scan path impact and receipt already share), because a diagram is read against the code in front of its reader. Citations name the HEAD commit when the tree differs from it only in the files the command reads or writes (the diagram, the mapping file, `--out`, `--badge`), none of which is code; any other change and they say `working-tree`, so a citation never names a commit that does not hold the line it cites. `--model` and `--graph` check against an existing scan instead, as `mirofy claims` does. `--format text|json|markdown|mermaid` chooses the output, `--block n` the block `mermaid` redraws, `--out` a file for it, and `--badge` writes the SVG badge whatever the format. Files are written only once the report and every output are complete, and the same tree gives the same bytes. `--ci` exits 1 on a contradicted arrow and only then: an unproven arrow is a question the code cannot answer, not a failure. Every input it cannot read (a missing, unreadable or unsupported file, a Markdown file with no mermaid block, a stale mapping, a `--rules` file named but missing, a depth outside 1 to 64, a block that is not checkable, a directory that is not a repository with a commit and no `--model`) exits 2 with the reason and writes nothing, and so does a place it cannot write: both parents are created before either file is written, so a failed write is never a stack trace that `--ci` would read as a contradiction. Because its own files do not count as changes, `--out` and `--badge` are refused over a file the scan reads (source an import reader opens, a package manifest, a Compose file, or any file a reader, fact or gap of the scan names), over the diagram, over the mapping file and over each other. A diagram outside the scanned directory is cited by its path from the working directory, never by a home path.

A path, a mapping key or a diagram name in an error message is the caller's input, so it is now written through `inert()`: JSON-quoted, with C1 controls and bidirectional characters escaped, and the CLI passes every message through one last pass that writes any remaining control character as `\uXXXX`. The messages of `diagramKind`, the mapping reader and the no-block refusal change form accordingly (`verify: "notes.txt" is not a Markdown or Mermaid file`, `verify: the mapping file "mirofy-verify.json": ...`). The publish guard walks `verify` from the tarball in every format, with `--ci` and the badge, and against the scan `map` wrote. The CLI's one new module-loading site is one more computed import the self-scan records as a gap, so the README figures move to 2,117 facts, 44 gaps and 1,218 imports of Node builtins, and pipeline.svg to 2,117 facts and 44 gaps. Conformance row 6.116; the README totals move to 187 rows, 165 proved.

---

## 2026-12-27

### Released as 0.15.0: the autorun map

`mirofy-cli` 0.15.0 ships what landed on 2026-12-27 after 0.14.0: `mirofy autorun`
in text, JSON, Markdown and HTML and the `autorun` MCP tool, hidden Unicode in
agent instruction files with `--ci`, the `no-new-autorun` rule through the
baseline, `scan --autorun` and `map --autorun`, and the autorun documentation,
all described below. The GitHub Action pins in the README,
`docs/github-action.md` and the example workflows move to v0.15.0.

### Autorun follow-up: C1 controls, every JSON that carries a command, unproven gaps, session helpers, emoji

A scoped re-review found five things. `inert()` and `inertJson` in `packages/explain/src/autorun.mjs` left DEL and the C1 controls raw, because `JSON.stringify` escapes only C0; U+009B is an 8-bit CSI that some terminals obey as ESC [ is. Both now write them as JSON `\u009b` escapes, and the receipt text's plain test and control pattern (`packages/explain/src/receipt-view.mjs`) include them. The JSON of `mirofy assert --format json`, `mirofy receipt --format json` and the second item of the MCP `assert` and `receipt` tools carried an autorun violation's command raw; all four now go through `inertJson` and still parse back to the same value. An unproven `no-new-autorun` result in SARIF took its related locations from the scan's gaps, which no longer hold autorun's, so it listed none; an unproven result now carries its own outstanding gaps as `gaps` (`packages/explain/src/assert.mjs`) and SARIF uses them. The session commands read from the permission-carrying agent settings files add `awsAuthRefresh`, `awsCredentialExport` and `otelHeadersHelper` beside `apiKeyHelper`, decided before release for the same reason as the rest of that list.

The earlier escaping made the pull-request report and receipt print an emoji name as `warn⚠\u{FE0F}` for users who never use autorun. Outside the autorun rows, `visibleKeepingEmoji` keeps U+FE0E, U+FE0F and a joiner between two pictographs (`👩‍💻`); bidi controls, tag characters and every other zero-width character are still spelled out, and the autorun map escapes everything as before. `clip` in `packages/explain/src/pr-report.mjs` now cuts before it escapes, and drops a half-cut escape from a value escaped earlier. packages/core drift re-baselined for `packages/core/bin/mirofy.mjs` (the receipt JSON).

### Autorun names, and what its documentation says about the walk

The autorun reader named its settings readers after products (a settings-file list, a reader option, three dispatch kinds and a function); they are now named for what the file carries: `PERMISSION_SETTINGS`, `readAgentSettings(r, root, { permissions })`, the kinds `agent-settings`, `agent-settings-with-servers` and `rule`, and `readRuleFrontMatter`. Paths the reader opens keep their names. The doc comment on `linkState` described another method and now says what it returns. No behaviour change.

`docs/autorun.md` and the comment on `isInstructionFile` in `packages/scanner/src/hidden-unicode.mjs` said instruction files are searched "at any depth"; they now say which directories the walk enters (every one but a dot directory, `node_modules`, `coverage`, `preview` and `scan`, plus `.cursor/rules`, `.github/instructions` and the dot directory of agent settings, each by its own pattern). The paragraph on `pull_request_target` and `workflow_run` said the tool links GitHub's pages, which no output does; the page that links them is the documentation. The bullet on links now says which links are a gap and that a linked directory the walk meets elsewhere is neither entered nor reported, and why it is left so. No packages/core change.

### Autorun reads what it skipped, and says what it cannot read

The final review found commands that run with nothing on the map and no gap, the class of the `- parallel:` step fixed earlier today. An agent hook entry with neither `command` nor `prompt` is now a gap at its line. Lefthook's `<hook>.scripts.<file>` (lefthook runs `.lefthook/<hook>/<file>`, through `runner` when one is named) and a job's `script:` are read as git-hook triggers naming that path; a job with neither `run` nor `script`, such as one holding a `group` of jobs, is a gap. In `packages/scanner/src/yaml-lines.mjs` a `...` document-end marker dropped whatever followed it; content after one is now a `second document` gap, as after a second `---`.

The key lists are wider, decided before release because a kind or key added after a baseline is adopted turns into new violations on it: the install lane adds `prepublish`, `preprepare` and `postprepare` (a bare `npm install` runs all three in the package root); the on-request lane adds `pretest` and `posttest` beside `test`; and .claude/settings.json and .claude/settings.local.json add `statusLine.command` and `apiKeyHelper`, commands a session runs while it is open, in the agent lane as `trigger:agent-session-command`. An empty or comment-only JSON file (a .vscode/settings.json an editor created and never filled) was a syntax-error gap; `packages/scanner/src/jsonc-lines.mjs` now marks an input with no value at all, and autorun reads it as an empty object. `docs/autorun.md` lists the new keys and gaps. No packages/core change.

### Autorun text is inert in every output, and its gaps stay with its rule

A final review fed one hostile repository through every output: an escape sequence, a right-to-left override and tag characters in a hook command, an install script, a JSON key and a file name. Text and Markdown already escaped them; the rest did not. `JSON.stringify` leaves U+202E and tag characters as they are, so `mirofy autorun --format json` and the second item of the MCP `autorun` answer carried them raw: both now go through `inertJson` in `packages/explain/src/autorun.mjs`, which writes every invisible character as a JSON `\uXXXX` escape, so the JSON parses back to the same report. A gap reason built from a repository key (`hooks.<event>`, `jobs.<id>`, `mcpServers.<name>`, a dev-container command name, a lefthook command, a repeated YAML key) printed the key raw; a key that is not only letters, digits, `_` and `-` is now JSON-quoted with invisible characters spelled out, and an "at line" inside a quoted key no longer moves the gap's line. The `no-new-autorun` fingerprint kept control and bidi characters and was printed raw by `assert`, the pull-request report, SARIF and the baseline file; `normaliseAutorunText` now writes them as `\u{XXXX}`, decided before release because baselines keep fingerprints. The autorun page boxed invisible characters but passed an escape character through; it now boxes control characters too. The receipt text and the Markdown helpers (`packages/explain/src/receipt-view.mjs`, `packages/explain/src/pr-report.mjs`) quoted a path with a control character but let an invisible one through, and `assert` text and SARIF printed an autorun violation's evidence path raw; all now escape them.

Autorun gaps reached `mirofy explain` and the MCP query tools: after an autorun scan every answer said INCOMPLETE and listed the first five, though only `no-new-autorun` is meant to read them. `incompletenessFor` and the `gaps` query in `packages/explain/src/query.mjs` now leave them out. The scanner now holds the invisible-character pattern (`packages/scanner/src/hidden-unicode.mjs`) so its gap reasons can use it; explain re-exports it. A default scan is byte-identical. The README's scan of this repository is re-derived (2,066 facts across 342 files): the scanner's new import moved the cited-file count just past the check's 10% tolerance. packages/core drift re-baselined for `packages/core/bin/mirofy.mjs` (the JSON output) and `packages/core/autorun/autorun-view.mjs` (control characters boxed).

### Autorun documentation

`docs/autorun.md` says what `mirofy autorun` reads (every file, the lane it fills and the line it cites), what it never reads and why (`node_modules`, files git ignores, links, composite actions, a root `.devcontainer.json`, `core.hooksPath`), the seven lanes, that its rows are facts with no score, the gaps, attribution, the hidden Unicode it finds, the rule `no-new-autorun` with its fingerprint and how to adopt it, the MCP tool, and the `autorun` section of the evidence graph. The README links it from the autorun section and from the rules section. The row and proof totals were re-derived from `packages/conformance/src/matrix.mjs` and had not drifted (182 rows, 160 proved, 181 with a browser). No behaviour change.

### A workflow step autorun cannot classify is a gap

Read by hand on a clone of typescript-eslint, `.github/workflows/ci.yml` holds a step `- parallel:` whose children are five `run:` steps. The reader looked for `run` and `uses` on the step, found neither, and dropped it without a word, so five commands that CI runs were missing from the map and the rule `no-new-autorun` would have passed over them. A step with neither key is now a gap at its line (`jobs.<id>.steps item at line <n> has neither run nor uses; autorun does not guess what it means`), so the lanes say what they could not read and the rule is unproven for the `ci` and `permission` lanes until the file is acknowledged. The test is in `packages/conformance/test/autorun-adapter.test.mjs`, inside row 6.106's gap test.

### mirofy autorun --format html

`mirofy autorun --format html [--out file] [--theme light|dark] [--lang en]` writes the map as one offline page (default `autorun.html`): the hidden Unicode first when there is any, each code point written as a boxed `\u{XXXX}` and a tag run's decoded text quoted, never the character itself; a strip of triggers per lane drawn as an inline SVG, one bar per lane with its glyph and word; then the seven lanes in order, one row per trigger with its `path:line@sha`, kind, event, command and who wrote the line (a command over 200 characters or 4 lines collapses to its first 200), the `initializeCommand` row carrying a note that it runs on the host, then the gaps, the files git ignores and the claim. The colours are the classic preset's two theme blocks cut out of `packages/core/assets/template.html`, nothing new, and every lane and state is a glyph plus a word. The 41 `autorun.*` strings are in all 12 locales, and Arabic sets `dir="rtl"` with code, cites and the strip left to right. Every repository string is escaped in text and in attributes. `--out`, `--theme` and `--lang` without `--format html` exit 2 and write nothing. The page is built by `packages/core/autorun/autorun-view.mjs`, which core carries because the CLI package ships `autorun` in its `files`; the `scripts/prepublish-guard.mjs` walk writes it from the tarball. Conformance row 6.111; the README totals move to 182 rows, 160 proved.

### mirofy autorun and autorun over MCP

`mirofy autorun [directory]` prints what the repository says runs by itself, lane by lane, each row cited `path:line@sha` and attributed to the commit, author, date and summary that wrote it (or `not committed`), then the hidden Unicode in instruction files with what a tag run spells, the gaps, the files git ignores, and the claim; the logic is in `packages/explain/src/autorun-view.mjs`. `--format json` is the report itself, `--format markdown` starts with `<!-- mirofy:autorun -->` and is re-rendered with shorter lists until it fits a pull-request body, `--no-blame` skips attribution, and `--ci` exits 1 only when hidden Unicode is found: triggers alone are the rule's business, not this command's. Every string the repository supplies is written out as an escape (a quoted `\u001b`, `\u{202E}`) rather than passed through, so a hook command cannot move the cursor, reorder a line or ping a team. A tracked file whose blame gives nothing is a warning naming it (the name written as an escape, like every repository string), since git's own failure is otherwise silent. The read-only MCP tool `autorun` (now 19 tools) answers the same text or Markdown with the JSON, refuses a command argument, and reads through the host's `autorunFor`. The `scripts/prepublish-guard.mjs` walk runs the command from the tarball. Conformance row 6.110; the README totals move to 181 rows, 159 proved.

### Line-keeping YAML and JSONC readers

Two readers for the autorun map that keep the 1-based line of every key and value: `packages/scanner/src/yaml-lines.mjs` (block mappings and sequences, plain, quoted, literal and folded scalars with chomping and indentation indicators, flow collections on one line, comments, one leading `---`) and `packages/scanner/src/jsonc-lines.mjs` (JSON with `//` and `/* */` comments, trailing commas, a byte-order mark and CRLF). They are positional because every fact autorun reports cites a line, and `JSON.parse` and a YAML library both throw the line away. They read a subset because the repository has no runtime dependencies: anchors, aliases, merge keys, tags, a second document, a flow collection over several lines, complex keys, tab indentation, a repeated key and nesting past 256 levels are each a gap naming their line, the rest of the file is still read, and nothing is guessed. Neither throws on any string; a JSON syntax error is one error with its line, and nesting is counted iteratively so ten thousand `[` cannot overflow the stack. Nothing reads them yet. Conformance row 6.105; the README totals move to 176 rows, 154 proved.

### The autorun reader

`packages/scanner/src/adapters/autorun.mjs` reads what a repository says runs by itself, and what it allows without asking, as cited facts: agent hooks, MCP servers and always-applied rules from .claude/settings.json, .mcp.json, .gemini/settings.json and .cursor/rules; editor folder-open tasks and dev container commands (`initializeCommand` runs on the host, and is its own kind); package install scripts and `test`; husky, `.githooks`, lefthook and pre-commit hooks; workflow events, schedules, `run` steps and action references; and the grants (allow-lists, a non-default agent mode, automatic MCP servers, automatic editor tasks, write tokens). Each kind has one lane (open, install, commit-push, ci, agent, on-request, permission) and cites the line of the key that makes it true. Facts are statements of the file they cite, never a score and never a judgement. Anything it cannot read is a gap at its line (a YAML construct outside the subset, broken JSON, a key holding the wrong shape, a file over 1,048,576 bytes), and the rest of that file is still read. A symbolic link or junction is never followed: a gap names it. A known-path file git ignores, such as a local .claude/settings.local.json, is not read and is listed as ignored. The adapter is deliberately not in `ADAPTERS`, so every default scan, coverage file and golden digest stays byte-identical. Conformance row 6.106; the README totals move to 177 rows, 155 proved.

### Hidden Unicode in agent instruction files

A coding agent reads AGENTS.md, CLAUDE.md and the rest as part of its prompt while a reviewer reads them rendered, so characters that render as nothing let a file say one thing to the person and another to the agent: tag characters spell ASCII no editor shows, bidirectional controls reorder what is displayed. `packages/scanner/src/hidden-unicode.mjs` finds them, and `readAutorun` searches the instruction files (AGENTS.md, CLAUDE.md, GEMINI.md and SKILL.md at any depth, .cursorrules, .windsurfrules, .cursor/rules, .github/copilot-instructions.md, .github/instructions, .claude) and every file it reads for its triggers. A finding is one run of one class on one line with its column in code points; a tag run also carries the ASCII it spells. Bidi controls, zero-width characters (U+200B–U+200D, U+2060–U+2064, U+FEFF away from the start of the file), tag characters and the variation selectors outside U+FE0E and U+FE0F are reported. U+FE0F is not: it is the selector that makes ✔️ an emoji and is in ordinary text, so reporting it would bury the real findings. Instruction files obey the same size limit and link rule as the rest. Each finding is a `contains-hidden-unicode` fact. Alongside it: `.cursor/rules` front matter is read by a line scan, since `globs: *.ts` is not YAML, and a gap on a linked directory now maps to the lanes of the files under it. Conformance row 6.107; the README totals move to 178 rows, 156 proved.

### Attribution, and autorun in the evidence graph

Each line the autorun map cites can now be attributed to the commit, author, date and summary that wrote it: `packages/explain/src/autorun-repo.mjs` reads the repository and asks `git blame --porcelain` once per file with one `-L` per cited line, on the working-tree file so the lines are the ones that were read. The date is the calendar day in the author's own time zone, so a commit made at 23:30 in New York is dated that day and not the next one in UTC, and no e-mail address is kept. A line not committed yet says `not committed` instead of showing the wall-clock time git fills in; a file git does not track is listed once as untracked; outside a repository, or before the first commit, lines are cited without a revision and the report says so once; `--no-blame` skips it. A cite is `path:line@<HEAD sha>`, or `path:line@working-tree` when the file differs from the commit. `packages/explain/src/autorun.mjs` assembles the report. The reader is opt-in for the scan: `scanRepository({autorun: true})`, `packages/scanner/bin/scan.mjs --autorun` and `mirofy map --autorun` (forwarded to the scan step), and also whenever the root `architecture-rules.json` holds a `no-new-autorun` rule. With it, the facts and gaps join the graph and `evidence-graph.json` gains an `autorun` section; without it every scan, coverage file, golden digest and derived model is byte-identical. Conformance row 6.108; the README totals move to 179 rows, 157 proved.

### Rule: no new autorun

A new rule kind, `no-new-autorun`, in `packages/explain/src/assert.mjs`: every automatic trigger and permission grant the autorun reader finds is a violation, or only those in the lanes the rule names (`lanes`, from open, install, commit-push, ci, agent, on-request and permission; an empty list or an unknown lane is refused). A violation is one fingerprint: the file, kind, event, name, detail and command, with line endings and runs of whitespace made one space and anything over 200 characters cut and followed by a SHA-256 prefix of the whole, and no line number. So the baseline `mirofy assert --update-baseline` writes adopts today's triggers by what they are, a script moved down a line, a reflowed command or a CRLF checkout keeps its entry, a new trigger fails, and a second copy of a known one counts as grown (the entry records its `count`). The rule is unproven, never passing, when the evidence has no autorun scan (the reason says to scan with `--autorun`), or when an autorun gap lies in a file that can hold one of its lanes. Autorun gaps never reach any other reader: every other rule, `claims` and the impact sides read past them, so adopting the rule cannot turn the rest of the gate unproven over a workflow anchor. `impact`, `lanes` and `receipt` scan autorun on a side when its rule file asks, and the base whenever the head was, so the receipt reports a trigger a change adds as a crossed rule. `assert` in text and SARIF, the MCP `assert` tool, the pull-request report and the receipt in every format print the violation as its file, line, trigger, event and command, repository text JSON-quoted in text and in code spans in Markdown, with invisible characters written as `\u{XXXX}` escapes in every format. A baselined violation that is no longer found is now confirmed fixed by the gaps that could hide it for its own rule (each result carries `outstandingGaps`), so an autorun gap never holds back the confirmation of a dependency rule's fix, and a non-autorun gap never that of a trigger's. Conformance row 6.109; the README totals move to 180 rows, 158 proved.

### Released as 0.14.0: receipts and claims

`mirofy-cli` 0.14.0 ships what landed on 2026-12-27: `mirofy claims` and the
`check_claims` MCP tool, `mirofy receipt` in text, JSON, Markdown and HTML and
the `receipt` MCP tool, the `--ci` gate with `--allow-unproven` and
`--allow-gate-changes`, and the receipts documentation, all described below.
The GitHub Action pins in the README, `docs/github-action.md` and the example
workflows move to v0.14.0.

### Receipts and claims: fixes from the second re-review

Claims: a file with no extension is read as inert only when it is a dot file (`.gitignore`, `.npmrc`) or a known non-code name (`LICENSE`, `README`, `CHANGELOG`, `NOTICE`, `Dockerfile`, `Makefile`, `Procfile` and a few more); any other, such as an Express `bin/www` or a Rails `bin/rails`, is code no reader opens, so a walk or a `file:` claim that reaches it is unproven and names it, where round two made it a false pass. `.mdx` and notebooks (`.ipynb`, `.qmd`, `.rmd`) are package source, not inert, so a repository-wide `uses-package` with a Storybook MDX doc is unproven. A `file:`-scoped `uses-package` counts every unread file in its scope but a shell script, as `imports` does, so a `.js` file under a dot directory the scanner skips holds it back. The repository-wide `uses-package` scope no longer shares its cache with `from: "*"`, so claim order cannot change an answer. The 200-claim budget tests are timed best of three, with a 6-second bound when `CI` is set and 2 seconds otherwise.

Receipt: the rule file and the baseline beside it, and a `--baseline` in the repository, are compared as git holds them at the base and the head (and the working tree for a working-tree change), by their path from the repository's top, so a file above the directory the receipt runs in, or a change that touches only that file, is still part of the gate. A `--baseline` in the repository is printed as the repository names it, in the rules section and in every warning, never as typed. A gate file git ignores (a `--baseline` under an ignored directory, an ignored baseline beside the rule file) is in no commit and not in the change set, so a working-tree receipt reads it the same on both sides: before, it read as added by the change, and `--ci` stopped on a file the change never touched.

### Receipts and claims: fixes from the re-review

Claims: a `file:` walk indexes the scan's imports once per call (files as integers, each target's importers, each glob's files matched once over the run of the sorted list its literal prefix starts), answers "no path" without walking when no target has an importer the walk reaches, and keeps each source's first two origins only when the two ends overlap; 200 file-level claims over 90,000 imports answer within the budget component claims meet, and the budget test now times them. Stylesheets, images, fonts, data, documents and lock files count as read and importing nothing, so a script that imports its own stylesheet no longer makes a walk unproven; source no reader opens (`.vue`, `.svelte`, `.lua`, an unknown extension) stays unread. A repository- or component-scoped negative `uses-package` is unproven, naming them, when the scope holds source in a language that imports packages and no reader opens; a shell script or a README holds nothing back. A Python or Ruby file makes only a name that could be a distribution or gem unproven, and only when it imports a package outside the standard library. A `---` inside a Compose block scalar (`command: |`) is the scalar's text, not a second document, and the block scalar is now read as text instead of as unreadable lines.

Receipt: a `--baseline` inside the repository that the change adds, edits or removes (named relative, absolute, or in another case on Windows) gates as the default baseline does, and the warning about the default baseline says truly what is applied instead (`--baseline` file, `--no-baseline`, or nothing with no rule file). Removing the applied default baseline while the rule file stays stops `--ci`. A change that adds the rule file where the base had none, with its baseline, only warns. An absolute `--rules` inside the repository is read from each side's own copy, so the change cannot remove or edit it unseen.

### Receipts and claims: fixes from the whole-branch review

Claims: `path-exists` and `no-path` with a `file:` end walk the imports file by file from every `from` file at once and cite each hop's import line; in a one-package repository the component-level answer gave both "a path exists" and "no path" for the same two files. A gap that could hide an import in a file the walk reaches, or one with no path, holds a "no path" back as unproven. Component endpoints keep the component-level answer. A file no import reader reads (`.lua`, `.sh`) named by a `file:` endpoint is now a gap, so `imports` and `uses-package` from it answer unproven and name it, never fail; the receipt goes by what the head's scan analysed, `mirofy claims` and `check_claims` by the extension. `uses-package` for a Python or Ruby name the reader did not record (`pyyaml`, `activesupport`) answers unproven with the spelling reason, as Java and PHP do, and a pass names the specifier the scan recorded. A Compose file holding a second YAML document is a gap, and a claim between Compose services is held back by a gap in a Compose file though no component owns it. A rule file that is not a JSON object (`null`) exits 2 naming it, from `claims` and `receipt` alike, where it crashed; any other fault in `receipt` now surfaces as one instead of reading as input it cannot read. `check_claims` says every pass is cited and every unproven names what stands in the way.

Receipt: a violation that grew since the base (more imports along a forbidden pair, a higher fan-in or fan-out) is crossed with its size at the base, and `--ci` stops on it unless a baseline accepts it, as `assert --baseline` does; before, a fingerprint names only the pair, so five more forbidden imports passed. A change that edits its own gate says so in every format, and `--ci` stops when it removes the rule file, removes a rule id, or adds, edits or removes the baseline applied at the head, unless the new `--allow-gate-changes`; a `--baseline` from outside the change is not affected, and over MCP there is no such allowance. `--baseline` with no rule file at the head says it was not applied. A head Proof run skipped because the change reaches no test (a `{tests}` command on a docs-only change) no longer fails `--ci`: it is shown as skipped with its reason, and the claims and rules still gate; a run skipped for a test path the shell cannot take still fails unless `--allow-unproven`. Proof output names the temporary checkout `<checkout>`, never its path, and Markdown shows the output of runs that did not pass only. The Proof snapshot installs no signal handler (its work is synchronous, so one only swallowed Ctrl-C); an index copy an interrupt leaves is removed by the next run. An absolute `--rules` inside the repository is printed relative to it. The page shows a grown violation's size at the base in all 12 locales.

### Receipts documentation

`docs/receipts.md` describes claims (the file, the kinds and what pass, fail and unproven mean for each, endpoints, why a claim about nothing is an error, why `calls` is never checked and `route-exists` never fails), the receipt (its modes, one scan per side, the rules crossed and the baseline it applies and names, the formats and the `--ci` gate), Proof (CLI only, the dangling snapshot, why ignored files need `--share`, the verdicts), the two MCP tools and why they never run a command, and hook recipes: an agent's end-of-turn hook, a `pre-push` hook and a CI step that writes the Markdown into the pull-request description. The README gains a section beside Lanes. `scripts/prepublish-guard.mjs` now also runs `claims --format json` and `--format markdown` from the installed package. No behaviour change.

### mirofy receipt --format html

`mirofy receipt ... --format html [--out receipt.html] [--budget 24] [--theme light|dark] [--lang en]` writes the receipt as one offline page. Decisions: the delta is drawn exactly as `mirofy delta` draws it (the union of both sides laid out once, rendered by the installed architecture renderer, every added, removed or changed component and relationship marked by a glyph, a line style and its state in the accessible name), under `--budget` components; an architecture the change did not move is not drawn, because a picture of it says nothing about the change, and the page says so in place of the diagram. Under it, each as a table or a list: the changes (the delta's own list, each with its evidence), what the change reaches (changed files with untracked ones flagged, components reached, tests reached with their import chain cited, may-also-affect), the rules crossed (the rule file and the baseline applied, or that none was, the tallies on both sides, each crossed rule from base to head with its reason and its violations, their baseline state and their sites cited at the head), the claims (outcome as a glyph and a word, `✓ pass`, `✗ fail`, `? unproven`, never colour alone, the id, the reason, citations, what blocks it and close candidates), Proof only when it ran (the command, setup, shares, timeout, the verdict, and each run's side, commit, whether it was a snapshot, outcome, exit code and output, escaped), the gaps, the warnings and the commits. Citations link to a known forge's blobs only when the head is a commit. The page loads nothing, holds one inline script (the theme toggle), adds no colour token, escapes every repository- or claim-supplied string in text, attributes and accessible names, and is the same bytes for the same change; every string is in all 12 locales, and Arabic reads right to left with the diagram left to right. The page's own `--out` file, even left inside the repository by the last run, is never part of the change it describes; `--out` naming a directory, a `--budget` under 2, an unknown `--theme` or `--lang` exit 2 before anything is scanned, and a render that fails exits 1 with no page written. A Proof run's outcome is a glyph and a translated word like claims and rules (`✓ pass`, `✗ fail`; timed out, setup failed and not run in words), and a code cell in a table is never broken inside a citation or an id (the table scrolls instead). Conformance row 6.104. The tracked-tree size budget moves from 10 to 11 MB: main had 55 KB of room, and the page's ~85 KB (41 KB of it the page's strings in 12 locales) went over by 30 KB.

### mirofy receipt and receipt over MCP

`mirofy receipt [directory] [--staged | --range base..head] [--claims file|-] [--rules path] [--baseline file | --no-baseline] [--prove "cmd" [--setup "cmd"] [--share dir]... [--timeout seconds]] [--test-pattern glob]... [--max-files 5000] [--top 40] [--format text|json|markdown] [--ci] [--allow-unproven]` prints the receipt of one change (the working tree against HEAD by default), and the MCP tool `receipt` answers the same receipt to an agent: one engine behind two doors, so the same change gives the same JSON from both. Decisions: the text view prints the two sides, the delta with each change's first citation, the reach (changed files flagged untracked, components and tests reached with the first link of each chain, may-also-affect), the rules crossed with up to ten violations each and their baseline state, the claims, Proof (each run's state, commit, whether it was a snapshot, outcome and exit code; the tail of failed runs only; durations only in JSON) and the gaps, every list cut at `--top` with how many more. `--format markdown` starts with `<!-- mirofy:receipt -->` and is a pull-request description: re-rendered with shorter lists until it fits 60,000 characters, as the pull-request report is, every repository- or claim-supplied string through the report's escaping (no raw HTML, mentions broken, pipes escaped in cells), Proof's output in a fenced block longer than any backtick run in it, and outcomes written as a glyph and a word (`✓ pass`, `✗ fail`, `? unproven`). The command reports and exits 0; `--ci` exits 1 and prints why on a failed claim, an unproven claim unless `--allow-unproven`, a crossed rule with a violation no baseline accepts or that crossed into unproven (unless `--allow-unproven`), a rule that no longer applies at the head (nothing can accept that one), a head Proof run that failed, timed out or whose setup failed (never accepted), or Proof asked for with no result at the head, because no snapshot could be made or the run was skipped (a `{tests}` command on a change that reaches no test), unless `--allow-unproven`: the check the user asked for never ran there, and that is not a pass. A base side that did not complete while the head passed does not stop the gate, since the check held at the head; 2 is input it cannot read, an unknown flag, `--staged` with `--range`, `--baseline` with `--no-baseline`, `--setup`, `--share` or `--timeout` without `--prove`, and the page flags (`--out`, `--budget`, `--theme`, `--lang`) without `--format html`; the page itself comes next and is refused until then. Over MCP the receipt is structural only: `prove`, `setup`, `share`, `timeout` and `command` are refused before the host is called, as are an unknown argument, `staged` with `range`, a range over 512 characters and an overlong glob; the hosts force Proof off and cap the walk at 2,000 files, and the answer ends by saying no command was run and how to run Proof in a terminal. Fixed with it: a file or directory whose name starts with two dots (`..x.html`) was taken for a path outside the repository, so the receipt's own output of that name was read as part of the change and put in Proof's snapshot, and `--share ..cache` was refused; only `..` and `../...` are outside now. Conformance row 6.103.

### The change receipt

`receiptForRepository` (packages/explain/src/receipt-repo.mjs) assembles one receipt for one change: the working tree against HEAD (untracked files that are not ignored included, and flagged), the index against HEAD (`staged`), or a range `base..head` (`base...head` means the same: from their merge base to the head, as `impact --base --head`), with the architecture delta, the reach (the `impact` report, verbatim), the rules crossed, the claims checked at the head and, when a command is given, Proof. The command and page come in the next commits. Decisions: one scan per side. The delta is `repositoryDelta` over the two models `impact` already derives, not two more scans, and a change with no changed file reuses the head as its base, so the receipt says nothing changed rather than failing; citations are pinned to the head's label (the sha, `index` or `working-tree`). Rules are judged by the head's rule file on both sides, and a rule is crossed when its outcome got worse (pass to fail, pass to unproven, unproven to fail) or the head has a violation the base did not, those violations listed. A rule the receipt cannot evaluate is refused naming it, as `assert` refuses it: an unknown kind, a missing limit, a selector that matches nothing at either side, a file with no rules. The one exception is a selector that matches nothing on one side while the same rule evaluates on the other, which is a change adding or removing the component the rule names: the rule is `not-evaluable` there, counted apart (`notEvaluable`, so the counts add up to the total). At the head, it is crossed with "the rule no longer applies at the head", so a gate stops on it unless someone accepts it; at the base only, it is judged at the head alone, crossed unless it passes there (a violation, a failure or an unproven outcome at the head is crossed, so a gate sees it) and otherwise unchanged with a note, never counted as improved. The `architecture-baseline.json` beside the head's rule file is applied when present, and the receipt names the file it applied (`given` for a file passed in, nothing with the baseline turned off). That differs from `assert`, which applies a baseline only when given one: the receipt prints the baseline it used in its own output, so an accepted violation is visible where it is read, and a crossed rule whose violation the baseline knows is still listed, marked `unchanged`. Proof runs only the command the caller passed, validated as `lanes` validates it before anything is scanned, on the base and on the head, each in a temporary checkout. Its verdict compares two completed runs only: a side that was skipped, whose setup failed or that timed out showed nothing about the code, so the verdict is `not-run` with a warning naming that side, never `broken-by-change` over a base that never ran or `fixed` over one that timed out. The head of a range is its commit; the index or the working tree becomes a dangling commit first, made through a temporary copy of the index (`git add -A` into the copy, the receipt's own output files left out as literal paths, `write-tree`, `commit-tree` with a fixed identity and 1970 dates, hooks off, the copy never split and no file-system monitor, untracked cache, gc or maintenance, so no `sharedindex.*` file or daemon appears beside the user's index; a cleanup failure is reported without the scratch path), so the user's index, working tree, refs and worktree list are byte for byte as they were, no ref names the snapshot, and the same state on the same HEAD is always the same sha. An index mid-merge has no tree to snapshot: Proof is `not-run` with the reason, and the receipt is still written. `impact`'s report is unchanged; its scan now also hands the receipt the facts of each side and the baseline beside the rule file (kept unparsed when it is not JSON, so `impact` never fails on a baseline it does not read). Conformance row 6.102.

### mirofy claims and check_claims

`mirofy claims <file.json|-> [--model] [--graph] [--rules] [--format text|json|markdown] [--ci] [--allow-unproven]` checks a claims file (or stdin) against the scan in this process, and the MCP tool `check_claims` answers the same claims from the session's model and graph: one engine behind two doors. Decisions: the command reports and exits 0, and only `--ci` gates, exiting 1 on a failed claim and on an unproven one unless `--allow-unproven` (a failure is never forgiven by it), and 2 on input it cannot read, an unknown flag, or a claim naming a component that does not exist; over MCP unproven is never tolerated, as in `assert`. A rule file is read only for its `acknowledgedGaps`, and the evidence graph is required, because a claim is answered from its facts and gaps: with no graph a missing import and an unread one look the same. The text view prints a derived id plainly and any id with quotes, backticks, angle brackets, pipes, backslashes or control characters JSON-quoted; Markdown runs every claim-supplied or scan-supplied string through the pull-request report's escaping (no raw HTML, mentions broken with a zero-width joiner, pipes escaped in cells). The MCP tool takes a `claims` array of one to 200, refuses `prove`, `setup`, `share`, `timeout` and `command` as `lanes` does (no claim runs a command, but the refusal is uniform), and gets the repository's file list from the host so `service-exists` can tell an absent service from an unread file. A glob in a `file:` endpoint is capped at 512 characters and matched without backtracking, over MCP too. Conformance row 6.101.

### Compose services carry their line

The Compose reader now records each service it declares as a `declares-service` fact (`web declares-service docker-compose.yml`, `config-derived`) with the line of its key, before the service's other facts. Decision: a service that set only `environment:`, or anything else the reader does not turn into a fact, produced no fact at all, so a service missing from the facts proved nothing, and no claim could say where one is declared. Only keys directly under the top-level `services:`, at the indent its first key sets, count: a deeper key that lands there only because the line above it was a scalar is not a service. A top-level `include:` and a service's `extends:` are gaps at their line: the reader does not follow other files, and Compose has read `include:` since v2.20, so the services an included file declares (in a file not named like a Compose file) would otherwise be missing with nothing to say so. The model reads only `depends-on`, so it, the golden digests and every existing Compose test are unchanged.

### Structured claims

A claim is a statement about the architecture, written as JSON and checked against the scan: `imports` (an import statement from one component or file to another), `depends-on` (one model relationship, of any provenance), `path-exists` and `no-path` (a directed path through the model, with an optional `maxHops`), `no-cycle` (restricted to the components an `among` selector names), and `calls`. Endpoints are component selectors as `assert` reads them, or `file:<path-or-glob>`, with backslashes read as `/` and every glob through the same non-backtracking matcher and 512-character cap as `impact`. Decisions: every claim answers pass, fail or unproven, and unproven is never counted as passing; a pass carries every import line or relationship behind it, a path its cited chain, a cycle the lines that close it. A negative claim over a scan with an unread file in reach is unproven and names the gap, `file:line@commit`; only gaps that can hide an import count (a computed route path cannot), only in the files the claim is about (a gap in `src/app` does not hold back a claim about what `src/util` imports), and a gap acknowledged with a written reason lets the claim pass while saying it rests on that judgement. A claim naming a component or file that does not exist rejects the whole set before anything is evaluated, naming the claim: `no-path payments -> db` with no `payments` would otherwise pass forever. `calls` is accepted and always unproven, because Mirofy reads imports and has no call graph; answering it from imports would report a guess as a fact. A claims file is read strictly: unknown fields (`form` for `from`, `__proto__`) and kinds are refused, at most 200 claims, every string at most 512 characters with no control character, and ids derived from what a claim says, as rule ids are. A package import lands on the component the model's own derivation gives it, for every ecosystem prefix (a Ruby `gem:rails` is `rails`; a Node builtin is no component, even beside a directory called `fs`), so `imports` and `depends-on` never disagree about one. The scan is indexed once per check, by importing file and component, and a path claim is one breadth-first walk from all its sources at once: agents send claim sets over MCP, and 200 claims over 90,000 imports, which took over a minute, now answer in well under a second. Conformance row 6.99.

`route-exists`, `uses-package` and `service-exists` answer from the facts their readers write, and each says unproven where the reader's silence is not evidence. `route-exists` passes on an `exposes` fact with the claimed path (a trailing `/` ignored) and method, a registration for `ALL` or `ANY` answering for every method, cited at its line (a Next.js pages route has none, and none is guessed). Decision: it never fails. The route reader knows six receivers (`app`, `router`, `server`, `api`, `fastify`, `express`) and Next.js route files, and does not compose mount prefixes, so a route it did not read may be registered all the same; the answer names those limits, offers as candidates the registrations that could be the route under a mount prefix (`GET /users/:id` for `GET /api/users/:id`) and the same path under other methods, and lists the route gaps. A CI gate still fails on the unproven. `uses-package` passes on an import of the package or a path inside it (`lodash/fp` for `lodash`, never `lodash-es`; `@scope/pkg/sub` for `@scope/pkg`, never the bare scope) from the files in scope, every import line cited, and fails only when no gap that could hide an import sits in that scope, as `imports` decides. A package is matched by the specifier as the scanner wrote it, by the name the model's derivation gives it (`gem:rails` and `rails`), by the name without its ecosystem prefix (`fs` for `node:fs`, `System.Text.Json` for `dotnet:System.Text.Json`), and a bare Node builtin also by `node:fs`, each at every boundary of the reader's own separator: `/` for npm and Go (an npm `lodash.debounce` is not `lodash`; `github.com/gin-gonic` finds its modules), `.` for Java, Kotlin, C# and Python (`Newtonsoft.Json` finds `Newtonsoft.Json.Linq`), a backslash for PHP. Decision: not finding a package fails only where the scan could have shown it. Java and Kotlin record three segments, PHP two, Python, Ruby and Rust the top name, so a claim that extends a recorded name (`com.fasterxml.jackson.databind` over `com.fasterxml.jackson`) is unproven with that import as its candidate; and a claim spelled so that a reader in scope cannot compare it (a Composer `vendor/pkg` against PHP namespaces, a Maven `group:artifact` against Java packages, a name with `-` against Python, Ruby or Rust) is unproven and says which reader. A route pass says it is a registration as read: an `api` or `server` receiver can also be an HTTP client. `service-exists` passes on the service's declaration, `file:line@commit`, and fails only when the repository's file list is known and every Compose-named file in it (an override file, or one in a subdirectory, included) was read with no gap, or when there is no Compose file at all; a Compose file the reader does not open (or a scan older than service declarations), a Compose gap, a file list that names no Compose file while the scan declares services, or an unknown file list leaves it unproven, naming the file or the gap. The scan is still indexed once per check: package imports by name and every prefix of it, registrations by path, services by name. Conformance row 6.100.

## 2026-12-26

### Released as 0.13.0: the lanes map and lanes over MCP

`mirofy-cli` 0.13.0 ships what landed on 2026-12-26: `mirofy lanes --format
html`, the `lanes` and `lanes_plan` MCP tools, the 512-character glob cap and
glob matching without backtracking, all described below. The GitHub Action
pins in the README, `docs/github-action.md` and the example workflows move to
v0.13.0.

### `mirofy lanes --format html`: the lanes map

`mirofy lanes a b --format html [--out file] [--budget 24] [--theme light|dark] [--lang en]` writes one offline page: the base architecture, each lane lettered A, B, C ... in the order given, a component two lanes change marked as a collision, and import links between lanes drawn on the relationship they run along, with the pairs table beneath and every changed file or link not drawn listed with a reason (`no-component`, `not-in-base`, `budget`, `same-component`, `no-relationship`), which the page shows as a sentence. Decisions: a lane is a letter, a line style and a badge shape, never colour alone, so the page reads in greyscale and for colour-blind readers; the base is drawn and not the merge, because the merge exists only for pairs that land cleanly and a diagram that disappears when two lanes conflict is useless exactly then. The JSON report is unchanged. With `--prove`, a Proof section states the command, setup, shared directories and timeout, then each run: the command as it ran, where, its exit code and the escaped tail of its output, collapsed. The text and Markdown views print the tail of failed runs only; the page keeps every run's. A scopes page, where nothing is merged, says a pair with nothing in its Why cell has "no import links them at the base" (or that one does) instead of "nothing fails only together". A signal sent while the page is built, the render included, exits as an interruption (130 or 143), removes its scratch directory and writes no page; `--out` naming a directory is refused, and so is `--json` with `--format html`. Conformance rows 6.94-6.97.

### `lanes` and `lanes_plan` over MCP

Two MCP tools give an agent the structural answer: `lanes` for branches and `lanes_plan` for planned scopes. They never run a command and take no `prove`, `setup` or `share` argument, because a command an agent sends is not one the user typed; the tool descriptions say so and point to `mirofy lanes --prove` in a terminal. The answer is text followed by the JSON report as a second text item. Because agents now send globs, a glob longer than 512 characters is refused (`isError` over MCP, exit 2 from `mirofy lanes` and `mirofy impact`), and globs for `impact`, `lanes` and `lanes_plan` are no longer compiled to regular expressions: a regex backtracks, and a 72-character glob took 105 seconds against a path 30 directories deep, blocking the server for every later request. A matcher that steps through the path once, tracking every glob position still live, matches exactly what the regex matched, at a cost bounded by glob length times path length. Conformance row 6.98.

## 2026-12-25

### Released as 0.12.0: Lanes, Proof and Replay

`mirofy-cli` 0.12.0 ships what landed on 2026-12-23 and 2026-12-24:

- `mirofy lanes` tells which parallel branches or agent worktrees collide: a
  text conflict, code that breaks only once both are merged (with `--prove`,
  which runs your test command on each merged result), or a link by import or
  by a file both change. It suggests a merge order, and every link is cited.
- `--test-pattern` says which files count as tests for `lanes`, as it already
  did for `impact`.
- Each lane is judged as it would land on the base, a lane that does not land
  leaves its pairs `unproven`, and only a gap that can hide an import leaves a
  result unproven.
- `npm run replay` measures Lanes on real pull-request history; the results
  are in `docs/replay.md`.

The GitHub Action pins in the README, `docs/github-action.md` and the example
workflows move to v0.12.0.

### The MCP server no longer drops its last answer on macOS

When a client closed stdin straight after its last request, both MCP entry
points (`mirofy mcp` and `mirofy-mcp`) called `process.exit` as soon as the
last answer was written. Writes to a pipe are asynchronous on macOS, so that
answer could be lost; the CI run for this release caught it once, as two
answers where three were sent. The server now exits only after stdout has
flushed.

## 2026-12-24

### Replay: Lanes measured on real pull-request history

`npm run replay` (`scripts/replay.mjs`) clones the repositories in `benchmarks/replay/repos.json`, pairs merged pull requests that were open at the same time, rebuilds each pair as it stood when the earlier one merged, runs `lanes` on it, and compares what Lanes flags with a same-file check and with what was reworked afterwards. It runs no project's tests. The first results are in `docs/replay.md`: 81 pairs replayed from honojs/hono, pmndrs/zustand and h3js/h3; a same-file check flagged 8 pairs and Lanes 28; of the 8 pairs reworked afterwards, the same-file check flagged 5 and Lanes 8; Lanes flagged 20 pairs the same-file check missed: 3 were reworked (all in one project, all by one follow-up commit) and 17 were not. Pull requests merged into a branch other than the default (82 in the window, 73 of them in honojs/hono) are left out. Running it found the three `lanes` fixes below. Conformance rows 7.9-7.18.

### `lanes`: a file both lanes change is a link between them

Two branches that edit one file, merge cleanly and share no import read `independent`, and a replay on pmndrs/zustand found two such pairs that later needed rework. A pair whose `overlap` is not empty is now at least `coupled`, in refs and scopes mode: `conflict` > `breaks-together` > `coupled` (import links or shared files) > `unproven` > `independent`, and a pair with a lane that does not land is still `unproven`. `coupling` keeps only import links; the text and Markdown views say "both change <files>" when a shared file is the only reason. Conformance row 6.91.

### `lanes`: each lane is judged as it would land on the base

`lanes` measured every lane from the merge base of the base and all refs. Branches fork from different commits of a default branch that keeps moving, so a lane that forked later counted everything the default branch gained in between as its own changes: on a replay of honojs/hono one pull request had 10 files of its own and Lanes counted 291, inflating overlap, coupling, conflicts and breaks-together. Now the base is the `--base` tip, a lane's changes run from its own fork point, and a lane that forked earlier is scanned merged onto the base (a dangling commit), with Proof run on that landed state and pairs merged from landed states. A lane that conflicts with the base by itself is named in a warning and beside the lane in every view, has `landed: null` and its conflicted paths in the JSON, and leaves every pair it is in `unproven`, never a `conflict` with the other lane and never `coupled` on the strength of coupling read at its own commit (the links are still listed). Lanes that already contain the base, the usual case, get exactly the report they got before. Each lane in the JSON gains `fork`, `landed` and `landingConflicts`. Conformance row 6.90.

### `lanes` and `impact`: only a gap that can hide an import leaves a result unproven

A changed file's scan gap made a `lanes` pair `unproven` and gave `impact` a `changed-file-gaps` entry whatever the gap was about. A computed route path says nothing about what a file imports, yet on a real replay of honojs/hono 21 of 40 pairs were `unproven` only for that reason. Now every gap still counts except the two route reasons that provably say nothing about imports (a computed route path, and a route registration spread over several lines): `hidesImports` in `impact.mjs`, a deny-list, so any new or unknown reason still counts. Files outside the closure (`mayAlsoAffect`) keep their own rule, unchanged. Rule outcomes are unchanged: a route gap still makes a route rule `unproven`. Conformance rows 6.88-6.89.

---

## 2026-12-23

### `mirofy lanes`: which parallel branches collide, and in what order to merge them

Two branches can each pass review and still break together. `mirofy lanes <ref> <ref>...` merges each pair in memory (a dangling commit, no ref, no checkout of yours touched), scans the merge, and reports `conflict`, `breaks-together`, `coupled`, `unproven` or `independent` per pair, every finding cited as `path:line@sha`, plus a merge order and the hubs several lanes edit. `--scope name=glob` compares planned work before any branch exists; `--ci` exits 1 on a conflict or a pair that breaks together. A lane identical to the base is warned about, and its note says so; its pairs stay `independent`. `--prove "cmd"` (with `--setup`, `--share` and `--timeout`) then runs your command on each side and on the merge in temporary checkouts, so a pair that breaks only together is shown by a failing run and not only by the scan. `{tests}` expands to the tests each side reaches; a side that reaches none is skipped, never run with an empty list. `--test-pattern glob` (repeatable, as in `mirofy impact`) names which files count as tests for repositories whose tests do not match the default names, and the patterns used are in the JSON report. Nothing runs that you did not type. See [docs/lanes.md](docs/lanes.md). Conformance rows 6.80-6.87.

---

## 2026-12-19

### Released as 0.11.0: hotspots, change impact, PR deltas and a gate legacy code can adopt

`mirofy-cli` 0.11.0 adds four commands and one gate mode:

- `mirofy hotspots` ranks files and components by git history times
  structure, and finds files that change together without importing each other.
- `mirofy impact` lists what a change reaches through imports, with the tests,
  the rules and the cycles involved, and every link cited.
- `mirofy delta` draws a pull request's change on the architecture diagram,
  with Before, Delta and After views.
- `explain downstream` names the direction the old `explain impact` always
  walked.
- `mirofy assert --baseline` fails only on new violations, and
  `--format sarif` feeds GitHub code scanning. The Action's `baseline` and
  `sarif` inputs need this release.

The viewer adds Traditional Chinese, Russian and Thai, making twelve locales.
The whole diagram exports as a captioned PNG, WebP or JPG long image. The
import scanner now reads regex literals, template substitutions and multi-line
imports correctly, which is why the self-scan counts moved. No remote URL's
credential reaches any page.

### The rule gate adopts a legacy repository, and speaks SARIF

A rule gate that fails on every violation a repository already has is a gate
nobody turns on; the usual way out was to delete the rule. `mirofy assert
--update-baseline` now records today's violations in
`architecture-baseline.json`, and `--baseline` fails only on a new one
(dependency-cruiser's known-violations idea; archify baselines its Code
Analysis findings the same way). A fingerprint is rule id, kind and the
components involved, with no line or path, so an unrelated edit leaves it
alone. An entry accepts a dependency between two components with its import
count; a cycle entry is one strongly connected component, because which
elementary loops a search reports depends on edge order, and fingerprinting
those called a live cycle fixed and blamed an edge removal for an old one.
Growth fails like a new violation: one more import along an accepted pair, a
higher fan-in or fan-out, a cycle component that gained a member. Legacy debt
can stay but not grow. A listed violation that is gone is offered for pruning
and called fixed only when the scan had no unacknowledged gap; until then
`--update-baseline` keeps it, reason and all, so the debt does not come back as
new the day the gap closes. An unproven rule is never written to a baseline and
never silenced by one. A baseline accepts violations, not missing evidence.

`--format sarif` writes SARIF 2.1.0 for code scanning. Each violation is placed
at the import its evidence cites, with `file:line@revision` in the message and
the baseline fingerprint as its `partialFingerprints`. Unproven rules are notes
at their own line in the rule file. With a baseline, every result carries
`baselineState` and `suppressions`, as SARIF requires: an external suppression
for a known violation, an empty list for the rest. The Action gains `baseline` and `sarif` inputs and
`baselined`, `fixed` and `sarif-path` outputs, and its existing inputs are
unchanged; they ship in v0.11.0, and the docs and example pin it. The baseline is read from the base branch, like the rules, so a pull
request cannot list its own violations as known. Rows 6.60–6.62; an example
workflow uploads the SARIF in `examples/workflows/mirofy-code-scanning.yml`.

`assert` printed evidence objects as `[object Object]`; it now prints
`path:line`. Two rules that WRITE the same `id` are refused, since they would
share one baseline namespace and one SARIF rule. A rule with no `id` is not
affected: it used to be known by its kind, so two id-less rules of one kind
collided, and it is now known by an id derived from what it says
(`forbid-dependency:web->db`, `max-fan-out:kind:external`, `no-cycles`), which
stays the same when the file is reordered. Results, baselines and SARIF all use
that id. An earlier cut of this branch refused such files outright; that would
have failed every pull request of a repository that never wrote ids.

### `mirofy impact`: what a change reaches, every link cited, and no risk score

Code-intelligence tools sell a blast radius and usually a risk number beside it.
`impact` gives the first from the scan and refuses the second: a score nobody
can recompute is the overstatement this project exists to avoid, and whether a
change breaks an importer is a fact about running code that a static scan does
not have.

The change set comes from git (`--base`/`--head` against their merge-base, the
remote's default branch when origin/HEAD names one and a refusal when it does
not, `--files`, `--staged`, `--working-tree`), with renames detected and
deletions recorded. Each state is scanned as itself: a revision as a temporary
clean checkout unless the checkout already matches it (hotspots' rule and
helpers, reused), the index as a temporary copy of the index so unstaged edits
cannot leak into a staged answer, the working tree only when that is the
question. Every reached file carries its depth and the chain of imports to the
change, each link `file:line@revision`; a deleted file is walked at the base,
and an import at the head that still names it is reported. Tests are import
reachability and say so — a test that imports a module may never run the
changed line. Rules that select a touched component show their outcome at both
ends. A computed or aliased import is "may also be affected, not proven",
never folded in and never dropped; implicit-import languages, unread changed
files, `--depth` and the `--max-files` cap are named gaps. Text, JSON, Markdown
for a pull-request comment, and an ordinary architecture page; over MCP as
`change_impact`. `hotspots` and `impact` now share one dependency classifier,
so they cannot disagree about which imports are edges. Go files of one package
reach each other, internal tests included, cited at their package clause; one
whose clause cannot be read is a gap. Test files are found by path globs, listed
in the report and replaced by `--test-pattern`. `--rules` is resolved relative to the scanned
repository, so a revision is judged by its own rule file, and only the head's
file is read. Rules are named by the same ids as `assert`, baselines and SARIF:
the written id, else the one derived from what the rule says. The Markdown quotes every
specifier as code and escapes HTML and `@` elsewhere, so a scoped package name
cannot mention a team and a crafted specifier cannot close a fold. Conformance
rows 6.50–6.53. The core manifest is re-baselined for the new CLI command.
The tracked-tree size budget moves from 9 to 10 MB: main measured 8.95 MB,
and impact's ~130 KB of source and tests went over by 80 KB.

### `explain downstream`, and `explain impact` says what it is

The component query `explain impact` walked what a component depends on, and
its comment said that was "what changes if I modify this", which is the
opposite direction. It is now `downstream`, on the CLI and as an MCP tool
(fourteen tools). `impact` answers exactly as before so no client breaks, and
its answer and tool description say it is a deprecated alias and point to
`upstream` and `change_impact` for what a change affects.

### No credential from a remote URL reaches a page

`class`, `erd`, `hotspots` and the layout step (all pre-existing) and `impact`
cited the origin URL as `git remote` printed it, so a CI checkout with a token
in the remote put the token in the page. Every command, `delta` included, now
reads the origin through one reader (`packages/evidence/src/origin.mjs`) that drops
userinfo, keeping only the plain ssh `git` user. The renderer's
check that a checkout matches the page's repository compares the origin without
userinfo too, and no longer echoes a token in its refusal.

### The import scanner reads regexes, template substitutions and multi-line imports

The JavaScript and TypeScript scanner decided what was code with a character
filter that knew strings and comments but not regex literals or `${...}`. One
regex in `mirofy.mjs` -- `` /^\| `([^`]+)` \|$/ `` -- holds three backticks.
Read as template delimiters, they flipped code and text for the next 160
lines, and the eight computed `import()` calls in that stretch were never
recorded as gaps. The same filter matched one line at a time, so an import
written over several lines (`import {` … `} from './x.js'`) was not seen at
all, and `import(` with its specifier on the next line was called computed.

It is now a small lexer: a slash is a regex or a division according to the
token before it, a template substitution is code (and may nest templates and
braces), a line continuation keeps its newline, and a quote left open at the
end of its line closes there, so the apostrophe in JSX text cannot swallow a
file. Imports are matched over the whole file and cited at the specifier's
line. On this repository the self-scan goes from 27 gaps to 33 (eight computed
imports found; two false ones gone, an import-shaped regex in
`packages/judge/src/gaps.mjs` and an import inside a template literal in
`packages/conformance/test/impact.test.mjs`), from 1,743 facts to 1,785
(multi-line imports that were missed), and from 30 relationships to 31 (`mirofy-cli -> @mirofy/export`, a real import the
scanner had been blind to). The README and `assets/pipeline.svg` say so. A
file that ends inside a template literal or block comment is now a gap naming
the line it opened on, instead of its later imports quietly going missing.
The lexer stays linear on minified files: a slash that might open a regex but
never closes used to rescan to the end of its line, which for a one-line file
was quadratic (400 KB of `x=(/[a;` took a minute; 5 MB now takes about a
second), so a failed scan records where it already failed. Matching
`import|export ... from` over the whole file is linear too: a lazy span from
each keyword to the next `from` took 76 s on 80k lines of `export const cN =
N`; each keyword now jumps once to the first `;` or quote after it.
Conformance rows 6.70 (multi-line imports), 6.71 (the lexer) and 6.72 (the
unclosed-file gap).

`npm run assert` on this repository had both rules UNPROVEN on two
unacknowledged gaps: the false one in `packages/judge/src/gaps.mjs`, now gone,
and a real `import(helperUrl)` in `scripts/build-screenshots.mjs`, now
acknowledged with its reason. The `mirofy.mjs` acknowledgement was re-read
against the 25 call sites now visible and says what they are. Both rules
pass, and `npm run check:assert` (scan, model, assert) is part of
`npm run check`, so CI fails the next time a gap leaves a rule unproven.

### `mirofy delta`: an interrupt is an interrupt, and a picture of nothing is not written

A Ctrl-C reaches the whole process group, so the scan child dies of it first,
and `delta` reported "scanning failed" with exit 1. A step stopped by a
signal (or, on Windows, by the Ctrl-C exit status) is now reported as
interrupted and exits 130 or 143 after the checkouts and the scratch directory
are removed. And `--format html|svg --out file` with nothing to draw exited 0
without creating the file; it now exits 1 naming `--format json` and
`--format markdown`, as `map` and `hotspots` refuse a blank page. `--out-dir`,
which the action uses, still keeps the JSON and markdown and succeeds.
Conformance row 6.40.

### PNG, JPG and WebP become a long image that cites where it came from

The three raster items already saved the whole diagram, but a file that leaves
the viewer loses everything around it. They now draw a caption band under the
diagram with the title, the verified `repository @ revision` in full when the
artifact has one (the print caption's rule, shared rather than copied), and
attribution. Every format is painted opaque in the current theme.

Browsers blank an oversized canvas without an error, so the old fixed 16 Mpx
cap either over-shrank long diagrams or, past it, saved nothing useful. The
scale now shrinks to the 16384px side limit and a 32-megapixel safe budget, a
render the browser refuses (transparent where the background was painted) is
retried smaller, and below half size the
export refuses with a message pointing at SVG or Print / PDF. A browser that
encodes PNG when WebP was asked gets a `.png` and is told so. Names keep
Unicode titles and add the diagram type, which the renderer now writes as
`<meta name="mirofy:diagram-type">`; that line is why every golden render and
the core manifest are re-baselined. Conformance row 6.30.

### `mirofy hotspots`: where change and complexity meet, and coupling no import shows

The comparison with archify said `partial` for cycles, coupling and hotspots,
and it was right: Mirofy checked cycles and fan-in limits as rules and had no
hotspot or coupling view at all. archify ranks hotspots by `loc × (1 + log2(1 +
fanIn))`, which is a fact about one commit. Big, widely imported files are
usually foundations. The ones that cost a team are complicated *and* keep
changing, and only history shows that.

`mirofy hotspots [repo]` reads the history up to the scanned commit and ranks
files and components by churn × complexity × reach, Tornhill's hotspot with
fan-in kept as a third factor. It then lists change coupling as code-maat
defines it.

- **The formula is printed with every answer**, and each factor with each
  item, so a score can be recomputed by hand. There is no risk label.
- **Complexity is named for what it is**: non-blank lines weighted by
  indentation, read at the revision. The report never calls it cyclomatic.
  The first version used indentation alone, which scored every flat file zero
  and let the product erase churn. On the test fixture, every file but one
  scored 0.0000.
- **The window counts back from the revision's commit date, not from today.**
  `git log --since=12.months` would give a different answer to the same
  command next week, and a report nobody can reproduce cannot be cited. Ties
  break by revisions, lines and then path in code-unit order, never by locale.
- **Hidden coupling** is the finding archify cannot give: two files that change
  in the same commits with no recorded dependency either way. It is claimed only
  where an import names its target (JavaScript and TypeScript, Python, C and
  C++ files, Go packages) and the scan read both files fully. Files of one Go
  package share code with no import, so such a pair is `same-package`. Java,
  Kotlin, C#, Rust, PHP and Ruby can use code with no import line at all, so
  their pairs are `unknown`. So is any pair with an unresolved import, or one
  behind a path alias like `@/lib/x` or a workspace package imported by name,
  because that import could be the missing edge. Before review, every
  same-package Go pair and every pair behind an alias read as hidden.
- **Go fan-in counts per package.** An import of a Go package credits every
  file of it except its `_test.go` files, which no importer can reach. The scanner cites one file, and the first version gave that file
  all the fan-in and its siblings none. Each item says which unit it counts in.
- **What history cannot say is a gap.** That covers a shallow clone, a
  `--max-commits` cut, merges (left out so a branch's changes are not counted
  twice), commits over 30 files (kept as revisions, left out of coupling), files
  marked `linguist-generated` or `linguist-vendored` or whose leading comment
  says they are generated (`@generated`, Go's `Code generated ... DO NOT EDIT.`,
  "Do not edit by hand"), files with too few commits to rank, and imports the
  scan could not resolve. Each gap is listed with its paths in `--format json`.
  Without the header check, Mirofy's own generated validators led its
  hidden-coupling list.
- **A shallow clone's boundary commit is left out.** git reports it as adding
  every file it holds. Counted, it gave every file a revision and its whole size
  as added lines, and the gap's "lower bound" was false.
- **Every number comes from one revision.** History and sizes are read at the
  commit. The checkout is scanned in place only when the only differences are
  the untracked files an earlier `hotspots` run wrote. Any other difference, such as
  an edit, a deletion, an untracked file or a renamed module in go.mod, means
  the scan runs in a temporary clean checkout of that commit. An earlier rule
  that let changes no adapter listed through missed go.mod and Cargo.toml, so a
  renamed Go module silently dropped every in-module edge. The temporary
  checkout is made without hooks or Git LFS downloads. It is removed on
  success, on error, and on Ctrl-C or SIGTERM. A checkout left by a killed run
  is removed by the next one. On Windows, a file still held open is retried and
  then reported as a warning, not as a failure. A subdirectory of a repository
  works, with paths relative to it.
- **`--since` is the same on every machine.** A date with no offset is UTC, a
  date that does not exist is refused, and a month step from the 31st clamps to
  the end of the shorter month. Over MCP the tool reads at most 5,000 commits
  unless asked for more, so `since: all` on a long history stays bounded.
  `--min-revs` (ranking) and `--min-coupling-revs` (coupling) are separate.
- **Renames are followed** with `git log -M` at a fixed rename limit, so a
  user's `diff.renames` setting cannot change the ranking.

`--format html` draws the ranked components as an ordinary architecture
document, with coupling as the dashed connection variant. A new overlay in the
viewer would have needed its own contrast proof in both themes, and row 4.18
already covers this one. The same analysis is the twelfth MCP tool. It answers
asynchronously, and without history to read it says so instead of returning an
empty ranking. The scanner's adapter list moved into
`packages/scanner/src/scan-repository.mjs`, and the model's choice between packages and
modules into an exported `componentIndex`. `hotspots` reuses both, so it
cannot group or read files differently from `map`. Conformance rows 6.35 to
6.38 prove this against a scripted repository with dated commits, a rename, a
merge and a sweep, and a second repository with a Go package, a TypeScript
path alias and a generated file.

The core manifest is re-baselined for `packages/core/bin/mirofy.mjs` (the command and its
help line, and the MCP host's asynchronous answers) and `packages/core/README.md` (the
command and the tool count). No golden digest moved: no renderer, schema or
viewer file changed.

### A pull request's change, drawn on the diagram

Mirofy told a reviewer *which facts* changed and left them to find those facts
on the picture. `mirofy delta --base <rev> --head <rev>` now draws it: both
revisions are checked out into their own worktrees, scanned and modelled, and
their union is laid out once, so the Before, Delta and After views share one
geometry and switching between them moves nothing. Added, removed and changed
components and relationships carry a glyph (`+`, `−`, `~`) and a line style as
well as a colour, the state is in each node's accessible name, and a change
list links every entry to its node with its citations, each pinned to the
revision it came from: a removal cites the base, an addition the head.

Identity is never guessed. A component matches only on its id and a
relationship only on its endpoints, so a package renamed in place is a removal
and an addition; when the two cite the same file, a `delta/unmatched-identity`
gap says so instead of claiming a rename. "Changed" means a label, a kind or
the set of files cited. Line numbers are cited on each side but not compared,
because any edit above an import moves them. A citation reads
`file[:line]@revision`: a package component cites its `package.json` without a
line. A switch between per-module and per-package modelling, a side whose model
has no components, a duplicate id, and any removal or loss of cited files
(component or relationship) while a scan recorded gaps are gaps too. The
repository URL is written with any credentials taken out of it. A large change is capped at 24 drawn components, changes first, and
anything changed that does not fit is listed as not drawn.

The page is one offline file, translated into all 12 locales (30 new catalog
keys, `delta.*`), keyboard operable, light or dark. The mark colours are
measured against every preset's canvas and node mask in both themes, and the
badge glyph against its disc (row 6.41); axe-core finds nothing serious in
either theme (row 6.43, Chrome). `--format svg --theme light|dark` writes a
static SVG with no script, no `foreignObject` and no reference outside the file,
and `assertCamoSafe` refuses anything else.

The GitHub Action runs it after both scans. The comment draws the delta as a
Mermaid flowchart, which GitHub renders from text, with labels from the
repository reduced to a character set neither Mermaid nor the fork-safe
sanitiser acts on. The light and dark SVGs, the interactive page and the JSON
ship in the workflow artifact: showing an image in a comment needs hosting it
somewhere GitHub can fetch, and the action's token is only trusted to comment.
The drift text and the rules are unchanged, and a delta that cannot be drawn
leaves them to stand on their own. `prepublish-guard` walks the new command
from the installed tarball.

Scope, stated: only the architecture diagram derived from a repository has a
delta. The other nine diagram types do not, and there is no GitLab integration.
The core manifest is re-baselined for `packages/core/bin/mirofy.mjs`, `packages/core/renderers/shared/i18n.mjs`, the npm page `packages/core/README.md`
and the new `packages/core/delta/repository-delta-view.mjs`; no golden digest moved.

### The Viewer speaks Traditional Chinese, Russian and Thai

Mirofy shipped nine Viewer locales and archify shipped a different set, so the
comparison was never clean: three languages archify lists, `zh-TW`, `ru` and
`th`, had no Mirofy equivalent. All three are in now, which makes twelve.
Every one of the 625 catalog strings is translated, with each placeholder and
markup token preserved, and the existing completeness, edge-whitespace and
label-in-name tests cover the new locales without special cases. `zh-TW` uses
Taiwan wording rather than a conversion of `zh-CN`, so it says terms such as 資料庫 and 語意 where the Simplified text would not. Russian has three plural
forms and the catalog carries two, so counted strings put the noun first
(`Узлов: {count}`) and read correctly for any number. Traditional Chinese and
Thai each get a system-font stack of their own, so `zh-TW` is not drawn with
Simplified glyph shapes and Thai finds a Thai-capable face; nothing is bundled
and nothing is fetched. The schema enum, the authoring contract and
`docs/locales.md` list all twelve, and archify now has no locale Mirofy lacks.
Like the other later locales, these are machine-drafted and welcome native
review.

### Simple Icons moves to 16.41.0, and the brand marks are regenerated

Same procedure as the 16.40.0 bump: `generated-brand-marks.mjs` is regenerated
through `packages/core/scripts/generate-brand-marks.mjs`, never by hand. Still
107 marks, and no path data changed, only the pinned version they cite. The core
manifest is re-baselined for that generated module and `packages/core/package.json`.

### parse5 moves to 8.1.1

parse5 is used only by the test helper that parses rendered HTML, so nothing a
user installs changes. The pin stays exact (`8.1.1`, not `^8.1.1`): the lockfile
Dependabot wrote used a range and is corrected to match `packages/core/package.json`,
and the same correction is made for the Simple Icons pin.
The core manifest is re-baselined for `packages/core/package.json` only.

## 2026-12-17

### Released as 0.10.0: ERDs from your database schema

`mirofy-cli` 0.10.0 adds `mirofy erd`, which draws an entity-relationship
diagram from SQL migrations (Postgres, MySQL and SQLite, replayed in
migration order, Flyway's version order included) or from `schema.prisma`.
A relationship is drawn only from a declared foreign key, never from a column
named like one, and a statement it cannot read is a recorded gap at its
line. `mirofy init <type>` now writes a starter of the type asked for, for all
ten types, and the README shows every type with a preview generated from its
registry example.

### `mirofy erd`: entity-relationship diagrams from SQL migrations and Prisma schemas

The ERD type could only be drawn by hand. `mirofy erd [repo]` now reads the
schema a repository already declares: `*.sql` migrations replayed in path
order (Flyway by version number; down migrations never), in Postgres, MySQL
and SQLite syntax, or `schema.prisma`, which wins over the migrations it
generated. The lexer knows each dialect's comments, strings, dollar quotes
and quoted names, so a `CREATE TABLE` inside a comment or a default value is
not a table.

- **Relationships come only from keys.** One per declared foreign key;
  one-to-one when the key's columns are also unique or are the whole primary
  key, many-to-one otherwise, optional when nullable. A `user_id` with no
  `REFERENCES` would be a guess, so such columns are counted in one gap and
  never drawn.
- **What it cannot read is a gap at its line**: views, triggers, functions,
  `DO` blocks, `CREATE TABLE ... AS`, a key naming a table that was never
  created or was dropped, and an `ALTER` on a table no migration created,
  which is never drawn as half a table. Data statements, transactions,
  settings and grants are read past, because none can change a table; the
  ERD README lists which.
- **Replay, not pattern matching.** A rename moves every key that pointed at
  the old name; `DROP ... CASCADE` takes the referencing keys with it; a key
  left dangling by a drop binds again when a table of that name returns,
  which is how SQLite and Prisma rebuild a table.
- Pinned with `--revision`, or on a clean checkout (cited at `HEAD`), every
  table, column and relationship cites the line that last shaped it. The
  output may not replace `erd.json`, a schema file it read, or an `erd.json`
  it did not write; each is a one-line refusal with exit 2. At most 150
  tables by default (`--max-tables`), most connected first, with the cut
  recorded.

- **Names follow the database.** Unquoted identifiers fold to lower case and
  double-quoted ones are exact, so `REFERENCES Mixed` is `mixed`, never
  `"Mixed"`; a name two tables share only by case is a gap, not a pick.
  `public.` and `main.` are dropped as the default schemas. Prisma's
  `@@map` and `@map` names are drawn, with the model or field name in
  parentheses, and are what a second SQL schema is compared against, so SQL
  that matches a mapped schema is not reported as disagreeing.

The ERD schema gains `gaps` and an optional per-column `sources`; the ERD
renderer shows the gaps beside the diagram, and the exporters' loss report
counts both where a format cannot hold them. Conformance row 1.26. The publish guard walks
`mirofy erd`, and its probe repository gains one migration with a foreign
key so the command has a schema to draw.

### The README shows all ten diagram types

The README named ten diagram types in one sentence and showed two. It now has
a "Ten diagram types" section: one tile per type, each with what the type
shows, how Mirofy builds it from a repository or a trace where it does (`map`,
`tree`, `timeline --diagram`, `class`, `import trace`), and a link to that
type's live gallery page.

The tiles are generated, not drawn. `npm run build:type-previews` renders each
type's registry example with its own renderer and reduces it with the same
`toStaticSvg` that `--format svg-static` uses. Two things differ from that
export, and both are about where the tiles are read. They skip the second copy
of the styling written as attributes, which only design tools need. They also
carry both themes in one file, the dark one behind `prefers-color-scheme`,
over the theme's own background. A pair of files per tile behind `<picture>`
would have cost about 180 KB more, and the repository had under 1 MB of room
in its 9 MB budget. The ten tiles together are 185 KB.

`check:readme` now fails when a registered type has no tile, when a tile
names a type the registry does not declare, when a tile's picture, name and
link disagree, or when a tile lacks the generator's marker. It also checks
the conformance badge against the matrix, which it had not. The archify
comparison's sources are re-dated to 2026-12-17 (archify main at 694919b,
still release v3.3.5); none of its cells changed.

### `init <type>` writes a starter of the type you ask for

`mirofy init workflow` used to write an architecture document named
`workflow.json` and say so, so the `validate workflow workflow.json` it
suggested next failed. Every one of the ten types now has a small starter (a
handful of objects, every required key, no optional ones) in
`packages/core/renderers/shared/diagram-starters.mjs`, and `init <type>` writes that type's.
An unknown type is refused with the list of valid ones. A test runs `init`,
`validate` and `render` for every registry type, so a new type fails it until
it has a starter.

---

## 2026-12-13

### Released as 0.9.0: class diagrams, the tenth type, and a cross-cutting review

`mirofy-cli` 0.9.0 adds class diagrams, drawn by hand or read by `mirofy
class` from TypeScript, JavaScript, Java, Kotlin and C# (`extends`,
`implements`, generics read correctly, a parent outside the repository drawn
as external, never invented). That makes ten diagram types. It also carries
the fixes from a review across everything that landed on 2026-12-13: C#
`using` directives resolve only into projects the file's project references,
draw.io and Excalidraw name every structure they cannot carry, `import`
refuses to overwrite its input through a link, and Mermaid labels can no
longer carry a directive.

### Findings from the cross-cutting review

- **C# draws no edge between projects that do not reference each other.** A
  `using` resolved to every file declaring the namespace, so two unrelated
  projects that both declared `Shared.Util` were drawn as depending on each
  other. A using now reaches only its own project's declarers and those of
  projects it references, transitively by `ProjectReference` (or by a
  `PackageReference` to a name a project here builds). When only unreachable
  projects declare the namespace, that is a gap, not an edge; `using static`
  and type aliases follow the same rule. Files outside
  every `.csproj` keep the every-declarer rule.
- **draw.io and Excalidraw say what they drop.** Cards, lanes, phases, stages,
  groups, segments, activations and a workflow's main path were left out
  without a word; every exporter now counts each one in `dropped`, and a test
  walks every example through all four exporters to keep it that way.
- **`mirofy import` checks file identity, not spelling.** A hard link or
  symbolic link to the input was overwritten; the shared output-path check
  now refuses it.
- Mermaid labels escape `%`, so a repository label cannot inject a
  `%%{init}%%` directive. draw.io's generic cells use `html=0`, so
  `Map<K,V>` shows as written.
- `mirofy timeline --diagram --title` refuses a missing or flag-like value
  instead of taking the next flag. History-timeline ids stay unique when a
  numbered id is itself a tag's slug (`v1.0`, `v1/0`, `v1-0-2`).
- Ruby `autoload :C, 'path'` resolves like `require`; a computed path is a gap.
- `mirofy tree` refuses an output that is its own `tree.json`, and a
  `tree.json` it did not write, with a one-line message.
- The site has a caption for tree, and the example PR workflows pin
  `Hasan-Laraib/Mirofy@v0.8.0`.

### A class diagram type, the tenth

Class hierarchies were the one kind of diagram people ask for about code that
Mirofy could not draw. `class` documents are `classes` (class, interface, enum,
abstract; fields and methods with a visibility glyph, static underlined,
abstract italic) and `relations` (extends, implements, composition,
aggregation, association, dependency, with optional multiplicities). As with
the ERD there are no coordinates to author: `packages/core/renderers/shared/class-layout.mjs` layers
the model so every supertype sits above its subtypes, and the other relations
pull their target down only where that contradicts no inheritance. Wide layers
wrap into rows, which never puts a child above its parent because a layer
holds no inheritance. The renderer draws UML end notation -- hollow triangle
for extends (solid) and implements (dashed), filled and hollow diamonds on the
whole, a dashed open arrow for dependency -- and labels and multiplicities are
placed clear of every glyph, the rule the ERD enforces, with the same gates.
An inheritance cycle, a relation to an undeclared class and a duplicate class
are coded diagnostics, never a hang or a dropped line.

`mirofy class <repo> [--revision R]` reads supertype clauses from TS/JS, Java,
Kotlin and C# declarations after the scanner's own comment and string
stripping, so a declaration in a comment or a string is not one. Pinned, every
class and relation cites its file and line at the revision, verified at
render; a clean checkout with no `--revision` is cited at HEAD. Read from code,
a class diagram keeps its own dashes: the viewer's statically-derived dash
would make every extends line look like implements and every card external,
so class lines and cards set theirs inline, and provenance stays in
`data-provenance` and the passport. A supertype that would close an
inheritance cycle is a Gap, not an error. What it will not guess is a Gap shown in the artifact: a supertype
written as an expression, one that names two declarations, a Kotlin or C#
supertype outside the repository (the syntax does not say class or
interface), member lists (not read: every compartment is empty and the gap
says so), languages it does not read, and the 200-class cap. A supertype the
syntax does classify but nothing declares is drawn as a dashed external class.

Exports: Mermaid `classDiagram` (export only; the importer does not read it),
draw.io UML swimlanes in plain text (html=0) with draw.io's own UML line ends
and end labels, and Excalidraw and PowerPoint from the same layout, each
listing what it drops. The publish guard walks `mirofy class` as it walks
`mirofy tree`. Conformance row 1.25. The standalone validator
generator now exports a reserved-word type id as `export { v as class }`.
The tracked-tree size budget moves from 8 to 9 MB: the tree was at 7.8 MB
before this type, and the class type's schema, compiled into the standalone
validator, put it 31 KB over (the reason is in `scripts/check-size-budget.mjs`).

### The publish guard walks `mirofy tree`

The first 0.8.0 publish was refused by `prepublish-guard.mjs`: the CLI
advertises `tree`, and the guard runs every advertised command from the packed
tarball before anything reaches npm. `tree` now runs there with explicit
output paths, so it does not write into the probe repository's `scan/`
directory that the drift step reads.

### Released as 0.8.0: nine diagram types, an audited palette, and a design pass

`mirofy-cli` 0.8.0 is everything that landed on 2026-12-13 after 0.7.0.
Four diagram types join the five: entity-relationship diagrams (crow's-foot
ends, and a cardinality that contradicts its key is refused rather than drawn
backwards), timelines built by hand or from git tags, trees including a
repository's own directory tree, and waterfalls with their critical path and
an importer for Jaeger and OpenTelemetry traces. Every preset's diagram colours
meet WCAG AA in both themes, measured pair by pair by conformance row 4.18.
The viewer chrome had a design pass that adds no network request, and the
README compares Mirofy with archify cell by cell, with the Mirofy cells
checked by `check:readme`.

### The README compares Mirofy with archify, and checks its own column

A first-time visitor had to read past the pipeline, the install routes and
every language's resolution rules before learning what Mirofy is for. The top
of the README now carries a 60-second start: one command, then the three
things that set the result apart from a drawing (every relationship cited,
gaps written down, pull requests gated on the base branch's rules).

A new "Mirofy and archify" section compares the two projects row by row,
including the rows where archify is ahead: the class diagram type, story
video, long-image exports, one-page explainers, dependency diagnosis views,
PR walkthroughs drawn on the diagram, and the `zh-TW`, `ru` and `th` locales. It also
says that Mirofy's viewer began from archify's MIT-licensed rendering core.
archify's cells are cited, section by section, in an HTML comment beside the
table, as of its commit `e49d268`. An earlier research note listed Excalidraw
and PowerPoint export and a CI gate among archify's features. They are not in
its released README; Excalidraw and PowerPoint export and a GitHub Action with
fail-on-drift are on its `dev` branch, unreleased, and the table marks them so.

Mirofy's column is checked by `check:readme`: the diagram-type count against
the registry, the languages against the scanner adapters, the locale count and
list against the catalogue, the MCP tool count against the server, the WCAG
palette row against conformance row 4.18, and the licence against the manifest.
The diagram-type cell says 9, the merged count; a class type is in progress
and is not counted. When it merges, the check fails until the README says so.

### A tree diagram type

Org charts, package layouts and directory trees are hierarchies, and drawing
one as an architecture diagram asked the author to place every box by hand and
gave the reader no promise that parents sit over their children. `tree`
documents are `nodes` with a `parent` pointer, and nothing else describes
their structure: the parent pointer IS the relationship, so the registry names
`nodes` as both collections and nothing can disagree with it. Exactly one root,
no cycles and no unknown parents, each refused by name as a `tree/structure`
diagnostic -- a forest or a loop drawn as a tree would be a different claim.

The layout is the tool's: Reingold–Tilford contours, children in declared
order, parents centred over their children, orthogonal elbow connectors that
share one bus per family, no arrowheads (containment reads by position).
`meta.orientation` is `top-down`, `left-right`, or `auto` (the default), which
turns sideways once the top-down tree would be wider than 1440px -- about nine
cards, the widest row a desktop viewport shows at 1:1 -- because a wide tree
scrolls badly sideways and well downwards. Cards grow to fit their own label;
only a label that cannot fit a 280px card at the 8px legible minimum is an
error. The shared composition gates all run on the result, so "no connector
crosses a card" is checked, not asserted; under `showcase` a jog shorter than
16px is drawn straight down from the parent's edge instead.

In the viewer each parent gets a collapse toggle, drawn by the viewer rather
than the renderer so a static SVG, a print or an export carries no dead
buttons. Folded cards leave the tab order as well as the screen, the change is
announced through a live region in all nine locales, and the finder unfolds the
ancestors of a card it lands on. Each toggle follows its own card in tab
order and names the cards it controls; a selection inside a subtree that folds
moves to the folded card. Exports always carry the whole tree. The layout is
iterative, so a document that reaches an exporter unvalidated cannot overflow
the stack, and a long cycle is reported with its first eight ids.

`mirofy tree <repo>` draws a repository's directories from the scanner's own
inventory -- git's ignore rules and all -- to `--depth` (default 3), with each
directory's file count and, when one source extension dominates, a language
badge; a directory of Markdown gets no badge rather than a plausible one. Each
node is `statically-derived`, and with `--repo-url`/`--revision` cites a file
the inventory found in it, verified against the pinned revision. Pinned, the
inventory is `git ls-tree` at that revision through the scanner's filters, so
the counts describe the commit the citations point at and an untracked file
cannot fail verification; unpinned, the subtitle says the counts are the
working tree's. What is not drawn -- directories past `--depth` or the 400-node
cap, dot-directories, skipped directories, symbolic links, submodules -- is a
Gap in the document's `gaps`, listed in the artifact and marked on the card it
hangs from; a cap cut never advises raising `--depth`. Long or CJK names are
shortened to the card's real room rather than refused, and the default output
lands in `scan/`, which the scanner skips.

Exports: Mermaid has no tree grammar, so a `flowchart TD` (or `LR`) with one
edge per parent pointer; draw.io, Excalidraw and PowerPoint get the rendered
positions. Each receipt reports that card details and badges are not carried.

Re-baselined: every golden digest (the viewer template gained the collapse
module, its styles and its live region, and `tree` is a new golden mode), and
the core drift manifest (the new schema, renderer, layout, examples, and the
evidence resolver now reading a tree's node citations as node evidence).
Rows 1.24 and 5.21.

### Waterfall diagrams: a trace over time, with the path the end waited on

An eighth diagram type, `waterfall`: one row per span, nested under its parent
in depth-first order, drawn against a time axis that steps in 1, 2 or 5 times
a power of ten and ends at the trace's end (rounding the end up to the next
tick spent up to a fifth of the timeline on nothing). Bars take their
service's palette role. An error span gets a warning glyph and a dashed
outline as well as its colour, so it survives greyscale print and every
colour-vision type. A span that outlives its parent is allowed -- fire-and-
forget work really does -- and its overrun is drawn with a dotted outline and
a tick where the parent returned. Refused, as diagnostics: a span that ends
before it starts, an unknown parent or service, a parent loop, and a child
that starts before its parent.

The critical path is a backward walk after the one trace viewers such as
Jaeger use, documented in `packages/core/renderers/waterfall/waterfall-model.mjs`: from the
root that ends last, take the child that finished last at or before the
cursor, walk into it, move the cursor to its start, repeat. It is a greedy
latest-finishing chain, not the longest one. It differs from Jaeger's in two
ways: a child that outlived its parent is never on it, because nothing waited
for it, and a child ending exactly at the cursor qualifies (`<=`, where Jaeger
uses `<`), so back-to-back calls stay on the path. A literal "follow the last-finishing child
down" chain was tried first and marked only four spans of a checkout whose
cart, stock and payment calls ran one after another.

Spans are the type's nodes; its relationships are `links` (OpenTelemetry span
links, Jaeger FOLLOWS_FROM), because a parent is a field on the span and the
hierarchy is the row order. Span `sources` resolve against `--repo-root`:
repository evidence now walks each type's registered node array rather than
only `components`, which changes nothing for the five existing types (their
nodes cannot carry sources).

Exports: Mermaid has no trace grammar, so a waterfall leaves as a `gantt` with
`dateFormat x`, times shifted to start at 0, the critical path as `crit`
tags; it is one-way, and the loss report says so. draw.io, Excalidraw and
PowerPoint get each span as a box at its start and length; error spans keep a
⚠ prefix there, and the loss report names the axis, the critical path and
the service text as dropped; past a minute, the gantt's clock-style axis
wraps, and the loss report says that too. Span links are routed around every
bar, duration label, error glyph and overrun tick between their rows, and a
link with no clear route is refused; the crossing and route-rhythm gates run
on the routes. The five gates that judge authored sides, flow, corridors,
borders and drawn link labels are declared exempt with a reason each.

A span's accessible name says what its drawing shows by shape and weight:
error or OK status, critical-path membership, and an overrun.

`mirofy import trace <trace.json>` reads an OpenTelemetry (OTLP JSON) or
Jaeger JSON export into a waterfall. Everything it does not map -- attributes,
events, span kinds, resource and process tags, an absent parent, a link out of
the trace, a status code or reference type it does not know, a second
CHILD_OF, a processID with no process, a field that should be a list and is
not, a duplicate span id, two ids that would collide as document ids, and a
nanosecond time written as a JSON number past 2^53 -- comes back as a gap
naming where it was. Its default output is `<stem>.waterfall.json`, and an
output path that is the input is refused. It does not guess a
service's kind, adopt an orphan, or shift a skewed clock: a child that starts
before its parent is reported as probable clock skew and left as exported.

Two examples (a checkout request; a slow page load whose timed-out call
decides when the page is done), conformance row 4.19, and UI strings in all
nine locales, with Arabic isolating the durations it interpolates. Golden
digests were recorded for the new type only (`test:golden --update`): the
thirty-six existing digests are unchanged. `scripts/core-manifest.json` was
re-baselined for the new files and the repository-evidence change. README:
eight types, forty-eight gallery artifacts, and the matrix counts the new row;
the pipeline figure's fact count, the README's fact count and its count of
Node builtin imports were updated from the measured self-scan.

### Entity-relationship diagrams, the seventh type

`diagram_type: "erd"`: entities with typed columns (`pk`, `fk`, `unique`,
`nullable`), and relationships with a cardinality (`1:1`, `1:N`, `N:1`,
`N:M`). Two examples ship with it, a SaaS billing schema and an e-commerce
schema, and the billing one is the golden fixture (conformance row 1.23).

**No coordinates.** Every other type is authored with positions; nobody wants
to place twenty tables by hand, and a schema already says where they go. So
`packages/core/renderers/shared/erd-layout.mjs` derives the layout: layers by foreign-key
direction, cycles broken at the first back edge in declaration order, sources
pulled next to their nearest child, barycentre ordering, and each card's key row
lined up with the row it joins. Vertical runs live only in the channels between
layers, and a route that skips a layer crosses it through a gap no card
occupies, so a route cannot pass through an unrelated table by construction.
The shared clean-flow gate still checks it, because "by construction" is a
claim. The layout is a shared module rather than renderer code because the
draw.io, Excalidraw and PowerPoint exporters need the same geometry: an export
laid out differently from the artifact would be a second diagram.

**The line ends on the row that joins.** Crow's-foot glyphs sit on the card
edge at the foreign-key row on one side and the referenced column's row on the
other, which is the part of an ERD a reader actually needs. The "1" end is
`||` unless the key is nullable (`o|`); the "N" end is always `o<`, because
a schema can require a child to have a parent but never a parent to have
children, and drawing `|<` would claim one. The conformance test reads the SVG
back and checks each glyph's row; moving the attach points one row down fails it.

**A bad reference is an error, not a missing line.** A key naming a table or
column the document does not declare, or a relationship naming a missing
table, fails with `erd/fk-unknown-entity`, `erd/fk-unknown-column` or
`erd/relationship-unknown-entity` and the JSON pointer of the offending field.

**A cardinality that contradicts the key is an error.** The many side holds
the foreign key; `orders 1:N customers` with the key on `orders` fails with
`erd/cardinality-contradicts-fk` instead of being drawn the way the key
says, and a relationship with no key left to stand for fails with
`erd/relationship-without-key`. Relationship `id` is required.

**Labels never cover a crow's foot.** The layout places relationship labels
along their own route, a glyph's reach clear of both ends, and widens each
channel so they fit; the render gate fails a label over a glyph
(`erd/label-covers-notation`) or away from its route, and a schema too dense
for its labels fails with `erd/label-no-room`, which says to drop labels or
split the diagram. Rows have spoken names (name, type, keys spelled out) and
each relationship a localized description with the legend's notation words.

Exports: Mermaid writes `erDiagram` (the importer does not read it yet, so the
test checks the grammar's shape rather than a round trip); draw.io writes
real tables with a cell per column, as plain text (`html=0`) so a type
like `ARRAY<STRING>` survives, and edges bound to the joined rows, using
draw.io's own ER arrows; Excalidraw and PowerPoint draw grouped table shapes
and carry each cardinality in the relationship's label, and say so in
`dropped`, since neither has a crow's-foot line end. Entity `sources` are
verified by `--repo-root` like component sources: evidence now walks each
type's own node array from the registry rather than only `components`.

New viewer strings in all nine locales. No change to the template or to any
existing render: the golden manifest gains six ERD digests (one per preset,
new baseline for a new type) and no existing digest moved. The self-scan figure in `assets/pipeline.svg`
was redrawn from the scan.

### The viewer chrome and the gallery get a design pass

The diagram itself does not move: its labels are still set in the mono face the
layout measured, and no diagram colour token changed, so row 4.18's contrast
proof stands as it was. What changed is everything around it.

- **No new network request.** The chrome names IBM Plex Sans first (the face
  the project site uses) and uses it only if the reader already has it
  installed. It is never fetched: the artifact's only external reference is
  still the optional JetBrains Mono webfont it had before. Everyone else gets
  their platform's own interface font, and that is what the screenshots were
  checked in.
- **Toolbar: one grouped bar, on purpose.** The toolbar used to be free-standing
  pills, each with its own shadow, and a test forbade separators between them.
  That decision is reversed: the controls now sit in one bar grouped as
  appearance, playback and output, with a hairline between groups. Every
  control is still its own button with its own state, and tap targets stay
  44 px. Export, the one control that leaves the page with a file, is the only
  filled one, in the theme's own ink rather than a decorative hue. The bar is
  defined once, in `01-structure.css`, and the tests now assert that design
  rather than the old one. Under 420 px wide, theme and present show only their
  icons (their accessible names keep the words), so Export does not wrap onto a
  row of its own.
- **Type.** Chrome text that was 8 to 10 px (the dock's zoom detail, the guided
  views' play and all controls, the chapter deltas, panel eyebrows) is now at
  least 11 px. Tracked-capitals eyebrows read in sentence case. Some
  less-visited panels (the export menu hints, passport metadata) still carry
  smaller text; they are the next pass, not this one.
- **A collision fixed.** The fixed toolbar used to sit over the right end of
  the guided-views strip on every artifact that had one. The title and the
  toolbar now share one band and the strip starts below both.
- **Attribution.** It referenced `--border`, `--muted` and `--accent`, none of
  which the palette defines. The border never drew and, worse, the focus
  outlines were invalid, so a keyboard reader tabbing to "Create yours" or the
  dismiss button saw no ring at all. A browser test now checks the computed
  outline.
- **Surfaces and motion.** One radius per level and two elevations instead of a
  shadow per component; hover and pressed states are the theme's text colour
  at low strength. Chrome transitions stop under `prefers-reduced-motion`; row
  4.6's census moves from 34 to 35 for that reset. The Print / PDF export item
  gained the icon it was missing.

The site's "five types, six presets" section is now a grid of every gallery
artifact, each card showing its own `svg-static` preview in the preset it
names, with a type badge. Filters for diagram type and style are revealed by
script, so without script every card shows. In the dark scheme the light
previews sit on a dimmer plate instead of glaring.

Golden digests and the core manifest were re-baselined (viewer chrome design
pass), and the README screenshots were recaptured from the real viewer.

### A timeline diagram type, and one built from git history

`timeline` is a sixth typed diagram: dated events (`milestone`, `release`,
`incident`, `change`, `note`) and spans on a horizontal time axis, one band per
lane, with relationships such as incident -> fix release. Two examples ship: a
two-year release history and a 47-minute incident postmortem.

Nothing in it is placed by hand, because a timeline whose author must position
every label goes stale the first time an event is added. The layout chooses
the tick unit from the range and the room its labels need (minutes to
decades; a document dated only to the day never shows clock times), alternates
labels above and below their markers and then stacks them, ties a stacked label
to its marker with a leader no other label covers, and cuts a long quiet stretch
out of the axis as a marked break. A dense cluster that leaves no such slot keeps
the no-overlap rule and gives up the leader rule, since overlapping labels are
unreadable.

Dates are parsed field by field rather than with `Date.parse`, which rolls
2024-02-30 into March and would draw an event on a day nobody wrote. They are
formatted with `Intl.DateTimeFormat` in the document's locale, always in UTC,
so a render does not depend on the machine's time zone. A reversed span, an
unknown lane, an impossible date, and dates mixed with `order` steps are each a
diagnostic with its own code and JSON pointer.

Exports: Mermaid gets its own `timeline` grammar, written in time order rather
than document order. draw.io, Excalidraw and PowerPoint place events and spans by
time rather than on a grid, and list what they lose: the axis, the marker shapes
and commit citations. Event `sources` are now verified with `--repo-root` like
architecture components; before this they were not read.

`mirofy timeline --diagram out.timeline.json` writes a timeline document from git:
tags become releases and commits whose subject says revert, hotfix or incident
become incidents. Each event cites its commit sha. Those incident events say in
their detail line that the label comes from a commit message and is not an
incident record.

Events whose markers would land within a few pixels of each other in one
lane share one marker with a count badge and one box that lists them row by
row. Before this, forty events on one day took twenty tiers of labels and
leaders. Each event is still its own focusable row, so search, tracing, views
and evidence still reach it. The shared marker's accessible name and tooltip
list every label. An event is announced with its kind in the document's
language and, when it has one, its commit. A span of any kind except the
default phase shows that kind's glyph beside its name, so its kind does not
depend on colour.

The Mermaid exporter orders periods with the renderer's date parser.
`Date.parse` read a date-time with no offset in the exporting machine's zone
and rolled an impossible date into the next month, so the same document
exported in a different order in Tokyo than in UTC. A date that cannot be read
is placed last and reported as a loss.

From git: a shallow clone, a repository with no tags, and a tag whose commit
the clone does not hold are each reported. They appear on the console and in
the document's subtitle, and a tag that points at a missing commit is reported
as a missing commit, not as a missing date. Before this, git failed outright
on a tag whose object was missing. When there is nothing to draw, the command
exits non-zero and writes nothing, rather than producing an empty timeline that
looks like a quiet project. An incident found by a keyword in a commit message
is `inferred`, not `statically-derived`, because nothing in git records an
incident. `--events` must be a whole number from 1 to 200.

Re-baseline: all 30 existing golden digests changed, together with the 6 new
timeline ones. The cause is the viewer catalog embedded in every artifact,
which gained the six timeline kind labels (`viewer.kind.milestone` and the
others) so that the passport names a kind in the document's locale. No geometry changed in any existing type.

### Released as 0.7.0: four more languages, a pull-request gate, and three more ways out

`mirofy-cli` 0.7.0 is everything below this line that landed on 2026-12-13:
C/C++ (CMake, compile_commands), C#, PHP (composer autoload) and Ruby
(load paths per project) join the scanners, each one checked against real
repositories (hiredis, nlohmann/json, Clean Architecture, Laravel, Sinatra)
before it shipped, and fixed where a real repository found a wrong edge. The
GitHub Action comments the architecture change on a pull request and gates
on the base branch's own rules. Diagrams export to Mermaid, to an editable
PowerPoint deck with the evidence in its speaker notes, and to paper through
the viewer's print stylesheet. Diagram types are declared once, in a registry.

### Diagram types are declared once, in a registry

No rendering change: every golden digest and built artifact is byte-identical.
One visible difference: `doctor` now reports the registry as a file of its own,
and an installation missing it is told so by name. Every other command refuses
to run without the registry and names the missing file, rather than reading an
empty type list and calling every type unknown.

The five diagram types were spelled out at eleven sites -- the CLI's accepted
set, its `init` and `doctor` lists, the preview server, the library's
`DIAGRAM_TYPES`, `writeDiagram`'s guard, the composition table, the validator
generator, the example renderer, the golden matrix, the usage text -- plus
copies of "which array holds a type's nodes or relationships" (CLI, brand marks,
repository evidence, the model, both exporters). They disagreed on order and
nothing checked them against each other, so the next type would have had to
find all of them, and the one it missed would surface later as "unknown
diagram type".

`packages/core/renderers/shared/diagram-types.mjs` now holds one entry per
type: its id, reference example, node and relationship arrays, Mermaid
grammar and whether it carries repository evidence. Schema and renderer paths
are derived from the id, so a misnamed file fails a test rather than falling
back. `packages/core/test/diagram-types.test.mjs` holds every entry to its own
files: a schema that names it, a regenerated standalone validator, a renderer
that calls `writeDiagram` with its id, and an example that validates and
renders. `test:golden` now also fails when a registered type has no golden
digest, since a check that only walks the manifest passes a type it was never
told about.

It lives in packages/core because that is the only package published; the
model and the exporters import it the way they already reach into core. Lists
that mean something narrower keep their own copy and say so: the view
compiler's derivable types, geometry repair's per-type axis readers, the
benchmark prompts, scenario recipe counts and the site's per-type copy.
`generated-validators.mjs` was regenerated in registry order (same schemas,
same checks, renumbered functions), and `scripts/core-manifest.json` was
re-baselined because diagram types are listed once.
The model and the exporters now import the registry from core, so the
self-scan finds two more relationships (export and model on core) and more
facts: the README figures and the hero (`node scripts/build-hero.mjs`, which
now draws `export`) were updated from the measured scan.

## 2026-12-13

### Seven more Viewer locales, and real right-to-left

`meta.locale` now accepts `ja`, `ko`, `es`, `de`, `fr`, `pt-BR` and `ar`
alongside `en` and `zh-CN`: nine in all. Japanese was among the most requested
languages for this kind of viewer, and Arabic is the one that proves the chrome
can actually mirror rather than merely translate.

The catalogue keeps its one-tuple-per-key shape, so every key now carries nine
strings and a short tuple still throws at import. The tests check that every
translation keeps exactly the placeholders of its English source, that every
locale renders all five modes with its own `lang`, and that no locale is
English in disguise (at most 5% of strings identical to the source).

Arabic writes `dir="rtl"` on the page. The chrome mirrors because its
placement now uses CSS logical properties (`inset-inline-*`,
`padding-inline-*`, `text-align: start`), which change nothing for a
left-to-right page. The diagram does not mirror: its SVG carries
`direction="ltr"`, because a diagram's left-to-right flow is the author's
layout, not text direction. A Chrome test renders the same example in `en` and
`ar` and asserts the toolbar, dock and Node Finder swap sides while the SVG and
a node inside it stay where they were. Panels docked by measured geometry (the
Radar and the Lens) keep choosing their side by measurement.

CJK and Arabic get per-language system font stacks; nothing is bundled. The
Japanese stack names Japanese faces before the Chinese ones, because Han
characters are shared and the first face decides the glyph shapes.

The new translations were machine-drafted and reviewed for terminology
consistency, not by native speakers. `docs/locales.md` says so, asks for
corrections, and explains how to add a locale.

The golden digests and `scripts/core-manifest.json` were re-baselined for one
reason: the built template's stylesheet changed (physical left/right replaced
by logical properties, plus the font stacks and the RTL arrow flip). The
rendered SVG for `en` and `zh-CN` is byte-identical; `dir` and `direction` are
written only for a right-to-left locale.

Review follow-up. Browsers count `scrollLeft` from the right edge of a
right-to-left box and go negative leftwards, so every scroll target computed
from the left edge clamped to zero: a narrow Arabic stage opened at the end of
the diagram and the camera could not reveal anything. Scrolling now goes
through two small helpers that translate to and from a physical offset, the
chapter, story and route strips centre by measured boxes, and a narrow Arabic
stage opens at the diagram's left edge. The chapter list and the route journey
step with the arrow keys in reading order. A 390px Chrome test covers all of
it and fails on the previous code.

Accessible names that differ from a button's visible text now start with that
text (`Link kopieren: fokussierter Knoten`), in every locale, including five
English names that never did (`Show all`, the route Find buttons, the radar
open and close names). A test reads the label/name pairs from the template and
checks every locale. Another checks that edge whitespace matches English,
because two messages are joined to the next string. Arabic arrows now point
the reading way, with each name isolated by U+2068/U+2069 so that two Latin
node names cannot reverse them. Japanese and Korean editorial headings get
their own serif stacks. The goldens and the manifest move again for the same
reason as above: the built template changed.

Merged forward onto main, which added Print / PDF and the PowerPoint export.
Their six new catalogue keys are translated into all nine locales, and the
print stylesheet drops the toolbar reserve with `padding-inline-end` so it
also clears it on an Arabic page. Goldens and the manifest were re-baselined
once more after the merge, for the built template.

### Accuracy fixes from running the new adapters on five real repositories

hiredis, nlohmann/json, CleanArchitecture, laravel/laravel and sinatra were
mapped and every finding traced to a line. Four were silent wrong edges or a
missing component, which is worse than a gap, so each now has a failing test
first and a fix.

- **C/C++: `$<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}...>` is an include
  directory.** hiredis declares its root that way; skipping it recorded 41 of
  its own `#include <hiredis.h>`-style lines as third-party packages. Only the
  `${CMAKE_CURRENT_SOURCE_DIR}`/`${CMAKE_CURRENT_LIST_DIR}` form inside it is
  read: a relative path there is not made absolute the way a plain one is, so
  it stays skipped, as does `$<INSTALL_INTERFACE:...>` (the install prefix is
  not the repository). A quoted include of an ISO C or C++ standard header
  that the repository does not hold (`"limits.h"`) is that header by the
  language's fallback rule, not a gap; any other unresolved quoted name is
  still a gap.
- **C#: a namespace that is also somebody else's no longer fans out.**
  CleanArchitecture declares `Microsoft.Extensions.DependencyInjection` in
  three projects to host `AddX` extension methods, so every
  `using Microsoft.Extensions.DependencyInjection;` linked to all three and the
  diagram drew Infrastructure/Data depending on Web. When the namespace has a
  runtime root, or is a package id that the using file's own project
  references, and no project in the repository builds under that name, the
  using is recorded as that package. An in-repo declarer is then an edge only
  from a file that writes one of its type names or of the extension methods
  it declares in that namespace. A written name is a necessary condition, not
  proof: the word may bind elsewhere, and members the compiler calls by
  pattern with no name written (a collection-initializer `Add`, `GetAwaiter`,
  `Deconstruct`, `GetEnumerator`, query syntax) are missed. A `global using`
  of such a namespace cannot say which file uses which declarer, so it is a
  gap for them, not N edges.
- **Ruby: each sub-project has its own conventional load path.** The file's
  nearest directory with a Gemfile, Rakefile or gemspec contributes its
  `spec/`, `test/` and `lib/`, so `require 'spec_helper'` in
  sinatra-contrib/spec resolves instead of becoming `package:gem:spec_helper`.
  Per project rather than pooled, because no single rspec run sees two
  sub-projects' spec_helper.rb. Computed-require reasons now quote the
  argument alone, not `(f })` or `(lib if lib)`.
- **Code at the repository root is a component when a subdirectory uses it.**
  hiredis keeps its library at the root, so its diagram had two boxes, neither
  of them hiredis, and 186 edges were dropped as outside any package. The root
  becomes a module (id `.`, labelled with the repository's directory name)
  only when a file in a subdirectory imports a root-level code file, and it
  owns only root files that statically-derived facts name, so a Compose
  `depends_on: db` never resolves to it; a root of
  configuration, or a `package.json` read from a subdirectory for a version, does not qualify.
  No golden digest moved.
- **`mirofy map` in a checkout runs the workspace packages.** The git-ignored
  `packages/core/pipeline/` copy was preferred even when stale, and one built
  before the Ruby and PHP adapters read 0 of 282 files under a banner claiming
  both were supported. Preferring the sources is simpler and more certain than
  a freshness check. A checkout is recognised by the sibling package.json
  naming `@mirofy/<pkg>`, so an installed copy never runs an unrelated
  `node_modules/<pkg>`. `scripts/core-manifest.json` is re-baselined for
  `packages/core/api.mjs`, `packages/core/bin/mirofy.mjs` and the new test.

## 2026-12-13

### Diagram colours meet WCAG AA contrast in every preset and theme

Every preset's diagram colours now meet WCAG AA contrast (1.4.3 text 4.5:1,
1.4.11 node boundaries and edges 3:1) in both themes; under simulated
protanopia and deuteranopia, node kinds are either 8 ΔE00 apart or told apart
by their sigil. For typical colour vision they are at least 15 ΔE00 apart.

Only okabe-ito and meridian had any contrast check before.
`packages/conformance/src/palette-audit.mjs` measures the colours a diagram
paints against what is really behind them: node label, sublabel and tag on the
node's fill; kind-coloured and `.t-dim` labels on their mask; legend text and
`.t-dim` annotations on the canvas; workflow lane titles; Semantic Lens chips;
the editorial plate badge; every node stroke and edge against the canvas; and
each kind's sigil on its fill. Translucent fills are composited first, over the
opaque mask a node sits on and over the panel and page for the canvas,
including both ends of signal-flow's gradient and editorial's tinted edge. No
renderer draws large text, so no text pair gets the 3:1 allowance.

Not covered: viewer chrome beyond the Semantic Lens chips (toolbar, panels,
`--text-faint` except that it stays above `--text-dim`), the print palette,
delta views, and the static SVG export, which has no background of its own.

Run against the old palette, 175 of 1,094 pairs failed, in all twelve
palettes. The worst were classic light's amber stroke as tag text at 2.89:1,
`--text-dim` at 2.31:1, and cloud against messagebus 1.6 ΔE00 apart under
simulated deuteranopia. The tokens were moved mostly in lightness and chroma.
Hue moved too: up to 12.7° on a chromatic stroke (okabe-ito's dark blue), and
further on the near-grey external strokes, where hue is barely visible. For
example the classic light cloud stroke went from `#d97706` to `#9e5a00` (2.89
to 4.86:1 on its fill) and the classic light arrow from `#94a3b8` to
`#8291a6`. Four kind pairs stay under 8 ΔE00 with simulated deficiency, three
in okabe-ito and one in editorial; each is named in the audit, and the test
requires it to still be under the floor and to draw a different sigil.

Okabe-ito's hues are held to within 15° of the published ones in both themes.
In the dark theme two of them are no longer the published values: vermilion
`#d55e00` and blue `#0072b2` are under 4.5:1 as text on the dark ground, so
they are lightened. --text-faint was darkened in three light presets so that
UI hints keep more contrast than `.t-dim` accents. Every golden render moved
with the palette, and the golden manifest was re-baselined for that reason.

Proved by conformance row 4.18.

### A GitHub Action that reports drift and rules on pull requests

`action.yml` at the repository root is a composite action. On a pull request it
scans the base and the head and posts one comment, found by a
`<!-- mirofy:pr-report -->` marker and edited in place on every push, holding
the `architecture-rules.json` results, the architecture drift, and a link to
the rendered head diagram uploaded as a workflow artifact. The report is built
by `packages/explain/src/pr-report.mjs` and always goes to the job summary too.

The two halves are deliberately unequal. **Drift never fails a build**, as the
evidence-drift workflow already argued; only a violated rule is counted, and
only `fail-on: rule-violation` turns that count into a red build. An unproven
rule is listed as unproven: not a violation, so it fails nothing, and not a
pass. A missing rules file is said out loud, because a comment silent about
rules reads as "the rules passed". A rules file that cannot be evaluated fails
an opted-in gate rather than passing it.

The trust model: never `pull_request_target`. Same-repository pull requests get
the comment directly; a fork's read-only token gets the job summary and a
notice, and `examples/workflows/` ships the two-workflow split (a read-only
`pull_request` run uploads the report, a `workflow_run` run posts it after
checking the pull request's head is the commit the report was for). Mirofy runs
from the action's own checkout at the pinned ref, so nothing is installed in
the caller's repository. `evidence-drift.yml` now runs the action itself
(`uses: ./`, `comment: false`, still read-only). Row 6.27; docs in
`docs/github-action.md`.

Hardened after review, before it shipped. The rules that gate are now the
**base's** (`rules-from: base`, the default), evaluated against the head's
model: read from the head, a pull request could delete or loosen the rules
judging it. A changed file is still evaluated and shown as "Proposed rules
(not gating)". `fail-on: none` now holds even when Mirofy itself breaks: no
step runs under `bash -e`, a failure is reported as "Mirofy could not produce a
report" with a warning, and only the opt-in gate exits non-zero. Text from the
pull request is made inert in the comment (no mentions, links or HTML), the
sticky comment is matched by author as well as marker, and the fork-safe
comment half escapes the attacker-authored report it posts.

### Print / PDF from the viewer

Archify could print a diagram and Mirofy could not, not cleanly: Ctrl+P
already hid the toolbar, but a reader zoomed in kept the camera's inline
transform on paper (it outranked the print stylesheet), Presentation Stage's
viewport-high, overflow-hidden page was never undone for print, and the
blueprint preset printed its 48px shadow as a grey smear under the stage.

**Export → Print / PDF** now calls `window.print()` and nothing else. The
browser's own "Save as PDF" keeps text and paths as vectors, which no canvas
export can, and it needs no headless browser and no dependency. Everything
that makes the page fit for paper is the `@media print` stylesheet, so the menu
item and Ctrl/⌘+P print the same page: landscape on whichever paper the reader
picked (naming A4 would make a Letter printer scale it, and the reverse), light
palette forced, legend kept because it is part of the SVG, every viewer panel
hidden by name rather than only through a `.no-print` class a future panel
could forget. P is taken by story playback, so there is no new single-key
shortcut; the guide lists Ctrl/⌘+P.

Paper has no Semantic Passport, so a printed diagram could not say which
commit it was drawn from. A diagram with verified repository evidence now
prints a small caption under the stage naming the repository and the full
revision: seven characters on paper is a lookup, not a citation. Without
verified evidence there is no caption, rather than one that looks sourced.

Conformance row 6.28 reads the built template. The golden digests and the core
manifest were re-baselined: the template gained a print stylesheet and a
Print/PDF action, and nothing else in them changed.

### Editable PowerPoint export, evidence in the speaker notes

`npm run export -- pptx <type> in.json` writes a `.pptx` deck
(`packages/export/src/pptx.mjs`): a title slide, the whole diagram, then one
slide per guided view with everything outside the view faded. Every component
is a real shape and every relationship a real connector bound to the shapes it
joins (`stCxn`/`endCxn`), so dragging a box in PowerPoint, Keynote, Impress or
Google Slides drags its arrows. A screenshot pasted into a deck is dead on
arrival; this is the version people can argue with.

The evidence travels. Each slide's speaker notes list the citations for what is
on it as `path:line@revision`, with provenance, owner and deployment, so a deck
shown in a review can still answer "where did this arrow come from?". That
makes this the one exporter whose loss report does not list citations or guided
views -- it carries them -- and a test fails if it claims otherwise.
`lossReport` takes what a target carries for exactly that reason: a false loss
line teaches the reader to skip the report as surely as a missing one.

Colours are the viewer's own light palette for the document's preset, read from
`packages/viewer/src/tokens`, with the translucent fills composited over the
mask once so they edit as plain colours. That import is a real new dependency
(export -> viewer), so the self-model now has 22 relationships and the hero was
regenerated with `node scripts/build-hero.mjs`; `export` now appears in it.

No dependencies: the ZIP (`packages/export/src/zip.mjs`, STORE only, fixed
timestamps so the same document gives the same bytes) and the OOXML are written
by hand. The test reads the archive back with its own walker. The CLI now
writes binary when an exporter returns bytes; a string write would have
re-encoded every byte above 0x7f and corrupted the archive. Row 6.29.

## 2026-12-13

### Repository evidence on unrecognised forges: merged forward onto main

No behaviour change from this entry. The branch was brought up to date with main,
`scripts/core-manifest.json` was re-baselined for the built template only (the
viewer change in this branch alters the built template), and the 2026-09-22 entry
below describes the actual change.

## 2026-12-13

### Mermaid export, readable by the Mermaid importer

`npm run export -- mermaid <type> in.json` writes a `.mmd` file
(`packages/export/src/mermaid.mjs`). Mermaid is the one format that renders
where people already write -- GitHub and GitLab markdown, Notion, Obsidian -- so
it is the cheapest way out of this tool. Because the importer reads Mermaid, it
is also the cheapest way back in, and that is what the export is held to: a
flowchart exported and imported again comes back with the same ids, types,
labels and edges, and with no gap. The test runs the real importer, not a
parser written for the test.

Architecture, workflow and dataflow become `flowchart LR`, with each component
type carried by node shape (the importer's shape table, read backwards);
sequence becomes `sequenceDiagram` with messages in `y` order; lifecycle becomes
`stateDiagram-v2`. Boundaries become subgraphs, nested where one boundary's
members all sit inside another. State types are reported lost rather than
written as `[*]`: the importer reads `[*]` as new states of its own, so a round
trip would invent two, and `[*]` cannot tell success from failure. Labels are written with Mermaid entity codes (`#quot;`,
`#91;`, `#lt;` and so on), in one pass, because a second pass escapes the codes
themselves. An id that is a keyword, or starts with one followed by a hyphen
(`end-user`, `default`), is renamed.

The importer changed to meet it. It read every `end` line as a component called
`end` and every `subgraph` line as a gap; it now reads subgraphs as boundaries
(kind `region`, since Mermaid has none, and nested membership carried outward),
skips `direction` lines, and records a stray `end`, an unclosed subgraph or an
empty one as a gap. It also decodes `#quot;`, `#amp;`, `#lt;`, `#gt;` and
`#NN;` in every label, so an escaped label comes back as written. Boundaries
and escaped labels now survive export and import.

Like the draw.io and Excalidraw exports it reports what it lost, computed from
the document: citations, lanes, stages, authored positions, state and
participant types, and any id renamed because Mermaid's grammar cannot hold it
(`end`, `a--b`, a hyphen in a state id). An edge to a node that is not there is
left out and counted. Mermaid would draw the missing end as a node of its own,
which would be a component nobody wrote.

Two fixes in the shared export code came out of this. The loss report counted
citations on components only, so citations on connections, messages, flows
and transitions were dropped without a word, in the draw.io and Excalidraw
exports too. And `toGraph` read a dataflow's nodes from `components`, where the
schema has them under `nodes`, so a schema-valid dataflow exported as an empty
canvas. The exporter map moved to `packages/export/src/index.mjs`, so that
`drawio.mjs` and `mermaid.mjs` do not import each other. Conformance row 6.26.

### C and C++ includes

Pointed at a C or C++ repository, Mirofy drew nothing and named every `.c`,
`.h` and `.cpp` file as unread. `packages/scanner/src/adapters/cpp.mjs` reads
`#include` now, headers included — a header's own includes are edges too.

C is the first language here whose resolution rule is not in the source. Where
`#include "x.h"` lands is decided by `-I` flags, so lookup is pinned to what the
repository itself states: a quoted include is looked for beside the including
file, then in the include directories `CMakeLists.txt` and
`compile_commands.json` name. CMake paths are read when literal, or when they
are spelled `${CMAKE_CURRENT_SOURCE_DIR}/...` or `${CMAKE_CURRENT_LIST_DIR}/...`
outside a `function()` or `macro()` body, where both mean the directory the
CMakeLists.txt is in. Any other variable or generator expression is skipped
rather than half-evaluated, and so is every include call inside a function or
macro body, where even a literal path is relative to the caller. From
`compile_commands.json` it reads `-I` and `-isystem`, and `-iquote` for the
quoted form only, as the compiler applies it. A skip only narrows lookup; an
include that then resolves nowhere is a gap at its own line.

Include directories are **pooled across every build file in the repository**,
not kept per target. A file in one target can therefore resolve through a
directory another target declares, and a header that two of the pooled
directories both hold is a gap rather than a pick: the flag order that would
decide it belongs to one compile command, and the pool has none.

An angle-bracket header no include directory holds is system or third-party
by the language's own lookup rule, and is counted and named as
`package:cpp:<header>` rather than drawn. A quoted include found nowhere, a
computed `#include MACRO`, `#include_next`, and a header found in two include
directories are all gaps: each depends on compiler flags this tool does not
have, and picking one would be the guess it exists to refuse. The judge reads
the first two and the computed include back as questions
(`packages/judge/src/gaps.mjs`). Conformance row 2.22.

### C# usings and project references

Pointed at a .NET repository, Mirofy drew nothing and named every `.cs` file as
unread. `packages/scanner/src/adapters/csharp.mjs` reads `using` directives and
`.csproj` project references now.

A `using` names a namespace, and a namespace is neither a file nor a directory:
any file may declare any namespace, and most are declared by many files. So the
index is read from the `namespace` declarations themselves — block, file-scoped
and nested — and a using resolves to every file that declares what it names,
one fact per declaring file, each cited at the using line. That is more edges
than Java draws for one import, and it is what the using says: which of those
files the code needs is only known once the compiler binds names.

A namespace declared in this repository always wins. Otherwise one whose first
segment is `System` or `Microsoft` is the runtime or the SDK and is recorded as
`package:dotnet:<namespace>`, counted and named but not drawn; anything else is
`package:<namespace>`. `using static` names a type and resolves to the file that
declares it; an alias resolves as a namespace when one is declared and as a type
otherwise. A static using of a type our own namespace does not hold, a using of
a namespace that exists here only as the prefix of a longer one, and an alias of
something that is not a name are gaps.

A using written inside a namespace resolves the way the compiler resolves it:
its first identifier is looked up in the enclosing namespaces, innermost first,
then outward, then at the top level, so `namespace Acme { using Billing; }` is
Acme.Billing. Read as a top-level name, it would have been a package called
Billing: the repository depending on a copy of itself. `System` and `Microsoft`
stay runtime namespaces even when the repository declares a corner of them,
because almost every project on an older framework declares the
`System.Runtime.CompilerServices.IsExternalInit` polyfill. Before that rule,
`using System;` in every file was a gap claiming System belonged to the
repository. The judge reads the two `using ... names` gaps as questions. It
does not read the alias gap or any `ProjectReference` gap: their answers are in
the build system and the file system, not in source.

`ProjectReference` entries are `config-derived` edges between project files. A
reference to a `.csproj` that is not in the repository, or one built from an
MSBuild property this tool does not evaluate, is a gap. Conformance row 2.23.

### Simple Icons moves to 16.40.0, and the brand marks are regenerated

The catalogue is pinned to one Simple Icons version on purpose, so a bump of that
dependency is only complete once `packages/core/renderers/shared/generated-brand-marks.mjs`
is regenerated through `packages/core/scripts/generate-brand-marks.mjs`, never edited by
hand. The count stays 107; only upstream path data changed. The core manifest is
re-baselined for exactly two files: that generated module and the pinned version in
`packages/core/package.json`.

### Toolbar buttons now name themselves with the words they show

axe-core 4.14 enforces `label-content-name-mismatch` (WCAG 2.5.3): a button whose
visible text is `PATH`, `MAP`, `Light` or `100%` but whose accessible name never
contains that text cannot be activated by a speech-input user who says what they
see. Five toolbar buttons did exactly that. Their `aria-label` now includes the
visible text, set both in `packages/viewer/src/html/02-markup.html` and where the
viewer rewrites it at runtime. One node, the attribution dismiss button whose only text is a lone `x` glyph, is reported by axe as undecidable rather than failing, so it is listed with its reason in `EXPECTED_INCOMPLETE` in `packages/conformance/test/accessibility.browser.test.mjs`. The accessibility gate was not loosened. The built
template was rebuilt and the core manifest re-baselined for that file alone.

### PHP uses and includes

Pointed at a PHP repository, Mirofy drew nothing and named every `.php` file as
unread. `packages/scanner/src/adapters/php.mjs` reads `use` and `require` /
`include` now.

PHP writes its resolution rule into the repository, so nothing here is
inferred from layout. A `use` is resolved through the PSR-4 map every
`composer.json` declares, under `autoload` and `autoload-dev`, array values
included, longest prefix first as Composer's own loader tries them:
`use App\Http\Kernel` with `"App\\": "src/"` is the file Kernel.php under src/Http. If that
file is not there it is a gap, not a dependency — the prefix says this
repository owns the name. A grouped `use App\Models\{User, Post}` is one fact
per name, and `use function` and `use const` are read too (PSR-4 never applies
to them).

With an autoload map, the map alone says which namespaces this repository
owns, and Composer loads a file only through an autoload entry. A name outside
every PSR-4 prefix that is declared only in files no entry covers is external:
a committed `_ide_helper.php` declares hundreds of Laravel facades, but the
class that runs is the vendor's, and trusting the stub drew edges into it and
made every `Illuminate` import "ours". Declared in a file a `classmap`, `files`
or PSR-0 entry covers, it is a gap naming that entry, never an edge: that is
what runs, and those entries are not resolved here. With no
composer.json, what the files declare (`namespace` plus `class`, `interface`,
`trait`, `enum`, `function`, `const`) is the only statement there is, so it is
used: a declared name resolves to its file, and a name in a namespace the files
declare but nothing declares is a gap. Anything else is a dependency, named at
its first two segments (`package:Illuminate\Support`);
an unqualified `use DateTime;` that nothing here declares is PHP's own, counted
and named as `package:php:DateTime` and not drawn.

`require` and `include` are edges only when the path is a literal:
`__DIR__ . '/x.php'` (or `dirname(__FILE__)`, the same directory) is relative
to the file's directory, `dirname(__DIR__)` to its parent, and a bare
`'lib/x.php'` is looked for beside the file, then at the repository root.
`__DIR__ . 'x.php'` with no leading slash is a gap: PHP makes it `<dir>x.php`.
A literal found nowhere is a gap; any other expression is a computed include,
and a gap. Composer's generated `<vendor-dir>/autoload.php` (from
`config.vendor-dir`, default `vendor`) is counted as
`package:php:composer-autoload`, not reported missing. Under one composer.json
a class found in two of a prefix's directories resolves to the first, as
Composer's loader does; two composer.json files claiming it is a gap. Comments, heredoc and nowdoc bodies and the HTML outside
`<?php ... ?>` are blanked before anything is read, and a `use` inside a class
body (a trait) or a closure's `use ($x)` is not an import. A short `<? ` open
tag is a gap: whether it opens PHP is `short_open_tag`, which is
configuration. The judge reads the unresolved `use`, the missing include and
the computed include back as questions (`packages/judge/src/gaps.mjs`).
Conformance row 2.24.

### Ruby requires

Pointed at a Ruby repository, Mirofy drew nothing and named every `.rb` file
as unread. `packages/scanner/src/adapters/ruby.mjs` reads `require` and
`require_relative` now, in `.rb`, `.rake` and `.gemspec` files, the
Rakefile, the Gemfile and `config.ru`. `Kernel.require` counts;
`send(:require, ...)` is a computed gap.

Ruby has two lookups and only one of them is in the source.
`require_relative` is relative to the requiring file, so it resolves to a
file that is there or it is a gap. `require` walks `$LOAD_PATH`, which is
run-time state, so it is resolved only against the directories the repository
declares: lib, the literal `require_paths` of every gemspec (RubyGems'
default, lib beside the gemspec, when one states none), `-I` and
`--default-path` in `.rspec`, the literal `libs` of a Rake test task, and the
conventional spec and test directories, which RSpec and Rake add as surely as
lib. A name found in two of those directories is a gap naming both. A name on
none of them is `package:gem:<first segment>` -- `require 'net/http'` is
`package:gem:net`. The `gem:` prefix is not decoration: a bare `package:net`
or `package:http` matched Node's builtin list and hid a real gem as a
builtin.

There is deliberately no Ruby standard-library list. `json`, `set` and
`net/http` ship with Ruby and are also gems, and which copy loads depends on
the Gemfile and the installed Ruby; a list kept here would be a guess that goes
stale. So the standard library and gems are both external packages. A file
deeper in the repository that shares a gem's name is not that gem:
`require 'logger'` stays Ruby's logger even beside a namespaced logger.rb,
which is reached by its own longer name. A name with a slash is different:
`require 'billing/charge'` with a billing/charge.rb under app/services is
the repository's own code on a load path added at run time, so it is a gap
naming that file, never a gem.

A require relative to the working directory
(`'./x'`), an absolute path, and any non-literal argument -- a variable, an
interpolated string, a concatenation -- are gaps too. The two
`File.expand_path` spellings whose answer is in the source, against
`__dir__` or `__FILE__`, resolve like `require_relative`. Comments,
`=begin`/`=end` blocks, heredoc bodies, string and regex literals are not
read as code. A literal that never closes -- an unterminated string, a heredoc
whose tag never comes -- is a gap at the line it opened, because everything
after it was read as text; a `/` read as a regex ends at its line, so a
division misread as one cannot swallow the file. `load` and `autoload` are not
read yet. The judge reads the
named and computed gaps back as questions (`packages/judge/src/gaps.mjs`).
Conformance row 2.25.

## 2026-10-11

### `mirofy-cli/api`: the renderers are callable now

`import 'mirofy-cli'` did not give you a library. It gave you the CLI — the
package's `.` export is `packages/core/bin/mirofy.mjs`, which reads `process.argv` at module
scope, so importing it *ran the command* and, with no arguments, printed usage.

The renderers underneath were no better. They are standalone scripts: input
path, output path, configuration through environment variables, write a file,
exit with a status. They export nothing. There has never been a function to
call, which is why "expose the renderers as an importable library API" is the
single most-discussed request against the upstream project this one forked
from.

`mirofy-cli/api` is that function. Three of them:

```js
import { render, validate, map } from 'mirofy-cli/api';
```

It spawns exactly what the CLI spawns, and that is the design rather than a
shortcut: the API and the command cannot disagree about what a diagram looks
like, because they run the same renderer the same way. A caller sees an async
function returning a string. Whether that string came from a subprocess is an
implementation detail, and the day the renderers become importable modules this
signature does not move.

Two things it does that the CLI cannot:

**Nothing here calls `process.exit`.** The CLI does, through `fail()`, and that
is correct for a command — but a library that kills its host process is not a
library. Every failure throws a `MirofyError` carrying the renderer's own
structured diagnostics, so a caller branches on `error.diagnostics[0].code`
rather than matching against prose that was never a contract.

**`validate` answers rather than throws.** "This document is invalid" is a
finding, not an exception. Someone checking a hundred documents should not need
a hundred `try`/`catch` blocks to collect the answer, so an invalid document
resolves to `{ok: false, diagnostics}` and only an unaskable question — an
unknown diagram type — throws.

`map` gained one thing the CLI leaves implicit: it refuses a directory that is
not a git repository, with `input/not-a-repository`, instead of letting the
scanner fail three steps later. The requirement is not incidental — every fact
is pinned to a revision, so a directory with no commit has nothing for the
evidence to cite — and that deserves one sentence rather than a captured
stderr buffer.

Fifteen tests, including the one that matters most: importing the module is
spawned in a real subprocess and asserted to print its sentinel and nothing
else. Grepping the source for an import of the CLI would have been the easy
test and the wrong one, because the CLI can be reached indirectly and what
actually matters is that importing this module produces no output and no exit.

`packages/core/` gained two files, so `scripts/core-manifest.json` is
re-baselined in its own commit — which is what that gate asks for: not that
core never changes, but that it never changes without someone saying so in a
reviewable diff.

### The reserved `inferred` slot now has something allowed to fill it

`inferred` has been the sixth of the six published provenance classes since the
visual system was written. It is in `common.schema.json`'s enum, it is accepted
on every connection, and `packages/viewer` has always painted it — a faded
dashed edge, three-on-five. Nothing has ever emitted one. The honest coverage
report has the same hole in the other direction: `coverage.mjs` opens by quoting
a contract about "what was derived, **inferred**, and not analysed" and then
partitions files into three buckets, none of them that.

Both were empty for a good reason, and `fact.mjs` states it: a scanner may
claim `statically-derived` or `config-derived` and nothing else, because
"`inferred` would be a guess dressed as a finding, which is the one thing the
scanner rule forbids."

That rule has not moved. `@mirofy/judge` is a separate package that nothing
calls, and it is permitted to guess for exactly one reason — it attaches a
probability and a receipt to every guess. The scanner stays honest by never
guessing; the judge stays honest by never concealing that it did. Delete the
package and every other command behaves identically; `scan` does not call it,
`compile` does not read what it writes.

It asks about one thing: imports the scanner recorded that it *could not
resolve*. A computed specifier — `import(someVar)` — is the case worth paying
for, because the target is genuinely unknowable statically and usually obvious
to a reader. A gap reading `unreadable: EACCES` is never asked about; nothing
was read, so there is nothing to have an opinion about, and asking a model to
guess at a file nobody opened is the failure this package exists to avoid.

**The field everyone would reach for is not what it sounds like.** The obvious
design prints the model's `confidence` on the edge. Its own reference documents
that number only as a normalised spread of the probability distribution — the
closed form for three options is `(3 × p_max − 1) / 2` — and the AI SDK docs go
further and say it "is not the selected option's probability or a portable
confidence measure". The reading everyone has in mind, *90% means right 90% of
the time*, appears in launch coverage and nowhere in the reference. Printing it
on a diagram that argues for checking claims would have been the exact thing
this repository refuses. So the package uses the `noul` primitive, which returns
a probability and carries no `confidence` field at all, and the word is not
printed anywhere.

Four smaller decisions came the same way, from the documented behaviour rather
than from taste. The model version is pinned rather than aliased, because
`--min` is a threshold tuned against one version and an alias moves underneath
it. One question per HTTP call, because partial-failure semantics for a batch
are documented nowhere and one-per-call means the situation never arises. The
state sent per question is a few lines around the citation, because "large state
full of irrelevant detail" is a listed defect of this model version. And the
client speaks one named wire dialect: at least three incompatible contracts
front the same model, and the gateway one renames the answer field, so a
mismatched endpoint would have read every probability as missing instead of
failing — the response reader refuses a body it does not recognise rather than
coercing one.

Nothing in `packages/core` changed, and nothing needed to. `compile.mjs` already
passes `labels[0]` and `provenance` through verbatim, so a relationship carrying
`provenance: 'inferred'` and a label renders through the existing pipeline. The
alternative was a `confidence` field on a connection, which every schema here
forbids via `additionalProperties: false` — and buying it would have meant
re-baselining the core manifest for what is, from core's side, no change at all.

The package added one gap to this repository's own scan, and it is kept
deliberately: the scanner reads a regex literal in `gaps.mjs` as a computed
import. That makes `@mirofy/judge` a candidate against a component it does not
import, which is precisely the mention-versus-dependency distinction the
question is written to reject. The self-scan figures in `README.md` and
`assets/pipeline.svg` moved to match.

64 tests, all offline, no key and no socket — the client is injected. The
fixtures are written to the *documented* wire shape rather than captured from a
live call, and the test headers say so, because they prove the adapter matches
the published contract and cannot prove the contract matches the server.

### Two high advisories, neither of them ours

`brace-expansion` 1.1.18 → 1.1.21 and `fast-uri` 3.1.6 → 3.1.8, both reached
only as transitive devDependencies — the first through `eslint` → `minimatch`,
the second through `ajv`. Both are patch bumps inside their parents' existing
ranges; no package here declares a runtime dependency and none gained one.

No behaviour change. Worth recording anyway, because of how it surfaced:
`check:audit` passed locally and failed on every CI leg hours later, on an
unchanged lockfile. The gate asks a live advisory endpoint, so a green commit
goes red when the database moves rather than when the code does. That is the
gate working — but it means "it passed when I ran it" is not a durable claim
about this particular check, and the lockfile was already carrying both before
any of today's work.

---

## 2026-09-22

### A repository on a forge we do not recognise is no longer a rendering failure

`detectHost()` knows six public forges. Until now, a diagram whose repository
was not on one of them could not be rendered at all: the evidence path raised
`repository-evidence/url-invalid` and stopped. Self-hosted GitLab, self-hosted
Gitea and enterprise GitHub were all excluded, which is an odd thing for a tool
whose stated value is that it runs offline.

The reason the failure existed was that the renderer wanted to build a web
link, and could not. But **the link was never the evidence.** A fact's
substance is its path, its line range and its revision, and all three are
present and checkable in a local checkout. Making the convenience mandatory
inverted the priority.

So an unrecognised host is now a supported state. Such a repository reports
`host: "local"` and `treeUrl: null` — a consumer can act on that without
parsing prose — and the returned object carries a `limitations` entry naming
the repository, the reason, and the URL that was declared. `limitations` is
absent, not empty, when every repository is hosted, so nothing changes for
anyone who was already fine.

A malformed value that is not a URL at all still fails. That is an authoring
mistake, not a property of the repository, and the two should not collapse
into one.

The viewer previously filled a missing tree URL by concatenating
`repository.url + '/tree/' + revision`. With `treeUrl` now legitimately null
that fallback would have fabricated a link to a destination that does not
exist, so the href is dropped. A dead link claims a destination exists; no
link claims nothing.

**The passport line stays visible, unlinked.** Dropping the *anchor* is right;
dropping the *line* was not, and briefly it did. The removed hard failure was
load-bearing in one specific way: an author who mistyped `guthub.com` used to
be told so, loudly, at render time. `limitations` records the typo faithfully
but nothing reads it — not the viewer, not the CLI, not the layout binary — so
in a rendered artifact it lives only inside the embedded JSON, which is to say
in devtools. So a local repository now shows its declared URL **whole**, scheme
and domain included, as plain text: `https://guthub.com/acme/app @ 56e37d0`.
The domain is the informative half on a self-hosted forge — it says *which*
internal forge — and it is the only place the typo reaches a human. Hosted
repositories still show the stripped `owner/repo` and still link. The
"Open verified repository revision …" accessible label goes with the href: on
something that cannot be opened it would be the same overclaim, relocated to
the accessibility tree.

**A whole URL is longer than the line it sits on.** That line is one flex item
in a chip capped at 22rem — `nowrap`, `overflow: hidden`,
`text-overflow: ellipsis` — sharing its row with the VERIFIED pill. A hosted
slug is bounded by the strip to `owner/repo`; a declared URL is not, and a
realistic internal forge URL overruns. As a single text node the part that got
clipped was the *tail*, which is ` @ 56e37d0` — the revision, which is the
evidence — and with no `title` there was no way to recover it. The URL and the
revision are separate elements now, on the same line and in the same order,
with only the URL permitted to ellipsise and the revision not permitted to
shrink. A long URL clips in the middle of its path instead, so both
load-bearing halves survive: the domain, where a typo shows, at the start, and
the revision at the end. The visible text is unchanged, and a `title` carries
the whole string for a mouse — an addition, not the fix, since `title` is
invisible to touch and unreliable for assistive tech. Hosted repositories keep
the single text node exactly.

The anchor's `target`, `rel` and `referrerpolicy` were static markup, so an
unlinked repository line kept them while an unlinked *source* citation was
deliberately denied the same three. Inert without an href, but the asymmetry
stated two different rules for one principle. They are set alongside the href
now and cleared alongside it, so the line carries link affordances only when it
is actually a link.

**And every cited source location, not only the repository line.** The passport
draws one anchor per citation, and that anchor's href came straight from
`blobUrl()` — which a local repository answers with null for every source. A
null assigned to `href` serialises as `href="null"`: a clickable link that
resolves against the artifact's own URL, one per cited line, and a diagram
cites far more lines than it has repositories. Those entries now render as the
same text unlinked, exactly as the repository line above them does: same file
label, same `L12–20`, same path, and no href, no `target`/`rel`, no
"Open verified source …" label and no `↗`. A citation carrying no line range
used to fall back to the bare words "Open ↗", which is only an offer to click;
with nothing to open, that slot is absent instead. What a hosted repository
renders is unchanged, byte for byte.

For the same reason the artifact now carries the declared URL in
`repository.url` for a local repository, where it previously carried `null`
(the local adapter has no canonical forge URL to offer). `host: "local"`
already tells a consumer this is not a canonical forge URL; a null there told
them nothing and, in the viewer, threw.

**What this does not cover.** A repository with *no remote at all* is still
refused, and deliberately so: three separate things block it — the evidence
path requires an origin remote, the published JSON schema makes an
`https://` url required, and the layout binary drops a repository that has no
origin before the new code is ever reached. Relaxing a published schema is a
public-contract change that deserves its own design rather than a quiet
widening here.

---

## 2026-09-10

### Four commands that shipped, were tested, and could not be run

`explain`, `assert`, `timeline` and `drift` were written, tested, and inside
the published tarball. No user could reach any of them.

They existed only as root-repo npm scripts, so they ran for someone who had
cloned this monorepo and for nobody else. The roadmap marked all four shipped —
and it was right about the code, which is why nothing looked wrong. The README
was worse than silent: it documented all four in the product's own feature
voice, as `npm run assert`, `npm run timeline`, `npm run explain`. Anyone who
read the front page and installed the package found none of them, and the
README that actually ships to npm did not mention them at all.

Every gate was green throughout. `check:readme` verified the *numbers* in the
root README and the *commands* in the npm one; the publish guard walked what
the CLI advertised. Nothing asked whether the front page told people to run
something they could not.

So: all four are CLI commands now, and `assert` and `timeline` are MCP tools as
well, because "is this change allowed" and "what has been moving here" are
questions an agent asks *while* editing — one that has to shell out to ask them
will not ask at all.

The second half of the bug was quieter than the routing. Each command's
defaults resolved against its own installation directory, so even once reached,
`timeline` would have read the history of `node_modules`. They take `--root`
now, the CLI passes the working directory, and the tests run every command from
inside a throwaway repository **with no explicit paths** — passing `--model`
would exercise the command and walk straight past the bug.

Three smaller things fell out of the same defect. The error hints said *"run
`npm run scan`"*, which an installed reader cannot do either. `npm run export`
was offered as a user-facing escape hatch, and the export package is not
bundled into the CLI at all — it is labelled as needing a checkout now. And the
git-log reader moved out of `packages/explain/bin/timeline.mjs` into
`packages/explain/src/git-log.mjs`, so the MCP server and the command share one
invocation rather than two copies that drift.

`check:readme` gained the claim that catches this class, and it took two
attempts to make a real one. The obvious check — every command shown must be
one the CLI advertises — passes happily on `npm run assert`, because there is
no `mirofy` token in that line to notice. The claim that actually bites is
narrower: when a name is **both** something the CLI advertises and an npm
script, the page must teach the CLI spelling. `check` is the one documented
exception, since `npm run check` is this repository's whole gate while
`mirofy check` validates a rendered artifact — four shared letters and nothing
else in common.

Verified by planting the original defect back and watching the gate fail, and
by removing `--root` and watching seven of the fourteen new tests fail.

### The supply-chain alert, explained and then held to

Scanners flag this package for **shell access**. The flag is correct, and a
project that asks you to check its claims should account for its own alerts
rather than explaining them away.

It spawns two things. `git` — `rev-parse HEAD` for the commit an artifact
cites, `check-ignore --stdin` so the walk respects your `.gitignore`, and
`-C <repo> …` for the file and line behind each edge. That one is not
removable: the whole claim is that every relationship names the commit it came
from, and nothing but git can answer that. And Node itself, for the pipeline
steps and, on request, Chrome for `visual-check`.

What the alert cannot distinguish is the part that matters. There is no shell —
every call passes an argument array, so no metacharacter in a path or a branch
name is ever executed — and no command is assembled from a string. SECURITY.md
now says so, and `check:shell` holds it true rather than leaving it an
assurance. Both claims were checked by planting their opposite.

For scale: every skill on the skills.sh audit index, Anthropic's and Vercel's
included, shows 0 Socket alerts, so this one is a genuine outlier and worth
answering. Snyk's Med Risk is not — Vercel's own `find-skills` carries it.

`check:shell` took three attempts, and the failures are the reason it exists.
The first matched call sites and flagged eighteen `regex.exec(line)` calls in
the parsers, none of them a child process. The second used a character class
whose backslash did not survive being written into the file, so `[{,s]` matched
nothing and the check passed while a planted `execSync` import sat in the tree.
It compares exact names now. A check that passes because its own pattern is
broken is the failure this repository exists to refuse.

SECURITY.md also said the project was at `0.1.0`. It is at `0.6.0`.

### SKILL.md is watched, after its version rotted twice in three days

It said `0.1.0` while the package was on `0.5.5`. That was fixed on the 7th,
with an entry in this file about it. It then said `0.5.5` while the package was
on `0.6.0`, because 0.6.0 shipped the next day and nobody edited the field.

Twice is not carelessness, it is a missing mechanism. The version, the name and
the description length are now three of the claims `check:readme` verifies, and
each was checked by planting its opposite: a version left behind by a release, a
skill renamed away from its package, and a description pushed past the limit.

The description limit is worth stating plainly rather than leaving as a number.
It is 1024 characters, it is hard, and a longer one is truncated or rejected
depending on the runtime — either way the losses come off the end, which is
exactly where the trigger phrases are. The current description sits at 1,008.

Written without regular expressions, deliberately. The first version of this
check used four of them, and every one lost its backslashes on the way into the
file and matched nothing — a check that passes because its pattern is broken is
the precise failure this file exists to prevent.

## 2026-09-08

### The site says how an agent reaches it

The landing page argued the idea and showed the evidence, and said nothing about
the three routes added this week. It is the page every post points at, so a
reader arriving from one saw a CLI and nothing else.

A section after **One command**: the skill, the MCP server, the plugin. It ends
on the sentence that makes them one thing rather than four — the agent never
draws the diagram, it runs the command you would have run, so nothing it reports
can drift from what the CLI reports.

The registry name is read from `server.json` rather than typed into the
template. A second copy is a second place to be wrong, and a wrong one sends a
reader to nothing; `check:server-json` already holds that file to the package it
advertises, so the page inherits a checked claim instead of making a new one.

### The npm page is watched now, which is why the root README never drifted

Two README files, one gate. The root one stayed correct through a week of daily
changes; the npm one — the surface most people actually land on — went stale
within days. The difference was not care. `check:readme` watches one of them.

It watches both now, and the eleven new claims are chosen for the ones that rot:

- **The pinned example names the current version.** It says `@0.6.0`, and it is
  wrong the moment a release ships without someone editing it. It was edited by
  hand on six consecutive releases in one day. Remembering is not a mechanism.
- **Every command the page teaches exists.** The commands are read *out of* the
  page and checked against the CLI's own `--help`.
- **The MCP registry name matches `server.json`**, because a wrong one sends
  people to nothing.
- **Zero runtime dependencies**, settled against the manifest rather than
  asserted.

The command check was written wrong first, and it is worth recording how. It
began as a hardcoded list — `map`, `demo`, `init`, `render`, `validate`,
`guide`, `mcp` — asked against the CLI. That passes whatever the page says: it
verifies the CLI has the commands *this file remembers*, which is a different
claim. Planting the defect exposed it — the page was made to document a command
called `serve` and the check stayed green. Reading the commands out of the page
makes the same mutation fail, as it should.

Every one of the new claims was checked by planting its opposite: a version bump
without the pin, a documented command the CLI lacks, a stripped command list, a
changed registry name, and a runtime dependency appearing.

Three surfaces had fallen behind, and the npm one mattered most.

**`packages/core/README.md`** is what appears on npmjs.com, and it knew nothing
about any of it — no skill, no MCP server, no plugin, not even the `mcp`
command. Every route added this week was invisible on the page most people
actually land on. It now carries all four, and the sentence that keeps them from
reading as four products: the agent never draws the diagram, it runs the command
you would have run, so nothing it reports can drift from what the CLI reports.

**`CONTRIBUTING.md`** described a gate list that had drifted badly — a 10 MB
budget that is 8, a 56-row matrix that is 105, `check:audit` described as the
raw `npm audit` it stopped being, and four gates missing entirely. It is
rebuilt from the actual chain, and it now says why three of them exist: each was
added because something failed *silently* rather than loudly, which is the only
kind of failure that earns a gate.

It also still claimed Node `>=18`. The floor is `>=20.12` — the release
`Dirent.parentPath` landed in, which `build-pipeline` now uses without a
fallback.

### A Claude Code plugin, carrying both halves

`.claude-plugin/marketplace.json` declares one plugin that brings the skill and
the MCP server together, so a Claude Code user gets both from one install rather
than wiring an MCP server by hand after adding a skill.

The interesting part is what the first attempt got wrong. `"source": "./"` reads
like the obvious choice — the plugin is this repository — and it fails:
installing copies the whole monorepo into the plugin cache, hits the workspace
symlinks under `node_modules`, and dies with `EPERM` on Windows. A plugin has no
business shipping a monorepo.

The source is the npm package instead. It is already published, already
versioned, already carries `SKILL.md` at its root, and is a few hundred
kilobytes rather than a working tree. `skills` is then simply `./`.

Verified by installing it and reading the inventory back rather than trusting
the manifest: **Skills (1) mirofy, MCP servers (1) mirofy**, ~354 tokens
always-on. The test marketplace and plugin were removed afterwards.

That makes three routes to the same package, and the README now says the thing
that keeps them from reading as three products: the agent never draws the
diagram. It runs the CLI you would have run, which is why nothing it reports can
drift from what the CLI reports.

### 0.6.0 — the agent channels, opened

Two ways an agent can reach this, researched rather than guessed at, and one of
them turned out to have been open the whole time.

**Skills.** `npx skills add Hasan-Laraib/Mirofy` already worked. It was never
documented, so nobody could know. Tested rather than assumed — the reading of
the specification said the walker only looks at the repository root, `skills/`
and a few agent directories, which would have missed `packages/core/SKILL.md`
and meant real work to fix. It finds it. One command installs the skill for
Claude Code, Cursor, Gemini CLI, Amp and a dozen more, and the README says so
now. The whole gap was a missing line of documentation.

**MCP registry.** This needed the work. The official registry proves a publisher
owns a package by matching `mcpName` in `package.json` against `name` in
`server.json`, so both are here, along with the launch arguments that select the
`mcp` subcommand rather than starting the bare CLI — without them a client runs
`mirofy-cli` with no command and gets usage text on stdout, which is a parse
error rather than a message anyone reads.

`check:server-json` gates the four claims that file makes about a package living
somewhere else: the ownership name, the package identity, the version, and the
launch arguments. A version drift there is not cosmetic — it is either a
rejected publish or an accepted entry pointing at something nobody can install.
This project shipped that exact class of bug twice in one day, `SKILL.md` saying
`0.1.0` against a package on `0.5.5`, and `pipeline.svg` saying 14 gaps against
a scan that said 15. Both were caught by gates. This is the gate for that file.

### The MCP server was finished, working, and unreachable

Nine tools over stdio — `callers`, `dependencies`, `impact`, `upstream`,
`path`, `find`, `orphans`, `gaps`, `summary` — answering from the same engine
the CLI uses, so the two cannot disagree. It worked. Nobody could run it.

`packages/mcp` was marked `private: true` and never published. `explain`, which
it imports, was not among the packages staged into the published tarball. And
the configuration in the README read:

    { "command": "node", "args": ["packages/mcp/bin/mcp.mjs"] }

a path that resolves for exactly one person: someone who has cloned this
repository. Every agent client that speaks MCP — which is most of them now —
was shut out of a finished feature by packaging alone.

It is now a CLI command, so it travels with the package that is already
published rather than becoming a second thing to release:

    { "mcpServers": { "mirofy": { "command": "npx", "args": ["-y", "mirofy-cli", "mcp"] } } }

`explain` and `mcp` join the staged packages. The server resolves `./scan`
against the CALLER's working directory rather than a checkout root, which is the
difference between "works for the author" and "works": the old entry point
defaulted to its own repository's `scan/`, correct for one machine. The version
it reports to clients is read from the manifest rather than repeated — the
private package said `0.1.0` while the tool was on `0.5.5`.

Verified from a packed tarball, not from the checkout: install, `map`, then
`initialize` and a `tools/call` over stdio.

This also added a gap to Mirofy's own scan, 14 to 15, and the README and
`assets/pipeline.svg` now say 15. The new gap is the dynamic import this command
uses to reach the staged module. The scanner cannot statically resolve a
computed specifier, so it reports one — which is the tool doing exactly what it
promises, on its own source.

## 2026-09-07

### The skill description advertises what the tool is actually best at

`SKILL.md` is how an agent decides whether to invoke this at all, and it opened
with creating diagrams from a typed JSON specification. Mapping an existing
repository — the thing with thirteen repositories of evidence behind it — was one
subordinate clause near the end. An agent asked to *"map this repository"* or
*"what does this codebase depend on"* had weak signal to match on.

Mapping now leads, with the phrasing people actually use: map, understand an
existing codebase, what a repository depends on, module or import structure,
onboard onto unfamiliar code, check whether a diagram still matches the code. The
seven languages are named, because a description that lists them is a description
someone searching for Go or Rust can find. The Mermaid vocabulary stays.

The description has a hard 1024-character limit and the first rewrite came in at
1,147. What went, on the grounds that nobody invokes a skill because of them: the
export format list and the theme and motion options.

`metadata.version` also said `0.1.0` while the package was on `0.5.5`.

### A shared diagram can now become somebody's first diagram

The viewer footer said `Made with Mirofy` and stopped there. Every artifact
anyone shared was a dead end: a reader who liked it had a name and no way to act
on it. The footer now carries one link, `Create yours`, beside the name.

This deliberately bends a rule written a few weeks ago — *no URL, because a link
baked into every artifact someone shares outlives the address it points at, and a
dead link is worse than a name.* That reasoning is sound where it was aimed: the
Share Card draws attribution into an **image**, where a link cannot be clicked
and a stale address rots in plain sight. The card is untouched and still carries
the name alone. The viewer footer is a different surface — HTML, dismissible, and
absent from print, from embeds and from every export — and the link lives in the
markup rather than in the locale strings, so the card cannot inherit it.

The address is the repository, not the project site, because a repository URL
survives a rename and outlives whatever is deployed at the time.

What travels with it: nothing. No query string, no fragment, no title, no
repository path, no graph. The address is a fixed constant rather than anything
built at runtime, `rel` carries `noreferrer` and the anchor sets
`referrerpolicy="no-referrer"`, and the reader can dismiss the whole pill and
have that remembered. People point this at private codebases; a link that told
the destination the file name of somebody's private architecture would be a
defect, not a growth channel.

Row 6.12 now covers all of that, and each assertion was checked by planting its
opposite: dropping `noreferrer`, dropping the referrer policy, appending the
diagram title to the address, and letting the footer print all fail the row.

### CI is now enforced, with the maintainer exempt

The `protect main` ruleset covered deletion and non-fast-forward and required no
status checks, so a red build blocked nothing — which is how main sat broken for
a day without anyone being told, and how a commit that broke it got pushed over
the top.

It now requires the `CI passed` context. Pull requests cannot be merged red;
seven dependency pull requests were sitting in exactly that position last week.
Repository admin is on the bypass list, so pushing to main directly still works
and the release flow is unchanged.

Being straight about what that does not cover: the bypass belongs to the role,
so it exempts the maintainer from the rule that would have caught the
maintainer. It closes the contributor path completely and leaves the direct-push
path where it was. The remedy there is looking at CI after pushing, which is a
habit rather than a setting.

Two choices worth recording. The required context is a single aggregate job
rather than the twelve matrix legs, because a ruleset naming the legs goes stale
the moment the matrix changes, and a required check that never reports leaves a
pull request waiting forever on a job that no longer exists. And "require
branches to be up to date" is off: with it on, a queue of dependency updates
becomes a treadmill where each merge invalidates the rest.

### The site shows the evidence, not only the argument

The landing page explained what Mirofy does and showed it mapping itself. The
thirteen-repository run — the part that answers "does this work on code you did
not write?" — lived only in a folder on a laptop. A reader arriving from a link
saw the claim and none of the proof.

There is now a section for it: totals, and every repository with the revision it
was measured at, the language, the files walked, the facts recorded, and the
count of references it could not resolve. That last column is printed rather
than rounded away, because a diagram showing twelve boxes from a
thirty-thousand-file repository has made a choice and hiding it is how these
things start lying.

The figures come from `scripts/showcase.json` rather than from prose in the
template, so the numbers on the site and the numbers in the record cannot drift
apart, and changing them is a diff someone reviews rather than an edit inside a
string.


## 2026-09-06

### `check:brand-marks` now runs, and now runs in the gate

It read the simple-icons manifest from a node_modules directory inside
packages/core to learn which version generated the committed marks. npm hoists
dependencies to the workspace root, so that path has never existed and the check
died with ENOENT on every invocation. Nothing noticed, because nothing invoked
it: the script was declared in `packages/core/package.json` and referenced from
nowhere else.

The manifest is not an exported subpath of the package and cannot be resolved
directly, so it now resolves the entry point Node itself would import and walks
up to the manifest that owns it.

It is wired into `npm run check`. That turns a dependency bump that did nothing
into one that does something: every entry in `generated-brand-marks.mjs` records
the `providerVersion` it came from, so bumping simple-icons without regenerating
is drift, and the gate says so instead of shipping marks whose provenance names
a version that no longer produced them.


### Node 18 is no longer supported, and one dependency was never used

Node 18 reached end of life on 30 April 2025. It stayed in the CI matrix, and
keeping it had a cost that was easy to miss: `Dirent.parentPath` arrived in Node
20.12, so `scripts/build-pipeline.mjs` carried `entry.parentPath ?? entry.path`
to work on 18 — and `@types/node` 26 removed `.path` from the type. The fallback
that existed for the old runtime was the only thing failing against the new
types.

The matrix is now 20, 22 and 24, `engines` says `>=20.12.0` — the release the
field actually landed in, not a round number — and the fallback is gone.
Typecheck passes against both `@types/node` 18 and 26, which is what lets the
pending bump through.

`marked` is removed. It was declared in the root devDependencies, imported
nowhere, and `npm ls` showed nothing else pulling it in. It arrived with a
docs-PDF feature whose code left along with `docs/`.


### Three gates that were not doing their job

**CI was enforced by nothing.** The `protect main` ruleset covered deletion and
non-fast-forward and required no status checks at all, so a red build blocked no
merge and no push — which is how main sat broken for a day without anyone being
told. Requiring the twelve matrix contexts by name would have been worse than
nothing: a required context that stops reporting leaves every pull request
waiting forever on a job that no longer exists. CI now ends with one aggregate
job, `CI passed`, that depends on the others and is the only name the ruleset
has to know. It carries `if: always()` because a skipped required check reports
neutral, and GitHub accepts neutral as success.

**The changelog gate could not be passed by a bot.** Every open Dependabot pull
request failed on it: the bump touches `.github`, becomes the newest change to
watched code, and asks for prose its author cannot write. The freshness check
now walks back to the newest commit by a person. A dependency bump still belongs
in the record — it goes in at release time, written by whoever decided to ship
it, which is where a reader can be told why it mattered.

**The size budget had run out of headroom.** 6 MB was chosen when the tree
measured 3.9 MB, leaving 2.1 MB for evidence sources that have since landed. The
tree now measures 6.0 MB, so the gate had 1,742 bytes of room and failed on a
changelog paragraph. That is not a bulk regression, and a gate that fires on
prose teaches people to delete prose. 8 MB restores the same absolute headroom
the original choice had, and the report now names the largest *areas* as well as
the largest files, because growth between releases shows up in a directory long
before it shows up in a single file.


### `--layout-json` was truncating its own output

`render-architecture.mjs` wrote the layout report with `console.log` and then
called `process.exit(0)` to skip writing the HTML file. When stdout is a pipe —
which it is whenever anything consumes that JSON — the write is asynchronous,
and exiting terminated the process before the buffer drained.

Reports under the pipe capacity arrived whole. Larger ones arrived cut off, and
the caller saw a JSON syntax error at a byte offset, which reads like a parser
bug rather than truncation. On macOS with Node 18 and 20 the cut fell at 8176
bytes: `production-deployment` (9,713 bytes) and `gutter-routing` (13,026) lost
their tails, while `web-app` (6,482) and `brand-aware-delivery` (5,820) were
fine — the split was purely size, not content.

The write now happens on the normal exit path, with `writeDiagram` in an `else`
rather than skipped by an early exit, so Node flushes stdout on the way out.

The test that found this now says so in its own words: it reports the byte count
and calls it truncation, and it checks that the report carries as many
connections as the document it was built from — because a report can be short
without being invalid JSON.

This was invisible until the viewBox test started reading large reports through
a pipe. Nothing else in the repository consumed `--layout-json` at that size.


## 2026-09-04

### Diagrams no longer run off the bottom of their own frame

The viewBox was measured from components and boundaries. Connections routed
through the gutter drop *below* the lowest component on purpose — that empty
band between columns is the only way past a full column — so the measurement
missed them, and the SVG clipped the edge it had just drawn.

Twelve of the thirteen showcase repositories did this, most by exactly 38 units:
spring-boot, moby, deno, next.js, guava, gson, okhttp, prometheus, fastapi, gin,
tokio and leakcanary. Only shadcn/ui came out contained, and only because its
layout happened not to need a gutter. It was visible on screen and in every
exported PNG, and it read as a rendering bug to anyone looking at one.

The height now accounts for routed geometry. Only the height: the width is
consumed by an earlier caller that resolves boundary titles, long before the
routing constants exist, and route geometry has never overflowed sideways
because the gutters run between columns rather than past the outermost one.
That ordering is also why the viewBox declaration now sits further down the
file than it reads like it should — the comment there says so.

All thirteen are now contained, each with 68 units to spare.

Worth saying plainly: `visual-check` passed on every one of those clipped
diagrams. Its containment check looks at components, not at routed paths against
the box that clips them. The new test closes that hole without a browser, by reading
the renderer's own layout report. A new example,
`packages/core/examples/gutter-routing.architecture.json`, exists so the test has
a case that can fail: none of the previously bundled examples route through a
gutter, and a suite that cannot fail proves nothing.


### 0.5.3 — the npm listing describes what the tool does now

Metadata only. The published code is byte-identical to 0.5.2.

The keywords named five diagram types and not one of the six languages Mirofy
reads, so somebody searching npm for "go dependency graph" or "rust import
graph" — most of the audience — could not find it. The description said "Five
diagram types" and never mentioned that it maps a repository at all.

Both now say what it does. This is a listing change, not a behaviour change, and
it gets a version because npm has no other way to publish one.


### The audit gate stopped conflating an outage with a clean bill of health

`check:audit` was `npm audit --audit-level=high`, which exits non-zero for two
very different things: a high-severity advisory against something we ship, and
npm's advisory endpoint being unreachable. On 2026-09-04 the bulk advisories
endpoint returned 503, and the 0.5.1 publish workflow died at that step with
`Nothing was published` — a release held hostage by someone else's incident.

The obvious repair, making the step non-fatal, is worse than the disease: a gate
that reports success when it did not run is a gate that lies. So the two are now
told apart. A vulnerability fails, as before. An unreachable endpoint prints
`UNVERIFIED` in the same shape as a failure, says which endpoint and which
status, and does not block — it is not a pass and does not read as one.

A spawn failure is a third case and is ours, not the registry's: it fails loudly,
because a gate that reports `UNVERIFIED` forever is a gate that never runs.

The decision is a pure function of npm's report, so both branches are tested — an
outage is not something a test can wait for.


### 0.5.2

Released as 0.5.2. (0.5.1 was tagged but never published: npm's advisory
endpoint was down and the release gate could not tell that apart from a finding,
which is the defect fixed above.) No behaviour change beyond what the 2026-09-03 entries
below describe: the three Rust defects found by reading deno's diagram,
and the README and site copy for six languages. This entry exists because
those fixes were committed after the previous release and the freshness
check is right that a reader deserves to know which version carries them.



## 2026-09-03

### Three more Rust defects, from reading deno's own diagram

Released as 0.5.1.

Looking at the picture rather than the number found what the number
hid.

`deno_core` and `deno_error` were drawn as dashed third-party boxes in
deno, which builds one of them. An item that cannot be resolved inside a
SIBLING crate was falling back to `package:<name>` -- the same mistake
the Python and Java adapters each had to be taught, arriving a third
time by a different route. The crate root is the honest target: the edge
is to that crate, and which file inside it is what could not be worked
out.

Fixing that turned 274 facts into gaps rather than into edges, which
exposed the real problem underneath. deno writes `path = "./lib.rs"` in
several manifests, and keeping the `./` made the "is it in a
subdirectory" test say yes, so the search went to `<crate>/./lib.rs` --
a path no walk ever produces.

And a crate at the repository ROOT has an empty base, which joined the
ordinary way produced a leading-slash absolute path, equally
unproduceable. Both loops now share one helper, so they cannot disagree
about it.

deno went from 3,896 gaps to **24**, with 18,333 facts. `deno_error`,
`serde`, `tokio` and `deno_semver` remain dashed, and all four are
genuinely published crates this repository does not build.


### Verified on repositories where Rust and Kotlin are the PRIMARY language

Released as 0.5.0.

The first verification was not one. Rust had been run against
vercel/next.js and Kotlin against spring-projects/spring-boot, and in
both those languages sit beside a much larger JavaScript or Java
codebase. Neither exercised a repository built in the language.

Four that are -- denoland/deno, tokio-rs/tokio, square/okhttp and
square/leakcanary -- found four defects in one sitting.

**`src/` is only a default.** `[lib] path = "lib.rs"` puts a crate's
sources in its own directory, and deno does that for its main crate and
several more. Assuming `src/` produced **3,896 gaps on deno, 27% of every
fact in the repository**, against directories that were never there. The
manifest is read now.

**An inline module is not a file.** `pub(crate) mod sys { ... }` in a
crate root means `crate::sys::CliSys` lives in that same file and no
`sys.rs` exists anywhere. The peel looks for files and cannot see one, so
before calling it a gap it now asks the deepest ancestor that does exist
whether it declares the name inline.

That fix landed with a stray `break` left over from the code it
replaced, which exited the search after the first level and never reached
the crate root. It looked correct and moved four gaps out of 323 -- the
kind of wrong that reads as right until the numbers are checked.

**`fun interface` is ordinary Kotlin.** Leaving `fun` out of the modifier
list kept `okhttp3.Dns`, `okhttp3.Interceptor` and leakcanary's
`EventListener` out of the type index entirely, and every import of them
was recorded as a missing type -- in the repositories that declare them.

**A SCREAMING_SNAKE constant is not a type.** Both start with a capital.
`USER_AGENT`, `TYPE_A` and `UTC` were looked up in the type index, not
found, and reported as gaps. A type genuinely named `URL` now resolves to
its package rather than its file: a less precise citation, not a wrong
component, which is the right way round for a rule that has to guess.

After all four: **okhttp 6,802 facts with 2 gaps** (was 109),
**leakcanary 6,154 with 3** (was 134), **deno 18,080 with 277** (was
3,896), **tokio 6,436 with 49**. The long tail that remains is `#[path]`
attributes, cfg-gated modules and re-exports -- 1.5% on deno, 0.8% on
tokio, each recorded with its line.


### Rust and Kotlin adapters

Six languages now. Both were named in the coverage report as the largest
things Mirofy could not read: 1,038 `.rs` files in vercel/next.js, and
437 `.kt` files in spring-projects/spring-boot that sat unread while the
Java adapter read the other 8,623 files beside them.

**Rust.** A module is a file or a directory with `mod.rs`, and
`use crate::a::b::C` does not say which of a, b or C is the file, so
resolution peels from the right until a real file appears. The crate root
is floored out for anything deeper than one name -- a crate root always
exists, so without that floor it answers every unresolvable import, and
usually with the importing file itself.

Cargo names are not code names. Cargo.toml says `next-build` and the code
says `next_build`, so an index keyed on the manifest spelling records
every internal crate-to-crate edge in every Rust workspace as a
third-party dependency.

**Kotlin.** Two things are not like Java. A Kotlin file need not be named
after the type it declares and may declare several, so the type index is
read from the declarations rather than from the file name. And an import
may name a top-level function, which is a lowercase tail where Java would
only ever have a type -- and which collides with the rule that stops
another library's package being mistaken for ours.

### The two JVM adapters share one declaration index

Java and Kotlin compile to one namespace and import each other freely. An
index of one extension cannot see the other, and the import lands in the
worst bucket available: the package IS declared here, so the type looks
missing, and a real edge is reported as a gap.

spring-boot produced 112 of those, every one a Kotlin file importing a
Java type from spring-boot itself. Each adapter still owns its own
inventory, because coverage has to say which files each one examined.

### Two defects the real repositories found

`crate::util` from an integration test names the module beside that test,
not one under the crate source root: Cargo compiles every direct child of
tests, benches and examples as its own crate. next.js produced 34 gaps
against exactly that, with the file sitting right beside the test.

And `#[cfg(test)] mod tests { use super::*; }` -- the commonest shape in
Rust -- resolved `super` as the file's PARENT and walked to the crate
root, recording an edge to the crate root. A wrong answer rather than a gap,
which is worse, and one that inflated the fact count of every Rust
repository with tests in it. Inside an inline module `super` reaches this
same file, which is the inside of one component: not an edge, not a gap.
next.js went from 8,085 facts with 34 gaps to 7,923 with zero.

After both: **spring-boot 78,368 facts with zero gaps** across Java and
Kotlin, **next.js 7,923 Rust facts with zero gaps**.


### Go and Java adapters

Released as 0.4.0.

The largest gap this tool had. `spring-projects/spring-boot` has 81,000
stars and Mirofy drew nothing from it; `.go` and `.rs` were among the
biggest unread groups in every real repository it was pointed at.

Both resolve the way the language itself does, rather than by
convention:

**Go** reads the module path `go.mod` declares, so an import beginning
with it is this repository's own package and resolves to the directory
it names -- and only because that directory holds Go files. The standard
library is decided the way the toolchain decides it: a first path
segment containing a dot is a domain, and a domain means a module
fetched from somewhere. `fmt` and `net/http` cannot be fetched. A
hand-maintained list would go stale the first time Go adds a package.

**Java** builds its index from the `package` statements files declare,
not from directory layout. Maven convention puts `com.acme.store` under
`src/main/java/com/acme/store`, and convention is not always -- generated
sources, multi-module builds and `src/test/java` all break the mapping,
while the declaration is what the compiler reads. A third-party import
names a package and not an artifact, so external names group at three
segments; that is a stated convention for the box, not a claim about
which jar it came from.

In both, an import naming something inside this repository that is not
there is a gap. Never a dependency on a published copy of yourself.

On `gin-gonic/gin`: 518 facts from 99 Go files in 101 ms, no gaps. On
`google/gson`: 2,651 facts from 264 Java files in 208 ms, and 20 gaps
that are all `com.google.gson.protobuf.*` -- classes generated from
`.proto` at build time and genuinely absent from the tree.

Two defects the real repositories found, each of which the fixtures
written first could not reach:

- A **static import** carries an extra segment: the member. Treating it
  as the type name put the package one segment too deep, so
  `import static com.google.gson.GsonBuilder.x` looked for a package
  called `com.google.gson.GsonBuilder` and recorded a third-party
  `com.google.gson`. 106 facts said gson depends on a published copy of
  itself.
- A **nested type** puts two or more capitalised segments in a row.
  Peeling one left the same failure for
  `com.google.gson.ReflectionAccessFilter.FilterResult`, which was the
  remaining 84. Peeling now stops at a package the repository declares
  rather than at a capitalisation rule, so it rests on what the
  repository says about itself.

### Colliding labels lengthen by the shortest suffix that separates them

Falling back to the full id is fine when two names collide and terrible
when a hundred do. A Java repository mirrors its package tree under
`src/main/java` and `src/test/java`, so every package collided with
itself and every box became a path -- `gson/src/main/java/com/google/gson`,
which the renderer then middle-truncated into
`gson/src/main/...m/google/gson`.

The distinguishing part is one segment and the rest is what they have in
common, so the label keeps the two segments that carry meaning and elides
the middle: `main/.../gson` and `test/.../gson`.


### The twelve-node budget went to scaffolding instead of the system

Released as 0.3.9.

Two people, independently, reported the same thing about the same
repository: a single test fixture sat in the default view where a real
module should have been.

Plain degree measured the wrong thing twice over. The top-ranked node was
`fastapi` with degree 43 -- a dependency imported by dozens of benchmark
fixtures, not part of the architecture at all. Below it every one of
those fixtures tied on degree 2, so which of them took the last slots was
decided alphabetically.

`packages/compile/src/planners/deterministic.mjs` now ranks by INTERNAL
degree: relationships whose both ends are the repository's own code. That
separates the two without guessing which directories look like tests --
a fixture importing nothing but third-party packages carries no
information about how this system fits together, and its internal degree
is zero for that reason rather than because of its path. On the reported
repository it drops every fixture to zero and leaves exactly the nine
real modules.

A third of the budget, at most, is kept for what the drawn system rests
on -- reserved against what is actually there, never a fixed slice, so a
system with three dependencies gives up three slots and one with none
gives up nothing. Ranking the system first without that went too far in
both directions: fastapi’s own modules filled all twelve slots and the
diagram stopped showing that FastAPI is built on Starlette, while a
repository whose packages mostly import npm rather than each other drew
two modules and ten dependencies. Cap-not-quota applies to context too.

Dependencies come next, but only where something already drawn uses one.
`fastapi` fails that test; `anthropic`, `openai` and `fastmcp` pass it.
That is the honest reading of the same evidence: nothing in that system
imports fastapi, its benchmark fixtures do.

The budget is a cap, not a quota. Nine good boxes out of twelve beat nine
plus three arbitrary ones. A repository this ranking cannot see at all --
one module, or files with no dependencies between them -- falls back to
plain degree, because an empty diagram is a worse answer than a plain
one. That case is not hypothetical: it broke `map` on a two-file Python
repository the moment the ranking changed.

Two of the three bites only fail against the PLANNER rather than through
the compiler. The compiler strands a node whose every edge was cut, so a
planner that pads its selection produces the same final view as one that
does not -- and the end-to-end assertion could not tell them apart. The
first fixture written for this row had the same problem: both rankings
happened to agree on it, and it passed against the defect it was written
for.

### The README says to pin the version

Both reviews said the same thing, and they were right for a reason
visible in their own reports: `npx mirofy-cli` resolves to the newest
version every time, and one reviewer's conclusions were already out of
date by the time they were written. A check keeps the pinning example
naming a version that actually exists.


## 2026-09-02

### `map --out` left the diagram in your repository

Released as 0.3.8.

Reported by someone running the published release against their own code,
following only the README. They used `--out` specifically to keep their
repository clean, and `architecture.html` landed in it anyway.

The two READMEs disagreed about the flag -- the root one said it moved
"that and the intermediates", the package one said only the
intermediates -- and the code did the latter. Two documents contradicting
each other about one flag is its own signal.

The flag is called `--out`, the root README promised the diagram moved,
and that is what somebody asking to keep their tree clean means. So the
behaviour now matches: `--out <dir>` is where the run's output goes,
diagram included, and naming an output path still wins over both.

Row 6.8's test asserted exactly this -- its comment says "--out moves all
of it" -- and never proved it, because the fixture always passed an
explicit HTML path. A fixture that always supplies the optional argument
cannot see what happens when nobody supplies it. The same shape as the
routing fixture whose outer columns escaped no matter what the router
did. Two cases now cover the bare flag and the named path.

### A box the budget stranded is no longer drawn alone

Same report: `flask` sat unconnected in a corner. Every module importing
it had been cut to fit the twelve-node budget, so its edges went with
them and it was drawn as an island.

A box with no edges says "this connects to nothing". When the model says
otherwise, that is a false statement about the system, and a reader
cannot tell it from a component that really is isolated. `compile` now
omits such a node and records why. A component with no relationships at
all still gets drawn -- it is isolated in the model too, and that is true
and worth seeing.

### The rounding test no longer fails when the hazard does not turn up

The test added with the file-index fix required its fixture to produce a
rounded-index collision on Windows, so that a pass could not be vacuous.
That is not something a test controls: allocation depends on the volume
and on what else is writing, and a loaded full-suite run found none while
a run a minute earlier found seventeen.

A gate that fails when the hazard fails to appear is a flaky gate, and a
flaky gate gets ignored. It reports what it reached instead, and skips
with a reason when it reached nothing.

It also gains the case that was missing: a hard link IS an alias. Nothing
covered the protection the identity comparison exists for, which is why
"compare the paths instead" looked like a viable fix for the rounding
when it would have silently removed it.


### Your code and somebody else's are no longer drawn the same way

Released as 0.3.7.

The scanner has always known a derived module from a `package:` node.
`packages/layout/src/document.mjs` flattened both onto the schema type
`external` and kept the real kind in the free-form `tag`, so a Python
repository came out as a dozen identical grey boxes. The distinction was
found, carried most of the way, and dropped at the last step.

Colour cannot carry it. The `okabe-ito` preset spends all seven of its
colour-vision-distinct hues on the seven existing roles, and the pairwise
dE00 separation test in `packages/conformance/test/tokens.test.mjs` is
what would catch an eighth that only looked distinct to trichromats.
Colouring on `tag` was the other tempting answer and is also wrong: that
field carries arbitrary notes, `"tag": "new owner"` among them.

So `module` is a real component type now, and the channel is stroke
pattern -- dashed for third-party, solid for yours. No new token, all six
presets, both themes, every colour vision type; and dashed already means
"a boundary" on lanes and regions, which is what a dependency sits
outside of. Row 4.17 asserts the two resolve to different *paint*, not
merely different class names, because distinct classes painting
identically would be the same defect wearing a new name.

### A capped citation list now says what it was capped from

The schema allows a component three sources, because a passport of
forty-three links is not a passport. The layout truncated to fit and said
nothing, so a node citing three files and a node citing forty-three
rendered identically -- a bound on the *drawing* had quietly become a
claim about the *evidence*. The receipt counted truncations already,
which informs whoever ran the command rather than whoever reads the
diagram.

`source_count` travels with the shown few now, through schema validation
and evidence verification, and the passport says "Showing 3 of 43". A
complete list claims no total, or every passport would read "Showing 2 of
2" and train readers to skip the line that matters.

`map` also swallowed every flag it did not recognise, so it never
forwarded `--repo-url`/`--revision` to the layout step -- which made the
advice the layout prints when it drops citations impossible to follow
through `map` at all. On a checkout without an origin remote that was
silently every citation.

### Three more commands were dead in every published version

`mirofy import` died on its first call from an installed package with
`Cannot find module 'node_modules/import/src/mermaid.mjs'`. The specifier
climbed two levels out of `packages/core/bin`, which is correct in a
checkout and points outside the package entirely once installed. `repair` and the static SVG
export had the same defect.

This is the same failure as `check` and `examples` below, four days
later, which is the argument for the change that found it:
`scripts/prepublish-guard.mjs` now walks every command the CLI
*advertises*, reading the list from the installed package's own help text
rather than a list written beside it. It refuses in both directions -- an
advertised command nobody exercises fails the publish, and an entry for a
command no longer advertised fails it too -- so neither list can rot
without saying so. It caught `import` on its first complete run.

### Skip-level edges route through the gutters

I had called this one a project rather than a patch, and was wrong.

The detour dropped from the source node's own centre, which means
dropping through the source node's own column: fine when the source is
alone in it, impossible when it has a neighbour above and one below. With
no way down and no way up the router gave up and left the edge running
straight through whatever sat between the columns.

The space *between* two columns is empty by construction, so the riser
goes there. Every corner is named, because `via` points are joined by
straight segments rather than routed orthogonally -- two of them describe
a diagonal the endpoint-side rule rejects.

This repository's own map went from 3 clean-flow diagnostics to 0, and
the twelve-node Python repository that had failed since 0.3.3 went from 9
to 0.

Found by fixing something else. `scripts/build-hero.mjs` re-ran scan,
model and compile and then rendered a `diagram.json` from some earlier
run -- it never ran layout -- so the hero could show a graph the current
view no longer had. Adding the missing step produced a diagram the gate
refused, which is what sent me into the router.

The routing test named a *shape* -- `bottom` at both ends, every waypoint
below every box -- so it failed the day the route improved, while a route
that dived below and came back up through the node would have satisfied
every line of it. It asserts the invariant now, with a full-column
fixture beside it: the old three-in-a-row fixture cannot reach the real
defect, because its outer columns escape whatever the riser does.

### `render` refused about one output in twenty on Windows

`pathsAlias` in `packages/core/renderers/shared/output-path.mjs` compares
two files by device and inode, which is how it catches a hard link -- a
real alias with two real paths, so the comparison cannot simply be
dropped. It read the stats as plain numbers.

A Windows file index is 64 bits and a JS number is a double, so the low
bits are gone, and NTFS hands adjacent indices to files created moments
apart. Seventeen of four hundred distinct files in one directory collided
under that rounding. The effect on a user was `render in.json out.html`
failing with "Output must not replace an input" -- a message that reads
like they had aliased their own input, about two files that share
nothing.

Reading the stats as bigints fixes it exactly, with no loss of the hard
link protection.

Found because the skill-bundle test rebuilds `dist/` and therefore
creates its inputs and outputs seconds apart, so it failed intermittently
and looked like the Windows rename flake fixed the same day. The test for
it asserts no two distinct files alias, and on Windows additionally
asserts the fixture produced at least one rounded-index collision --
without that, the assertion is empty on every Linux runner and the test
would report success for a hazard it never met.

### The bundled pipeline is not renamed when nothing changed

`scripts/build-pipeline.mjs` swapped `packages/core/pipeline` into place
by renaming it, and Windows will not rename a directory while another
process holds a file open under it. The test runner runs its files in
parallel and several spawn the CLI, which imports from exactly that
directory, so the gate failed at random inside the skill-bundle test with
a bare `binding.rename` error -- twice under the publish guard, never
when the test ran alone.

Rebuilding is idempotent, so an unchanged workspace produces a
byte-identical tree, which is what every test run produces. That case
keeps the directory already in place and renames nothing.

### `check` and `examples` were dead in every published version

`packages/core/package.json` listed the directories that ship, and `scripts/`
was not among them -- but the CLI calls into `packages/core/scripts/check-render-output.mjs`
at four sites and `packages/core/scripts/render-examples.mjs` at two. Installed from npm, both
commands died with `Cannot find module`. From a git checkout they worked, which
is why four releases went out with them broken. The skill bundle excluded the
same directory, with the stated reason "build tooling, not runtime", which was
simply false for two of its four files.

Those two now ship, named individually so the two that really are build tooling
stay out. A test asserted the bundle omits `scripts/` -- it had encoded the bug
as the rule -- and now asserts what actually ships. A second test runs `render`,
`check` and `examples` from an installed bundle, because rendering worked all
along and that was exactly what made the packaging look fine.

### A layer wider than five rows wraps into more columns

Every node of one depth shared a single column, however many there were. A hub
importing seven siblings therefore produced an eight-row ladder in two columns:
2169px of artifact against a 900px viewport, which the tool's own `visual-check`
rejected at every viewport it tests while `map` reported success and exited 0.

Layers wrap at five rows now -- five because the viewer's viewport is wider than
it is tall, so spending width is free and spending height costs a scrollbar. The
same repository goes from 8 rows in 2 columns to 4 rows in 3, and its y extent
from 700px to 300px.

### Two bugs that only a real repository could produce

Running 0.3.5 against a 264-file Python project failed twice more, and both were
hiding behind how little the tool had been asked to draw before.

**Sources exceeded the schema.** A component may carry three, and the document
was built from every evidence ref the model held. A dependency imported from
four files -- which is most dependencies in most repositories -- produced a
document the renderer then refused; `fastapi` arrived with 43. They are
truncated to three now, deterministically by path and line so the same view
renders the same document twice, and the layout says how many it left behind.
The model keeps all of them. It stayed hidden because it only fires when such a
component is among the dozen the bounded view draws, and which dozen that is
moves when the evidence moves: one extra fact elsewhere surfaced it.

**A detour search gave up early.** The starting offset rotates per edge so
successive detours do not stack, and an offset too wide for the gap ended the
search with `break` rather than skipping to the next one. So once enough edges
had been routed, later ones got no route at all and ran straight through
whatever sat between their ends -- five nodes, in this case. It passed in
isolation every time, because the rotation counter is zero on the first edge.

And `citationsFor` was called twice per component, once to test its length and
once for its value, which counted every truncation twice in the receipt.

Released as 0.3.6.

### `from . import views` was recorded as a gap with the file sitting beside it

The commonest relative form in Python, and the adapter resolved it by looking
only for the package's `__init__.py`. A directory without one -- a namespace
package, which is most benchmark fixtures and plenty of real code -- found
nothing, and a real import became a recorded gap while the module it named sat
in the same directory.

The imported NAMES are tried first now, which is what the statement means:
`from . import views` is an edge to `views.py`, not to a package file that may
not exist. With an `__init__.py` present the answer is unchanged, and still
prefers the module over the package.

Found by reading the one gap a real repository produced rather than assuming it
was that repository's problem. It was not: their code was correct and this was
wrong about it. A gap that is really a tool limitation, presented as a fact
about somebody's codebase, is the most expensive kind of wrong this project can
be -- it looks exactly like the honesty it is meant to provide.

That repository now maps with 1,282 facts and zero gaps.

Released as 0.3.5.

### build-pipeline stopped deleting its own output mid-run

It removed packages/core/pipeline and rebuilt it in place, so for the length of
the rebuild that directory did not exist -- and anything reading packages/core
in that window failed with ENOENT on a file that is there a second later. It
cost two false gate failures today before the pattern was obvious.

It stages into a dot-prefixed sibling now, proves the copy runs, and swaps it in
with a rename: two syscalls instead of a seconds-long hole. Dot-prefixed because
everything that reads packages/core already skips dot entries -- the same rule
that fixed the bundle probe and the validator scratch.

That is the fourth thing this week broken by a directory appearing or vanishing
inside a package other code was reading, and the third fixed by the same rule.

### A cross-drive test failure that named a path nobody wrote

One Windows CI leg failed with:

    ENOENT: mkdir '...Temp/<scratch>/input/D:/a/Mirofy'

On Windows, path.relative returns an ABSOLUTE path when its two sides are on
different drives -- it cannot express a relative one -- and joining that onto a
temp path produces exactly that. CI puts the repository on D: and the temp
directory on C:, so it could only ever appear there.

The test premise is that the delivery candidate sits inside the linked
directory. It now asserts that, naming both paths, instead of letting the
violation turn into a confusing mkdir failure three lines later. Whether the
candidate really does land outside on that runner is now a question the next red
build answers directly rather than one somebody has to reconstruct.

### The Python adapter read almost nothing on a CRLF checkout

JavaScript's `.` does not match a carriage return -- it counts as a line
terminator -- so `(.+)$` fails on every line of a CRLF file. Both import
patterns in the Python adapter end that way. On a Windows clone of a real
264-file Python repository it read **8 files** and reported **zero gaps** doing
it: no error, no warning, just a nearly empty diagram that looked like a correct
answer. Every Windows checkout of every Python project would have hit it.

Splitting on `/
?
/` instead of `'
'` fixes it. On that same repository:

    python facts     29  ->  1,281
    components       16  ->  74
    relationships    12  ->  85
    gaps              0  ->  1   (a real one, now visible)

Two things worth keeping. The JavaScript adapter was never affected, which is
why nothing in this repository -- LF throughout, and the only place the scanner
had been exercised -- could have caught it. And the failure reported ZERO GAPS
while reading three percent of the files, because "I found nothing here" and
"there is nothing here" are indistinguishable from outside. That is the exact
confusion this project exists to refuse, arriving through a regex.

Released as 0.3.4.

### The READMEs say what it reads, and the npm page stops being an internal note

Python support shipped without the README saying so beyond one sentence bolted
onto the front of a paragraph about `--out`. There is now a **What it reads**
section in both READMEs: JavaScript and TypeScript imports, Python imports,
`package.json` workspaces, Express and Next routes, `docker-compose`. The list
is short on purpose and the shortness is the point -- everything else is
reported rather than skipped, which is the half that makes an empty answer
honest rather than embarrassing.

Two numbers in there are checked now. The prose said "734 imports of `node:fs`"
where the figure was 784 and was never node:fs alone -- it was every Node
builtin. A claim about counting rather than dropping, quietly wrong, is the
worst one to leave unchecked. And a new adapter that nobody adds to the README
is a capability users never learn about, so `check:readme` now fails when one
is not described.

`packages/core/README.md` is what npmjs.com renders on the package page, and it
was an internal directory note about P0 and P1 phases -- no mention of `map`,
of Python, or of what the package does. It now reads as a package front page,
with the contributor rules kept below a fold rather than deleted.

Released as 0.3.3.

### The flaky CI leg was a directory appearing and vanishing inside a package

A single test on a single leg -- "legacy v1 explicit narrow viewBoxes" -- failed
on one CI run and passed on the next, which is the shape of a flaky renderer and
was nothing of the kind. Chased under the full parallel suite, the real error
surfaced in a different test entirely:

    ENOENT: lstat 'packages/core/__bundle_probe__'
      at copyInstalledSkill (cli.test.mjs)

`skill-bundle.test.mjs` creates that directory inside packages/core, on purpose,
to prove the bundle refuses an entry nobody decided about. It has to be there --
that is what it tests. But `cli.test.mjs` and `degraded.test.mjs` copy
packages/core wholesale, and a copy that enumerates a directory and then stats
an entry which has since been deleted fails, intermittently, depending on
ordering.

Both copiers already skip dot-entries. Renaming the probe to `.bundle-probe`
folds it into the rule that exists rather than adding another special case, and
the build still refuses it, because build-skill has no dot exemption -- the one
it briefly had was removed when its cause went away.

`check:scratch` grew a fifth check for this: no test may create a VISIBLE
directory inside a package. It only knew about mkdtempSync, and the thing
actually breaking the suite was a plain mkdirSync.

That check was wrong twice before it worked, both times silently. It matched
`mkdirSync(path.join(...))` inline, while the code assigns the path to a
variable first -- so it passed on the exact case it was written for. Then it
built a RegExp inside a template literal, where the backslashes resolve as
string escapes before RegExp ever sees them, and the pattern became
`mkdirSync(s*<name><backspace>`. It is a plain string test now, with nothing
left to collapse.

Four consecutive full suite runs, clean.

### `map --out`, so it stops writing into your repository

`mirofy map` drops five JSON files and an artifact next to your code. That is a
surprise the first time, and the first person to run it on their own repository
said so plainly. `--out <dir>` sends all of it somewhere else; without the flag
nothing changes, and the intermediates still land in `<target>/scan`.

Every pipeline step is now told its input and output explicitly, rather than
each independently defaulting to `<root>/scan` -- which is fine right up until
the two disagree.

Adding the flag broke the parser it was added to. `map` split argv into "starts
with --" and "everything else", so the VALUE of `--out` fell into the positional
list and was read as the target directory. The first test of it passed anyway,
because it wrote the flag last, where swallowing the value is harmless. Written
flags-first -- a normal way to type it -- the target became the output directory.
The test does it that way now, and both mistakes fail it.

### The test suite leaked 35 GB of temporary directories

Test files create scratch repositories with `fs.mkdtempSync`, and most never
removed one. Yesterday that had left **20,460 abandoned directories totalling
35.4 GB** in the system temp folder and filled the disk to 0.08 GB free -- at
which point the gate began failing with ENOSPC in a different place each run,
which reads as a flaky test suite rather than a full disk. It cost an hour of
chasing the wrong thing.

Adding an `rmSync` to each of a hundred files fixes today and not tomorrow: the
next test written is the one nobody reminds. So cleanup moved to the runner.
`scripts/scratch-cleanup.mjs` is loaded with `--import` by both test runners,
records every directory created directly inside the system temp root, and
removes them on exit. It reaches the per-file child processes the test runner
spawns -- verified, because if it did not this approach would be worthless --
and `NODE_OPTIONS` carries it to grandchildren, which is what finally caught
visual-check's Chrome profile.

Its scope is deliberately narrow: only directories whose parent IS the temp
root. Deleting inside a working tree because a helper decided it was scratch
would be a far worse bug than the one being fixed.

Two things it could not fix by itself, both now fixed at the source. The
benchmark leaked its corpus on every scheduled run and is not a test, so the
guard never saw it; it cleans up on exit now. And two tests reached fs through
a NAMESPACE import (`const fs = await import('node:fs')`), which holds the
original binding and walks straight past a patch on the default export -- they
were the last leak standing, and the guard's own header claimed a check for
that which did not exist.

`check:scratch` is that check, and it is in the gate. It also refuses a test
that writes scratch inside a package other tests read: the one that did made
build-skill fail on an undecided directory and made degraded.test.mjs, which
copies packages/core wholesale, fail at random on test ordering. That scratch
now lives in one declared `packages/core/.scratch/` -- it has to stay inside
that package, because the generator it copies imports `ajv` and only
packages/core/node_modules has the version with dist/2020.js. Moving it to the
system temp directory, and then to a repo-level directory, broke exactly that.

Three full gate runs now leak zero directories, from hundreds each. Two plants
fail it: a namespace import, and scratch written into a package. The first plant
of each passed, and both misses were the same shape -- a per-FILE test where one
correct usage masked an incorrect one, and a path check whose character class
had collapsed so it matched nothing on Windows and passed on an empty set.

## 2026-09-01

### A detour that dodged one node by crossing another

Both routers picked their channel by arithmetic and checked only that it stayed
on the canvas. So a detour could avoid its column-mates by running straight
through a node sitting in the gap -- trading one Clean Flow violation for a less
predictable one. A seven-module Python repository hit it on the first try.

They now step outward until the channel is CLEAR, and leave the edge straight
when nothing clear exists, so the gate reports it rather than the router moving
it somewhere equally wrong. The skip-level router checks its two drops into the
channel as well, not just the horizontal run between them.

The test for it took three attempts, and each failure was the fixture rather
than the code: two column-mates in adjacent rows need no detour at all, and a
blocker as wide as the gap correctly produces none.

### A gate that reddened at random

generate-validators.test.mjs deliberately creates a temp directory inside
packages/core while it runs, and two test files already knew to skip it.
build-skill did not, so whenever the suite happened to run that test while the
bundle was being built, the gate failed on a directory that would be gone a
second later. A check that fails at random is worse than the thing it checks is
good.

### Python

An import adapter for Python, on the same contract as the JavaScript one and
the same rule: never guess.

It resolves relative imports against the importing file's own directory,
absolute imports against the repository root and any directory that actually
holds a package -- which is what a project puts on sys.path, `src/` being the
common case. Resolution is by FILE EXISTENCE: a path is accepted because the
file is there, never because it looked plausible. `from .llm import client`
resolves to the client module rather than the package `__init__.py` beside it,
because that is the edge the code has.

Where it stops, it says so. A computed `importlib.import_module(name)` is a gap
naming its line. A relative import that climbs above the repository root is a
gap. And a specifier that matches two source roots is a gap listing both --
which one wins depends on sys.path, which is configuration and not in the
source, so picking one would be a guess dressed as evidence.

The standard library is named rather than drawn, exactly as node builtins are.
Every Python file imports `os` and `typing`; edges to those would bury the
architecture in the noise the node-builtin rule exists to keep out.

Docstrings are blanked before parsing, with newlines preserved so every later
line number survives. A Python docstring routinely contains example imports,
and reading them would put edges in the diagram that the code does not have,
cited to a line that is prose. Planting "do not strip docstrings" fails.

So does planting "take the first hit when ambiguous", and "treat a computed
import as an ordinary line". A fourth plant -- "draw the stdlib" -- passed,
because the tests only covered the plain `import os` branch and not
`from typing import List`. That branch is covered now.

### The coverage report counted only what it could already read

Someone pointed Mirofy at a Python repository. It produced two boxes from 266
files -- the two JavaScript files in an `examples/` directory -- and reported:

    Of 2 files: 2 analysed, 0 with gaps, 0 not analysed.

Every number true. The impression false, and badly: a reader of coverage.md
alone would conclude the repository was two files and had been fully understood.
On a repository with no JavaScript at all it said `Of 0 files`, printed directly
above its own sentence about how a percentage "silently claims its denominator
is the whole system".

The cause was one line in scan.mjs: the denominator was the union of the
adapters' inventories -- the files an adapter had looked at. `coverageReport`
already partitions correctly and already has a "not analysed -- no adapter
examined these at all" bucket. That bucket could never fill, because a file no
adapter handles was never a candidate. The tool was not failing to read those
files; it was declining to admit they existed.

The denominator is now the repository: every file git is not ignoring, of any
type. The walk and the ignore rules moved to packages/scanner/src/files.mjs so
the scan and the adapters cannot disagree about what "the files" means again.
Mirofy's own report now reads 271 analysed, 8 with gaps, 110 not analysed of 389
-- boring, as it should be, and the .json and .md in that 110 are visibly not a
missing language.

The not-analysed list is grouped by extension before it is named in full. Two
hundred and sixty-four `.py` files listed one per line between the READMEs and
the PNGs is technically complete and practically a way of not saying it.

And `mirofy map` says it out loud, because nobody running a command opens the
report it wrote. When the unread files outnumber the read ones it now names the
proportion, the top extensions, and what Mirofy actually reads. Both exits do
it -- the empty-diagram one most of all, since "nothing to draw" is almost
always "nothing could be read".

This does not add a Python adapter. It stops the tool from quietly overstating
itself on every repository it cannot read, which is a different and more
important thing.

### 0.2.0 crashed on the commonest three-module repository there is

`A imports B`, `A imports C`, `B imports C`. Layered, that is three boxes in one
row, and the A-to-C edge runs straight through B -- so Clean Flow rejected the
diagram and `mirofy map` failed outright. Found by running the PUBLISHED package
against a fresh repository, which is the only place it shows: this repository is
a thirteen-package workspace and never produces that shape.

`skipLevelDetours` is the missing other axis of `sameColumnDetours`. Where an
edge skips a column AND something actually sits in the way, it routes through a
channel below the rows. Where the skipped column is empty the edge stays
straight, because bending an edge that crosses nothing is decoration, and
decoration in a layout engine is a lie about what was in the way. Both halves
are planted.

### The site leads with the product now, not the wordmark

A visitor met a logo, two paragraphs and two buttons. The most attractive thing
the tool makes -- a colourful artifact -- was three screens down, small and grey,
and `mirofy map` was not mentioned anywhere at all.

The hero now carries a real rendered artifact, framed as a window, in whichever
theme the reader's browser asked for. Directly beneath it is the command, with
three lines on what it does: reads your code, models what it found, writes one
file. Both use the site's existing type scale and palette rather than a new one.

The build crashed once on a backtick inside a CSS comment -- that stylesheet
lives inside a JS template literal, and a backtick ends the string. Second time
this file has done that.

### `mirofy map .` -- the README's first sentence, finally true

Pointing Mirofy at somebody else's repository did not work, and failed in the
worst possible way. `scan.mjs` honoured the current directory; `model`,
`compile` and `layout` derived their root from `import.meta.url` -- where the
script file lives. So a scan wrote an evidence graph into the target repository
and every step after it read and wrote inside the MIROFY CHECKOUT, silently
overwriting Mirofy's own scan output and leaving the target with no diagram at
all. All three now resolve the repository from the current directory, with
`--root` to override.

That exposed a second, larger problem. Components came only from
`contains-package` facts, which exist only where a root manifest declares
workspaces. A repository with no workspaces -- which is most of them -- derived
zero components: every import landed as "outside any package" and the diagram
came out empty. The tool working exactly as built, and useless.

`moduleIndex` closes it. Where a repository declares no packages, or exactly
one, components are the source directories, read off dependency facts already
in the graph. Nothing new is scanned and nothing is guessed -- and a module is
labelled `statically-derived`, never `config-derived`, because a directory
inferred from import statements is not configuration. Two or more declared
packages keep package granularity, which is what protects this repository's own
model and all thirty golden digests from the fallback.

And `mirofy map [dir]` runs the five steps in order, because telling a newcomer
to run five commands with a `--from-graph` flag in the middle is telling them
not to bother. An empty result is reported as an empty result, with a pointer
to the coverage report, rather than rendered as a blank page and called a
success.

### The first tarball built with the pipeline could not lay anything out

Installing it and mapping a repository -- rather than only rendering a document
that ships with it -- found that `layout` imports `webcola` statically. webcola
is a devDependency, deliberately, so that row 6.9's zero-runtime-dependency
promise survives; the published package carries no dev dependencies, so merely
loading the layout step threw ERR_MODULE_NOT_FOUND. Nothing in a render-only
probe touches layout. It packed clean and would have died in the first
stranger's terminal.

webcola is now resolved when the solver runs, not when the module loads. The
default layout is layered and needs nothing, so the common path never reaches
it; asking for `--solver` without the dependency says so in one sentence
instead of throwing a module resolution error at somebody who never chose that
library. The prepublish guard now builds a throwaway repository and maps it with
the INSTALLED cli, so the difference between "renders" and "works" is checked
where it actually shows.

Making the import lazy also removed webcola as a statically-derived component of
this repository: 19 components and 24 relationships became 18 and 23. The
figures in the README and in pipeline.svg followed, as their checks required.

And the typechecker caught a real bug in the change, not a typing nit:
`new cola.Layout()` had become `new cola().Layout()`, which constructs the
loader and then calls a method on it. Latent, because the default path never
calls the solver -- the seven solver tests found it the moment the parentheses
were right.

### The pipeline ships now, and the scanner reads .gitignore

`mirofy-cli` publishes packages/core and nothing else, so everything that maps a
repository lived in packages the registry never saw. `scripts/build-pipeline.mjs`
copies scanner, model, compile, layout and evidence into
`packages/core/pipeline/` -- git-ignored, one source of truth, still zero runtime
dependencies -- and proves the copy by running it against a throwaway repository
before it is allowed to ship. Separate packages would have meant core depending
on them, and zero dependencies is conformance row 6.9, not a preference.

Doing that immediately broke the numbers: the generated copy was scanned as if
somebody had written it, which added a component and an edge that exist nowhere
in the repository -- and only on a machine that had run the build. CI, without
that directory, derived different numbers from the same commit.

So the scanner asks git. A hard-coded skip list cannot answer this: it skips
`dist` and `build` by NAME, which both over-reaches -- a repository with real
source in `build/` loses it silently, the exact omission this scanner exists to
refuse -- and under-reaches, because generated directories with any other name
are read as source. If git cannot answer, nothing is ignored: "I could not
check" must never quietly become "there was nothing there". Both halves are
planted.

### The pipeline graphic has colour you can actually see, and a pop

Its lit fills were 2-4% tints -- `#f4f8ff` and friends, white with a rumour of
blue -- so the hue survived only on 1.5px of border and vanished at README
scale. They are now around 11%: visible, still quiet enough to sit under body
text. The SCAN / MODEL / COMPILE / LAYOUT / RENDER captions take their stage's
colour too, so there is something along the bottom edge and not just a row of
boxes.

And each stage now emits a ring as it wakes -- a rounded rect behind the box
that grows and fades, so the cascade reads as five small pops travelling left to
right. Pure transform and opacity, no filter, which keeps the promise written
into that file's own header.

The first attempt was invisible and the reason is worth keeping: the ring is
painted UNDER the box, so only the part outside it is ever seen, and the
keyframes peaked at scale 1.015 -- brightest at the exact moment it was still
hidden behind the border, then large only once it had faded to nothing. It now
appears already clear of the edge and fades while still travelling. Caught by
screenshotting the burst instant rather than trusting the markup, the same way
the original cascade bug was.

### The dark hero turned the other four captures dark, silently

Adding the dark hero broke the four capability captures in the same run. The
viewer remembers a theme choice, so pressing its theme button for `hero-dark`
persisted, and every capture after it inherited dark -- while the README text
and the commit message both said those four were deliberately light. The
screenshots and the words describing them disagreed, and nothing noticed.

Found by rendering the README through GitHub's own markdown renderer and looking
at it, which is the only reason it was caught before anyone else saw it.

Two changes. Every shot now pins its theme, with `light` as the default rather
than null, so a capture added later without thinking about it is still pinned.
And the theme is verified from the CAPTURED IMAGE, not from CSS: reading a
computed background was tried first and is useless here, because the artifact
paints an inner container and both `html` and `body` stay light in the dark
theme -- it failed a correct capture twice before that was clear. The pixels are
what a reader sees, so the pixels are what is checked.

Planted the case that matters: a step that flips the theme after the attribute
assertion has already passed, where only the image can tell. It reports
`search is dark (luma 7)`.

### The two animated graphics spent most of their loop half-built

Rendering the README the way GitHub renders it showed the problem plainly:
`evidence.svg` reached its finished state at 68% of an 11-second loop and started
fading at 88%, so the assembled record -- the passport, the citation, the gap,
the entire point of the picture -- was on screen for about two seconds in eleven.
A reader arriving mid-cycle met a mostly empty box. `pipeline.svg` had a milder
version of the same shape.

The reveal is a preamble, not the message. Both are retimed so the finished
frame holds for most of the loop: evidence now assembles by 39% and holds to
90% (5.6s of 11s, up from 2.2s), the pipeline by 37% holding to 88% (5.1s of
10s, up from 3.0s). Nothing about what they say changed, only how long they
spend saying it.

### The hero follows the reader's theme

It is captured twice now -- once in each of the viewer's themes, through the
viewer's own theme button rather than by forcing an attribute, so a screenshot
of a theme nobody can actually reach would fail instead of shipping. The README
serves them with `<picture>` and `prefers-color-scheme`, which is what the logo
at the top has always done, so a reader in dark mode stops having a white slab
dropped into their page and a reader in light mode stops having a dark one.

Only the hero. The four capability captures stay light, and not to save bytes:
they sit at about half width inside a table, and small dark thumbnails lose the
fine text -- the passport's file path and the trace's hop count -- that is the
entire reason those frames are there.

`check:readme` now reads `srcset` as well as `src`. A `<picture>` source
pointing at a missing file fails silently for exactly the readers it was added
for, and unlike a broken `<img>` it leaves no alt text behind either. A renamed
file and a one-letter `srcset` typo were both planted.

### check:size was blind to the change most likely to break it

The five screenshots took the tree to 6.1 MB against a 6 MB budget. The gate
passed locally and failed on every CI leg, because it counted `git ls-files` --
what is *already* tracked -- and the new files were still untracked when it ran.
The only way to find out was to push. That is the second gate this week with the
same shape as the changelog one, and the same fix: ask git the question CI will
ask. It now counts untracked, un-ignored files too, and a 700 KB plant proves it.

The budget itself is unchanged. The screenshots are now reduced to a 256-colour
palette, which is what PNG was built for on flat UI -- solid fills, hairlines,
mono text -- and takes the five captures from 871 KB to 359 KB with no visible
difference at any zoom worth looking at. The honest response to a budget being
hit is smaller files, not a bigger budget.

### The hero is the artifact now, and it is in colour

The top of the README was the self-model: a tall, sparse, entirely grey diagram
of twelve identical boxes. A reader met a screen and a half of it before reaching
a sentence about what the tool does.

It is now a real rendered artifact, captured from the shipped viewer -- ten
services coloured by role inside an AWS region and a security group, with the
legend naming each role. `scripts/build-screenshots.mjs` produces it and refuses
to save it unless at least four kinds actually carry colour in that diagram; a
colourful hero of a system whose colour meant nothing would argue against the
rule the README states two sections later.

The first attempt opened the Semantic Lens for extra colour and its card sat over
the right half of the diagram, hiding five of the ten nodes. A hero of a system
you cannot see is not a hero.

### The self-model stays grey, on purpose, and now says why

It moved down to sit beside the pipeline it illustrates, and its caption owns the
thing that looked like a flaw. All twelve drawn components are `config-derived`
`package` -- identical on every dimension the model records. There is no honest
axis for colour there: kind is uniform because `package` is not an architecture
schema type (row 1.20) and provenance is uniform because every one of them came
from a manifest.

Tinting them would have been the easy way to make the page livelier and would
have meant inventing a distinction the tool had not found, on the front page of a
project whose entire argument is that it does not do that.

### Two checks on the pictures themselves

Every image the README points at must exist, and the five viewer captures must be
present as a set. A renamed asset leaves a broken image on the project's front
page -- the most visible defect available, and nothing was watching for it. Both
were planted.

### check:changelog now agrees with CI about what a path is

The entry below named the scan's generated diagram. That file is real on the machine that
wrote the entry and gitignored, so `check:changelog` passed locally and then
failed on all twelve CI legs at once -- the worst shape a gate can have, because
the only way to find out is to push.

It now asks git as well as the filesystem: a path that exists but is ignored is
not a path a reader can follow. Both cases were planted, and they report
different sentences, because a bare "not found" is a baffling thing
to read on a machine where the file is plainly sitting there.

### The README shows the viewer being used, not just pictures it made

`scripts/build-screenshots.mjs` renders a real artifact, drives the shipped
viewer through real clicks in real Chrome, and saves four frames: search
narrowing a list, a Semantic Passport carrying a real citation, an upstream
trace lighting a path, and the Semantic Lens across the whole diagram.

It refuses to photograph a feature that did nothing, which it had to learn three
times. The search shot was of an unfiltered list, so it now asserts the list
shrank. The trace shot picked the first node in document order -- a source with
no upstream -- and was indistinguishable from the passport shot; it now picks the
node with the deepest reach, and the survey loop clears focus before selecting,
because re-clicking the last-surveyed node toggled the selection off and saved an
empty passport. The passport shot came from the authored example, which has no
source citations, so it showed the evidence panel with the evidence missing --
illustrating the one claim it exists to prove by not showing it. That frame now
comes from this repository, where the citation is real.

### The hero draws itself

`assets/self-model.svg` is still the real thing -- this repository, scanned by
itself, through the real pipeline -- but its dependency edges now arrive one at a
time in colour and settle to grey, instead of appearing as a finished wall.

It deliberately does not tint the boxes. All twelve components are the same kind,
`package`, and the README states the rule two sections later: colour tells you
what a node is, never where an arrow goes. Colouring them to look livelier would
break the promise the picture exists to make. The colour here is on the edges and
only while they move -- motion, not encoding.

Because the hero is generated output that a script then decorates, it can rot
with no error at all: re-running the CLI over the scan output writes a
perfectly valid hero with the animation silently gone. Three checks now stand on
it -- the decoration marker, every edge animated, and every drawn component
present -- and a plain re-render was planted to prove the first two fire.

### Adding a script changed the numbers, and the checks noticed

`build-screenshots.mjs` loads the shared browser helper through a computed
specifier, so the scanner recorded a new gap: 10 became 11. Nothing was wrong --
that gap is real and correctly refused. But `check:readme` failed on the spot,
in the README and in `pipeline.svg` at once, which is precisely what those checks
were added for a few hours earlier. Facts and cited files moved too, and are now
1,098 across 198.


### The README graphic was stating four numbers, three of them wrong

`assets/pipeline.svg` said 230 files, 987 facts and 8 gaps. The repository was
at 196, 1,089 and 10. Nobody had lied -- the figures were true when they were
drawn -- but an SVG is not somewhere anyone thinks to look for stale numbers,
which is exactly what makes it the good hiding place.

This is the same defect `check-readme-claims.mjs` was written to kill in the
prose, so the graphics now answer to it too: every figure in `pipeline.svg` is
re-derived from a live scan, and `assets/evidence.svg` -- which quotes one whole
fact as its proof that every drawn edge carries a source -- is checked against
the evidence graph, down to the file, the line, the provenance class and the
recorded gap it quotes. A graphic arguing "nothing is inferred silently" and
illustrated with an invented citation would have been a small demonstration of
the opposite.

The README's own scan figures were two commits stale and inside the checker's
tolerance, so nothing had complained. They are level again.

### The artifact fetches a webfont, and the README said "no network"

Writing an offline check made it fail on the first run. The viewer pulls
JetBrains Mono from `fonts.googleapis.com`, so opening a delivered artifact also
tells Google somebody opened it.

The artifact does render completely without it -- the link is `media="print"`
with an `onload`, so it never blocks paint, and the stack falls back to system
monospace. But "it degrades nicely" is not "no network". Rather than write the
check around the thing that broke it, the check now proves the stronger claim
that is actually true: **nothing the artifact needs comes from the network.**
Every external reference must be a font, and every font reference must be in a
form that cannot block first paint or change what the diagram says -- a CDN
script, a remote image, a CSS `url()`, or that same font link with its async
attributes removed all fail it. Both were planted and both failed before this
was believed.

A second check keeps the prose and the artifact in step in *both* directions: it
fails if the README overstates what is fetched, and fails just as loudly if the
fetch is ever removed and the caveat is left behind.

Whether to drop the webfont entirely is a visual decision, not a correctness
one, and is left open.

### Colour, motion, and a cascade that is not built from delays

`pipeline.svg` now walks the logo's blue-to-violet gradient across its four
working stages and lands on emerald for the artifact, with each connector
drawing across its gap as the handover happens. `evidence.svg` is new: an edge
lights, its Semantic Passport opens, four rows of the record resolve, a verified
badge stamps, and the gap the scanner refused to guess appears underneath.

Both encode the cascade in keyframe percentages rather than `animation-delay`.
The obvious way -- one keyframe set, five delays -- is wrong: a stage still lit
when the shared loop restarts reappears underneath the stage that should be
alone on screen, and a mid-cycle frame showed stages 1 and 5 lit with 2, 3 and 4
dark. Caught by screenshotting four pinned frames rather than trusting the
markup.

### The screenshots are captioned as claims now

The gallery block read as a lookbook and had the same shape as the upstream
project's. Same images, but each one now states a claim and names what proves it
-- conformance row 4.16, conformance row 1.1, and the network check above.


### `bin` entries are executable, and one of them could not have run

`npm ci` sets the executable bit on every declared `bin`, and git tracks that —
so a bin committed as `644` is *modified* the moment CI installs, and the
publish guard refused a perfectly good tree on a fresh checkout.

Fixing that turned up the real one: `packages/mcp/bin/mcp.mjs` is declared as a
`bin` and had **no shebang**. Installed globally on POSIX, `mirofy-mcp` would
have installed cleanly and then failed the first time anyone typed it. Both are
now checked.

### The gate now checks the lockfile

Renaming the workspace package from `@mirofy/core` to `mirofy` passed
`npm run check` locally and failed **all twelve CI jobs**: `npm ci` refuses to
install when the manifests and `package-lock.json` disagree, and nothing local
noticed because `node_modules` was already sitting there.

So the whole gate could pass on a machine where the project would not install at
all — which is the worst shape a green check can have. `check:lockfile` compares
every workspace's name and version against the lockfile, then asks npm itself
with `npm ci --dry-run`.

### The README stopped promising a command that 404s

It told readers to run `npx mirofy demo`. `mirofy` is not published yet, so
that was a 404 on somebody's **first contact** with the project. The install
section now uses the from-source commands, which work today, and says plainly
why there is no npx line.

`check-readme-claims.mjs` asks the registry and enforces whichever of the two
is currently true — including the opposite mistake, a caveat still apologising
a month after publication, which is likelier because nobody goes back to delete
one.

The first version of that check **passed both planted faults**. It resolved npm
by name and ran `node npm view …`, which fails for a reason that is not a 404,
so it concluded "could not reach the registry" and reported ok. A check that
cannot run is not a check that succeeded, and it now says so in its own name
rather than quietly counting as a pass.

### The CLI stopped telling you to run a command you may not have

Every usage line began with a bare `mirofy`. Run from a clone — which the README
recommends, because it works with no install — that is a command the reader does
not have, so every line of help was unpasteable.

It now leads with how it was actually invoked: `node packages/core/bin/mirofy.mjs
render …` from a checkout, `mirofy render …` once installed. Neither is a guess
about the reader's shell; both are what happened.

### Trusted publishing, and a token that would have silently undone it

Releases now authenticate with the OIDC token GitHub mints for the publish
workflow. No long-lived credential exists to leak or rotate.

The publish step still passed `NODE_AUTH_TOKEN` from a secret, left from before.
It was harmless only because the secret was never created — and it was a trap:
**npm prefers a token when one is present.** Adding an `NPM_TOKEN` for any
reason would have quietly replaced OIDC with exactly the kind of long-lived
credential trusted publishing exists to avoid, and provenance would have stopped
appearing with no error to notice. It is gone.

Package publishing access is npm's strictest — *require 2FA and disallow bypass
2FA tokens* — and it is the right setting **because** nothing here publishes
with a token. The looser option exists to grandfather in granular tokens that
bypass 2FA, the mechanism npm is deprecating; a trusted-publishing credential is
not one of those. It is minted per workflow run, expires in minutes, and is
bound to this repository and this file.

`0.1.0` carries no provenance attestation and never will: it was published from
a laptop, and only a runner can prove its identity to npm. The next release will.

### Published — `mirofy-cli@0.1.0`

```
npx mirofy-cli demo
```

Live on npm, MIT, no dependencies, 596 kB packed / 71 files. Verified by
installing from the registry into an empty directory and rendering: 799 ms to
install, a 718 kB diagram out.

The README now leads with `npx`. It was told to by
`scripts/check-readme-claims.mjs`, which watches the registry and had been
holding the shorter instructions back precisely until this was true — the
gate failed on the next run after publishing, unprompted, with the exact
change to make.

### Two names that were written down instead of read

The publish guard's last line — the one somebody reads immediately before
uploading — said `mirofy@0.1.0` for a full CI run *after* the package had been
renamed. So did the workflow's tag check. Both read the manifest now.

And a re-pushed tag is no longer an error. The first release went up by hand,
because npm cannot configure a trusted publisher for a package that does not
exist, so this workflow will meet a version already on the registry. *Already
published* is a true statement about a successful release, not a failure.

### The package is `mirofy-cli`, because npm refused `mirofy`

> 403 Forbidden — Package name too similar to existing package `minify`

npm runs a typosquatting check at publish time, `minify` is a real package with
15.3.1 published, and `mirofy` falls inside its similarity threshold. There is
no retrying that.

`mirofy-cli` it is — and **the command it installs is still `mirofy`**, which is
what anyone actually types. The manifest declares both bins pointing at one
file, so `npx mirofy-cli` resolves without npx having to guess which binary a
differently-named package meant.

The publish guard read `node_modules/mirofy` from a hardcoded string, which
would have failed the install probe for a reason that had nothing to do with
whether the tarball worked. It reads the name from the manifest now.

### The repository presents itself

It was public with an **empty description**, no homepage link, and no topics —
which reads as abandoned however good the code is. All three are set, and the
homepage points at the live site that already existed.

Secret scanning, **push protection**, Dependabot alerts and private
vulnerability reporting are on. Push protection is the one that matters: it
would refuse a future accidental key paste at the push, rather than after.

A ruleset on `main` blocks force-push and deletion, and deliberately does *not*
require pull requests — a guardrail that breaks a solo maintainer's workflow
gets turned off, and then there is no guardrail.

`SECURITY.md` said *"this repository has no remote yet"* on a hosted public
repo, and `CONTRIBUTING.md` said CI "has not yet executed on a runner" after
hundreds of runs. Both rewritten. Added: a code of conduct, three issue
templates, a pull request template, and `CITATION.cff`.

The third issue template is the one worth having — *"a diagram came out wrong"*.
A validation error is easy, because the tool already knows. A diagram that
passes every gate and still reads badly is a **missing** gate, and those are
found by people looking at pictures.

### The publish guard learned how to call npm on Windows

Both obvious ways are wrong there. `shell: true` concatenates arguments instead
of escaping them, and Node prints a security warning about it on every run — the
last thing anyone should be reading immediately before a publish is a warning
they have decided to ignore. Naming `npm.cmd` directly fails with `EINVAL`,
because Node refuses to spawn a `.cmd` without a shell; that is the mitigation
for CVE-2024-27980, not a bug.

It runs npm's own `npm-cli.js` on the Node already present. npm sets
`npm_execpath` to exactly that when it runs a script, which is the only context
this guard really executes in.

Found by running the guard rather than reading it — twice, because the first
attempt swapped one broken invocation for another.

---

## 2026-08-31

### The layout engine started passing its own gates

Clean Flow makes three demands of a route: leave and arrive through the sides
the endpoints declare, cross no unrelated node, and cross a container's border
rather than run along it. **The routers enforced two of them.**

- **Architecture** was blind to the third, and not by chance: a boundary is
  drawn a fixed pad outside its members, which puts its edge near the middle of
  the gap between a row inside it and a row outside — exactly where a dogleg's
  corridor wants to sit. It now asks the gate's own collector, keeps the natural
  corridor when it is clear, and nudges only when it must.
- **Workflow's cross-lane fallback was returned with no check at all** — no side
  test, no clearance test, unlike every other route it produces. One benchmark
  edge failed six endpoint-side and three edge-through-node assertions from that
  single unchecked drop. The candidate it was missing: an edge leaving a *right*
  side and arriving at a *left* one can only put its vertical leg **between** the
  two x values.
- **Lifecycle's bands were narrower than the schema they serve.** `col` accepts
  0–4; the event and outcome bands offered three slots, and `measureState`
  silently *clamped* an out-of-range column onto its neighbour — so the overlap
  gate reported collisions nobody wrote. Slots are appended at the existing
  pitch, so columns 0–2 keep the exact x they always had.
- **Every lifecycle event lane shared one `y`.** Two lanes with a state in the
  same column landed on the identical point, and the renderer answered *"separate
  them with yOffset"* — asking for a row it could derive. The bundled example
  settles it: a hand-written `yOffset: 78`, precisely one row.

Over the fixed benchmark corpus: **34 composition errors → 15**.

### Boxes grow to their text instead of asking for shorter words

A diagnostic that reads *"shorten the label or widen size"* asks an author to
rename part of the system they are drawing to fit a box the renderer picked.

One rule decided all of it: **grow what the tool chose, never what the author
chose.** Sequence participants, workflow nodes and architecture grid components
now fit their text up to a shared 190px ceiling; workflow columns re-solve when
the defaults cannot hold them; lanes grow for the deepest `yOffset`. An authored
`size`, `width`, `yOffset` or `viewBox` is never overridden.

The workflow column array is worth naming: its gaps were as narrow as **70px**,
and two 92px nodes cannot both sit in 70px. Any document with same-lane nodes in
columns 3 and 4 overlapped by construction.

### Edge labels are solved, not suggested

The old hint moved a label clear of the one obstacle it hit and never checked
whether the new spot was occupied. `label-placement.mjs` walks a ladder of
candidates and takes the first that touches nothing — nodes, other labels, or
routes. **An authored `labelAt`/`labelDx`/`labelDy` is never moved**; automatic
labels route around it.

### `--format svg-static` exports the document's preset

It collected every token block whose selector did not mention `data-preset` —
which is all ten preset blocks. Six presets produced one file, byte for byte.
The same line decided the theme by accident, too: whichever base block came last
won. Both are now resolved through the cascade, and the theme is *chosen*
(light, because a static SVG carries no background and lands on whatever ground
it is pasted onto).

### The benchmark can separate the tool from the model

`--keep` saves what an author produced; `--replay` re-runs the tool over those
exact documents without calling the model again. Until this existed every re-run
changed both the documents and the tool, so **no movement could be attributed to
either** — which is most of why weeks of work produced no number anyone could
point at. A replay cannot claim a different author: the model is read from the
saved manifest and `--model` is refused if it disagrees.

The rate is published in the README under a heading that says we would rather
not: **2 of 8**.

### The `main` lane rule is where an author can read it

A lifecycle diagram must have a lane called `main`. The schema said lanes were
one to four entries with any id, so a document could be schema-valid and then
refused by a rule expressed nowhere reachable. The schema says it now, the
collection's description travels with the error, and
`benchmarks/authors/schema-brief.mjs` — which generates the author's
instructions *from* the schema — carries it.

`04-order-state` is consequently classified **invalid** rather than as a
composition failure. It was always an author error; the harness was charging it
to the layout engine.

### A public proof site, rebuilt from every commit

[hasan-laraib.github.io/Mirofy](https://hasan-laraib.github.io/Mirofy/). The
hero is this repository's own architecture, built by running the real scan
pipeline — so **if scanning this repository ever breaks, the site build fails**.
Nothing is committed: the site is always produced by the code at the commit it
describes.

### Every number in the README is checked

A review found three wrong at once — the matrix had grown from 97 rows to 99 and
from 77 proved to 79, and the test count was 29 behind. None dishonest; all true
when written. `scripts/check-readme-claims.mjs` derives them: it counts the
matrix, reads the tool list the MCP server serves, renders an artifact to measure
it, re-runs the scan, and re-runs the benchmark.

### An installable skill bundle

`npm run build:skill` assembles `dist/mirofy/` — 2.8 MB against `packages/core`'s
3.7 MB, and named for the skill inside it. Copying `packages/core` instead
installs a skill called **core** that declares in its own frontmatter that it is
called **mirofy**; the manual instruction hid that because it names the
destination, but nothing that walks a tree does.

Before writing it, the build copies the result somewhere with no repository
around it and renders a diagram. A bundle that only works inside its own
checkout is not a bundle, it is a directory. It also refuses a directory in
`packages/core` that it neither ships nor records a reason for skipping — the
decision belongs to whoever adds it, not to a user who finds it missing.

### Publishable as `mirofy`, and versioned from its own line

The package is `mirofy` — one word, so `npx mirofy` is the whole installation
step. `npx mirofy demo` produces a finished artifact and `npx mirofy init`
writes a starter document of your own, which is the gap between them that
nothing filled: `demo` shows what the tool does and teaches nothing about the
document behind it.

**`0.1.0`, not `2.16.0`.** The old number came down the fork's version line, and
publishing a brand-new package at 2.16.0 implies a 2.15 that never existed
publicly. This is release one of something whose benchmark is 2 of 8; calling it
1.0 would be a claim about stability nobody has earned.

`prepublishOnly` refuses to publish unless the whole gate passes, the working
tree is clean, and the packed tarball installs into an empty directory and
renders. Deliberately slow: npm allows an unpublish for 72 hours and then the
version number is spent forever.

`.github/workflows/publish.yml` publishes on a version tag **with provenance** —
npm records which repository and commit built the tarball, a signed claim a
reader can check rather than take on trust. That is what this project asks of
every diagram it draws, and shipping the tool itself on "I ran it on my laptop"
would be strange. It needs one manual publish first, because npm cannot
configure a trusted publisher for a package that does not exist.

### One tag removed

`provenance-anchor` is deleted. It was local-only, never pushed, and asserted
that `packages/core` was byte-identical to an upstream commit — which stopped
being true a long time ago, and named the upstream project in a message. It was
the last reference to 50 superseded commits from before the history rewrite; the
content of all of them is on `main` in rewritten form.

### Also

- `repair` accepts all five diagram types. Only architecture permits node
  `pos`/`size`, so widening and separation are architecture-only **by schema**;
  sequence has neither sides nor geometry and now says so rather than reporting a
  clean run over a document it never touched.
- The Mirofy logo, prepared as light and dark variants by recovering ink colour
  and coverage from the white it was composited over.

### Removed

- **A crossing-avoidance pass.** Correct, and measured over the corpus it changed
  nothing on any document while costing an O(n²) crossing count per candidate on
  every render.
- **A floor for the outcome band.** It could never differ from 450: the schema
  caps lanes at four, and a diagram with an outcome band spends two on `main` and
  `terminal`. Replaced by a guard that becomes reachable if the cap ever rises.

---

## 2026-08-30

- **Ports never aim at a blocked or contested axis** (row 3.16). The first fix
  pinned a fallback port to the side's *centre*, which is the blocked axis; the
  corrected version uses the even-spread slot.
- **The test runner ran `packages/core/test`** instead of skipping all 82 files
  in it.
- **The quarantine was emptied**, and the two real bugs it was hiding were fixed.
  Five of the seven dormant failures were stale exact coordinates; two were real
  Clean Flow rejections.
- **First-pass usable rate measured on a schedule** (row 7.8).

---

## 2026-08-29

The foundation, imported and then made provable.

- **Renderers, schemas, viewer and CLI** imported at a recorded baseline, with
  golden digests pinning renderer parity.
- **The conformance matrix**: one row per imported requirement, each naming the
  test that proves it. A row counts as proved only when its named test passes,
  matched character-for-character — a proof file that exits zero while its own
  test was renamed counts as **unproven**.
- **Per-row title verification** extended to every row after file-level
  accounting let fourteen browser rows read "proved" when only four had a real
  assertion.
- **Real headless Chrome** drives the viewer rows; browser rows never count
  toward the proved total unless a browser actually ran them.
- **CI across three platforms and four Node versions**, with artifact, size and
  audit gates wired into one `check` chain.
- **`check:drift`** pins `packages/core` integrity: the gate does not say a
  change is wrong, it says nobody has said it is right.
