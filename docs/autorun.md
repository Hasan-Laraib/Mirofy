# mirofy autorun

A checkout starts things nobody typed. A dev container runs its commands when
it opens, an editor task can run when the folder opens, `npm install` runs
install scripts, git runs hooks, CI runs on events, and a coding agent runs its
hooks and starts its MCP servers when a session begins. Each one is a line in
a file that a reviewer reads as configuration.

`mirofy autorun` lists them by when they fire. Every row is cited as
`path:line@sha`, and `git blame` says which commit wrote the line. Nothing the
files name is run, nothing is fetched, and there is no model and no score.

```
mirofy autorun [directory] [--format text|json|markdown|html] [--out file]
               [--theme light|dark] [--lang en] [--no-blame] [--ci]
```

- Text is the default. `--format json` is the report itself, `--format markdown`
  is a pull-request description, `--format html` writes one offline page
  (default `autorun.html`).
- `--out`, `--theme` and `--lang` apply only with `--format html`; any of them
  without it exits 2 and writes nothing. One directory at a time; a missing one
  exits 2.
- `--ci` exits 1 when hidden Unicode is found and 0 otherwise. Triggers never
  fail it: whether a new trigger is acceptable is the job of
  [the rule](#the-rule).

## What it reads

These files, and only these. A path outside the table is not read.

| File | What is read | Lane | Cited line |
| --- | --- | --- | --- |
| `.vscode/tasks.json` | tasks with `runOptions.runOn: "folderOpen"` | open | the `runOn` value |
| `.devcontainer/devcontainer.json`, `.devcontainer/*/devcontainer.json` | `initializeCommand`, `onCreateCommand`, `updateContentCommand`, `postCreateCommand`, `postStartCommand`, `postAttachCommand` (string, array or object form) | open | the command, or its key in object form |
| every `package.json` | `scripts.preinstall`, `install`, `postinstall`, `prepublish`, `preprepare`, `prepare`, `postprepare` (what a bare `npm install` runs in the package root) | install | the script's key |
| every `package.json` | `scripts.pretest`, `test`, `posttest` | on-request | the script's key |
| `.husky/<hook>`, `.githooks/<hook>` | files named after a git hook; `.husky/_/` is skipped, other names are neither read nor listed | commit-push | the first command line |
| `lefthook.yml`, `lefthook.yaml`, `.lefthook.yml`, `.lefthook.yaml` | `<hook>.commands.<name>.run`; `<hook>.scripts.<file>` and `<hook>.jobs[].script`, whose command is `[<runner> ].lefthook/<hook>/<file>`; `<hook>.jobs[].run` | commit-push | the `run` key, the script's key, or the `script` key |
| `.pre-commit-config.yaml` | `repos[].hooks[]`, with the stages they run at | commit-push | `entry` for a local hook, else the `id` |
| `.github/workflows/*.yml`, `*.yaml` | the `on` events (each cron on its own line), every `run` step, every `uses` (step and job) | ci | the key |
| `.claude/settings.json`, `.claude/settings.local.json`, `.gemini/settings.json` | `hooks.<Event>[].hooks[]` with their matcher | agent | the `command` (or `prompt`) key |
| `.claude/settings.json`, `.claude/settings.local.json` | `statusLine.command`, `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport` and `otelHeadersHelper`, commands a session runs while it is open (`trigger:agent-session-command`) | agent | the `command` key, or the helper's key |
| `.mcp.json`, `.gemini/settings.json` | `mcpServers.<name>` with its command or URL | agent | the server's key |
| `.cursor/rules/**/*.mdc` | front matter `alwaysApply: true` | agent | the `alwaysApply` line |
| `.claude/settings*.json` | `permissions.allow[]`, `permissions.defaultMode` other than `default` and `plan`, `enableAllProjectMcpServers: true`, `enabledMcpjsonServers[]` | permission | the item or key |
| `.vscode/settings.json` | `task.allowAutomaticTasks` other than `off` | permission | the key |
| `.github/workflows/*.yml` | top-level and job `permissions: write-all`, or a scope set to `write` | permission | the key or scope line |

Beyond these, it also reads instruction files, but only for [hidden
Unicode](#hidden-unicode).

Each row is a statement of the file it cites. The command is the text the file
holds, with array commands joined by spaces. A git hook file's command is its
lines that are not blank, not `#` comments, not the shebang and not the line
that sources `_/husky.sh`.

### What it never reads

- **`node_modules`.** The walk never enters it, so an install script of a
  dependency is not listed. Only the repository's own `package.json` files are.
- **Files git ignores.** A known-path file that `.gitignore` excludes (a
  `.claude/settings.local.json` on one person's machine) is not read. It is
  listed under "not read (git ignores them)", so it cannot show up as a
  trigger the change added.
- **Links.** A symbolic link or junction, to a file or to a directory, is never
  followed. At a known path (a settings file, `.husky`, `.github/workflows`, a
  dev container directory, anything under `.cursor/rules`, `.claude` or
  `.github/instructions`), and for a `package.json` or an instruction file the
  repository walk finds, it is a [gap](#gaps), and it counts against the lanes
  of the files under it. A link to a directory that the repository walk meets
  elsewhere is not entered and is not a gap: a `package.json` or an
  instruction file behind it is neither read nor reported. Such a link is
  rare, and gapping every one would make a gap of each linked build or vendor
  directory.
- **Composite actions and reusable workflows.** `uses: ./.github/actions/x` is
  listed as a `uses`; the `action.yml` it points at is not opened.
- **A root `.devcontainer.json`.** Only `.devcontainer/` is read.
- **`core.hooksPath`.** Hooks are looked up in `.husky` and `.githooks` only; a
  git configuration that points elsewhere is not followed.
- **Anything a command starts.** What `npm run build` runs is not read.
- **A file over 1,048,576 bytes.** It is a gap naming its size.

## Lanes

The lane is fixed by the kind of the row, never by a guess. They are always in
this order:

| Lane | When it runs |
| --- | --- |
| `open` | when the folder or container opens |
| `install` | when dependencies are installed |
| `commit-push` | on git commits, pushes and other git hooks |
| `ci` | in CI, on repository events |
| `agent` | when a coding agent starts, uses a tool or loads its rules |
| `on-request` | when someone runs the tests |
| `permission` | what is allowed without asking |

A dev container's `initializeCommand` runs on the host, before the container
exists, not inside it. It is in the `open` lane as `trigger:devcontainer-host`,
and the page marks it with a note that it runs on the host. The other
dev-container commands are `trigger:devcontainer`.

`on-request` holds `scripts.test` and the `pretest` and `posttest` that `npm test`
runs around it, and nothing else. They run when someone asks, not by
themselves, but `npm test` is the command CI and contributors reach for, so
they are shown next to what does run.

## Facts, not judgements

A row is one of three predicates, all `config-derived`:

- `runs-automatically`, with an object `trigger:<kind>` (a trigger),
- `grants-permission`, with an object `permission:<kind>` (an allow-list, a
  mode, a token scope),
- `contains-hidden-unicode`, with an object `unicode:U+XXXX`.

The kind names the mechanism (`trigger:git-hook`, `trigger:workflow-run`,
`permission:agent-allow`). No row is scored or rated, and the output carries
no verdict word. A `write` scope or `Bash(git push:*)` is
reported because the file says it, not because someone decided it was bad.

The only qualifier concerns two events, and it is a link, not a label. GitHub's documentation
says `pull_request_target` runs in the context of the base repository and
warns against giving it write privileges or secrets together with code from
the pull request, and that a `workflow_run` workflow can access secrets and
write tokens even when the workflow that triggered it could not. Those pages
are [`pull_request_target`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request_target)
and [`workflow_run`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run).
This page links them; the output adds nothing to what they say, and the rows
for those events are listed like every other event.

## Gaps

What autorun cannot read is a gap: `{path, reason}`, with `at line <n>` in the
reason whenever there is a line. A gap is never dropped, and the rest of the
file is still read.

| Gap | Reason (shape) |
| --- | --- |
| YAML outside the subset | an anchor, alias, merge key, tag, second document (after a second `---`, or anything after a `...`), `?` key, tab indentation or nesting past 256, each `<construct> at line <n>; autorun reads a YAML subset and does not guess` |
| a multi-line flow collection | one gap at its opening line; reading resumes after it. One that never closes ends the read of that file |
| a repeated key | names both lines |
| invalid JSON | `JSON syntax error at line <n>: <what>` (comments, trailing commas, a leading byte-order mark and CRLF are accepted; an empty file, or one of only comments, is an empty object and no gap) |
| a known key of the wrong shape | `<what> at line <n> is not a mapping, sequence or string; autorun does not guess what it means` |
| a workflow step with neither `run` nor `uses` | `jobs.<id>.steps item at line <n> has neither run nor uses; ...`, as when a step nests other steps or holds anything else |
| an agent hook with neither `command` nor `prompt` | `hooks.<Event> hook at line <n> has neither command nor prompt; ...` |
| a lefthook job with neither `run` nor `script` | `<hook>.jobs item at line <n> has neither run nor script; ...`, as when a job holds a `group` of other jobs |
| `.cursor/rules` front matter | never closed, or `alwaysApply` is not a boolean. The front matter is read by a line scan, not as YAML (`globs: *.ts` is not valid YAML) |
| a link | `is a symbolic link; autorun does not follow links` |
| a large file | `is <n> bytes, over the 1048576-byte limit autorun reads` |
| a read error | `could not read: <message>` |

A gap on a linked directory counts against the lanes of the files that would
be under it: `.husky`, `.githooks` → commit-push; `.github`,
`.github/workflows` → ci and permission; `.claude`, `.gemini` → agent and
permission; `.devcontainer` → open; `.vscode` → open and permission;
`.cursor`, `.cursor/rules` → agent.

The walk for instruction files under dot directories skips `node_modules`,
`.git` and any directory that holds a `.git` entry, since that is a nested
checkout or a worktree, not this repository's instructions.

## Attribution

`mirofy autorun` runs one `git blame --porcelain` per file, asking for the
cited lines in the working-tree file, so the lines are the ones that were read.
Each row shows the commit, the author, the date and the summary of the commit
that last changed that line. The date is in the author's own time zone.

- A line git reports as not committed yet is shown as `not committed`, never
  with a name or a time.
- A file that is not in the index is untracked: it is listed once ("not
  attributed (not in git)") and its rows carry no attribution.
- A cite is `path:line@<HEAD sha>`, or `path:line@working-tree` when the file
  differs from HEAD, or `path:line` when there is no revision.
- Outside a repository, or in one with no commit, there is no revision and one
  warning says so.
- When a tracked file with cited lines gets nothing back from git, it warns
  `could not attribute ".claude/settings.json": git blame gave nothing`. The
  path is written as a quoted escape, as every repository path is in a warning.
- `--no-blame` skips attribution and says so.

The author is the one whose commit last touched the line. A line that moved or
was reformatted shows the commit that did that. The map attributes lines; it
does not say who is responsible for a decision.

## Hidden Unicode

An agent reads an instruction file as part of its prompt, and a reviewer reads
the same file rendered. Characters that render as nothing, or reorder the text
around them, make those two readings differ. Autorun reports them in:

`AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and `SKILL.md` wherever the repository
walk finds them, root `.cursorrules` and `.windsurfrules`, `.cursor/rules/**`,
`.github/copilot-instructions.md`, `.github/instructions/**/*.md`,
`.claude/**/*.md`, and every file the reader read for triggers.

The repository walk (the one that finds every `package.json`) enters every
directory except one whose name starts with a dot and `node_modules`,
`coverage`, `preview` and `scan`, and drops what git ignores. Of the dot
directories, only `.claude/`, `.cursor/rules/` and `.github/instructions/` are
walked, each by its own pattern above, so an `AGENTS.md` under any other dot
directory (`.github/AGENTS.md`, say) is not searched.

| Class | Code points |
| --- | --- |
| `bidi` | U+061C, U+200E, U+200F, U+202A–U+202E, U+2066–U+2069 |
| `zero-width` | U+200B–U+200D, U+2060–U+2064, U+FEFF except at the start of the file |
| `tag` | U+E0000–U+E007F |
| `variation-selector` | U+FE00–U+FE0D, U+E0100–U+E01EF |

U+FE0E and U+FE0F, which choose text or emoji presentation, are ordinary in
emoji and are not reported.

A finding is one run of consecutive code points of one class on one line:
path, line, column (in code points), the code points, and the class. For a tag
run it also gives what the run spells: tag characters U+E0020–U+E007E are the
printable ASCII characters, so a run can hold a sentence no editor shows, and
the report prints it, quoted.

Output never holds the character itself. Text and Markdown write each invisible
character, in a hidden-Unicode finding or anywhere else a repository string
holds one (a command, a path, a name), as `\u{XXXX}`. In text, repository
strings are also JSON-quoted, so a control character is an escape such as
`\u001b` (DEL and the C1 controls too: `\u009b`, an 8-bit CSI, is never
passed on); Markdown writes a control character as `\u{001B}`. JSON
(`--format json`, the second item of the MCP answer, and the JSON of
`assert`, `receipt` and their MCP tools, which carry autorun commands) writes
each invisible character, DEL and C1 control as a JSON escape such as
`\u202e`, so it parses back to the same text. The page writes each invisible or control character as boxed text. A
gap reason writes a key from the repository as it is when it is only letters,
digits, `_` and `-`, and otherwise JSON-quoted with the same escapes. `--ci`
exits 1 when there is any finding.

## The rule

`no-new-autorun` is a rule for `architecture-rules.json`:

```json
{ "kind": "no-new-autorun", "lanes": ["install", "ci"] }
```

`lanes` is optional (every lane when left out); if given, it must be non-empty
and name lanes from the table above, or the rule is an error. The rule id is
`no-new-autorun`, or `no-new-autorun:<lanes sorted, joined by a comma>`.

Every entry in the rule's lanes is a violation. That is all the rule says: it
has no opinion on any trigger. Its use is with a baseline, which accepts the
triggers that exist today so a new one fails.

**The fingerprint.** A violation is identified by the file, kind, event, name,
detail and command, with every invisible character and every control character
that is not whitespace written `\u{XXXX}` (so a fingerprint is inert wherever
it is printed: `assert`, the pull-request report, SARIF, the baseline file),
line endings and runs of whitespace made one space, and a text over 200
characters cut to its first 200 plus a digest of the whole.
There is no line number in it. So:

- moving a line, reflowing a command or checking the file out with CRLF keeps
  the fingerprint;
- changing the command, the file, the event or the name is a new trigger and
  fails;
- two identical triggers share a fingerprint, with a `count`; the baseline
  records the count and a count that grows is an `updated` entry that fails.

**Adoption.**

```bash
mirofy map . --autorun               # scan, with the autorun section
mirofy assert --update-baseline      # accept today's triggers, with --reason text
mirofy assert                        # from now on, only new ones fail
```

A scan also reads autorun, without the flag, when the root
`architecture-rules.json` holds a `no-new-autorun` rule, so `map` then `assert`
works without `--autorun`.

**Unproven.** With no autorun section in the evidence, the rule is unproven, not
passing, and says: "No autorun scan in this evidence: what runs automatically
was not read, so this rule has not been shown to hold. Scan with --autorun
(mirofy map . --autorun)." It is also unproven when nothing violates it but a
[gap](#gaps) is outstanding in a file that can hold one of its lanes. A gap the
rule file acknowledges, with its path and a reason, does not make it unproven,
as for every other rule. An unproven rule is never baselined.

**Receipts.** `mirofy receipt`, `mirofy impact` and `mirofy lanes` scan each
side with autorun when the rule file holds this rule, so a receipt lists the
triggers a change adds, on the head and on the base, judged against the
baseline.

## Over MCP

The read-only tool `autorun` (`format`: `text` or `markdown`) answers what
`mirofy autorun` prints and then the JSON report as a second text item. It reads
files and asks git who wrote each line, and it refuses any argument that looks
like a command, as `receipt` does. A host with no repository access answers
that it has none. The Markdown answer ends with `> warning:` lines.

## In the evidence graph

`mirofy map . --autorun` (or `scan.mjs --autorun`) adds an `autorun` section to
`evidence-graph.json`: `{schemaVersion: 1, inventory, entries, unicode,
ignored}`. The facts are in the graph as `config-derived`, with the file as
subject. Autorun is not one of the default adapters, so a scan without the
flag is byte-identical to before.

Autorun's gaps are in `gaps` with `adapter: "autorun"`. Only
`no-new-autorun` reads them. Every other rule ignores them, and so do
`mirofy explain` and the MCP query tools (an answer is not incomplete for them, and the
`gaps` query does not list them), because a YAML anchor autorun could not
follow in a workflow hides no import: without that, adopting the rule would
turn every other rule unproven and every answer incomplete. A baseline likewise
confirms an old violation of one rule fixed on that rule's own gaps, never on
another rule's.

## Limits

- It reads files, not what happens: a hook that is in the file may be disabled
  by a setting that is not, and the reverse.
- The YAML reader is a subset. What it does not read is a gap, not a guess.
- It lists a `uses` line and nothing about the action it names.
- Attribution says who last changed a line, which is not who decided it.
