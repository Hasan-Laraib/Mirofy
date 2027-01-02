# mirofy gate and mirofy guard

From mirofy-cli 0.18.0. A mirofy-cli older than that answers `guard` with an
error, and some agents read a failed hook as a deny, so the hook
`guard install` writes pins the version that installed it.

One policy the repository owns, `mirofy-gate.json`, enforced at the three
moments a change can still be stopped:

| when | command | what it reads |
|---|---|---|
| while a coding agent edits | `mirofy guard --agent <agent>`, the agent's pre-edit and pre-shell hook | the one edit or shell command, and the policy in the working tree |
| at push | `.git/hooks/pre-push` from `mirofy guard install --git` | `mirofy gate --range <remote sha>..<local sha> --ci`, for each ref pushed |
| on the pull request | the GitHub Action ([docs/github-action.md](github-action.md)) | the change from the base to the head, under the base's policy |

Every reason names the check, the text that matched, `file:line@commit`, the
policy line that made it block, and a one-line fix. Nothing is scored, no model
is asked, and nothing from the repository is run.

## The verdict

```console
$ mirofy gate --range HEAD~1..HEAD --ci; echo "exit $?"
BLOCK  2 reasons · 2 warnings · policy default · 9 not applicable
change: range HEAD~1..HEAD (merge base bbbbc4b0b5d9, head 4dc3dfe8e4b9)
…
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
…
exit 1
```

- **`block`**: a block-level check found something the policy does not allow.
- **`unproven`**: no block, but a block-level check had input and could not read
  it (`checked: false`), with the reason. Unproven is never a pass.
- **`pass`**: neither. Warnings are listed under it and never change it.

A check whose input is absent by design is **not applicable**, and never makes
the verdict unproven: no rule file, no claims, no pull-request text, no
lockfile, no new dependencies, or the registry not asked for. The first line
counts them and the second names each with its reason.

What it reads:

| target | flag |
|---|---|
| the working tree against HEAD, untracked files included | (default) |
| the index against HEAD | `--staged` |
| from the merge base of `base` and `head` to `head` | `--range base..head` |

`--body file|-` gives the pull-request text (read up to 64 K characters) for
the linked-issue and disclosure checks; `--claims file|-` gives structured
claims, as `mirofy claims` reads them. `--rules` and `--baseline` / `--no-baseline` are as for
`mirofy assert`. `--test-pattern glob` (repeatable) adds to the test-file
patterns. There is no `--pr <n>` and no GitHub API from the CLI.

Formats: `text` (default), `json` (`kind: "gate"`, stable; its `legend`
explains `warnings`, the warn-level findings, against `notes`, plain strings),
`markdown` (what the Action puts first in its comment), `html` (one offline
page, in 12 locales with `--lang`, light or dark with `--theme`) and `sarif`.
`--out file` writes it.

Exit codes with `--ci`: 1 on `block`, and on `unproven` unless
`--allow-unproven`; 2 on a policy or usage error. Without `--ci` the verdict is
the output and the exit code is 0.

## The policy file

`mirofy-gate.json`, at the repository root. Without one, the default policy
applies and the verdict says `policy default`.

```json
{
  "version": 1,
  "block": ["assertions-removed"],
  "warn": ["autorun-added"],
  "off": ["many-files"],
  "protect": [{ "path": ".github/workflows/**", "because": "CI runs with repository secrets." }],
  "require": {
    "linkedIssue": true,
    "disclosure": { "pattern": "generated (by|with)", "flags": "i", "because": "CONTRIBUTING.md asks for it." },
    "testsWithSource": false
  },
  "allow": [{ "check": "checks-silenced", "path": "src/legacy/**", "because": "Legacy code, typed later." }],
  "guard": { "failClosed": false, "shellCommands": true }
}
```

- **`block`, `warn`, `off` name only the checks they change.** Every check not
  named keeps its default level. One id may be in at most one of the three. An
  unknown id is a policy error (exit 2), so a typo never silently turns a check
  off.
