# Gate and Guard: one policy, checked while the agent types, at push, and on the pull request

Status: design, 2027-01-01. Owner opted out of questions ("full autonomy"); every
call below not quoted from the owner is marked as the builder's call.

## Why

Three pains, loudest first, from the 2027-01-01 launch research
(`L:\Projects\mirofy-reports`, summary in the session record):

1. Maintainers are flooded with agent-written pull requests. GitHub's own post
   (2026-02-12) lists "check a contribution against CONTRIBUTING.md" as still
   being explored. curl ended its bug bounty over AI-written reports.
2. Agents "pass" by weakening the checks: a failing test is skipped, an
   assertion removed, `@ts-ignore` added, CI set to `continue-on-error`, a
   coverage threshold lowered. The agent then says "all tests pass", which is
   true and worthless.
3. Agents install packages that do not exist or are look-alikes of real ones
   (slopsquatting), and edit repository files that run by themselves.

Mirofy already reads most of the evidence (PR facts, autorun, hidden Unicode,
rules, claims, Lanes). What no tool does is turn it into one policy the
repository owns, enforced at the three moments a change can still be stopped:
while the agent is editing (agent hooks), at push (git hook), and on the pull
request (the Action). Every decision is cited to a file and line, and a check
that could not run is never a pass.

The owner asked for "the best version, not the recommended one", a "holistic"
tool for developers and maintainers, with "security guardrails".

## Goals

- `mirofy gate`: one verdict, `pass`, `block` or `unproven`, for a change
  (working tree, staged, a range, or a pull request), with every reason cited
  and a one-line fix.
- `mirofy guard`: the same policy as an agent hook; denies an edit or a shell
  command before it happens, with the cited reason shown to the agent.
- Two new detectors nobody does deterministically:
  - **weakening**: the change loosens its own checks;
  - **package reality**: a new dependency is a look-alike, was never
    installed, or (opt-in, online) does not exist or is days old.
- One policy file the repository owns, drafted by `mirofy gate init` from
  CONTRIBUTING, the AI policy, AGENTS.md and the PR template, each drafted
  line citing the sentence it came from.
- Surfaces: CLI, MCP tool `gate` (agents self-check before saying "done"),
  the Action (verdict first in the sticky comment, opt-in failing), an
  offline HTML card, SARIF.

## Non-goals

- No model, no AI key, no scoring. Pattern evidence only, each cited.
- No judging intent. A skipped test can be deliberate; the policy decides
  whether a signal blocks, warns, or is allowed for a path.
- No running repository code (unchanged promise). `--registry` is the only
  network access and is opt-in.
- Not a secrets scanner or a SAST tool.

## Anti-goals (failure even if it works)

- A gate that blocks honest pull requests often enough that people turn it
  off. Default policy blocks only high-precision signals; noisy ones warn.
- A guard that bricks an agent session when Mirofy itself fails. The guard
  fails open by default, with a stderr note; `failClosed: true` is opt-in.
- A pull request that can loosen the policy that judges it. The gate reads
  the policy from the base side, as `rules-from: base` does today.
- Claims of effect ("cuts bad PRs by X%") without a measured replay.

## The policy file: `mirofy-gate.json` (builder's call: name and location)

At the repository root, next to `architecture-rules.json`.

```json
{
  "version": 1,
  "block": ["tests-deleted", "test-skipped", "assertions-removed", "checks-silenced",
            "ci-loosened", "scripts-loosened", "config-loosened",
            "package-not-found", "package-lookalike", "package-not-locked",
            "autorun-added", "hidden-unicode-added", "protected-path",
            "rule-violation", "claim-contradicted", "gate-edited"],
  "warn":  ["many-files", "ci-edited", "new-packages", "package-brand-new",
            "tests-missing", "linked-issue-missing", "disclosure-missing"],
  "protect": [{ "path": ".github/workflows/**", "because": "CI runs with repository secrets." }],
  "require": {
    "linkedIssue": false,
    "disclosure": null,
    "testsWithSource": false
  },
  "allow": [{ "check": "checks-silenced", "path": "src/legacy/**", "because": "..." }],
  "guard": { "failClosed": false, "shellCommands": true },
  "drafted": [{ "field": "require.linkedIssue", "from": "CONTRIBUTING.md:42" }]
}
```

