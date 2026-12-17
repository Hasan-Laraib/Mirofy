# The Mirofy GitHub Action

On every pull request, Mirofy scans the base and the head and posts **one
comment** that it edits on every push. The comment holds:

- **Architecture rules** from your `architecture-rules.json`, each one
  *violated*, *unproven* or *pass*.
- **Architecture drift**: the facts that were added, removed or moved between
  base and head (`web imports db`, with the file it was read from).
- A link to the **rendered head diagram**, uploaded as a workflow artifact.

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
| `artifact-name` | `mirofy-architecture` | The name of the workflow artifact holding the rendered head diagram. Change it if the action runs twice in one workflow. |

## Outputs

| Output | What it holds |
|---|---|
| `ok` | `true` when a report was produced. |
| `violations` | Number of violated **gating** rules. Unproven rules and proposed rules are not counted. |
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
