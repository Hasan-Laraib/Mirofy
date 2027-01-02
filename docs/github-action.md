# The Mirofy GitHub Action

On every pull request, Mirofy scans the base and the head and posts **one
comment** that it edits on every push. The comment holds:

- **The gate's verdict** (v0.18.0 or later), first: `pass`, `block` or
  `unproven` under the base's `mirofy-gate.json`, each reason cited to
  `file:line@revision` with a fix. See [docs/gate.md](gate.md).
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
- **Pull-request facts**: red flags, collisions with the other open pull
  requests, what the change reaches, and which of the base's top hotspots it
  touches, each cited. See [Pull-request facts](#pull-request-facts).
- A link to the **rendered head diagram**, uploaded as a workflow artifact
  together with the interactive delta page and light and dark SVGs of the
  delta.

Two rules govern what it does:

1. **Drift never fails a build.** A check that went red because a fact changed
   would go red on every pull request that does any work. Only a violated rule
   can fail a build, and only if you set `fail-on: rule-violation`; or the
   gate's verdict, and only if you set `fail-on: gate-block`.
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
      - uses: Hasan-Laraib/Mirofy@v0.17.0
```

`v0.7.0` is the first release to ship the action. Until it is tagged, use
`@main`, or better, pin a commit SHA. The same file, with every input spelled
out, is at [`examples/workflows/mirofy-pr.yml`](../examples/workflows/mirofy-pr.yml).

To fail the build on a violated rule:

```yaml
      - uses: Hasan-Laraib/Mirofy@v0.17.0
        with:
          fail-on: rule-violation
```

To fail the build when the gate blocks (v0.18.0 or later; a block already
includes a violated rule):

```yaml
      - uses: Hasan-Laraib/Mirofy@main   # gate-block: v0.18.0 or later; pin that tag once released
        with:
          fail-on: gate-block
```

The rules file format is the one `mirofy assert` reads. This repository's own
[`architecture-rules.json`](../architecture-rules.json) is a working example.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `rules` | `architecture-rules.json` | The rules file, relative to the repository root. Empty means the default. A missing file is reported as "rules not checked", never as passing. |
| `rules-from` | `base` | Which copy of the rules file gates. `base`: the base branch's copy, evaluated against the head's model, so a pull request cannot loosen or delete the rules that judge it. `head`: the pull request's own copy (the report warns when this is combined with `fail-on: rule-violation`). |
| `fail-on` | `none` | `none` never fails the job, not on drift, not on a violation, and not when Mirofy itself cannot produce a report. `rule-violation` fails it when a gating rule is violated, when the gating rules file cannot be evaluated, or when no report could be produced: a gate that cannot read its rules must not pass. Drift, unproven rules and proposed rules never fail. `gate-block` (requires v0.18.0 or later) fails it when the gate's verdict is block or unproven, or when the gate gave no verdict; a block already includes a violated rule. `fail-on` takes one value. |
| `gate` | `true` | Requires v0.18.0 or later. Judge the change with `mirofy gate`, from the base to the head, under the base's `mirofy-gate.json` (the default policy when the base has none), so a pull request cannot loosen the policy that judges it. The verdict is the first section of the comment; when the gate gives none, that section says why and the rest of the comment is unchanged. The pull request's text is passed from the event payload through the environment to a file, never through a script. Anything but `true` skips it. Fails the job only with `fail-on: gate-block`. |
| `registry` | `false` | Requires v0.18.0 or later. `true` lets the gate read the npm and PyPI registries for each new package name (not found, brand new; the look-alike check is offline and always runs): its only network access. A name that a private registry configured in the repository serves is never sent: only files inside the repository are read, from its root down to each manifest's directory (`.npmrc`, `.yarnrc`, `.yarnrc.yml`, `bunfig.toml`, `pip.conf`, `pip.ini`, index options in a requirements file, the `pyproject.toml` and `uv.toml` index settings). User-level files, parent directories outside the repository and environment variables are not read, so configure the private registry in the repository or leave `registry` off. With `false` those checks say they were not applicable. |
| `allow-gate-changes` | `false` | Requires v0.18.0 or later. `true` accepts a pull request that edits the gate's own files (the policy, the rule file) instead of blocking it for `gate-edited`. The policy still comes from the base. Set it only for the run that lands a policy change. |
| `comment` | `true` | Post or update the sticky comment. With `false`, the report goes to the job summary only, and the workflow needs no write permission. |
| `comment-author` | `github-actions[bot]` | The login that owns the sticky comment. Only a comment by this login that starts with the marker is ever edited. Set it to your bot's login if `github-token` is not the default token. |
| `github-token` | `${{ github.token }}` | The token used to comment, and to list the open pull requests for `collisions` (that needs `pull-requests: read`). |
| `collisions` | `true` | Requires v0.16.0 or later. Compare this pull request with the other open pull requests into the same base. `false` skips it, and the comment says `collisions: false`. Never fails a build. |
| `collisions-limit` | `20` | Requires v0.16.0 or later. How many other open pull requests to compare, the most recently updated first, from 1 to 50. More than that is a stated cut. |
| `collisions-seconds` | `300` | Requires v0.16.0 or later. Time budget for the comparisons, from 1 to 3600. When it is spent, each pull request left is named as not compared, with the budget as the reason. |
| `base` | the pull request's base | The commit to compare against. On `pull_request` the default is the first parent of the merge commit `actions/checkout` checks out, which is the current tip of the base branch. If you check out something else, the default is its merge base with the PR's base. |
| `artifact-name` | `mirofy-architecture` | The name of the workflow artifact holding the rendered head diagram and the architecture delta (`architecture-delta.html`, `.json`, `.light.svg`, `.dark.svg`). Change it if the action runs twice in one workflow. |
| `baseline` | empty | Requires v0.11.0 or later. A known-violations baseline written by `mirofy assert --update-baseline`, relative to the repository root. With one, only a violation it does not list counts toward `violations`. Read from the same side as the rules (see [Baselines](#baselines-adopting-the-gate-on-a-legacy-repository)). Empty means no baseline. |
| `sarif` | empty | Requires v0.11.0 or later. Write the gating rule results as SARIF 2.1.0 to this path, relative to the repository root, for `github/codeql-action/upload-sarif`. Its absolute path is the `sarif-path` output. See [Code scanning](#code-scanning-sarif). |

## Outputs

| Output | What it holds |
|---|---|
| `ok` | `true` when a report was produced. |
| `gate` | Requires v0.18.0 or later. The gate's verdict: `pass`, `block` or `unproven`. Empty when the gate did not run or gave no verdict. |
| `violations` | Number of violated **gating** rules. With a `baseline`, only rules with a violation the baseline does not list, or a listed fan-in or fan-out that grew. Unproven rules and proposed rules are not counted. |
| `baselined` | Number of violations the gating baseline lists as known: shown in the report, not counted. |
| `fixed` | Number of baseline entries no longer found, to prune with `mirofy assert --update-baseline`. |
| `sarif-path` | Absolute path of the SARIF file, when `sarif` was set and the rules could be evaluated. |
| `unproven` | Number of gating rules that found no violation over a scan with unread files. |
| `rules-error` | `true` when the gating rules file exists but could not be evaluated. |
| `report-path` | Absolute path of the markdown report, for a later step to upload, post or attach. |
| `artifact-url` | URL of the uploaded head diagram, when one was rendered. |
| `red-flags` | Requires v0.16.0 or later. Number of red-flag kinds found (of the six listed under [Pull-request facts](#pull-request-facts)). `0` means none found, or red flags could not be checked: the comment says which. Empty means the facts step did not finish. A fact, never a gate. |
| `collisions` | Requires v0.16.0 or later. Number of open pull requests whose comparison with this one is a conflict or breaks together. `0` means none found, or collisions were not checked (not a pull-request run, `collisions: false`, a shallow clone, a token that may not list): the comment says which. Empty means the facts step did not finish. A fact, never a gate: it changes as other pull requests are pushed. |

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

**Guard your workflow files outside Mirofy as well** (CODEOWNERS on
`.github/workflows/`, a ruleset, or a required workflow run from the base
branch). On `pull_request`, the pull request's own copy of the workflow sets
this action's inputs, so "a pull request cannot loosen the policy" is true of
`mirofy-gate.json`, not of the workflow that runs the gate. The gate reads a
workflow change that sets `allow-gate-changes: true`, turns `gate` off, moves
`fail-on` off `gate-block` or `rule-violation`, or turns `registry` off where it
was on, as `ci-loosened` (block), line by line in the `with:` of a step whose
`uses:` names this action or a local `./` path; the pre-push hook and a
required workflow from the base enforce that, the pull request's own run may not.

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

Other pull requests' titles, branch names and logins are untrusted, and are made
inert before they are posted: names sit in code spans, prose is escaped, and a
pull-request number is a code span so it never links. Listing them uses the token
read-only, through the `GH_TOKEN` environment variable: the facts step has it for
the listing and unsets it before it fetches, and the step that posts the comment
uses it separately, to post. The fetch of their heads writes no ref, fetches no submodule and never
prompts for credentials. The base's rules judge collisions, as they judge the
other facts.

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

## Pull-request facts

Requires v0.16.0 or later. Beside the drift and the delta, the comment carries four sections of facts about
the change, each cited to a file (`path:line@sha` or `path@sha`). None of it is a
score, and none of it fails a build. Where a part could not be checked, the
section says why instead of leaving it out, and the other parts still show.
`pr-facts.json` holds the same facts in full and goes into the workflow artifact.

**The base's rules judge these sections.** Impact and Lanes read the rules file
from the base commit, so a pull request's own copy, loosened, deleted or
malformed, is never read by them. The change is always counted from the merge
base, so commits that landed on the base after the branch was cut are not
attributed to it. The head the Action compares is the merge commit that
`actions/checkout` makes on `pull_request`.

### Red flags

Six kinds, each shown with the files that triggered it, or listed under "Not
found":

| Flag | Found when |
|---|---|
| More than 50 files changed | the change set has more than 50 entries |
| Test files deleted | a file whose path matches the default test patterns has status deleted (a rename is not a deletion) |
| CI or workflow files edited | any changed path, or a rename's old path, matches `CI_GLOBS`: `.github/workflows/**`, `.github/actions/**`, `**/action.yml`, `**/action.yaml`, `.gitlab-ci.yml`, `.gitlab/ci/**`, `.circleci/**`, `azure-pipelines.yml`, `.azure-pipelines/**`, `**/Jenkinsfile`, `.travis.yml`, `bitbucket-pipelines.yml`, `.buildkite/**`, `.drone.yml`, `.woodpecker.yml`, `.woodpecker/**`, `appveyor.yml`, `.appveyor.yml`, `cloudbuild.yaml`, `cloudbuild.yml` |
| New external packages | a `package.json` at the head declares a name in `dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies` that the same file at the base did not (an added `package.json` counts every name); cited at the head line |
| Automatic triggers added or changed | the head has more of an autorun entry (a lifecycle script, hook or similar trigger that the autorun reader finds) than the base has, so a changed command counts as new |
| Hidden Unicode added | the head has more of a hidden-character finding (same file and code points) than the base has |

What each flag does not read is said, not hidden. **Packages are read from
`package.json` only**: a changed `go.mod`, `requirements.txt`, `requirements-*.txt`,
`pyproject.toml`, `Pipfile`, `setup.py`, `setup.cfg`, `Cargo.toml`, `pom.xml`,
`build.gradle`, `build.gradle.kts`, `Gemfile`, `composer.json`,
`packages.config` or `*.csproj` is listed as
"changed, not read for packages". **Hidden Unicode and automatic triggers are
read where the autorun reader reads**: agent instruction files and the files
whose triggers it reads, not every file in the repository. The test patterns,
the CI paths and the 50-file threshold are constants: a pull request cannot
edit the configuration that judges it.

### Reach and hotspots touched

**Reach** is what the changed files reach through imports, with the depth and the
first link of the chain as the citation, and which tests are among them. It is
import reachability, not coverage: a reached test may never run the changed
lines. **Hotspots touched** are the changed files that are in the base's top 20
hotspots. The ranking is the base's, taken in a temporary checkout of the base,
so a pull request's own commits cannot make its files hotspots. It shows the
rank, the number of revisions and a citation; no score or factor is copied into
the comment. Gaps (shallow history, unreadable files, unresolved imports) are
shown with each part.

### Collisions with open pull requests

The Action compares this pull request with the other open pull requests **into
the same base**, through Lanes (`mirofy lanes`): which conflict, and which break
together. A pull request into another base is skipped, with the reason.

- **The cut.** The most recently updated `collisions-limit` pull requests are
  compared (ties by higher number first). If more are open, the comment says so.
  This pull request is excluded by number. A pull request the API lists twice is
  compared once and its second entry appears in its own "Listed more than once"
  block. A pull request whose head is this head is not compared.
- **The time budget.** `collisions-seconds` is checked before each comparison.
  Once it is spent, every pull request left is listed as not compared, with the
  budget as the reason. A comparison already running is allowed to finish.
- **Reasons it can be not checked.** Never an omission and never a failed job.
  Collisions are gathered only on a pull-request run, and `collisions: false`
  turns them off even then; it wins over every other reason, so a run that is
  not for a pull request with `collisions: false` says `collisions: false`. The
  reasons: this run is not for a pull request; `collisions: false`; `github-token` is
  empty (secrets are not passed to pull requests from forks); the GitHub CLI
  (`gh`) is not on the runner; the clone is shallow; the token may not list pull
  requests (HTTP 403); listing failed; a `collisions`, `collisions-limit` or
  `collisions-seconds` value that is not valid. Per pull request: no number, no
  head commit, a head that is not in the clone (pushed since it was listed, or the
  fetch failed), the budget spent, or the comparison's own error.
- **What it needs.** `pull-requests: read` to list (enough on a fork's
  read-only token), `fetch-depth: 0` on `actions/checkout`, and `gh`, which
  GitHub-hosted runners have. A shallow clone is a stated reason, not a guess.
- **Self-hosted runners need git 2.29 or later**, because the fetch uses
  `--no-write-fetch-head`.
- **No timeout of its own.** A composite step cannot set `timeout-minutes`, so the
  job's timeout is the bound on the fetch. `collisions-seconds` bounds the
  comparisons, not the fetch.
- **No command is run.** Collisions are structural: Lanes reads the scans of
  this head, the other head and the merge git builds for the two, and the Action
  runs nothing from any pull request.
- **Numbers are code spans.** A pull request is shown as `` `#34` ``, never
  as `#34`, because a bot comment that links `#34` posts a cross-reference into
  that pull request's timeline, on every pull request that collides with it.

How the step works: it lists open pull requests with `gh api` (one page, two more
than the limit so a cut list is seen) and fetches each head with
`git fetch --no-tags --no-write-fetch-head --no-recurse-submodules origin
refs/pull/<n>/head`, with no destination: the commits arrive and no ref is
written. A fork's head comes from the base repository's own `refs/pull`. The
step is `continue-on-error`, so even a step that dies leaves the report to say
the facts were not gathered. It unsets the token once the listing is done and
never prompts for credentials.

### None of it fails a build

The facts are not gated, by design: red flags are facts to look at, and
collisions depend on other pull requests' state, so a gate would turn one commit
red or green as strangers push. `fail-on` keeps `none` and `rule-violation`. If
you want a gate anyway, write it in a step of your own from the outputs. Read
them carefully: `0` means none found *or* not checked (the facts file is written
whenever the step finishes, with `0` for a part it could not check), and an empty
value means the facts step was skipped or died before it wrote them. The comment
says which case it was, so this gates only on a number above zero:

```yaml
      - uses: Hasan-Laraib/Mirofy@v0.17.0
        id: mirofy
      - if: steps.mirofy.outputs.collisions != '' && steps.mirofy.outputs.collisions != '0'
        run: |
          echo "This pull request collides with ${{ steps.mirofy.outputs.collisions }} open pull request(s)."
          exit 1
```

## A sample comment

```markdown
<!-- mirofy:pr-report -->
## Mirofy architecture report

**Rules:** 1 violated, 1 unproven, 0 passed of 2 · **Drift:** +2 −1 ~0 · **Red flags:** Test files deleted · **Collisions:** 1 conflict of 2 compared · **Reach:** 3 files, 1 tests · **Hotspots:** 1 of top 20

[Rendered head diagram](https://github.com/OWNER/REPO/actions/runs/123/artifacts/456) (workflow artifact)

### Rules

| Rule | Result | Detail |
|---|---|---|
| `only-api-touches-db` | **violated** | 1 violation(s) |
| `no-cycles` | **unproven** | No violation found, but 1 file(s) could not be analysed and are not acknowledged, so this rule has not been shown to hold. |

**`only-api-touches-db`**

- `packages/web` → `packages/db` — evidence: `packages/web/package.json`, `packages/db/package.json`

> An unproven rule is not a passing rule. No violation was found, but the scan could not read every file, and a violation could be in one it missed. It is not counted as a violation either.

### Red flags

- **Test files deleted** (1)

<details><summary>Cited (1)</summary>

- `test/store.test.js@1a2b3c4d5e6f`

</details>

Not found: More than 50 files changed, CI or workflow files edited, New external packages, Automatic triggers added or changed, Hidden Unicode added.

> Hidden Unicode is read in agent instruction files and the files whose triggers autorun reads. Red flags are facts to look at; none is a score, and none fails a build.

### Collisions with open pull requests

Compared with 2 open pull request(s) into `main`: 1 conflict, 1 independent.

- **conflict** with `#34` Rework the store — `rework-store` by `alice`
  - both change `packages/api/src/store.js`
  - Heads-up: `#34` also changes `packages/api/src/store.js`.

<details><summary>Coupled, independent or unproven (1)</summary>

- independent with `#35` Update the docs — `docs` by `bob`

</details>

> Read from scans of this head, the other head and the merge git builds for the two. No command was run and nothing was pushed.

### Reach

2 changed file(s) reach 3 file(s) by imports, 1 of them test(s).

<details><summary>Files reached (3)</summary>

- `packages/api/src/store.js` depth 0 — `packages/api/src/store.js:1@1a2b3c4d5e6f`
- `packages/api/src/routes.js` depth 1 — `packages/api/src/routes.js:3@1a2b3c4d5e6f`
- `packages/web/src/report.js` depth 2 — `packages/web/src/report.js:2@1a2b3c4d5e6f`

</details>

<details><summary>Tests reached (1)</summary>

- `test/store.test.js` depth 1 — `test/store.test.js:1@1a2b3c4d5e6f`

</details>

> Import reachability, not coverage: a reached test may never run the changed lines.

### Hotspots touched

1 of the top 20 hotspots at `9f8e7d6c5b4a` change here (ranked over 240 commits since 2025-12-28).

- rank 4: `packages/api/src/store.js` — 31 commits — `packages/api/src/store.js@9f8e7d6c5b4a`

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
<sub>Drift never fails a build. Only a violated rule can, and only with `fail-on: rule-violation`. Red flags, collisions, reach and hotspots never fail a build.</sub>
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

The facts need two more steps. The Action lists the open pull requests and
fetches their heads; locally you do that yourself, or leave collisions out
(`--collisions false`):

```bash
gh api --method GET repos/OWNER/REPO/pulls -f state=open -f base=main -F per_page=22 > /tmp/pulls.json   # per_page is the limit plus 2: 22 for the default 20
git -C /path/to/repo fetch --no-tags --no-write-fetch-head origin \
  $(node packages/explain/bin/pr-facts.mjs --refspecs /tmp/pulls.json --self 33)
node packages/explain/bin/pr-facts.mjs --repo /path/to/repo --base main --head HEAD \
  --base-ref main --pulls /tmp/pulls.json --self 33 --out /tmp/pr-facts.json
node packages/explain/bin/pr-report.mjs --base /tmp/base --head /tmp/head \
  --rules /path/to/repo/architecture-rules.json --facts /tmp/pr-facts.json
```

`per_page=22` assumes the default limit of 20 (the limit plus 2). For another
limit, say 10, use `per_page=12` and pass `--collisions-limit 10` to both
`pr-facts.mjs` calls.

`pr-facts.mjs` reaches no network and writes the facts file (exit 0 whenever it
wrote it); without `--facts`, `pr-report` shows no facts section.

`--base` and `--head` take scan directories (or `evidence-graph.json` files);
the head also needs `model.json` for the rules. `--out` writes the report to a
file. The command exits 0 whenever it produced a report: whether a violation
fails anything is the caller's decision.