- Every check id is in exactly one of `block`, `warn`, or neither (off). An
  unknown id is a policy error (exit 2), so a typo never silently disables a
  check.
- `allow` exempts one check on matching paths, each with a `because`, like
  `acknowledgedGaps` in the rules file.
- No policy file: the built-in default above applies and the verdict says
  "default policy".
- The gate always adds `gate-edited` at block level: a change to the policy
  file, the rules file or the baseline is reported and blocks unless the run
  passes `--allow-gate-changes` (same flag receipt already has).
- `require.disclosure` is `{ "pattern": "<regex>", "because": "..." }`;
  the regex is matched against the PR body, length-capped and compiled with
  a timeout-safe subset (no backreferences), builder's call on the exact
  guard.

## The checks

Each check returns `{ id, level, checked, reason, items[] }`, items cited
`path:line@sha` (base side for removed lines). `checked: false` with a reason
means the check could not run; at block level that makes the verdict
`unproven`, never `pass`.

Existing, reused from PR facts and receipt: `many-files`, `tests-deleted`,
`ci-edited`, `new-packages`, `autorun-added`, `hidden-unicode-added`,
`rule-violation` (architecture rules, with baseline), `claim-contradicted`
(claims engine on the PR body or `--claims`), `gate-edited`.

New:

### Weakening (pure; reads added and removed lines of the diff)

| id | signal (added line unless said) | where |
|---|---|---|
| `test-skipped` | skip or focus markers: JS/TS `it/test/describe.skip/.only/.todo(`, `xit(`, `xdescribe(`, `fit(`, `fdescribe(`; Python `@pytest.mark.skip`, `@pytest.mark.xfail`, `@unittest.skip`, `pytest.skip(`; Go `t.Skip(`; Java/Kotlin `@Disabled`, `@Ignore`; Rust `#[ignore]`; C# `[Ignore]`, `Skip =`; Ruby `xit `, `skip` as a statement | test files (DEFAULT_TEST_PATTERNS plus `--test-pattern`) |
| `assertions-removed` | in a modified test file, removed assertion lines exceed added ones; cites each removed line at base | test files |
| `checks-silenced` | `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, `biome-ignore`, `# type: ignore`, `# noqa`, `# pylint: disable`, `//nolint`, `#[allow(`, `@SuppressWarnings`, `rubocop:disable`, `NOSONAR`, `istanbul ignore`, `c8 ignore`, `pragma: no cover` | any source file |
| `ci-loosened` | `continue-on-error: true`; a `run:` line gaining `|| true` or `; exit 0`; `if: false`; a removed line that ran tests, lint or type checks (`test`, `lint`, `tsc`, `pytest`, `go test`, `cargo test`, `check`) with no added equivalent | workflow files (the CI matchers PR facts uses) |
| `scripts-loosened` | in `package.json` `scripts`, a script named test/lint/typecheck/check/verify whose value gains `|| true`, `exit 0`, `--passWithNoTests`, `--silent` removal is not counted; a removed such script; `--no-verify` added to any script or git hook | manifests, hook files |
| `config-loosened` | `tsconfig*.json`: `strict` or a `strict*`/`noImplicit*` flag turned `false` or removed; coverage thresholds lowered (jest/vitest `coverageThreshold`/`thresholds` numbers, `.nycrc`, `fail_under` in `.coveragerc`/`pyproject.toml`/`setup.cfg`, `--cov-fail-under=`); an ESLint rule turned from `error`/`2` to `off`/`0`/`warn` in a JSON/JS config line | config files |

Matching is line-based on the diff, deliberately: no parsing a test
framework. Each item says exactly which text matched, so a false hit is
visible in one glance. A pattern inside a string or comment in a test file
about Mirofy itself will hit; that is what `allow` is for.

### Package reality

- Sources: new dependencies in `package.json` (existing reader) and, new,
  `requirements*.txt`, `pyproject.toml` (`[project] dependencies`,
  `[tool.poetry.dependencies]`). Builder's call: npm and PyPI only in this
  version; other ecosystems are listed as "not read" in the check.
- `package-lookalike` (offline): the name is not itself in the bundled list
  of popular names for its ecosystem, and is within Damerau-Levenshtein
  distance 1 of one that is (distance 2 for names of 8+ characters), or
  equals one after normalising `-`, `_`, `.` and case (PyPI rule), or
  differs only by a scope (`@x/react` vs `react`), or is within distance 1 of
  a dependency the repository already declares. Item names the look-alike.
