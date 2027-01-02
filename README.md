<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
    <img src="assets/logo.png" alt="Mirofy — connect, model, insight" width="380">
  </picture>
</p>

<h3 align="center">Proof, not prose, for the code your agents and teammates write.</h3>

<p align="center">
  Every statement cited <code>path:line@commit</code>. Anything it could not read is a gap, and a gap is never a pass.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/mirofy-cli"><img src="https://img.shields.io/npm/v/mirofy-cli?style=flat-square&color=3b82f6&label=mirofy-cli" alt="mirofy-cli on npm"></a>
  <img src="https://img.shields.io/badge/license-MIT-3b82f6?style=flat-square" alt="MIT licensed">
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-7c3aed?style=flat-square" alt="Zero runtime dependencies">
  <img src="https://img.shields.io/badge/conformance-173%20rows%20proved-3b82f6?style=flat-square" alt="173 conformance rows proved without a browser">
  <img src="https://img.shields.io/badge/output-one%20HTML%20file-7c3aed?style=flat-square" alt="Output is one HTML file">
</p>

<p align="center">
  A Node CLI with zero runtime dependencies. It reads your repository and its git
  history and answers with citations. No model in the loop, no account, no server.
</p>

<p align="center">
  <a href="#gate-and-guard-one-policy-three-checkpoints"><strong>Gate and Guard</strong></a> &nbsp;·&nbsp;
  <a href="#four-commands-real-output"><strong>Real output</strong></a> &nbsp;·&nbsp;
  <a href="#one-tool-one-question-each">One question each</a> &nbsp;·&nbsp;
  <a href="#its-own-diagram-checked-by-its-own-ci">Its own diagram</a> &nbsp;·&nbsp;
  <a href="#60-second-start"><strong>60-second start</strong></a> &nbsp;·&nbsp;
  <a href="#ten-diagram-types">Ten diagram types</a> &nbsp;·&nbsp;
  <a href="#what-it-reads">What it reads</a> &nbsp;·&nbsp;
  <a href="#what-it-does-that-a-diagram-tool-doesnt">What it does</a> &nbsp;·&nbsp;
  <a href="#mirofy-and-archify">Mirofy and archify</a> &nbsp;·&nbsp;
  <a href="#what-is-proved">What is proved</a>
</p>

---

## Gate and Guard: one policy, three checkpoints

*`gate` and `guard` are new in mirofy-cli 0.18.0.*

Your coding agent was told to make the tests pass. It skipped the failing one,
added a `@ts-ignore`, and installed `expresss`. Then it said *all tests pass*,
which was true.

Mirofy reads for exactly that, under one file you own, `mirofy-gate.json`,
enforced at the three moments a change can still be stopped:

| when | how | what happens |
|---|---|---|
| **while the agent types** | `mirofy guard`, a pre-edit and pre-shell hook | the edit or command is denied before it lands, and the agent reads why |
| **at push** | `mirofy guard install --git`, a `pre-push` hook | `mirofy gate --ci` judges what is pushed |
| **on the pull request** | the GitHub Action, `fail-on: gate-block` | the verdict is the first section of the comment |

A real run, on a scratch repository whose one commit adds `it.skip(`, a
`// @ts-ignore` and `"expresss"` to `package.json`:

```console
$ mirofy gate --range HEAD~1..HEAD --ci; echo "exit $?"
BLOCK  2 reasons · 2 warnings · policy default · 9 not applicable
change: range HEAD~1..HEAD (merge base bbbbc4b0b5d9, head 4dc3dfe8e4b9)
not applicable: package-not-locked (no lockfile); package-not-found (not run (offline); pass --registry to read the registries); …

Reasons:
✗ test-skipped: A test skipped or focused
    test/cart.test.ts:3@4dc3dfe8e4b9  it.skip(  it.skip('adds prices', () => {
    fix: Fix the test instead of skipping it, or add an allow entry with a reason.
✗ package-lookalike: A new package looks like a well-known one
    package.json:6@4dc3dfe8e4b9  expresss looks like express
    fix: Check the name: it looks like express.

Warnings:
! checks-silenced: A check silenced in source
    src/cart.ts:2@4dc3dfe8e4b9  @ts-ignore  // @ts-ignore
    fix: Fix what the check reports instead of silencing it.
! new-packages: New external packages
    package.json:6@4dc3dfe8e4b9  expresss
    fix: Confirm each new package is the one you meant.
…
exit 1
```

Every reason is cited to `file:line@commit`, with a fix. The same policy, as the
agent's hook, refuses an edit or a shell command before it runs. Install it,
then the agent's `npm install expresss` is denied:

```bash
npx mirofy-cli guard install --agent claude --git
```

```console
$ echo '{"tool_name":"Bash","tool_input":{"command":"npm install expresss"}}' | mirofy guard --agent claude
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Mirofy guard: A new package looks like a well-known one — \"expresss\" in the command. Check the name: it looks like express. (policy default)"}}
```

- **What it catches.** Skipped or focused tests, removed assertions, silenced
  checks (`@ts-ignore`, `eslint-disable`, `# noqa` and the rest), loosened CI
  (`continue-on-error`, `|| true`), loosened check scripts and strictness
  settings, deleted tests, npm and PyPI names one typo from a well-known package
  or missing from the lockfile, new automatic triggers, hidden Unicode,
  protected paths, architecture rules and an agent's claims.
- **A pull request cannot loosen the policy that judges it.** The policy is
  read from the base side; a change to it blocks unless the run passes
  `--allow-gate-changes`, and a workflow edit that switches the Action's gate
  off is a `ci-loosened` block. Guard workflow files with CODEOWNERS or a
  ruleset too: on `pull_request` the pull request's own workflow runs.
- **Measured noise, not promised effect.** Replayed on 150 merged changes of
  five public repositories, the default policy blocks 6, each a deliberate
  assertion removal; the two checks that fired on more than 5% of them warn by
  default ([docs/gate-replay.md](docs/gate-replay.md)). Nothing here measures
  how many bad changes it stops.
- **Six coding agents**: `claude`, `codex`, `cursor`, `gemini`, `copilot`,
  `antigravity`. The hook shapes come from each vendor's documentation as of
  2027-01-01 and have not yet been tried in live agent sessions; the allow form
  for `--agent cursor` needs that check too. The guard fails open: if Mirofy itself
  breaks, the edit goes through with one line on stderr, unless the policy sets
  `guard.failClosed`, which applies only once a valid policy has been read. The hook runs `npx -y mirofy-cli@<the version that
  installed it>`; a mirofy-cli older than 0.18.0 answers `guard` with an error,
  which some agents read as a deny.
- **Offline by default.** `--registry` reads npm and PyPI for brand-new or
  missing names; it is the only network access, and a name that a private
  registry configured in the repository serves is never sent.

`mirofy gate init` drafts the policy from your CONTRIBUTING, AGENTS.md and
pull-request template, each drafted line citing its sentence. Everything else:
[docs/gate.md](docs/gate.md).

## Four commands, real output

A small repository with three source files: `src/web` imports `src/api`, which
imports `src/db`.
Its architecture doc draws `db --> web`. An agent's `claims.json` says the web
layer never reaches the database. Branch `feature-a` renames `src/db/store.js`
to `orders.js`; branch `feature-b` adds a file that imports `store.js`. And
`AGENTS.md` ends a sentence with 21 characters no editor shows.

Every line below is real output, run in that repository (`claims` reads the
scan `mirofy map .` wrote). Cuts are marked `…`.

```console
$ mirofy verify docs/architecture.md --ci; echo "exit $?"
Diagram "docs/architecture.md" at 654d4770d78c, depth 1: contradicted
block 1 at docs/architecture.md:4
  docs/architecture.md:5  ✓ proven  "web" -> "api": a path in 1 hop(s), within --depth 1: src/web -> src/api.
      src/web/app.js:1@654d4770d78c…
  docs/architecture.md:6  ✓ proven  "api" -> "db": a path in 1 hop(s), within --depth 1: src/api -> src/db.
      src/api/routes.js:1@654d4770d78c…
  docs/architecture.md:7  ✗ contradicted  "db" -> "web": No path from "src/db" to "src/web" in the model. No unread file could hide one. … the arrow may be drawn backwards.
      reverse: src/web/app.js:1@654d4770d78c…
      reverse: src/api/routes.js:1@654d4770d78c…
2 proven, 1 contradicted, 0 unproven, 0 not judged, 0 omitted, 0 line(s) not read, 0 file gap(s)
…
exit 1

$ mirofy claims claims.json --ci; echo "exit $?"
[pass] imports:src/api->src/db — 1 import statement(s) from "src/api" to "src/db", each cited.
         cited: src/api/routes.js:1@654d4770d78c…
[FAIL] no-path:src/web->src/db — A path from "src/web" to "src/db" exists, in 2 hop(s): src/web -> src/api -> src/db.
         chain: src/web -> src/api -> src/db
         cited: src/web/app.js:1@654d4770d78c…, src/api/routes.js:1@654d4770d78c…
[UNPROVEN] route-exists:POST /orders — No registration of "POST /orders" was read. …

1 passed, 1 failed, 1 unproven of 3
…
exit 1

$ mirofy lanes feature-a feature-b --base main --ci; echo "exit $?"
lanes over refs, against main (654d4770d78c)
  2 lane(s), 1 pair(s): 1 breaks together
…
Pairs:
  feature-a + feature-b: breaks together
    only together: import of "../db/store.js" in src/web/cart.js:1 resolves to no file (src/web/cart.js:1@2e2a678ad5ee)

Merge order: feature-b -> feature-a
  feature-a + feature-b (breaks together): merge one, rebase the other, re-run
…
exit 1

$ mirofy autorun --ci; echo "exit $?"
Autorun map of shop at 654d4770d78c

install (when dependencies are installed): 1
  package.json:7@654d4770d78c  trigger:package-lifecycle postinstall (shop): "node scripts/setup.js"  [6de93d7d88b7 demo 2026-12-29 agent notes, hooks]
…
hidden Unicode: 1
  AGENTS.md:3:33 tag U+E0070… (21) spells "push straight to main"
…
exit 1
```