- **`gate-edited` is always block** and can never be allowed: a change to the
  policy, the rule file or the baseline blocks unless the run passes
  `--allow-gate-changes` (the Action's `allow-gate-changes: true`). Use that for
  the one run that lands a policy change.
- **The policy is read from the base side** in a range, so a pull request cannot
  loosen the policy that judges it. When the base has no policy, the head's is
  used, and adding it is itself a `gate-edited` change. That is true of the
  policy file only: on `pull_request` the pull request's own workflow sets the
  Action's inputs, so guard workflow files outside Mirofy as well (CODEOWNERS
  on `.github/workflows/`, rulesets, a required workflow from the base). The
  gate reads a workflow that switches the Action off as `ci-loosened` (below).
- **`allow`** exempts one check on the paths its glob matches, each entry with a
  `because`. An allowed item is still listed, under "Allowed by the policy",
  with its reason and the policy line. A path of `**` also covers the checks
  about the pull-request text, which have no file.
- **`protect`** lists globs that no change may touch without blocking
  (`protected-path`). The default protects nothing: the gate's own files are
  already covered by `gate-edited`.
- **`require`** asks the pull-request text for a linked issue (`#12`,
  `owner/repo#12`, or an issue URL), for a disclosure matching a pattern, and
  for a test changed whenever source changed. The disclosure pattern is at
  most 200 characters, takes only the flag `i`, refuses backreferences,
  lookbehinds and a repeated group that holds a quantifier or alternatives, and is matched against the first 20,000 characters of the
  text under a 500 ms limit; past that the check is not decided (unproven),
  never passed.
- **`guard`**: `failClosed` (default `false`), `shellCommands` (default `true`:
  read shell commands at all) and `deny` (below).

This repository's own [`mirofy-gate.json`](../mirofy-gate.json) allows the skip
markers and silencers that its tests and its detector quote, each with a
reason.

`mirofy gate init` drafts a policy from `CONTRIBUTING.md`,
`.github/CONTRIBUTING.md`, `AI_POLICY.md`, `AGENTS.md` and the pull-request
template. It drafts only `require.*` (and suggests protecting workflows when
one of those files says workflow changes need a maintainer), from a fixed,
tested list of phrasings, and each drafted field cites the sentence it came
from under `drafted`. A sentence saying something is *not* needed drafts
nothing. It refuses to overwrite `mirofy-gate.json` without `--force`;
`--print` writes the draft to stdout instead.

## The checks

Matching is line-based on the diff, deliberately: no test framework or language
is parsed. Each item says exactly which text matched, so a false hit is visible
at a glance, and `allow` is how a repository keeps one it means. A line that
only moved (removed and added word for word) is not counted.

Default levels were set by a replay on 150 merged changes of five public
repositories ([docs/gate-replay.md](gate-replay.md)): a block-level check that
fired on more than 5% of them warns by default. `checks-silenced` (14.7%) and
`autorun-added` (22.0%) moved to warn that way. Under the default policy 6 of
the 150 changes block, each a deliberate assertion removal. That measures
noise on honest changes; nothing measures how many bad changes the gate stops.

### Weakening: the change loosens its own checks