- `package-not-locked` (offline): a dependency added to a manifest whose
  lockfile (`package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`,
  `pnpm-lock.yaml`, `bun.lock`, `poetry.lock`, `uv.lock`) exists on the head
  side but does not mention the name. A repository with no lockfile: the
  check says "no lockfile" and is not a finding.
- `package-not-found`, `package-brand-new` (only with `--registry`, or the
  Action's `registry: true`): one GET per new name to
  `https://registry.npmjs.org/<name>` or `https://pypi.org/pypi/<name>/json`,
  5 s timeout each, at most 50 names. 404 is `not-found`; first publish
  within 30 days of the run is `brand-new`. Any other failure is
  `checked: false` for that name, never a pass. Without the flag the check
  is reported as "not run (offline)" and, being block level by default,
  does not make the verdict unproven: builder's call, because an offline
  check that is off by design is not a gap. The verdict line says it.
- The bundled lists: about 1,000 npm and 1,000 PyPI names, written into
  `packages/explain/src/popular-packages.mjs` with the date and the method:
  names chosen from well-known packages, then each confirmed to exist by a
  one-time registry read during the build (a scratch script, not shipped);
  a name that does not resolve is dropped. No runtime fetch.

### Protected paths and requirements

- `protected-path`: any changed path matching `protect[].path`. Default
  protect list (builder's call): `.github/workflows/**`, `mirofy-gate.json`,
  the rules file, the baseline file.
- `linked-issue-missing`: `require.linkedIssue` and the PR body has no
  `#<n>`, `<owner>/<repo>#<n>`, or issue URL.
- `disclosure-missing`: `require.disclosure` and its pattern does not match.
- `tests-missing`: `require.testsWithSource` and source files changed while
  no test file was added or modified.
- Without a PR body (local runs), body checks are `checked: false` with the
  reason "no pull-request text given"; at warn level by default.

## The verdict

- `block` if any block-level check found items (after `allow`).
- else `unproven` if any block-level check is `checked: false` (except
  offline-by-design registry), listing why.
- else `pass`. Warn-level findings are listed under pass, never change it.
- Text output leads with one line: `BLOCK  3 reasons · 2 warnings · policy mirofy-gate.json@<base sha>`,
  then each reason: check title, the cited item, and the fix hint
  (e.g. "Fix the test, or remove the skip; to keep it, add an allow entry
  with a reason."). The policy line that made it block is cited too
  (`mirofy-gate.json:4`).
- Formats: text, json (stable, `kind: "gate"`), markdown (for PR comments),
  html (one offline card page, same look as receipt, RTL and 12 locales like
  receipt's strings, builder may ship English-only strings with the locale
  plumbing if translations would push the repo past its size limit), sarif.
- `--ci`: exit 1 on block, or unproven without `--allow-unproven`; 0
  otherwise. Exit 2 on usage or policy errors.

## The guard

`mirofy guard --agent <claude|codex|cursor|gemini>` reads one hook event on
stdin, normalises it to `{ action: write|edit|shell, path, added, command }`
and checks only what can be known without git history, in under 300 ms on
a typical edit:

- write/edit to a `protect` path: deny;
- added text containing a block-level weakening signal for that file kind,
  or hidden Unicode: deny;
- write/edit that adds an automatic trigger (the autorun reader's file kinds;
  for `package.json`, a lifecycle script): deny;
- shell: deleting a test file (`rm`, `git rm`, `del`, `Remove-Item` on a
  test path), `--no-verify`, package installs (`npm/pnpm/yarn/bun add|install <name>`,
  `pip/uv/poetry add|install <name>`) checked by package reality offline
  (and with the registry when the policy says `guard.registry: true`).

The deny reason names the check, the matched text, the policy line, and
what to do instead ("fix the failing test; do not skip it"). Exact hook
formats come from the official docs, verified 2027-01-01 (research notes in
the plan). `mirofy guard install --agent <x> [--git]` writes the hook entry
into that agent's project config (merging, never replacing existing hooks,
printing what it wrote) and, with `--git`, a `pre-push` hook that runs
`mirofy gate --range @{u}..HEAD --ci`. `mirofy guard uninstall` removes only
entries it wrote.

Fails open: any internal error allows the action and writes one stderr line,
unless `guard.failClosed`. Events it does not understand are allowed.

## Surfaces

- CLI: `gate`, `gate init`, `guard`, `guard install|uninstall`.
- MCP: tool `gate` (read-only; same inputs as the CLI minus network unless
  `registry: true` is passed and the server was started with
  `--allow-network`; builder's call), so an agent checks itself before saying
  it is done. Tool count goes from 21 to 22.
- Action: new inputs `gate` (default `true`), `registry` (default `false`),
  `fail-on: gate-block` (new value, alongside `none`, `rule-violation`). The
  verdict is the first section of the sticky comment. The Action passes the
  PR body from the event payload as a file, never through a shell string.
- Docs: `docs/gate.md`, README section, CHANGELOG, SECURITY (the registry
  call, the hook install), `mirofy-gate.json` for this repository itself.

## Approaches considered

1. **One new `gate` command composing existing readers plus two new
   detectors, and a thin `guard` adapter** (chosen). Reuses PR facts,
   receipt, claims, autorun; each detector is a pure module with its own
   tests.
2. **Extend `receipt` with a policy.** Receipt is a report of one change;
   turning it into a gate mixes "what happened" with "is it allowed" and
   makes its JSON unstable. Rejected.
3. **Natural-language policy read by a model.** Against the no-model
   promise and not reproducible. Rejected; `gate init` drafts a structured
   policy from prose with cited lines instead.

## Constraints

- Zero runtime dependencies; Node 20+; Windows, macOS, Linux.
- Deterministic output for the same inputs (registry results included in
  the JSON with their fetch time, so a replay is explainable).
- Text from the repository is made inert in every format (existing helpers).
- Repository size limit 12 MB (raise by at most 1 MB if needed, said in the
  ledger); CI time limit 45 minutes.
- No mention of AI products in code, docs or commits; say "coding agents".
- Before release, a replay on real merged pull requests reports how often
  each new check fires (precision sample), written to `docs/gate.md`
  without claims of effect.

## Left to the builder

Module split, exact regexes, fix-hint wording, the HTML layout (reuse
receipt's), the registry-name cap and parallelism, the popular-list source
and its date.

## Settled after the builder check (all builder's calls; owner opted out)

1. **Nothing to read is not a gap.** A check whose input is absent by design
   (no rules file, no claims and no PR body, no lockfile, registry offline)
   reports `applicable: false` with the reason, and never makes the verdict
   `unproven`. Only a check that had input and could not read it is
   `checked: false`. The verdict's first line lists what was not applicable.
   So `gate --ci` at pre-push passes on an ordinary repository.
2. **Default `protect` is empty.** Gate files are already covered by
   `gate-edited`; `ci-edited` stays a warning. `gate init` proposes
   `.github/workflows/**` as a commented suggestion only when CONTRIBUTING
   or AGENTS.md says workflows need maintainer review.
3. **CLI targets are local:** working tree (default), `--staged`,
   `--range base..head`, plus `--body file|-` for the pull-request text. No
   `--pr <n>` and no GitHub API from the CLI. The registry stays the only
   network path.
4. **Policy changes land through `allow-gate-changes`.** The Action gets an
   input `allow-gate-changes` (default `false`); the CLI has the flag.
   `fail-on: gate-block` fails on a `block` verdict (which already includes
   `rule-violation`) and on `unproven`; `fail-on` stays a single value.
5. **The replay decides the default.** Before the docs task, a replay on
   recent merged pull requests of 5 public repositories reports each check's
   fire rate. A block-level check firing on more than 5% of them moves to
   warn in the default policy, and the doc says so with the numbers.
6. **Guard shell is best effort; the gate at push and on the PR is the
   backstop.** Besides deletes, `--no-verify` and installs, the guard denies
   a shell command that names a protected path or a test file together with
   a writing operator or command (`>`, `>>`, `tee`, `sed -i`, `mv`, `cp`,
   `git checkout --`, `git restore`, `Set-Content`, `Out-File`). It does not
   parse shell; the doc says so.
7. **`gate init` drafts `require.*` only**, plus the default `block`/`warn`
   lists, each drafted field citing its sentence. It refuses when
   `mirofy-gate.json` exists, unless `--force`; `--print` writes to stdout.
   Recognised phrasings are a fixed, tested list.