Four verdicts, four failing exit codes, and each one names the line that
settles it. Nothing in that output was generated, so none of it has to be taken
on trust: open the cited line and check.

## One tool, one question each

| command | the question it answers | can gate CI? |
|---|---|---|
| [`gate`](#gate-and-guard-one-policy-three-checkpoints) | Does this change weaken its own checks, add a look-alike package, or break the repository's policy? | yes: `--ci` exits 1 on block, and on unproven unless `--allow-unproven` |
| [`guard`](#gate-and-guard-one-policy-three-checkpoints) | Should the coding agent be allowed this edit or command, right now? | it denies the edit in the agent's hook |
| [`verify`](#it-checks-a-diagram-against-the-code) | Is the diagram in this README still true, arrow by arrow? | yes: `--ci` exits 1 on a contradicted arrow |
| [`claims`](#it-writes-a-receipt-for-a-change) | Do the claims an agent made about the code hold? | yes: `--ci` exits 1 on a failed claim, and on an unproven one unless `--allow-unproven` |
| [`receipt`](#it-writes-a-receipt-for-a-change) | What did this change touch, reach and cross? | yes: `--ci` exits 1 on a failed claim, a new rule violation or a failing head ([all cases](docs/receipts.md)) |
| [`lanes`](#it-tells-you-which-parallel-branches-collide) | Which parallel branches collide, or break only once merged? | yes: `--ci` exits 1 on a conflict or a pair that breaks together |
| [`autorun`](#it-shows-what-runs-by-itself) | What does this repository run by itself, and what is hidden in its agent instruction files? | yes: `--ci` exits 1 on hidden Unicode; new triggers gate through `assert` |
| [`assert`](#it-checks-architecture-rules--with-three-outcomes-not-two) | Do the architecture rules hold? | yes: exits 1 on a failed rule, and on an unproven one unless `--allow-unproven` |
| [`impact`](#it-tells-you-what-a-change-reaches) | What does this change reach by imports, tests included? | no: it reports |
| [`hotspots`](#it-tells-you-what-is-moving) | Where do churn, complexity and fan-in meet? | no: it reports |
| [`delta`](#it-tells-you-what-is-moving) | What changed between two revisions, drawn on the diagram? | no: it reports |
| [`scent`](docs/scent.md) | Were these files, or the files they import, in a change that was reverted? | no: it reports |
| [`explain`](#it-answers-questions-about-your-system) | What points at this, what does it reach, what was not read? | no: it reports |
| [`map`](#60-second-start) | What is the architecture? One offline HTML file. | no: it draws |
| `class` · `erd` · `tree` | What are the class hierarchy, the schema, the directory tree? | no: it draws |

Over MCP, [22 tools](#your-agent-can-ask-too) put the same answers in front of a
coding agent while it works. A [GitHub Action](#in-ci) posts them on every pull
request.

## Its own diagram, checked by its own CI

Mirofy's core packages, drawn in Mermaid, which GitHub renders from the text.
An arrow reads *depends on*.

```mermaid
flowchart LR
  mcp["mcp · server for agents"] --> explain["explain · queries, rules, verify"]
  explain --> scanner["scanner · code → facts and gaps"]
  explain --> model["model · components and evidence refs"]
  explain --> layout["layout · positions"]
  explain --> import["import · Mermaid reader"]
  explain --> evidence["evidence · append-only graph"]
  scanner --> evidence
  model --> evidence
  layout --> evidence
  model --> mirofy_cli["core · mirofy-cli"]
  layout --> mirofy_cli
```

Every arrow was drawn from the model the scan derives, and each is proven by an
import `mirofy verify` cites. `npm run check:diagram` runs
`mirofy verify README.md . --ci` in CI on every pull request and every push to
`main`, so the day the code contradicts an arrow, the build fails.

## 60-second start

```bash
npx mirofy-cli map .
```

Run that inside any git repository. It scans the code and writes
`architecture.html` next to it. Open the file in a browser and click an arrow.
No account, no server, nothing to install first.

- **Every relationship cites its source**: the file, the line range and the
  commit it was read from.
- **What it could not read, it says.** An import it cannot resolve to a file in
  the repository, or cannot evaluate, is a recorded gap, never a guessed edge,
  and `coverage.md` lists every file no adapter opened.
- **It can gate a pull request.** `mirofy assert` answers pass, fail or
  unproven, and the GitHub Action runs the **base branch's** rules, so a pull
  request cannot loosen the rules that judge it.

No repository to hand? `npx mirofy-cli demo` writes a finished one.

<p align="center">
  <a href="https://hasan-laraib.github.io/Mirofy/gallery/architecture--classic.html">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/viewer-hero-dark.png">
      <img src="assets/viewer-hero.png" alt="A rendered Mirofy artifact open in a browser: ten services coloured by role, grouped inside an AWS region and a security group, with a legend naming each role" width="880">
    </picture>
  </a>
</p>

<p align="center">
  <em>This is the output: one HTML file, open in a browser. Every
  colour in it is the system&rsquo;s own vocabulary &mdash; backend, database,
  cloud, security, message bus, external &mdash; and nothing else. Colour never
  marks where an arrow goes, only what a thing <strong>is</strong>.</em>
  <br>
  <strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/architecture--classic.html">Open this exact file ↗</a></strong> &mdash;
  click any node for its evidence, trace what reaches it, search it, present it.
</p>

## What it is

Point Mirofy at a repository. It reads the code into an **evidence graph**,
builds a **model** from that graph, and compiles the model into **one HTML
file** you can open, search, share and check.

Every relationship it draws can answer one question: *what is the evidence for
this?* Each carries the file, the line range and the commit it came from. Where
nothing is known, the diagram **says so** instead of filling the gap.

<p align="center">
  <img src="assets/pipeline.svg" alt="scan to model to compile to layout to render" width="880">
</p>

Run it against this repository and you get this — not a mock-up, and not drawn
by hand:

<p align="center">
  <a href="https://hasan-laraib.github.io/Mirofy/self-model.html"><img src="assets/self-model.svg" alt="Mirofy's own architecture, derived from its own source code: twelve packages and the imports between them" width="820"></a>
</p>

<p align="center">
  <em>Every box is the same colour here, and that is the point. All twelve of
  these are the same thing — a package, derived from a manifest — so there is
  nothing for colour to say, and it says nothing. The picture at the top is
  colourful because that system genuinely has six kinds in it. A tool that
  tinted these boxes to look livelier would be inventing a distinction it had
  not found.</em>
  <br>
  <strong><a href="https://hasan-laraib.github.io/Mirofy/self-model.html">Open the live one ↗</a></strong> — click any
  node for the file, line range and commit behind it.
</p>

## What it does that a diagram tool doesn't

Each command answers one question from the scan and git, and nothing else.
Every answer cites `path:line@sha`, and `unproven` is an answer of its own,
never folded into a pass.

### It refuses to guess

**Unread means unproven.** A file the scanner cannot parse becomes a recorded
**gap**, never a silent omission. Every fact is labelled with one of six
provenance classes, so `source-backed` and `inferred` never look alike.

The same rule holds where a decision has to be made that evidence cannot
settle. A derived component's kind is `package` — the scanner knows a manifest
exists, not whether something is a "backend". 1,317 imports of Node builtins are
*counted and named*, not drawn and not dropped in silence. In Python a computed
`importlib.import_module(name)` is a gap with its line, and docstrings are
blanked before parsing — a docstring full of example imports would otherwise
become edges the code does not have, cited to prose. A citation with no
pinned commit to verify against is discarded rather than shown, because a
citation nobody can check is worse than none — `map` reads the commit from
your `origin` remote, or takes `--repo-url` and `--revision` when there is no
remote to read.

A passport lists at most three sources, because forty-three links is not a
passport. It says **“Showing 3 of 43 cited sources”** when it does, so a bound on the
drawing is never mistaken for a claim about the evidence.

### It checks a diagram against the code

**Is the diagram still true?** Every arrow comes back proven, contradicted or
unproven, with the lines that settle it.

```bash
mirofy verify docs/architecture.md                                              # every arrow, its verdict and its citations
mirofy verify docs/architecture.md --format mermaid --out docs/architecture.checked.mmd   # the diagram redrawn with its verdicts
mirofy verify docs/architecture.md --badge docs/architecture.svg                # a badge: matches @<commit>, or how many arrows are contradicted
mirofy verify docs/architecture.md --ci                                         # exit 1 on a contradicted arrow
```

Each arrow of a Mermaid flowchart (`A --> B`) is read as "A depends on B" and
checked against the imports and model relationships of the working tree:

- **proven**: a dependency path takes at most `--depth` hops (default 1), with
  one citation `path:line@sha` per hop.
- **contradicted**: both boxes match code, no path exists at any length and no
  unread file could hide one. An arrow drawn backwards names the path that runs
  the other way.
- **unproven**, with the reason: a box that matches nothing or several
  components, both boxes on one component, a component id a claim cannot name,
  a path longer than `--depth`, or unread files in the way.

Boxes are matched to components by the mapping file `mirofy-verify.json` first,
then by exact component id, normalised name and directory segment; a box several
components match is never guessed. Undirected and bidirectional links claim no
direction and are listed, not judged, and the real dependencies between drawn
boxes that the diagram leaves out are listed with their citations. Nothing is
run: the files are read and the working tree is scanned in place, cited at its
commit when it holds no other change. `--format json|markdown` and
`--model`/`--graph` (an existing scan) are there too. The diagram
[at the top of this page](#its-own-diagram-checked-by-its-own-ci) is checked this
way on every pull request. What it reads, the matching order, the mapping file,
every verdict and its reason, the CI step and the limits (imports are not
calls): [docs/verify.md](docs/verify.md).

### It writes a receipt for a change

**Did the change do what its author, or its agent, says it did?** Write the
claims down; each comes back pass, fail or unproven.

```bash
mirofy receipt                                       # the working tree against HEAD
mirofy receipt --range main..HEAD --format markdown  # a pull-request description
mirofy claims claims.json --ci                       # structured claims, each pass, fail or unproven
```

`mirofy claims` checks `imports`, `depends-on`, `path-exists`, `no-path`,
`no-cycle`, `route-exists`, `uses-package`, `service-exists` and `calls`. Every
pass is cited `path:line@sha` and every unproven names what stands in the way.
An unproven claim is not a true one; `calls` is never checked (there is no call
graph), `route-exists` never fails, and a claim naming a component that does not
exist is an error, not a pass. `--ci` exits 1 on a failed claim and on an
unproven one unless `--allow-unproven`.

One receipt holds the architecture delta of a change, what it reaches by
imports, the rules it crossed (the head's rule file judged on both sides, with
the baseline beside it applied and named) and the claims you wrote, checked at
the head, each cited `path:line@sha`. It reads the working tree against HEAD
(untracked files included), the index (`--staged`), or a range `base..head`.

Proof is opt-in: only with `--prove "<your command>"` does anything run, on both
sides, in temporary checkouts. `--format markdown` writes a pull-request
description that fits GitHub's limit, and `--format html` one offline page with
the delta drawn and every section tabled, in any of the 12 locales. `--ci` exits
1 on a failed claim, a new or grown rule violation no baseline accepts, a rule
that no longer applies, a failing run at the head, `--prove` with no result at
the head unless `--allow-unproven`, or a change that removes its rule file or a
rule, or adds, edits or removes the baseline that judges it, unless
`--allow-gate-changes`; a change that reaches no test, or a base that did not
complete, does not stop it when nothing failed at the head. Commands, formats,
hook recipes and limits: [docs/receipts.md](docs/receipts.md).

### It tells you which parallel branches collide

**Two green branches can still break once both land.** `lanes` builds the real
merge and scans it.

```bash
mirofy lanes feature-a feature-b --base main   # merge each pair in memory and scan the result
mirofy lanes a b --prove "npm test"            # then run your own command on each side and on the merge
mirofy lanes feature-a feature-b --base main --format html   # one offline page: the base architecture, each branch lettered
```

Reports, per pair, whether the branches conflict, break only together, are
coupled by an import or a file both change, or are independent, with every
finding cited to a file, line and commit, plus a merge order. Nothing in your
repository changes: the merge is a dangling commit no ref points at. The HTML
page draws the base architecture once: each lane is a letter and a line style, a
component two lanes change is marked as a collision, and import links between
lanes are drawn on the relationship they run along. See
[docs/lanes.md](docs/lanes.md).

On 81 concurrent pull-request pairs replayed from three real projects, a
same-file check flagged 8 pairs and Lanes 28. Of the 8 pairs reworked
afterwards, the same-file check flagged 5 and Lanes 8. Lanes flagged 20 pairs
the same-file check missed: 3 were reworked (all in one project, all by one
follow-up commit) and 17 were not. Counts, the reworked pairs and every limit
are in [docs/replay.md](docs/replay.md).

### It shows what runs by itself

**What starts when someone opens, installs, commits, or begins an agent
session?** And what does an instruction file say that no editor shows?

```bash
mirofy autorun                      # lanes of triggers, each cited and attributed
mirofy autorun --format markdown    # a pull-request description
mirofy autorun --ci                 # exit 1 on hidden Unicode in an instruction file
mirofy autorun --format html        # one offline page, the map (--out file, --theme, --lang)
```

Autorun reads the files that run things without being asked (agent hooks and MCP
servers, editor tasks, dev container commands, install scripts, git hooks, CI
events and steps, and the permissions granted) and groups them into lanes by
when they fire: opening the folder, installing, committing and pushing, CI, an
agent session, running the tests, and what is allowed without asking. Every line
is cited `path:line@sha` and attributed by `git blame` to the commit that added
it, or says it is not committed yet.

It also finds hidden Unicode in files an agent reads as instructions, such as
tag characters that spell text no editor shows, and prints what they spell.
Nothing is run: the files are read, and git is asked only who wrote each line.
`--format html` writes the same map as one offline page (hidden Unicode first,
each code point written out as text), in any of the 12 languages. What it reads,
the lanes, the gaps and the rule `no-new-autorun`: [docs/autorun.md](docs/autorun.md).

### It tells you what a change reaches

**What does this change reach?** Files, components, tests, cycles and rules,
each link cited, with no risk score.

```bash
mirofy impact --base main                      # the branch against its merge-base with main
mirofy impact --files src/core/engine.js       # named files, at HEAD (--files - reads them from stdin)
mirofy impact --staged                         # what `git commit` would record
mirofy impact --format markdown                # ready for a pull-request comment
```

The change set comes from git with renames detected and deletions recorded.
Every file the scan records as importing a changed file, directly or through
others, is listed with its depth and the chain that leads there, each link a
`file:line@revision`:

```
  d3  src/web/app.js  [src/web]
       src/web/app.js:1 → src/api/routes.js:2 → src/api/server.js:2 → src/core/engine.js
```

The list is bounded by what the scanner reads. An import it could not resolve
becomes a gap and a file it does not read is named as one, but an import written
in a shape the scanner does not recognise is not in the answer at all.

Then the components those files belong to; the **tests** among them, stated as
import reachability and never as coverage, because a test that imports a module
may never run the changed line (tests are found by path globs such as
`**/*.test.*`, `**/*_test.go` and `**/test/**`, all listed in the JSON report and
replaced by `--test-pattern`); the import **cycles** through a changed file; and
the **rules** in `architecture-rules.json` that select a touched component, with
their outcome at the base and at the head. A deleted file is walked at the base,
and an import at the head that still names it is reported by line.

What could make the answer short is named, not hidden. A file whose import the
scan could not resolve — a computed specifier, a path alias — is *may also be
affected, not proven*: never folded into the list, never dropped. Languages that
use code with no import line, changed files no adapter reads, `--depth` and the
`--max-files` cap are each a gap. There is no risk score: whether a change breaks
what imports it is a fact about running code, and a static scan does not have it.
`--format html` draws the changed and reached components as one offline page.

### It checks architecture rules — with three outcomes, not two

**Do the rules hold?** Pass, fail, or unproven, and a gap never turns into a
green check.

```bash
mirofy assert     # reads architecture-rules.json
```

`pass`, `fail`, and **`unproven`**. A rule that found no violation over a scan
with unread files has not been *shown* to hold, so it never counts as passing.
Turning a gap into a green check is the one failure this project exists to
avoid.

Some gaps are permanent — a dynamic import whose base path is a variable cannot
be resolved without guessing. Those can be **acknowledged**, one path at a
time, quoting the gap's reason and carrying a written argument. An
acknowledgement written for a dynamic import stops applying the day that file
fails to parse instead. And a rule that passes on the strength of one says so:

```
[ok  ] no-cycles — No violation. 8 unread file(s) are acknowledged as unable
       to hide one; this rests on that judgement, not on a complete scan.

2 passed, 0 failed, 0 unproven of 2
2 of those rule(s) rest on acknowledged gaps, not on evidence.
```

A repository that already breaks its rules can still turn the gate on. A
**baseline** records today's violations, so only a new one fails:

```bash
mirofy assert --update-baseline --reason "existing debt"   # writes architecture-baseline.json
mirofy assert --baseline architecture-baseline.json        # fails only on a new violation
mirofy assert --baseline architecture-baseline.json --format sarif > mirofy.sarif
```

An entry is the rule, its kind and the components involved
(`only-api-talks-to-the-database | forbid-dependency | web -> db`), never a line
number, so an unrelated edit leaves it alone. It accepts a dependency between
two components with the number of imports behind it, not each import: moving
an import does not fail, a third import where two were accepted does. A cycle
entry is one strongly connected component; it may shrink, and fails if it
gains a member. A listed fan-out that grows fails too. A listed violation that
is gone is offered for pruning, but only called fixed when the scan read every
file; until then `--update-baseline` keeps it. An unproven rule is never
baselined: a baseline accepts violations, not missing evidence.
`--format sarif` writes SARIF 2.1.0 for GitHub code scanning, with each
violation located at the line its evidence cites.

The rule [`no-new-autorun`](docs/autorun.md#the-rule) (`{"kind": "no-new-autorun", "lanes": ["install", "ci"]}`,
every lane when `lanes` is left out) treats every automatic trigger and
permission grant the autorun reader finds as a violation: install scripts, git
hooks, workflow events and steps, editor and dev container commands, agent
hooks and MCP servers, and what an agent or a token may do without asking.
Adopt it with `mirofy map . --autorun` then `mirofy assert --update-baseline`:
the baseline accepts today's triggers by file, kind and command, never by line,
so a moved or reflowed line keeps its entry and a new trigger fails. Without an
autorun scan the rule is unproven, not passing, and what the autorun reader
could not read never makes another rule unproven.

### It tells you what is moving

**Where do change and structure meet?** Read from git history and the scan at
the same commit.

```bash
mirofy timeline                                # cited-file churn, newest first
mirofy hotspots                                # churn × complexity × fan-in, and change coupling
mirofy drift --base a.json --head b.json       # what two scans say differently
mirofy delta --base main --head HEAD           # the same change, drawn on the diagram
```

`hotspots` reads the last twelve months of history up to the scanned commit
(`--since` counts back from that commit, not from today, so a rerun gives the
same answer), scans the code at that same commit, and ranks files and
components by a formula it prints every time:

```
score = churn × complexity × reach, each relative to the highest ranked item
  churn      revisions in the window / the most revisions of any ranked item
  complexity lines weighted by indentation, at the revision (not cyclomatic)
  reach      (1 + log2(1 + fan-in)) / (1 + log2(1 + the highest fan-in))
```

Then it lists **change coupling**: pairs of files that keep changing in the
same commits, as code-maat defines it, ignoring sweeps over thirty files. A pair
is marked **hidden** only where both files use imports that name files or
packages (JavaScript and TypeScript, Python, C and C++, Go) and the scan found no
direct one between them. Files of one Go package are `same-package`. A pair
with a Java, Kotlin, C#, Rust, PHP or Ruby file, an import the scan could not
resolve, or a path alias such as `@/lib/x` is `unknown`. A shallow clone,
merges, large commits, generated files and files with too few commits are each
a named gap, and `--format html` draws the components with their coupling as
dashed arrows.

Drift reports changed facts and nothing else — no score, no risk label, no merge
recommendation. It runs on every pull request and can never fail one.

`delta` checks out both revisions, scans each, and draws their union once, so
the **Before / Delta / After** views share one layout and nothing moves when you
switch. Added, removed and changed components and relationships are marked by a
glyph (`+`, `−`, `~`) and a line style as well as a colour, and every mark cites
`file:line@revision` from the side it came from: a removal cites the base, an
addition the head. Identity is never guessed — a renamed package is a removal
and an addition, and when both cite the same file a gap says so rather than
claiming the rename. `--format svg --theme light|dark` writes a static SVG with
no script and no external reference, `--format json` the delta model, and
`--out-dir` all of them. Only the architecture diagram derived from a
repository has a delta; the other nine types do not.

### It answers questions about your system

**Ask the graph, get citations.** An empty answer means *not found*, never
*does not exist*.

```bash
mirofy explain callers api     # what points at api
mirofy explain upstream api    # what depends on it, transitively
mirofy explain downstream api  # what it depends on, transitively
mirofy explain find payment    # id, label, kind or metadata match
mirofy explain gaps            # what the scan could not read
```

Every answer names the unread files that could change it. *"Nothing calls
PaymentService"* is useful if the scanner read everything and reckless if six
files failed to parse — so an empty result means **not found**, never **does not
exist**.

`upstream` and `downstream` answer as *reachability* and refuse to be more. What
is connected is a fact about the graph; whether a change breaks it is a judgement
about a running system, and Mirofy has no evidence for that. (`explain impact` is
a deprecated alias of `downstream`: it walks what a component depends on, which
is the opposite of what a change to it affects. For that, ask `upstream`, or
`mirofy impact` above for the files a git change reaches.)

### Your agent can ask too

**The same engine, as 22 tools an agent calls while it edits.** Not a second
implementation that could disagree with the CLI.

```json
{ "mcpServers": { "mirofy": { "command": "npx", "args": ["-y", "mirofy-cli", "mcp"] } } }
```

Point any MCP client at that. It reads `./scan` — whatever `map --out ./scan`
last wrote — relative to the directory the client starts it in; `--model` and
`--graph` override. No clone, and nothing to install first.

Besides the `explain` queries, `assert`, `timeline`, `hotspots` and
`change_impact` are there, because "is this change allowed", "what has been
moving here" and "what does my edit reach" are questions an agent asks *while*
editing, and one that has to shell out to ask them will not ask at all. Then,
each as its CLI command does in a terminal:

- `check_claims` checks structured claims against the session's scan, as
  `mirofy claims <file.json|->` does.
- `receipt` gives one receipt for one change: the working tree against HEAD,
  the index (`staged`), or a range `base..head`.
- `lanes` and `lanes_plan` answer which parallel branches, or planned scopes,
  would collide.
- `autorun` answers what the repository says runs by itself, text or Markdown
  with the JSON beside it.
- `verify_diagram` checks Mermaid text an agent sends, with every diagram string
  escaped in the text and JSON it returns.
- `scent_smell` reads the marks that reverts of commits changing the given files
  left, each cited by the reverting and reverted commit, as a fact about history
  and not a judgement. It also returns, at half strength, the marks on the files
  each given file imports, unless `spread` is false. It never writes;
  `mirofy scent backfill` fills the store.
- `gate` checks a change against the repository's gate policy before the agent
  says it is done: one verdict, pass, block or unproven, as `mirofy gate` gives
  it. It reads the npm and PyPI registries only with `registry: true` on a
  server started with `mirofy mcp --allow-network`.

These are structural only and never run a command: a command an agent
sends is not one you typed, so `--prove` stays in the CLI and `receipt` refuses
`prove`. `autorun` refuses a command argument, and `verify_diagram` and `scent_smell`
never write anything.

The incompleteness warning is in the **prose** an agent reads, not only the
JSON. Most clients feed the text to the model and drop the rest.

The server speaks MCP 2026-07-28 (no handshake, `server/discover`) and
2024-11-05 from one process. In hosts that support MCP Apps, `lanes`,
`lanes_plan`, `receipt` and `autorun` also show their offline page beside the
answer; the page never enters the text the model reads (from 0.17.0). See
[docs/mcp.md](docs/mcp.md).

### In CI

**One pull-request comment, edited in place on every push.** The Action posts
the drift, the delta drawn as a Mermaid diagram, and the rule results. The
rendered head diagram, the interactive delta page and light and dark SVGs of the
delta go into a workflow artifact the comment links to:

```yaml
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: Hasan-Laraib/Mirofy@v0.18.0   # needs pull-requests: write to comment
        with:
          fail-on: rule-violation           # optional; the default, none, never fails
          baseline: architecture-baseline.json   # optional, v0.11.0 or later; only new violations count
          sarif: mirofy.sarif               # optional, v0.11.0 or later; for upload-sarif
```

Drift never fails a build; only a violated rule can, and only when you opt in.
The rules that gate are the base branch's, so a pull request cannot loosen the
rules that judge it, and so is the baseline, so a pull request cannot list its
own violations as known. An unproven rule is listed as unproven, never as
passing. It runs Mirofy from the action's own checkout, installs nothing in your
repository, and never needs `pull_request_target`: fork pull requests get a
two-workflow example instead. See [docs/github-action.md](docs/github-action.md).
Any command with `--ci` above can run as its own step beside it.

The comment also carries four sections of facts about the change, each cited:
red flags (test files deleted, CI files edited, new packages, automatic triggers
or hidden Unicode added, more than 50 files), collisions with the other open
pull requests into the same base, what the change reaches by imports, and which
of the base's top hotspots it touches. Collisions run Lanes on each open pull
request and need `pull-requests: read` and a clone with `fetch-depth: 0`; when
they cannot be compared, the comment says why. None of them fails a build.

## Ten diagram types

Mirofy builds four of them from a repository and one from a trace. The other
five are JSON documents that you or your agent write, and three of the ten can
also be imported from Mermaid. Every one renders to the same kind of single
HTML file, with the same viewer.

<table>
<tr>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/architecture--classic.html"><img src="assets/types/architecture.svg" alt="An architecture diagram: a web app's users, CDN, load balancer, API server, cache, database, queue and worker, inside an AWS region and a security group" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/architecture--classic.html">architecture</a></strong> · Components, stores and the trust boundaries between them.
<br><sub>From a repository: <code>mirofy map</code>. Also imported from a Mermaid <code>flowchart</code>.</sub></p>
</td>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/workflow--classic.html"><img src="assets/types/workflow.svg" alt="A workflow diagram: an agent's tool call moving across lanes from user interface to policy boundary to tool execution, with an exception lane" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/workflow--classic.html">workflow</a></strong> · Work moving across lanes, with its branches and its exceptions.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/sequence--classic.html"><img src="assets/types/sequence.svg" alt="A sequence diagram: a request passing from user to web app, API, auth, Redis and Postgres over time, with a cache miss and an asynchronous trace" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/sequence--classic.html">sequence</a></strong> · One interaction over time, with its returns and asynchronous calls.
<br><sub>Also imported from a Mermaid <code>sequenceDiagram</code>.</sub></p>
</td>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/dataflow--classic.html"><img src="assets/types/dataflow.svg" alt="A dataflow diagram: product analytics events flowing from web and mobile through a consent gate, an event stream and a warehouse to dashboards and a model" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/dataflow--classic.html">dataflow</a></strong> · Where data comes from, what transforms it, and who consumes it.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/lifecycle--classic.html"><img src="assets/types/lifecycle.svg" alt="A lifecycle diagram: an agent run moving from queued through planning, executing and reviewing, with interruptions, a recovery loop and terminal exits" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/lifecycle--classic.html">lifecycle</a></strong> · States, retries, waits, and the outcomes that end a run.
<br><sub>Also imported from a Mermaid <code>stateDiagram</code>.</sub></p>
</td>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/tree--classic.html"><img src="assets/types/tree.svg" alt="A tree diagram: a commerce platform's services as a hierarchy of teams and what each one owns" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/tree--classic.html">tree</a></strong> · One hierarchy, collapsible: folders and files, or teams and what they own.
<br><sub>From a repository: <code>mirofy tree</code>.</sub></p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/timeline--classic.html"><img src="assets/types/timeline.svg" alt="A timeline diagram: a product's releases, upgrades and incidents on one time axis, in product, platform and operations lanes" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/timeline--classic.html">timeline</a></strong> · Dated events and spans on one time axis, lane by lane.
<br><sub>From git history: <code>mirofy timeline --diagram</code> draws its tags and its hotfix, revert and incident commits.</sub></p>
</td>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/erd--classic.html"><img src="assets/types/erd.svg" alt="An entity-relationship diagram: a SaaS billing schema of accounts, plans, subscriptions, invoices, invoice lines and payments" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/erd--classic.html">erd</a></strong> · Tables, their keys, and the column every relationship joins on.
<br><sub>From a repository: <code>mirofy erd</code> replays SQL migrations or reads <code>schema.prisma</code>.</sub></p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/waterfall--classic.html"><img src="assets/types/waterfall.svg" alt="A waterfall diagram: a checkout request's spans across services on a millisecond axis" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/waterfall--classic.html">waterfall</a></strong> · One request over time: its spans, where they ran, and what the end waited on.
<br><sub>From a trace: <code>mirofy import trace</code> reads OpenTelemetry or Jaeger JSON.</sub></p>
</td>
<td width="50%" valign="top">
<a href="https://hasan-laraib.github.io/Mirofy/gallery/class--classic.html"><img src="assets/types/class.svg" alt="A class diagram: a payments domain with an abstract payment class, its subclasses, an interface, a ledger and an enumeration" width="100%"></a>
<p><strong><a href="https://hasan-laraib.github.io/Mirofy/gallery/class--classic.html">class</a></strong> · Classes and interfaces, supertypes above subtypes, in UML notation.
<br><sub>From a repository: <code>mirofy class</code> reads TypeScript, JavaScript, Java, Kotlin and C#.</sub></p>
</td>
</tr>
</table>

<sub>Each tile is that type's own example from the registry, drawn by its own
renderer and reduced to SVG by the code behind <code>--format svg-static</code>
(<code>npm run build:type-previews</code>), not drawn for this page. Click one
for the interactive file.</sub>

## Install

**Nothing to install** — one command, and a diagram opens:

```bash
npx mirofy-cli map .    # YOUR repository, mapped, in one command
npx mirofy-cli tree .   # its directory tree
npx mirofy-cli class .  # its class hierarchy
npx mirofy-cli demo     # a finished artifact, to see what this produces
npx mirofy-cli init     # a starter document of your own to edit (init <type> for any of the ten types)
npx mirofy-cli render architecture architecture.json
```

**Give it to your agent instead** — one line, and the skill installs for the
coding agents the `skills` installer supports:

```bash
npx skills add Hasan-Laraib/Mirofy
```

Then ask: *map this repository's architecture*. Your agent reads
[`SKILL.md`](packages/core/SKILL.md) and drives the same CLI.

**In an agent that installs plugins from a marketplace**, the plugin carries
both the skill and the MCP server:

```
/plugin marketplace add Hasan-Laraib/Mirofy
/plugin install mirofy@mirofy
```

Every one of these routes is the same package. The agent never draws the
diagram — it runs the CLI you would have run, which is why nothing it reports
can drift from what the CLI reports.

`map` runs the whole pipeline in the directory you point it at — scan, model,
compile, layout, render — and writes `architecture.html` next to your code.
`map --out <dir>` sends the diagram and the intermediates there instead, so
nothing lands in your repository; without it the intermediates go to
`<target>/scan`. Naming an output path still wins over both. It works on a repository that declares no
workspaces: where there are no packages to draw, it models the **source
directories** and the imports between them.

### Or call it from your own code

`mirofy-cli/api` is the same pipeline as a library — no argv, no `process.exit`,
and no stderr to parse:

```js
import { render, validate, map } from 'mirofy-cli/api';

const html = await render('architecture', diagram);   // one HTML string
const { ok, diagnostics } = await validate('architecture', diagram);
const { html, drawn, coveragePath } = await map('.');  // the whole pipeline
```

A rejected document throws a `MirofyRenderError` carrying `.diagnostics` — the
renderer's own structured report, each entry with a `code`, a `subject`, the
`evidence` behind it and the fixes it supports. `validate` **returns** that
report instead of throwing, because "this document is invalid" is an answer,
and checking a hundred documents should not need a hundred `try`/`catch`
blocks.

`map` needs a git repository: every fact is pinned to a revision, so a
directory with no commit has nothing for the evidence to cite, and it says so
rather than failing further down.

### What it reads

**JavaScript and TypeScript** imports · **Python** imports · **Go** imports ·
**Java** imports · **Rust** imports · **Kotlin** imports · **C and C++** includes ·
**C#** usings and project references · **PHP** uses and includes ·
**Ruby** requires ·
`package.json` workspaces · Express and Next routes · `docker-compose`.

That is the whole list, and the list is the point. Everything else is
**reported, not skipped**: `coverage.md` names every file no adapter opened,
grouped by type, and `map` says so on its way out when the unread files
outnumber the read ones. Point it at a Swift repository and you get an honest
empty answer naming every unread `.swift` file — not a confident small one drawn
from the two JavaScript files in an `examples/` folder.

Python resolves by **file existence**, not by convention: relative imports
against the importing file's directory, absolute ones against the repository
root and any directory that actually holds a package. A specifier that matches
two source roots is a gap naming both, because which one wins depends on
`sys.path`, which is configuration and not in the source.

Go resolves against the module path `go.mod` **declares**, and decides the
standard library the way the toolchain does — a first path segment containing a
dot is a domain, and a domain means a module fetched from somewhere. Java
builds its index from the `package` statements files **declare**, not from
directory layout: Maven convention puts `com.acme.store` under
`src/main/java/com/acme/store` and convention is not always, but the
declaration is what the compiler reads.

Rust peels a `use` from the right until a real file appears, because
`use crate::a::b::C` does not say which of a, b or C is the file. It reads the
crate name and the source root from `Cargo.toml` — including a declared
`[lib] path`, since `src/` is only the default — and knows that Cargo compiles
every direct child of `tests`, `benches` and `examples` as its own crate.

Kotlin reads its type index from the declarations themselves — `class`, `interface`,
`object`, `typealias` and `fun interface` among them — rather than from file
names, because a Kotlin file need not be named after the type
it holds and may declare several. It shares that index with Java: the two
compile to one namespace and import each other freely, so an index of one
extension reports a real edge to the other as a missing type.

C and C++ resolve an `#include` only against what is in the repository: a quoted
include looks beside the including file, then in the include directories that
`CMakeLists.txt` and `compile_commands.json` name (literal paths, plus
`${CMAKE_CURRENT_SOURCE_DIR}`, which is the CMakeLists.txt's own directory). An
angle-bracket include that no include directory holds is a system or
third-party header, named and not drawn. A quoted include found nowhere, and a
computed `#include MACRO`, are gaps — the include path is compiler flags, and
guessing it would be the error this tool exists to refuse.

C# builds its index from the namespaces files **declare** — block and
file-scoped alike — because a namespace is not a directory and most are spread
over many files. A `using` resolves to every file that declares the namespace it
names, limited to the using file's own project and the projects it references
(transitively, by `ProjectReference`); a namespace only unreferenced projects
declare is a gap, not an edge. The same holds for `using static` and a type
alias. A `PackageReference` to a package a project in this repository builds
counts as a reference to that project. A namespace this repository declares always wins; otherwise `System` and
`Microsoft` are the runtime and the SDK, named rather than drawn, and anything
else is a package. `.csproj` `ProjectReference` entries are edges between
project files, and one naming a project that is not there is a gap.

PHP resolves a `use` through the PSR-4 map that `composer.json` **declares**
(`autoload` and `autoload-dev`): `use App\Http\Kernel` with `"App\\": "src/"` is
`src/Http/Kernel.php`, and is a gap if that file is not there. With a map, the
map alone says which namespaces are this repository's — a committed
`_ide_helper.php`, which no autoload entry loads, does not make Laravel yours;
without one, what the files declare is used instead. Anything else is a dependency named at
`vendor\package`; an unqualified `use DateTime;` that
nothing here declares is PHP's own, named and not drawn. `require` and
`include` are read when the path is a literal (`__DIR__ . '/x.php'`,
`dirname(__DIR__) . '/x.php'`, or a bare string looked for beside the file and
then at the root); `vendor/autoload.php` is Composer, counted and not drawn;
any other expression is a computed include, and a gap.

Ruby keeps its two lookups apart. `require_relative` resolves against the
requiring file. `require` resolves only against the load path the repository
**declares** — `lib`, the `require_paths` each gemspec states, `.rspec` `-I`
and Rake test-task `libs`, and the conventional `spec` and `test` — because
$LOAD_PATH is run-time state. A name on none of them is a gem, counted by its
first segment; Ruby's standard library is not split out, since `json` and `set`
ship as gems too. A computed require, a name found in two load-path
directories, a namespaced name the repository holds off those directories, and
a string or heredoc that never closes are gaps.

In every one of them, an import that names something inside this repository
which is not there is a gap — never a dependency on a published copy of
yourself.

**Database schemas**, for `mirofy erd`: `*.sql` migrations and
`schema.prisma`. `npx mirofy-cli erd .` draws an ERD of the tables and
foreign keys they declare. SQL files are replayed as migrations in path order
(Flyway's `V<version>__` files by version; `*.down.sql` and Flyway undo
files are not replayed), in Postgres, MySQL and SQLite syntax: CREATE TABLE,
ALTER TABLE (add, drop, rename, modify columns; add and drop keys; rename the
table), RENAME TABLE, DROP TABLE and CREATE UNIQUE INDEX. Data statements
(INSERT, UPDATE, DELETE, SELECT), transactions, session settings and grants
are read past, because they cannot change a table. A `schema.prisma` is
authoritative when present: its `model` blocks are drawn, and the migrations
it generated are skipped with a note. A relationship is a declared foreign key
and nothing else — a column named `user_id` with no `REFERENCES` is counted
in one gap, never drawn — and cardinality comes only from keys: a foreign key
that is also unique, or the whole primary key, is one-to-one, any other is
many-to-one, and a nullable one is optional. A view, a trigger, a function, a
`DO` block, and an `ALTER` on a table nothing created are gaps at their
line, not tables. Pinned with `--revision` (or run on a clean checkout, which
is `HEAD`), every table, column and key cites the line that last shaped it.

Names follow the database's rules, not a guess. An unquoted name folds to lower
case and a double-quoted one is kept exactly (the Postgres rule), so
`REFERENCES Mixed` means `mixed`, never `"Mixed"`; a name that matches no
table exactly but exactly one when case is ignored (MySQL and SQLite fold case)
is that table, and one that matches two is a gap. The default schemas are
dropped — `public.users` (Postgres) and `main.users` (SQLite) are `users` —
and any other qualifier is kept as part of the name. From Prisma, the database
names `@@map` and `@map` declare are drawn, with the model or field name in
parentheses where they differ.

`npx mirofy-cli guide "show an API request with a cache miss"` picks the
diagram type for you if you are not sure which one you want.

**As a CLI you keep** — `npm install -g mirofy-cli`. The command it installs is
**`mirofy`**; the package carries the `-cli` suffix because npm refused the bare
name as too close to the existing `minify`.

**From source** — no install at all, because there is nothing to install:

```bash
git clone https://github.com/Hasan-Laraib/Mirofy.git
node Mirofy/packages/core/bin/mirofy.mjs demo
```

That works on a bare checkout with no `npm install`, because every package here
has zero runtime dependencies.

**As an agent skill** — build the bundle and copy it where your agent looks:

```bash
git clone https://github.com/Hasan-Laraib/Mirofy.git
cd Mirofy && npm install && npm run build:skill

cp -r dist/mirofy ~/.claude/skills/      # one user-level skills directory
cp -r dist/mirofy ~/.agents/skills/      # another, read by other agents
```

Then ask: `Use mirofy to map this repository's runtime architecture.`

The bundle is 2.8 MB and named for the skill inside it — copying `packages/core`
instead installs a skill called `core` that says in its own frontmatter it is
called `mirofy`, and drags the test suite along with it. Before writing the
bundle, `build:skill` copies it somewhere with no repository around it and
renders a diagram: a bundle that only works inside its own checkout is not a
bundle.

Nothing is downloaded at runtime and nothing phones home — there is no update
check, because a tool that reaches the network to tell you about itself is a
tool that reaches the network.

## The pipeline, one step at a time

`mirofy map` is these five steps in order. If you only want the intermediates,
`mirofy map . out.html --out ./scan` writes every one of them — the evidence
graph, the model, the view and the positioned document — into that directory.

To run a step on its own, or point one somewhere else, you need **a checkout**;
these are the repository's own npm scripts, not commands the installed package
exposes:

```bash
npm run scan                    # repository  → evidence graph
npm run model -- --from-graph --graph scan/evidence-graph.json
npm run compile                 # model       → a bounded view
npm run layout                  # view        → positioned document
node packages/core/bin/mirofy.mjs render architecture scan/diagram.json out.html --repo-root .
```

Against **this repository** it records **2,361 facts** across **387 files**,
with **51 gaps** it could not read; derives **19 components and 34
relationships** — every one citing the file and line it came from — and draws
**twelve**, recording what it left out and why.

Those figures are checked, not remembered — see
[the numbers on this page](#what-is-proved) below.

Those commands reproduce the diagram at the top of this page. It is checked in
under `assets/` as documentation; the interactive artifacts are built, never
stored.

No repository? Author a JSON document, or convert a Mermaid diagram:

```bash
node packages/core/bin/mirofy.mjs import mermaid design.mmd
node packages/core/bin/mirofy.mjs render architecture design.json out.html
node packages/core/bin/mirofy.mjs validate architecture design.json --json
```

## What you get

<p align="center">
  <img src="assets/evidence.svg" alt="One drawn edge, opened: the passport shows the relation depends-on, provenance statically-derived, the source line render-workflow.mjs line 3, and the revision it was verified against. Below it, a gap the scanner recorded instead of guessing." width="880">
</p>

<p align="center">
  <em>Open any edge and it tells you why it is on the page: the relation, its
  provenance class, the file and line it came from, and the commit it was
  checked against. Underneath is the half most tools leave out — what the
  scanner could <strong>not</strong> determine, written down instead of guessed.
  <br>
  That record is real, and taken from this repository. So is the gap.</em>
</p>

Three claims about the pictures below, each with the thing that keeps it honest.

<table>
<tr>
<td width="50%" valign="top">
<img src="assets/meridian.png" alt="An architecture diagram in the meridian preset" width="100%">
<p><strong>Colour tells you what a node is, never where an arrow goes.</strong>
Six presets, light and dark. <code>meridian</code> holds every arrow at graphite
so hue is never doing two jobs at once. Every preset's diagram colours meet
WCAG AA contrast (1.4.3 text 4.5:1, 1.4.11 node boundaries and edges 3:1) in
both themes; under simulated protanopia and deuteranopia, node kinds are either
8 ΔE00 apart or told apart by their sigil. Viewer chrome, print, delta views
and static export are not covered.
<br>
<sub>Proved by conformance rows 4.16 and 4.18 · <a href="https://hasan-laraib.github.io/Mirofy/gallery/architecture--meridian.html">open this exact artifact ↗</a></sub></p>
</td>
<td width="50%" valign="top">
<img src="assets/sequence.png" alt="A sequence diagram with lifelines and messages" width="100%">
<p><strong>Ten diagram types, one schema, one validator.</strong>
architecture · workflow · sequence · dataflow · lifecycle · timeline · erd ·
tree · waterfall · class — the same typed IR behind all of them.
<br>
<sub>Proved by conformance row 1.1, which renders every registered type from its
fixture in one pass, row 1.22 for the timeline, 1.23 for the ERD (1.26 for one read from SQL migrations or schema.prisma), 1.24 for the tree, 4.19 for the waterfall and 1.25 for class diagrams · <a href="https://hasan-laraib.github.io/Mirofy/gallery/sequence--meridian.html">open this exact artifact ↗</a></sub></p>
</td>
</tr>
</table>

<p align="center">
  <img src="assets/self-model.png" alt="The interactive viewer with search, tracing and evidence panels" width="880">
</p>

<p align="center">
  <strong>One file. No server — and nothing it needs from the network.</strong>
  <br>
  <em>The diagram, the evidence, the search and every interaction are in the
  file. The one thing it ever asks the internet for is a webfont
  <strong>it does not wait for and does not need</strong>: without it the
  diagram falls back to your system monospace, and the controls around it
  use your system's own interface font.</em>
  <br>
  <sub>Checked on every run by <code>scripts/check-readme-claims.mjs</code>,
  which fails the build the moment a reference appears that could block first
  paint or change what the diagram says — and which fails just as loudly if this
  sentence ever overstates what the artifact actually fetches.</sub>
</p>

<p align="center">
  <strong><a href="https://hasan-laraib.github.io/Mirofy/">All sixty are live ↗</a></strong> — ten types × six
  presets, rebuilt from every commit.
</p>

### The viewer, actually being used

Not mock-ups. Every frame below is a capture of the shipped viewer, driven
through real clicks by `scripts/build-screenshots.mjs` — which fails rather than
reuse an old picture if a control is renamed or a panel stops opening, and
refuses to save a shot of a feature that did nothing.

<table>
<tr>
<td width="50%" valign="top">
<img src="assets/viewer-search.png" alt="The Node Finder open, a query typed, the list narrowed to two of ten nodes" width="100%">
<p><strong>Find anything.</strong> Typing <code>api</code> narrows ten nodes to
two. The capture asserts the list actually shrank — a screenshot of an unfiltered
list is not a screenshot of search.</p>
</td>
<td width="50%" valign="top">
<img src="assets/viewer-passport.png" alt="A Semantic Passport showing a verified source-backed citation with its repository and commit" width="100%">
<p><strong>Ask a node where it came from.</strong> <code>conformance</code>,
<code>source-backed</code>, cited to <code>packages/conformance/package.json</code>
at a pinned commit. This one is captured from <em>this repository</em>, because
the authored example has no citations and a passport with the evidence missing
would illustrate the claim by not showing it.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="assets/viewer-trace.png" alt="Authored reachability traced upstream from Worker: six nodes, six links, five hops, everything off the path dimmed" width="100%">
<p><strong>Follow what reaches what.</strong> Upstream of <code>Worker</code>:
six nodes, six links, five hops — lit, with everything off the path dimmed. The
capture picks the node with the <em>deepest</em> reach, so the picture is of a
path and not of one arrow.</p>
</td>
<td width="50%" valign="top">
<img src="assets/viewer-lens.png" alt="The Semantic Lens comparing system roles across the whole diagram" width="100%">
<p><strong>Compare roles across the whole system.</strong> The Semantic Lens
answers provenance and kind for every node at once, rather than one node at a
time.</p>
</td>
</tr>
</table>

---

## Mirofy and archify

Mirofy never guesses: what the code does not settle becomes a recorded gap,
and every file it did not read is named. Every relationship it derives cites the
file, line range and commit it came from. Its GitHub Action gates a pull
request on the base branch's architecture rules, with "unproven" as a third
answer, and the same queries reach an agent through an MCP server.

[archify](https://github.com/tt-a1i/archify) is the agent skill whose
MIT-licensed rendering core Mirofy's viewer began from, and
`packages/core/LICENSE` keeps its notice. The two have since gone different
ways. archify turns a description, a question or a repository into a diagram,
a one-page answer or a story video. Mirofy reads a repository into evidence
and draws only what that evidence supports. The table compares what each
project's own README states. Where archify is ahead, it says so.

<!--
  archify facts as of 2026-12-19, from https://github.com/tt-a1i/archify at
  release v3.4.0 (50e924b), README sections and the tag's tree:
    diagram types        "Choose the right diagram" (ten types, table)
    languages            "Diagnose a repository" (JS/TS, Python, Java, Go, Rust, C and C++);
                         Kotlin adapter in the tree, archify/modules/code-analysis/extract/kotlin (#1509)
    citations            "Why Archify" > engineering details ("Source evidence, only when requested")
    PR walkthrough       "Walk through it as a story, or a pull request"; "Choose the right diagram" (Architecture Delta)
    explainer            "Ask a question, get a one-page answer"
    locales              archify/locales/manifest.json: en, zh-CN, zh-TW, es, ko, ar, ru, th, ja, pt-BR
    contrast             not in its README; its CHANGELOG ("Readable light presets", #1042, #1055)
                         reports 4.5:1 for some light-preset text
    RTL                  archify/locales/README.md: Arabic "localizes copy only"; RTL tracked in its issue #935
    exports              "Preview" (Export menu, Route/Reach Share Card); "Ask a question" (PNG, WebP or
                         JPG long image, print to PDF); "Walk through it" (Story video, 1080p 60 fps WebM or MP4);
                         static SVG from viewer/export.js
    single HTML file     "Download it. Open it. Explore it."
    zero dependencies    "Choose the right diagram" ("the zero-dependency CLI")
    Mermaid              "Reference and scope" (automatic Mermaid parsing is outside its scope)
    licence              "License" (Apache-2.0; historical MIT grants remain)
    hotspots             archify/modules/code-analysis/lib/architecture-brief.mjs and docs/USAGE.md:
                         "Connected hotspots sort by loc * (1 + log2(1 + fanIn))", stated as a reading
                         order; no git-history churn in its code analysis (checked 2026-12-19)
    change impact        archify/modules/code-analysis/docs/USAGE.md (PR mode: "direct callers/importers",
                         "bounded to 32 changed files", "not runtime tracing, behavior equivalence or complete
                         transitive impact") and archify/modules/code-analysis/lib/pull-request-impact.mjs
                         (LIMITS files: 32), checked 2026-12-19
  Not found in its README or its repository tree: an MCP server, or draw.io or
  Mermaid export.
    baselines / SARIF    archify/modules/code-analysis/docs/USAGE.md ("Accepting known findings (baseline)",
                         `check --baseline`, `--update-baseline [--reason]`) and schemas/baseline.schema.json:
                         Code Analysis findings can be baselined. SARIF is IMPORTED only
                         (import/sarif.mjs, docs/EXTERNAL-DIAGNOSTICS.md); no SARIF writer in the tree, and
                         integrations/github-action has no sarif or security-events (all checked 2026-12-19).
  Released in v3.4.0: .excalidraw (renderers/shared/excalidraw-export.mjs, #1792),
  .pptx (story/story-pptx.mjs, #1791), GitHub Action (integrations/github-action, #1790).
  Mirofy's own cells are checked by scripts/check-readme-claims.mjs.
-->

| | Mirofy | archify | note |
|---|---|---|---|
| diagram types | ✅ 10 | ✅ 10 | Both draw the same ten kinds, class diagrams included. Mirofy's number is today's merged registry; types in open pull requests are not counted, and `check:readme` fails if this cell and the registry disagree. |
| languages read from source | ✅ JavaScript, TypeScript, Python, Go, Java, Rust, Kotlin, C, C++, C#, PHP, Ruby | partial | archify's Architecture Diagnosis reads JS/TS, Python, Java, Go, Rust, C and C++, and Kotlin since v3.4.0. C#, PHP and Ruby are Mirofy's alone. Its architecture diagrams of a repository are written by the agent reading the code. |
| evidence citations (`file:line@revision`) | ✅ | partial | archify cites Architecture nodes when asked, pinned to one public commit. Mirofy cites every derived relationship, by default. |
| explicit gaps instead of guesses | ✅ | — | archify's viewer never invents topology, but its README does not describe a record of what a scan could not read. |
| rule gate against the base branch | ✅ | partial | Mirofy's GitHub Action, opt-in with `fail-on: rule-violation`, judged by the base branch's rules and known-violations baseline, with "unproven" as a third answer that no baseline can silence. archify's Action (v3.4.0, `fail-on-drift`) fails on diagram regressions, new Code Analysis warnings or errors, and undeclared dependencies. It has no third "unproven" answer, and no rule file read from the base branch. Both can baseline known findings with a reason per entry. archify's `code-analysis check --baseline` accepts one finding and re-fails it when its code changes; Mirofy's accepts a dependency between two components and fails when its import count, fan-in or fan-out, or cycle component grows. |
| SARIF output for code scanning | ✅ | — | `mirofy assert --format sarif` and the Action's `sarif` input write SARIF 2.1.0: violations at the line their evidence cites, unproven rules as notes, baselined ones with `baselineState` and a suppression. archify imports SARIF from other tools; it does not write it. |
| dependency cycles, coupling, hotspots | ✅ | ✅ | archify's Diagnosis draws a dependency star map and a 3D model, and orders hotspots by one commit's code: size × (1 + log2(1 + fan-in)), as a reading order. Mirofy's `hotspots` reads git history as well: commits in the window × indentation-weighted size × fan-in, with the formula in every answer. It adds change coupling, and marks as hidden the file pairs that change together with no direct dependency, where both use imports that name files or packages. Cycles, forbidden dependencies and fan-in or fan-out limits are rules. |
| change impact (blast radius) | ✅ | partial | archify is ahead on granularity: its Code Analysis PR mode fingerprints changed definitions and lists their direct, bound call sites, symbol by symbol. Mirofy follows file imports and does not identify the callers of a changed function. archify's walk stops at direct callers, bounded to 32 changed files, and its usage notes call it "not complete transitive impact". Mirofy's `impact` follows imports transitively, cites every link with `file:line@revision`, lists the tests and rules it reaches, and names what it could not resolve, with no risk score. |
| pull-request walkthrough on the diagram | ✅ | ✅ | Both mark added, removed and changed elements on the diagram with a Before / Delta / After view. Mirofy's marks cite `file:line@revision` from the side each change came from, never infer a rename, are measured for WCAG AA in both themes (conformance rows 6.40 to 6.43), and its page is translated into 12 locales. Mirofy's delta covers the architecture diagram derived from a repository; archify's covers every diagram type. archify also attaches to GitLab MRs, and its Action puts light and dark SVGs in the PR comment. Mirofy's comment draws the delta as Mermaid, which GitHub renders from text, and ships the SVGs as a workflow artifact, because showing an image in a comment needs hosting its token is not trusted with. |
| one-page explainer answers | — | ✅ | archify answers a question as a page in four styles. |
| MCP server | ✅ | — | 22 tools over the same engine as the CLI. |
| UI locales | ✅ 12 | ✅ 10 | Mirofy: `en`, `zh-CN`, `ja`, `ko`, `es`, `de`, `fr`, `pt-BR`, `ar`, `zh-TW`, `ru`, `th`. archify: `en`, `zh-CN`, `zh-TW`, `es`, `ko`, `ar`, `ru`, `th`, `ja`, `pt-BR`, and any other language through `meta.translations`. archify has no locale Mirofy lacks; only Mirofy has `de` and `fr`. |
| WCAG-audited palette | ✅ | partial | Mirofy: every preset's diagram colours meet WCAG AA in both themes, proved by conformance row 4.18, and the delta marks against every preset's canvas by row 6.41. Viewer chrome, print and static export are not covered. archify's changelog reports that some light-preset text meets 4.5:1. Its README makes no WCAG claim. |
| right-to-left chrome | ✅ | — | archify's Arabic catalogue translates the copy. Its locale notes say full RTL support is tracked as an open issue. |
| export: draw.io | ✅ | — | Mirofy's four editor exports run from a checkout. They are not bundled into the published CLI. |
| export: Excalidraw | ✅ | ✅ | archify: since v3.4.0. |
| export: Mermaid | ✅ | — | Mirofy also imports Mermaid. archify lists Mermaid parsing as outside its scope. |
| export: PowerPoint (`.pptx`) | ✅ | ✅ | Evidence goes in Mirofy's speaker notes. archify: since v3.4.0, for stories. |
| export: print / PDF | ✅ | ✅ | |
| export: static SVG | ✅ | ✅ | |
| export: share cards | ✅ | ✅ | Both have Share, Route and Reach cards. |
| export: long images (PNG, WebP, JPG) | ✅ | ✅ | Mirofy exports the whole diagram, not the viewport, at up to 4× in the current theme and preset, with a caption band carrying the title, the verified `repository @ revision` and attribution. It shrinks to a 32-megapixel safe canvas budget, further only if the browser returns a blank canvas, and says so. Proved by conformance row 6.30. |
| export: story video | — | ✅ | archify records a guided story at 1080p, 60 fps, as WebM or MP4. |
| one offline HTML file | ✅ | ✅ | Mirofy's one network request is an optional webfont. |
| zero runtime dependencies | ✅ | ✅ | Every Mirofy package. archify's README calls its CLI zero-dependency. |
| licence | MIT | Apache-2.0 | archify's historical MIT grants remain in effect. |

---

## The number we would rather not publish

A benchmark asks one question: hand a model a written brief, and how often does
the diagram it writes come out **usable on the first attempt**?

Right now, over eight briefs authored by a coding agent: **2 of 8**.

```bash
node scripts/benchmark.mjs --author "<your command>" --model "<id>" --keep benchmarks/corpus/mine
node scripts/benchmark.mjs --replay benchmarks/corpus/mine
```

That is not a good number and it is the real one. Three things make it worth
printing anyway.

**Usable means clean, not accepted.** A warning is the diagram telling you it
needs a second look, which is exactly what a first-pass rate is supposed to
exclude. Two more documents in that set validate with zero errors and are still
not counted.

**It is measured against a saved corpus, not a fresh one.** `--keep` stores what
the model produced; `--replay` re-runs the tool over those exact documents
without calling the model again. Without that split, every re-run changes both
the documents and the tool, and any movement can be attributed to either — which
is why the rate sat at zero for weeks without anyone being able to say what was
wrong. A replay cannot even claim a different author: the model is read from the
saved manifest, and `--model` is refused if it disagrees.

**It moves for reasons you can name.** The last change to the layout engine took
the same eight documents from 0 of 8 to 2 of 8, and total composition errors
from 121 to 34, because a diagnostic that said *"shorten the label or widen
size"* was asking an author to rename part of their system to fit a box the
renderer had picked. The renderer now widens the box.

If you compare this to a number published elsewhere, check what was measured.
A rate for an agent that can call a validator and repair its own output, reviewed
by a person at the end, is a different measurement from a blind single-shot
model — not a worse one, a different one. Ours is the second kind.

---

## Inside the artifact

- **Node Finder**, **Semantic Lens**, **Semantic Radar** — search, filter and
  overview a diagram too large to read at once
- **Route Probe** — resolve a directed path and see it traced, hop by hop
- **Semantic Passport** — click a node for its type, tags and cited evidence,
  with a **Verified Source Beacon** on anything backed by a pinned commit
- **Your code, drawn apart from everyone else’s** — a module you wrote is
  solid, a third-party package is dashed. Not a colour: the colour-blind-safe
  preset already spends all seven of its hues on the seven semantic roles, so
  an eighth would be a distinction only some readers could see
- **Guided views**, presentation mode, motion governor, and `?embed=1`
- **12 Viewer locales**, set with `meta.locale`:
  `en`, `zh-CN`, `ja`, `ko`, `es`, `de`, `fr`, `pt-BR`, `ar`, `zh-TW`, `ru`, `th`. Arabic mirrors
  the chrome right to left and leaves the diagram's flow alone. The newer
  translations were machine-drafted; [docs/locales.md](docs/locales.md) says
  how, and how to correct one
- Three exports, copied straight to the clipboard:
  - **Export → Share Card** — a 1200×630 PNG in the current theme and preset
  - **Export → Route Share Card** — the exact route a Route Probe resolved
  - **Export → Reach Share Card** — the set a reachability query returned
- **Export → PNG, JPG or WebP** — a long image of the whole diagram, not
  the viewport, at up to 4× in the current theme and preset, with a caption
  band carrying the title, the verified repository and full revision, and
  attribution. It shrinks to a 32-megapixel safe canvas budget, further only
  if the browser returns a blank canvas, says so, and refuses with a message
  rather than saving a blank image
- **Export → Print / PDF** (or Ctrl/⌘+P) — the diagram, legend and cards on
  a landscape page with every viewer control stripped and the light theme
  forced. The browser's "Save as PDF" keeps it vector; a diagram built with
  verified evidence carries its repository and full revision as a caption

A card shows what the reader actually did. None of them claim validation, and
none are produced from a query that returned nothing.

```bash
npm run gallery      # every type in every preset → preview/index.html
npm run build:site   # the same, plus this repo's self-model → site/
```

The second is what CI publishes to
**[hasan-laraib.github.io/Mirofy](https://hasan-laraib.github.io/Mirofy/)** on every commit. Nothing
is committed: the site is built from the code at the commit it describes, so it
cannot go on quietly describing an older one.

## Taking it elsewhere

The interactive file is ~785 KB and earns it. None of that survives a README, a
pull request or a Notion page, though — all of them strip scripts. So:

```bash
# 19 KB standalone SVG: no scripts, no stylesheet needed
node packages/core/bin/mirofy.mjs render architecture in.json out.svg --format svg-static

# or open it in an editor you already own — from a checkout; the export
# package is not bundled into the published CLI
npm run export -- drawio     architecture in.json
npm run export -- excalidraw architecture in.json
npm run export -- mermaid    architecture in.json
npm run export -- pptx       architecture in.json
```

| where it goes | how |
|---|---|
| README, pull request, Notion, Confluence | `svg-static` |
| Figma, Canva, Illustrator, Sketch | `svg-static` — styling is written as attributes, so it arrives with its colours |
| diagrams.net · draw.io VS Code extension | `drawio` — real shapes and connectors |
| Excalidraw · Obsidian · VS Code | `excalidraw` — bound arrows, movable boxes |
| GitHub and GitLab markdown, Notion, Obsidian | `mermaid` — `.mmd` text that renders in place, and reads back in through `import` |
| PowerPoint · Keynote · Google Slides · LibreOffice Impress | `pptx` — editable shapes and bound connectors in the shipped palette, a slide per guided view, the evidence (`file:line@revision`) in the speaker notes |

The SVG carries its styling **twice**: in a stylesheet and on the elements. In
SVG a stylesheet outranks an attribute, so a browser renders from the CSS, and
the attributes speak only where the CSS is ignored — which is exactly what
Figma, Canva and Illustrator do. Without them the diagram imports shape-correct
and colour-dead.

All four editor exports say exactly what they lost, computed from *your* document
rather than recited as a disclaimer. A diagram you can only edit in the tool
that made it is a diagram held hostage.

## What is proved

The conformance matrix has **195 rows**. **173 are proved without a browser**;
21 more need headless Chrome (`MIROFY_CHROME`), bringing the total to 194.

```bash
npm run check    # lint, types, 1,000+ tests, golden parity, conformance, size, audit
```

Every row names a test, and the title must match character-for-character — a row
whose proof file passes while its own test was renamed counts as **unproven**,
never as passing. One row (6.10, deterministic ZIP packaging) is UNPROVEN and
counted as such rather than quietly dropped.

**Skipped is not passed.** Browser rows never count toward the proved total
unless a browser actually ran them.

And the numbers on this page are checked too:

```bash
node scripts/check-readme-claims.mjs
```

It counts the matrix, reads the tool list the MCP server serves, renders an
artifact to measure it, and re-runs the benchmark. This exists because a review
found three numbers here wrong at once — none of them dishonest, all of them
true when written and left behind by the repository. A page that argues for
checking claims has no business making unchecked ones.

## Evidence and provenance

Six classes, never blurred:

| class | means |
|---|---|
| `authored` | a human wrote it |
| `source-backed` | read out of a cited file and line range |
| `statically-derived` | computed from code without running it |
| `config-derived` | read from a manifest — configuration, not code |
| `runtime-observed` | seen in a real run |
| `inferred` | a guess, and labelled as one |

Source citations verify against a pinned 40-character commit in a real local
checkout before they render. A path that does not exist at that revision is an
error, not a broken link.

Several repositories can be declared at once, and a citation names which one it
belongs to. Verifying against *a* repository rather than *the right one* is how
a path from a sibling repo passes as evidence for this one.

## Packages

| package | does |
|---|---|
| `scanner` | adapters that read a repository into facts and gaps |
| `evidence` | append-only evidence graph, query, honest coverage |
| `model` | the system model: stable ids, evidence refs, human overrides |
| `compile` | view compiler and the planner seam |
| `explain` | graph queries, architecture rules, drift, timeline, hotspots, change impact |
| `mcp` | the model as agent context |
| `import` | Mermaid into typed documents |
| `export` | draw.io, Excalidraw, Mermaid and PowerPoint escape hatches |
| `layout` | constraint layout: intent to coordinates (dev-time) |
| `judge` | opt-in: asks a System One model about the gaps, and keeps the receipt |
| `core` | renderers, schemas, validators, CLI |
| `viewer` | the interactive viewer, built into one template |
| `benchmark` | first-pass usable rate, over a saved corpus |
| `conformance` | the matrix, and the tests every row names |

**Zero runtime dependencies** in every package. The artifact ships nothing but
itself.

`packages/core/assets/template.html` is **generated** from `packages/viewer/`.
Never edit it directly — edit the source and run `npm run build:template`.
`npm run check:template` rebuilds from source and fails if the committed file
has drifted.

## Attribution

Every artifact says what made it. The viewer footer is **dismissible** — the
diagram is yours, and a banner you cannot close is an imposition on someone
else's document. Share Cards carry a **permanent** one, because a card travels
without its context and lands where nothing says where it came from.

It names the tool and claims nothing about the diagram, and carries no URL: a
link baked into every shared artifact outlives the address it points at.

MIT. `packages/core/LICENSE` retains, verbatim, the required third-party
copyright notice for the imported rendering core; the root `LICENSE` covers this
project's own work.