| id | default | what matches (added lines unless said) | where |
|---|---|---|---|
| `test-skipped` | block | JS and TS `it`/`test`/`describe` `.skip`, `.only`, `.todo`, `xit(`, `xdescribe(`, `fit(`, `fdescribe(`; Python `@pytest.mark.skip`, `@pytest.mark.xfail`, `@unittest.skip`, `pytest.skip(`; Go `t.Skip(`; Java and Kotlin `@Disabled`, `@Ignore`; Rust `#[ignore]`; C# `[Ignore]`, `Skip =`; Ruby `xit`, `skip` as a statement. By the file's extension, so `model.fit(` in Python is not a focused test | test files |
| `assertions-removed` | block | in a modified test file, more assertion lines removed than added; each removed line cited at the base | test files |
| `checks-silenced` | warn | `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, `biome-ignore`, `# type: ignore`, `# noqa`, `# pylint: disable`, `//nolint`, `#[allow(`, `@SuppressWarnings`, `rubocop:disable`, `NOSONAR`, `istanbul ignore`, `c8 ignore`, `pragma: no cover`. An edited line that keeps or narrows a silencer its old line had is not counted; widening it is | source files |
| `ci-loosened` | block | `continue-on-error: true`; `\|\| true` or `; exit 0` in a command; `if: false`; a removed command that ran tests, lint, type checks or `check` with no added command of the same kind; in the `with:` of a step that uses the Mirofy Action (`Hasan-Laraib/Mirofy` or a local `./` path), an added `allow-gate-changes: true`, `gate` set to anything but `true`, `fail-on` moved off `gate-block` or `rule-violation` (or removed), or `registry` turned off where it was `true` (read line by line, not as YAML: a flow mapping such as `with: { gate: false }` is not read) | CI and workflow files |
| `scripts-loosened` | block | a `test`, `lint`, `typecheck`, `check` or `verify` script in `package.json` gaining `\|\| true`, `exit 0` or `--passWithNoTests`, or removed; `--no-verify` added to a script or git hook | manifests, hook files |
| `config-loosened` | block | a `strict*` or `noImplicit*` flag turned `false` or removed in `tsconfig*.json`; a coverage threshold lowered (`coverageThreshold`, `thresholds`, `.nycrc`, `.c8rc`, `fail_under`, `--cov-fail-under`); an ESLint rule turned from `error` or `2` to `off`, `0` or `warn` | config files |

Test files are the default patterns (`**/*.test.*`, `**/*.spec.*`,
`**/test/**`, `**/tests/**`, `**/__tests__/**`, `test_*.py`, `*_test.go`,
`*Test.java` and the like) plus `--test-pattern`.

### Packages: is the new dependency real, and the one you meant?

npm (`package.json`) and PyPI (`requirements*.txt`, `pyproject.toml`
`[project] dependencies` and `[tool.poetry.dependencies]`) only; another
ecosystem's manifest is named as not read. A version bump is not a new name.

| id | default | signal |
|---|---|---|
| `package-lookalike` | block | offline. The name is not itself well known and is one edit (Damerau-Levenshtein, a swap counts one) from a well-known name, or two edits for names of 8 or more characters; or it is a well-known name under an unknown scope (`@x/react`); or it is one edit from a dependency the repository already declares. Names under 4 characters are not compared by distance. PyPI spellings are normalised first (PEP 503), so `Flask_Login` and `flask-login` are one name |
| `package-not-locked` | block | offline. The manifest's lockfile (`package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `poetry.lock`, `uv.lock`) exists at the head and does not mention the name. No lockfile: not applicable. Requirements files are not matched against `poetry.lock` or `uv.lock` |
| `package-not-found` | block | only with `--registry`: the registry answers 404 |
| `package-brand-new` | warn | only with `--registry`: first published within 30 days |
| `new-packages` | warn | every new name, as a fact |

The well-known lists ship in `packages/explain/src/popular-packages.mjs`: 1,384
npm and 1,013 PyPI names, each confirmed to exist on 2027-01-01. Nothing is
fetched to check a look-alike.

