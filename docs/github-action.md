# The Mirofy GitHub Action

On every pull request, Mirofy scans the base and the head and posts **one
comment** that it edits on every push. The comment holds:

- **Architecture rules** from your `architecture-rules.json`, each one
  *violated*, *unproven* or *pass*.
- **Architecture drift**: the facts that were added, removed or moved between
  base and head (`web imports db`, with the file it was read from).
- The **architecture delta**, drawn: the base and head merged into one
  diagram, rendered in the comment as a Mermaid flowchart, with every added,
  removed or changed component and relationship marked by a glyph (`+`, `−`,
  `~`) and a line style as well as a colour, and each change citing
  `file:line@revision` from the side it came from. See
  [The architecture delta](#the-architecture-delta).
- A link to the **rendered head diagram**, uploaded as a workflow artifact
  together with the interactive delta page and light and dark SVGs of the
  delta.

Two rules govern what it does:

1. **Drift never fails a build.** A check that went red because a fact changed
   would go red on every pull request that does any work. Only a violated rule
   can fail a build, and only if you set `fail-on: rule-violation`.
2. **An unproven rule is never shown as passing.** If the scan could not read
   every file, a rule that found no violation has not been shown to hold: the
   violation could be in a file it missed. That rule is listed as *unproven*.
   It is not counted as a violation either, so it never fails the build.

## Quick start

Copy this to `.github/workflows/mirofy-pr.yml`:

```yaml
name: mirofy

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write   # the sticky comment

concurrency:
  group: mirofy-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  architecture:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0   # the base commit must be reachable
      - uses: Hasan-Laraib/Mirofy@v0.10.0
```

`v0.7.0` is the first release to ship the action. Until it is tagged, use
`@main`, or better, pin a commit SHA. The same file, with every input spelled
out, is at [`examples/workflows/mirofy-pr.yml`](../examples/workflows/mirofy-pr.yml).

To fail the build on a violated rule:

```yaml
      - uses: Hasan-Laraib/Mirofy@v0.10.0
        with:
          fail-on: rule-violation
```

The rules file format is the one `mirofy assert` reads. This repository's own
[`architecture-rules.json`](../architecture-rules.json) is a working example.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `rules` | `architecture-rules.json` | The rules file, relative to the repository root. Empty means the default. A missing file is reported as "rules not checked", never as passing. |
| `rules-from` | `base` | Which copy of the rules file gates. `base`: the base branch's copy, evaluated against the head's model, so a pull request cannot loosen or delete the rules that judge it. `head`: the pull request's own copy (the report warns when this is combined with `fail-on: rule-violation`). |
| `fail-on` | `none` | `none` never fails the job, not on drift, not on a violation, and not when Mirofy itself cannot produce a report. `rule-violation` fails it when a gating rule is violated, when the gating rules file cannot be evaluated, or when no report could be produced: a gate that cannot read its rules must not pass. Drift, unproven rules and proposed rules never fail. |
| `comment` | `true` | Post or update the sticky comment. With `false`, the report goes to the job summary only, and the workflow needs no write permission. |
| `comment-author` | `github-actions[bot]` | The login that owns the sticky comment. Only a comment by this login that starts with the marker is ever edited. Set it to your bot's login if `github-token` is not the default token. |
| `github-token` | `${{ github.token }}` | The token used to comment. |
| `base` | the pull request's base | The commit to compare against. On `pull_request` the default is the first parent of the merge commit `actions/checkout` checks out, which is the current tip of the base branch. If you check out something else, the default is its merge base with the PR's base. |
| `artifact-name` | `mirofy-architecture` | The name of the workflow artifact holding the rendered head diagram and the architecture delta (`architecture-delta.html`, `.json`, `.light.svg`, `.dark.svg`). Change it if the action runs twice in one workflow. |
| `baseline` | empty | Requires v0.11.0 or later. A known-violations baseline written by `mirofy assert --update-baseline`, relative to the repository root. With one, only a violation it does not list counts toward `violations`. Read from the same side as the rules (see [Baselines](#baselines-adopting-the-gate-on-a-legacy-repository)). Empty means no baseline. |
| `sarif` | empty | Requires v0.11.0 or later. Write the gating rule results as SARIF 2.1.0 to this path, relative to the repository root, for `github/codeql-action/upload-sarif`. Its absolute path is the `sarif-path` output. See [Code scanning](#code-scanning-sarif). |

## Outputs

| Output | What it holds |
|---|---|
| `ok` | `true` when a report was produced. |
| `violations` | Number of violated **gating** rules. With a `baseline`, only rules with a violation the baseline does not list, or a listed fan-in or fan-out that grew. Unproven rules and proposed rules are not counted. |
| `baselined` | Number of violations the gating baseline lists as known: shown in the report, not counted. |
| `fixed` | Number of baseline entries no longer found, to prune with `mirofy assert --update-baseline`. |
| `sarif-path` | Absolute path of the SARIF file, when `sarif` was set and the rules could be evaluated. |
| `unproven` | Number of gating rules that found no violation over a scan with unread files. |
| `rules-error` | `true` when the gating rules file exists but could not be evaluated. |
| `report-path` | Absolute path of the markdown report, for a later step to upload, post or attach. |
| `artifact-url` | URL of the uploaded head diagram, when one was rendered. |

The report is always written to the job summary as well, whatever `comment` is
set to.

## Which rules gate

A rules file read from the pull request's head can be deleted or loosened by
the pull request it is meant to judge. So by default (`rules-from: base`) the
gate uses **the base branch's** rules file, with the base's
`acknowledgedGaps`, evaluated against the head's model. When the pull request
changes, adds or deletes the file, the head's rules are evaluated as well and
shown under "Proposed rules (not gating)", with the line "This PR changes
`architecture-rules.json`; the gate used the base version." They never count
toward `violations`.

- The base has no rules file: rules are reported as not checked, and nothing
  fails, even if the pull request adds one.
- The pull request deletes the file: the gate still uses the base's copy.

## Baselines: adopting the gate on a legacy repository

A repository that already breaks its rules cannot turn a rule gate on: the
first run fails on every violation it has had for years. A baseline records
those violations so that only a **new** one fails.

```bash
mirofy map . --out scan --quiet
mirofy assert --update-baseline --reason "existing debt when the gate was adopted"
git add architecture-baseline.json   # commit it on the default branch first
```

```yaml
      - uses: Hasan-Laraib/Mirofy@v0.11.0   # baseline needs v0.11.0 or later
        with:
          baseline: architecture-baseline.json
          fail-on: rule-violation
```

- **What a baseline entry is.** One violation, named by a fingerprint of rule
  id, rule kind and the components involved, such as
  `only-api-talks-to-the-database | forbid-dependency | web -> db`. No line
  numbers and no file paths, so an unrelated edit or a moved import leaves it
  alone. Entries are sorted, carry no date, and an optional `reason` survives
  every rewrite, so the file reads well in a diff.
- **Granularity.** A `forbid-dependency` entry accepts the dependency between
  two components, with the number of imports behind it (`imports`), not each
  import: an import moved to another file does not fail, one more import
  along the same pair does. A `no-cycles` entry is one strongly connected
  component, by its sorted members (`cycle among {a, b, c}`): it may shrink or
  split and still pass, and fails if it gains a member. Which elementary loops
  a search reports depends on edge order, so they are the evidence, not the
  identity. A fan-in or fan-out entry is one component at its `degree`.
- **Rule ids.** Entries are keyed by rule id. A rule without an `id` gets one
  derived from what it says (`forbid-dependency:web->db`), so reordering the
  rule file does not orphan its entries; editing what the rule says does.
  Give rules explicit ids if you expect to reword them.
- **What fails.** A violation the baseline does not list, and a listed one
  that grew (more imports, a higher degree, a bigger cycle component): legacy
  debt may stay, not grow.
- **What is listed for pruning.** A listed violation that is no longer found.
  It is called fixed only when the scan has no unacknowledged gaps; over a
  scan with unread files it may have moved into one of them, so it is listed
  as not found, unconfirmed, and `--update-baseline` keeps it (and its
  reason) until a complete scan confirms it gone.
- **Unproven is untouched.** A baseline accepts violations, and an unproven
  rule has none: it found nothing over a scan that could not read every file.
  It is never written to a baseline, never silenced by one, and is reported
  exactly as it is without one (shown, not counted, never failing the action).
- **Warnings, never silence.** An entry for a rule that no longer exists, an
  entry whose rule changed kind, a repeated entry or a malformed entry is
  named in the report. A baseline file that cannot be read at all is a rules
  error, so `fail-on: rule-violation` fails.
- **Which copy gates.** The base branch's, under the default `rules-from:
  base`, for the same reason as the rules: a pull request that could add its
  own violations to the baseline would disarm the gate. A pull request that
  changes the baseline gets the line "This PR changes the baseline
  `architecture-baseline.json`; the gate used the base version." A pull request
  that adds the first baseline is gated without one, so land the baseline on
  its own first. With `rules-from: head`, both come from the head.

## Code scanning (SARIF)

`sarif: <path>` writes the gating rule results as a SARIF 2.1.0 log, which
`github/codeql-action/upload-sarif` turns into code scanning alerts. A full
workflow is at
[`examples/workflows/mirofy-code-scanning.yml`](../examples/workflows/mirofy-code-scanning.yml):

```yaml
permissions:
  contents: read
  pull-requests: write
  security-events: write   # upload-sarif
  actions: read            # upload-sarif, in private repositories
# ...
      - id: mirofy
        uses: Hasan-Laraib/Mirofy@v0.11.0   # sarif needs v0.11.0 or later
        with:
          baseline: architecture-baseline.json
          sarif: mirofy-architecture.sarif
          fail-on: rule-violation
      - if: always() && steps.mirofy.outputs.sarif-path != ''
        continue-on-error: true
        uses: github/codeql-action/upload-sarif@536ab0cf61cdc964bbc218ac93b5274e7c297b2c # v4.39.7
        with:
          sarif_file: ${{ steps.mirofy.outputs.sarif-path }}
          category: mirofy-architecture
```

What the log holds:

| Outcome | SARIF result |
|---|---|
| violation | `level: error`, located at the import its evidence cites (or the component's manifest, with no invented line), the citation `file:line@revision` in the message, and `partialFingerprints["mirofyViolation/v1"]`, a SHA-256 of the same fingerprint the baseline uses. |
| known violation | the same, plus `baselineState: unchanged` and an `external` suppression whose justification is the baseline entry's reason. |
| new or grown | `baselineState: new` or `updated`, `suppressions: []`. |
| fixed | `kind: pass`, `level: none`, `baselineState: absent`, `suppressions: []`, located at its line in the baseline file (at its rule when the baseline file is not in the checkout). |
| unproven | `level: note`, located at the rule's line in the rule file, with the unread files as related locations; with a baseline, `baselineState: new` and `suppressions: []`. Not an error and not left out. SARIF's exact term is `kind: open`, but it requires `level: none`, which code scanning does not show, so a note is used and `properties.outcome` says `unproven`. |
| pass | no result; the rule is still listed in `tool.driver.rules`. |

With a baseline, `baselineState` and `suppressions` are on every result, as
SARIF 2.1.0 requires (§3.27.23, §3.27.24). File names are percent-encoded
relative URIs. Every rule is listed in `tool.driver.rules` with its `$why` as the full
description. Baseline warnings are `toolExecutionNotifications`. The output is
deterministic: no timestamps, rules in file order, violations by fingerprint.
How a consumer displays suppressed or absent results is up to the consumer;
this has not been checked against a live code scanning upload.

The same log comes from the CLI, for the default branch or any other CI:

```bash
mirofy assert --baseline architecture-baseline.json --format sarif > mirofy.sarif
```

Its exit code is the same as the text format's: `0` passed, `1` a new
violation (or an unproven rule without `--allow-unproven`), `2` unreadable
input.

## What it runs

The action is a composite action. It runs Mirofy **from its own checkout**
(`github.action_path`), at the ref you pinned. Mirofy has no runtime
dependencies, so nothing is installed: the action never runs `npm ci` or reads
your `package.json`. The base is checked out with `git worktree add` under
`$RUNNER_TEMP`, so your working tree is not touched.

It needs Node 22 or newer. If the runner already has one on `PATH`, that is
used. If not, the action runs `actions/setup-node` for Node 22, and **that Node
stays first on `PATH` for the rest of your job**. Put your own `setup-node`
step after this action if later steps need a different version.

Its steps run under `bash`. It is written for Linux and macOS runners.

Scanning reads files. It never runs code from the repository it scans.

With `fail-on: none`, a failure inside the action (no base commit, a scan that
cannot run) never fails your job. The job summary says "Mirofy could not
produce a report: <reason>", the log carries a warning, and the job goes on.

## Trust model

**Never use `pull_request_target` with this action.** That trigger runs with a
write token while reading the pull request's files, which is the standard
route by which a fork pull request gets hold of a write token.

- **Pull requests from branches of your own repository** get a token that can
  write, and the quick start above comments directly.
- **Pull requests from forks** get a read-only token, by design. The quick
  start still runs on them: it writes the report to the job summary, logs a
  notice, and does not fail. To comment on fork pull requests, use the
  two-workflow split:
  1. [`mirofy-pr-fork-safe.yml`](../examples/workflows/mirofy-pr-fork-safe.yml)
     runs on `pull_request`, read-only. It scans, builds the report with
     `comment: false`, and uploads the report and the pull request number as
     an artifact.
  2. [`mirofy-pr-fork-safe-comment.yml`](../examples/workflows/mirofy-pr-fork-safe-comment.yml)
     runs on `workflow_run` in your repository, with a token that can write.
     It never checks out or runs anything from the pull request. It downloads
     the report, accepts the pull request number only if that pull request's
     head is the commit the report run was for, and posts the comment.

  Copy both files. The second finds the first by its `name:`.

  **The comment that half posts is untrusted content.** The report run used
  the fork's copy of the first workflow, which the fork can change to upload
  anything. The comment half therefore entity-escapes every `&` (so
  `&#64;user` cannot become a mention) and every raw HTML tag except
  `<details>`, `<summary>` and `<sub>`, and breaks `@` mentions so the bot
  cannot be made to ping anyone. Markdown links and images are not removed.
  Read that comment as text written by the pull request's author.

Text in the report that comes from the scanned repository (file names, rule
reasons, error messages) is made inert before it is posted: names sit in code
spans, and prose is escaped so it cannot open a link, add emphasis, inject
HTML or mention anyone. In the workflow log, output that can carry such text is
wrapped in `::stop-commands::`, so a file name cannot act as a workflow
command.

The sticky comment is found by the `<!-- mirofy:pr-report -->` marker on its
first line **and** its author (`comment-author`), so neither a person quoting
the marker nor another bot ever has a comment overwritten. If the comment it
found cannot be edited (deleted meanwhile, 403 or 404), it posts a new one.
The example workflows set `concurrency` per pull request, so two pushes never
race to create two comments.

## The architecture delta

After both scans, the action runs `mirofy delta --base-scan … --head-scan …`.
It compares the base and head **models** and lays out their union once, so the
Before, Delta and After views share one geometry and nothing moves when you
switch between them.

- **Identity is never guessed.** A component is the same on both sides only
  when its id is (a package name, or a module's directory). A package renamed in
  place is shown as one removal and one addition; when the two cite the same
  file, a `delta/unmatched-identity` gap says so, and no rename is claimed. A
  relationship's identity is its two endpoints.
- **Changed** means a different label, kind, or set of files cited as
  evidence. Line numbers are cited on each side but not compared, because any
  edit above an import moves them.
- **Citations** read `file[:line]@revision`: an import cites its line, while a
  package component cites its `package.json` with no line, because the
  component is the manifest rather than any one line of it.
- **Gaps** are listed: a change between per-module and per-package modelling
  (`delta/granularity-changed`); one side whose model has no components at
  all (`delta/side-empty`), where everything on the other side would
  otherwise read as removed or added; a removal, or a change that lost cited
  files, while either scan recorded a gap (`delta/unread-files`, components and
  relationships alike); and a duplicate component id or relationship
  (`delta/duplicate-id`).
- **Credentials never travel.** The repository URL, read from `origin` or
  given with `--repo-url`, has any username, password or token taken out
  before it is written anywhere; only the plain `git` ssh user is kept.
- A large change is bounded by a drawing budget (24 components). Changes are
  drawn first; anything changed that does not fit is listed as "changed but not
  drawn", never dropped.

What goes where:

| Output | Where | What it is |
|---|---|---|
| Mermaid flowchart | the comment | The delta, drawn. GitHub renders Mermaid from text, so it needs no image hosting and no permission beyond commenting. Labels from the repository are quoted, keep their letters in any script, and carry every other character as a Mermaid entity code, so none can act as syntax. |
| `architecture-delta.html` | workflow artifact | One offline page: a **Before / Delta / After** switch (a labelled radio group, arrow keys, Home and End), a legend, a light or dark theme, and a change list where each entry links to its node and lists its citations, linked to the forge at the cited revision. Translated into the 12 viewer locales with `--lang`. |
| `architecture-delta.light.svg`, `architecture-delta.dark.svg` | workflow artifact | Static SVGs of the delta, with no script, no `foreignObject`, no event handler and no reference outside the file, so an image proxy such as GitHub's Camo will serve them. |
| `architecture-delta.json` | workflow artifact | The delta model, with every citation. |

**Why the SVGs are not in the comment.** A comment can only show an image that
GitHub can fetch from a URL. Workflow artifacts need a signed-in download and
are zipped, so they cannot be linked as images; the other options are
committing the images to your repository or uploading them to a third-party
host, and this action's token is only trusted to comment. So the SVGs ship in
the artifact, and the comment carries the same picture as Mermaid. If you do
host them (on a branch of your own, say), use them in a `<picture>` element with
`prefers-color-scheme` sources.

The same command runs locally on two revisions:

```bash
mirofy delta --base main --head HEAD                       # architecture-delta.html
mirofy delta --base main --head HEAD --format svg --theme dark --out delta.dark.svg
mirofy delta --base v1.0.0 --head v1.1.0 --out-dir delta/  # all five files
```

It exits 0 whatever it finds, 2 on a usage error, and 1 when a revision cannot
be checked out or scanned. When neither revision has a component to draw,
`--out-dir` (what the action runs) says so, writes the JSON and markdown,
skips the page and the SVGs, and still exits 0; a run that asked only for the
picture (`--format html` or `--format svg`) writes no file and exits 1,
naming `--format json` and `--format markdown`. Interrupted (Ctrl-C or a
termination signal), it exits 130 or 143 once it has cleaned up, rather than
reporting the scan as failed. The scratch worktrees are removed on exit, on failure and on Ctrl-C;
they are checked out with hooks off and Git LFS smudging skipped, and a scan
directory handed to `--base-scan` or `--head-scan` is only read.

## A sample comment

```markdown
<!-- mirofy:pr-report -->
## Mirofy architecture report

**Rules:** 1 violated, 1 unproven, 0 passed of 2 · **Drift:** +2 −1 ~0

[Rendered head diagram](https://github.com/OWNER/REPO/actions/runs/123/artifacts/456) (workflow artifact)

### Rules

| Rule | Result | Detail |
|---|---|---|
| `only-api-touches-db` | **violated** | 1 violation(s) |
| `no-cycles` | **unproven** | No violation found, but 1 file(s) could not be analysed and are not acknowledged, so this rule has not been shown to hold. |

**`only-api-touches-db`**

- `packages/web` → `packages/db` — evidence: `packages/web/package.json`, `packages/db/package.json`

> An unproven rule is not a passing rule. No violation was found, but the scan could not read every file, and a violation could be in one it missed. It is not counted as a violation either.

### Architecture drift

| | facts |
|---|---|
| added | 2 |
| removed | 1 |
| moved | 0 |

2 fact(s) in the base, 3 in the head.

<details><summary>Added (2)</summary>

- `packages/web` **imports** `packages/db` — `packages/web/src/report.js`
- `packages/api` **imports** `packages/queue` — `packages/api/src/store.js`

</details>

<details><summary>Removed (1)</summary>

- `packages/api` **imports** `packages/cache` — `packages/api/src/store.js`

</details>

> The base scan had 0 unreadable file(s) and the head scan 1. A fact listed as removed may have moved into a file the scanner could not read, which is not the same as being deleted.

> Changed facts between two scans. This is not a risk score, not a merge recommendation, and not a claim that anything is safe: it reports what the evidence says differently.

---
<sub>Drift never fails a build. Only a violated rule can, and only with `fail-on: rule-violation`.</sub>
```

With no rules file, the Rules section reads ``No `architecture-rules.json` —
rules not checked.``, and with no drift the drift section reads "No
architecture facts changed."

## Running the same report locally

From a checkout of Mirofy, the same steps the action runs:

```bash
node packages/core/bin/mirofy.mjs map /path/to/repo /tmp/head/architecture.html --out /tmp/head
git -C /path/to/repo worktree add --detach /tmp/base-src main
npm run scan -- /tmp/base-src --out /tmp/base
node packages/explain/bin/pr-report.mjs --base /tmp/base --head /tmp/head \
  --rules /path/to/repo/architecture-rules.json
```

`--base` and `--head` take scan directories (or `evidence-graph.json` files);
the head also needs `model.json` for the rules. `--out` writes the report to a
file. The command exits 0 whenever it produced a report: whether a violation
fails anything is the caller's decision.
