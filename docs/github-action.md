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

jobs:
  architecture:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0   # the base commit must be reachable
      - uses: Hasan-Laraib/Mirofy@v0.7.0
```

`v0.7.0` is the first release to ship the action. Until it is tagged, use
`@main`, or better, pin a commit SHA. The same file, with every input spelled
out, is at [`examples/workflows/mirofy-pr.yml`](../examples/workflows/mirofy-pr.yml).

To fail the build on a violated rule:

```yaml
      - uses: Hasan-Laraib/Mirofy@v0.7.0
        with:
          fail-on: rule-violation
```

The rules file format is the one `mirofy assert` reads. This repository's own
[`architecture-rules.json`](../architecture-rules.json) is a working example.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `rules` | `architecture-rules.json` | The rules file, relative to the repository root. A missing file is reported as "rules not checked", never as passing. |
| `fail-on` | `none` | `none` never fails the build. `rule-violation` fails it when any rule is violated, or when the rules file cannot be evaluated (a gate that cannot read its own rules must not pass). Drift and unproven rules never fail. |
| `comment` | `true` | Post or update the sticky comment. With `false`, the report goes to the job summary only, and the workflow needs no write permission. |
| `github-token` | `${{ github.token }}` | The token used to comment. |
| `base` | the pull request's base | The commit to compare against. On `pull_request` the default is the first parent of the merge commit `actions/checkout` checks out, which is the current tip of the base branch. |
| `artifact-name` | `mirofy-architecture` | The name of the workflow artifact holding the rendered head diagram. Change it if the action runs twice in one workflow. |

## Outputs

| Output | What it holds |
|---|---|
| `violations` | Number of violated rules. Unproven rules are not counted. |
| `unproven` | Number of rules that found no violation over a scan with unread files. |
| `report-path` | Absolute path of the markdown report, for a later step to upload, post or attach. |
| `artifact-url` | URL of the uploaded head diagram, when one was rendered. |

The report is always written to the job summary as well, whatever `comment` is
set to.

## What it runs

The action is a composite action. It sets up Node 22, then runs Mirofy **from
its own checkout** (`github.action_path`), at the ref you pinned. Mirofy has no
runtime dependencies, so nothing is installed: the action never runs `npm ci`
or reads your `package.json`. The base is checked out with `git worktree add`
under `$RUNNER_TEMP`, so your working tree is not touched.

Scanning reads files. It never runs code from the repository it scans.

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

The sticky comment is found by the `<!-- mirofy:pr-report -->` marker on its
first line, and only among comments written by a bot, so a person quoting the
marker never has their comment overwritten.

The rules are read from the pull request's head, so a pull request that edits
`architecture-rules.json` is judged by its own version of the file. That change
is in the diff for review; if you want rules a pull request cannot loosen,
protect the file with `CODEOWNERS`.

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