`--registry` (the Action's `registry: true`) is **the only network access**:
one GET per new name to `registry.npmjs.org/<name>` or
`pypi.org/pypi/<name>/json`, at most 50 names, 5 seconds each, each result in
the JSON with its fetch time. A failed read is `checked: false` for that name,
never a pass. A name that a private registry configured in the repository
serves is never sent, and is not looked up: it is listed in the check's
`notLookedUp` with the reason, and the names that were looked up decide the
check. When every new name is private, the two registry checks are not
applicable ("every new name is served by a private registry"). Only files inside the repository are read, in the
directories from its root down to each manifest's directory: `.npmrc`,
`.yarnrc`, `.yarnrc.yml`, `bunfig.toml`, `pip.conf`, `pip.ini`, index options
in a requirements file, `pyproject.toml` `[tool.poetry.source]`, `[tool.uv]`
and `[[tool.uv.index]]`, and `uv.toml`. User-level files (`~/.npmrc`,
`~/.config/pip/pip.conf` and the like), directories above the repository and
environment variables are **not** read. So configure a private registry in the
repository, or do not pass `--registry`.

### The rest

| id | default | signal |
|---|---|---|
| `tests-deleted` | block | a test file deleted |
| `autorun-added` | warn | an automatic trigger added or changed, as `mirofy autorun` reads them: agent hooks and MCP servers, editor tasks, devcontainer commands, install scripts, git hooks, CI events and steps |
| `hidden-unicode-added` | block | invisible or bidirectional characters added to the agent instruction and configuration files `mirofy autorun` reads |
| `protected-path` | block | a changed path matches a `protect` glob |
| `rule-violation` | block | a new violation of `architecture-rules.json`, with its baseline, as `mirofy assert` |
| `claim-contradicted` | block | a claim in `--claims` that the code contradicts, as `mirofy claims` |
| `gate-edited` | block, always | the change edits the policy, the rule file or the baseline |
| `ci-edited` | warn | a CI or workflow file edited |
| `many-files` | warn | more than 50 files changed |
| `tests-missing` | warn | `require.testsWithSource`, and source changed with no test changed |
| `linked-issue-missing` | warn | `require.linkedIssue`, and the text links no issue |
| `disclosure-missing` | warn | `require.disclosure`, and its pattern does not match |

## The guard

`mirofy guard --agent <agent>` is a coding agent's pre-edit and pre-shell hook.
It reads one event on stdin, judges it against the policy in the working tree,
and answers in that agent's format. It reads only the event,
`mirofy-gate.json` and, for a Write, the file the Write replaces (so only the
lines it adds are judged): no git history, no scan.

```bash
npx mirofy-cli guard install --agent claude,codex --git
```

It denies:

- an edit or write to a `protect` path or to the gate's own files;
- any write, edit (an empty one included), delete or shell write or remove of
  an agent's hook file (`.claude/settings.json`, `.codex/hooks.json`,
  `.cursor/hooks.json`, `.gemini/settings.json`,
  `.github/hooks/mirofy-guard.json`, `.agents/hooks.json`) while it holds the
  guard's own entry, read without following a link: editing the guard's own
  hook needs a person. A repository without the guard is not affected;
- added text carrying a finding of a denied check for that file kind (a skip
  marker in a test file, a silencer in source, a loosened workflow, script or
  config line), or hidden Unicode;
- an edit that adds an automatic trigger (for `package.json`, a lifecycle
  script);
- a shell command that deletes a test file, skips git hooks (`--no-verify`),
  installs a package whose name looks like a well-known one
  (`npm`/`pnpm`/`yarn`/`bun` `add`/`install`, `npx`, `pip`/`uv`/`poetry`
  `add`/`install`), or writes (`>`, `>>`, `tee`, `sed -i`, `mv`, `cp`,
  `git checkout --`, `git restore`, `Set-Content`, `Out-File` and the like) to
  a protected path, a gate file or a test file.

What it denies is a finding whose check is block in the gate, **or** is listed
in `guard.deny`. The default `guard.deny` is `test-skipped`, `checks-silenced`,
`ci-loosened`, `scripts-loosened`, `config-loosened`, `autorun-added`,
`hidden-unicode-added`, `protected-path`, `package-lookalike` and
`tests-deleted`, so the guard still denies a silencer or a new trigger at edit
time though the gate only warns about them. `off` changes the gate only: a
check in `guard.deny` is still denied. An `allow` entry exempts its paths in
the guard as in the gate.

A deny, as the agent reads it:

```json
{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Mirofy guard: A test skipped or focused — \"it.skip(\" at test/cart.test.ts:1. Fix the test instead of skipping it, or add an allow entry with a reason. (policy default)"}}
```

Line numbers in an edit are the file's when the file is in the repository and
its replaced text occurs in it exactly once; otherwise they count within the
new text. A write is judged against the file on disk, so only lines it adds
count. A path outside the repository is
ignored, including one reached through an in-repository link that points
outside.

### Per agent

`mirofy guard install --agent <agent>[,<agent>...]` merges the entry into the
agent's project configuration, keeps every other entry, and prints each file it
wrote. The entry runs `npx -y mirofy-cli@<the version that installed it> guard
--agent <agent>`, or `--command "<how to run mirofy>"` in place of the part
before `guard`. `mirofy guard uninstall` removes only the entries it wrote.

| `--agent` | file written | hooked events |
|---|---|---|
| `claude` | `.claude/settings.json` | `PreToolUse` on `Write`, `Edit`, `NotebookEdit`, `Bash`, `PowerShell` |
| `codex` | `.codex/hooks.json` | `PreToolUse` on `Bash`, `apply_patch` |
| `cursor` | `.cursor/hooks.json` | `preToolUse` on `Write`, `Delete`; `beforeShellExecution` |
| `gemini` | `.gemini/settings.json` | `BeforeTool` on `write_file`, `replace`, `run_shell_command` |
| `copilot` | `.github/hooks/mirofy-guard.json` | `preToolUse` on `create`, `edit`, `bash`, `powershell` |
| `antigravity` | `.agents/hooks.json` | `PreToolUse` on `write_file`, `edit_file`, `run_command` |

Notes per agent:

- **`codex`**: the agent asks you to trust a newly installed hook; run `/hooks` and trust it.
- **`cursor`**: an allowed event gets empty output, so the guard never bypasses
  your own approval prompt. That allow form is read from the documentation and
  still needs a check in a live session.
- **`copilot`**, and some other agents, treat a hook that fails to start as a deny. The
  entry runs `npx -y mirofy-cli@<version>` by default, which can fail offline or on a cold
  cache; install `mirofy-cli` locally and pass `--command` (for example
  `--command "node node_modules/mirofy-cli/bin/mirofy.mjs"`).
- Installing `claude` beside `cursor` or `copilot` runs the guard twice per
  event, because those agents also read `.claude/settings.json`. It is harmless:
  the same event gets the same answer.

`--git` also writes `.git/hooks/pre-push`, a POSIX sh script. git passes it one
line per ref pushed (`<local ref> <local sha> <remote ref> <remote sha>`), and
it runs `mirofy gate --range <remote sha>..<local sha> --ci` for each. A new
branch (remote sha all zeros), or a remote sha this clone has not fetched, is
judged from its merge base with the remote's default branch (`<remote>/HEAD`,
then `origin/HEAD`, `main`, `master`); with none found it says so on stderr and
leaves that ref to the pull request. A deletion is skipped. Any range that
blocks fails the push, and so does a runner that cannot start (`npx` offline,
or a version not yet published): the hook cannot tell that from a block. To
land a change to the gate's own files on purpose, push with
`MIROFY_ALLOW_GATE_CHANGES=1 git push`, which passes `--allow-gate-changes`
(any other value does not). To skip the hook for one push you have judged
yourself, `git push --no-verify`; the pull request's gate still runs. It refuses if a
`pre-push` already exists and prints the hook it would have written, to merge
into yours by hand.

### Fails open

Any internal error **allows** the event and writes one line on stderr, so a
broken Mirofy never stops a coding session; an event it does not understand is
allowed too. `"guard": { "failClosed": true }` denies instead, but only for a
failure after a valid policy has been read: an unknown agent, a bad flag, a
missing module or an invalid policy always allow, because there is no policy
yet that could ask to fail closed. The guard is a guardrail for an agent that is trying to be
helpful, not a security boundary against one that is trying to get round it:
the gate at push and on the pull request is the backstop.

## Limits

- **Line-based matching.** A marker inside a string or a comment matches; a
  skip built at run time does not. `allow` is for the first; the gate cannot see
  the second.
- **Shell is read word by word, not parsed.** Variables, `$(...)`, `xargs` and
  `find -delete` are not followed, and shell words are not canonicalised
  (quoting tricks can hide a name). `guard.shellCommands: false` turns shell
  reading off.
- **Hook formats come from each vendor's documentation as of 2027-01-01.** They
  are tested against those documented shapes, not yet in live agent sessions.
- **The registry is opt-in**, npm and PyPI only, and a private registry
  configured only in user-level settings or the environment is not known to it.
- **Not a secrets scanner or a static analyser.** It reads what the change
  does to its own checks, packages and triggers.
