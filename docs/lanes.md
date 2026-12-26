# mirofy lanes

Two branches can each pass review and still break when both are merged. Git
reports the edits that touch the same lines. It does not report an import that
stops resolving, or a file one branch changes that the other imports.

`mirofy lanes` merges each pair of branches in memory, scans the merged state,
and tells you which pairs collide, which break together, and in what order to
merge them. Every finding is cited as `path:line@sha`. There is no model in the
path and no score.

```
mirofy lanes [ref...] [--repo path] [--base ref] [--scope name=glob,glob]...
             [--prove "cmd" [--setup "cmd"] [--share dir]... [--timeout seconds]]
             [--test-pattern glob]...
             [--format text|json|markdown|html] [--out file] [--budget 24]
             [--theme light|dark] [--lang en] [--json] [--ci]
```

- `ref...` are two or more branches or commits. `--base` is the ref they are
  compared against. If you leave it out, Mirofy uses the repository's default
  branch (`origin/HEAD`) and says so if it cannot find one.
- `--scope name=glob,glob` compares planned work before any branch exists. No
  merge exists then, so only hubs, overlapping files and coupling at the base
  are reported.
- `--format html` writes one offline page (default `lanes.html`; see
  [The map](#the-map)). `--out`, `--budget`, `--theme` and `--lang` apply only
  with it; any of them without `--format html` exits 2.
- `--ci` exits 1 when any pair is a `conflict` or `breaks-together`. A bad ref,
  two refs with no common history, or a bad flag exits 2 and names the problem.
  A lane identical to the base is warned about: the warning replaces its note,
  and its pairs keep the verdict `independent`.

Nothing in your repository changes. The merge is a dangling commit with no ref
pointing at it. Your branches, index and working tree are not touched, and
`git worktree list` is the same after the run as before it.

## Each lane is judged as it would land on the base

The base is the tip of `--base` (or the default branch), not the oldest point
the branches share. Branches often fork from different commits of the default
branch, and the default branch keeps moving. If Lanes measured every branch
from the oldest common commit, a branch that forked later would seem to change
everything the default branch gained in between. So each lane is measured on
its own:

- **Its changes** run from its own fork point, the merge base of the base and
  the lane, to the lane. Commits the base gained after the lane forked are not
  the lane's.
- **Its landed state** is the state it is scanned and judged at. A lane that
  already contains the base is its own landed state, so its commit is what is
  cited. A lane that forked earlier is first merged onto the base in memory,
  as a dangling commit, and that merge is its landed state. The JSON report
  gives each lane's `fork` and `landed` sha.
- **A lane that does not land cleanly** conflicts with the base by itself. Its
  `landed` is `null`, and `landingConflicts` lists the conflicted paths. It is
  read at its own commit. No pair merge is built for it, so every pair it is in
  is `unproven`, with a reason naming the lane, whatever else is found. Import
  coupling to the other lane is still listed and cited, and still orders the
  merge, but it was read at the lane's own commit rather than at a state Lanes
  could build, so it does not make the pair `coupled`. The pair is never called
  a `conflict` with the other lane either, because the conflict is with the
  base. Rebase the lane and re-run.
  The text and Markdown views say so beside the lane, and a warning names it.
- **A pair's merge** is the merge of the two landed states, which is the same
  as the base plus both lanes. When one landed state already contains the
  other, the merge is that later state itself, and findings are cited at its
  sha. A `conflict` is a text conflict in that merge. "Only together" compares
  that merge with each landed state.
- **A lane the base already contains** (a branch that was merged, or one the
  base has moved past) lands as the base itself. It has no changes of its own,
  so it is warned about like a lane identical to the base.

When every lane already contains the base, which is the usual case for
branches that were just rebased, this is the same as merging the branches
directly, and nothing in the report changes.

## What each verdict means

A pair gets exactly one verdict. When several apply, the first in this list
wins: `conflict`, `breaks-together`, `coupled`, `unproven`, `independent`.
The one exception: a pair with a lane that does not land cleanly on the base
is `unproven` (see above).

| Verdict | Meaning | Evidence |
| --- | --- | --- |
| `conflict` | Git cannot merge the two text changes. | The conflicted paths. Structural merge checks are `unproven`, because no merged state exists. Coupling between the two sides is still reported. |
| `breaks-together` | The merge is clean, and something fails only in it. | An import that resolves on each side but not in the merge, a cycle only the merge has, or a rule that fails only in the merge. Each is cited in the merge commit. With `--prove`, it is also a test run: both sides pass and the merge fails. |
| `coupled` | No break was found, but one side changes a file the other side's code imports, or both sides change the same file. | The import chain, cited at its line, or the shared files (listed as `overlap`; `coupling` holds import links only). Coupled pairs are the ones to merge in order. |
| `unproven` | Something relevant could not be read. | The unread files or scan gaps. Mirofy does not guess that they are fine. |
| `independent` | Nothing above, and nothing relevant is unread. | If a changed file is one no code adapter reads (a README, a data file), it is listed as not read, so you can see what was not checked. |

A gap that the repository's rule file acknowledges, with the path and a reason,
does not make a pair `unproven`. It is still listed, with the reason.

### Hubs, order and notes

- **Hubs.** A file changed by both sides of a pair that was also touched in at
  least 20% of the last 200 commits. Hubs are the files that collide again
  and again, so they are named separately from the pair verdict, as files to
  merge last or give to a single owner.
- **Merge order.** Built only from import links between lanes. A pair coupled
  only by a shared file adds no order constraint. A branch whose
  changes are imported by another goes first. Ties go to the branch with fewer
  changed files, then by name. The verdict does not change the order: a pair
  that conflicts or breaks together is ordered like any other. (In the example
  below, `rename + report` breaks together and the order is still
  `body -> report -> rename`.) A pair that conflicts or breaks together is also marked under the
  order as "merge one, rebase the other, re-run". The exception is a ring:
  lanes that each import what the next one changes cannot be ordered. Mirofy
  then places first the lane with the fewest changed files (then by name) in the
  whole strongly connected group of lanes that wait on one another, and adds an
  `order-cycle` gap. The gap names the ring and ends with "Merge one, rebase the others,
  re-run."
- **Notes.** One short note per lane, at most 130 words, naming the other
  lanes' files this lane imports or that import this lane, with lines. It is
  filled from a fixed template, so the same input gives the same note.

## A worked example

The repository used here is the one the test suite builds
(`packages/conformance/test/helpers/lanes-fixture.mjs`). It has `main` and one
branch per scenario:

- `rename` moves `src/lib/math.js` to `src/lib/arith.js` and updates `src/app.js`.
- `report` adds `src/report.js`, which imports `src/lib/math.js`.
- `body` changes the body of `src/lib/math.js`.

Each branch is correct alone. Together, `report` imports a file `rename` moved.

```
$ mirofy lanes rename report body --base main --ci
lanes over refs, against main (570b198dae80)
  3 lane(s), 3 pair(s): 2 coupled, 1 breaks together
  Each pair was merged in memory, as git would merge it, and the merged state was scanned; nothing was written to any branch, the index or the working tree.

Lanes:
  body  1 file(s)  @7a97a68aa33a
  rename  3 file(s)  @d2d518e1abbe
  report  1 file(s)  @fac9bd16eb6c

Pairs:
  body + rename: coupled
    src/app.js:1 (rename) imports src/lib/arith.js, which body changes (src/app.js:1@db64e84c1ee9)
  body + report: coupled
    src/report.js:1 (report) imports src/lib/math.js, which body changes (src/report.js:1@784bf595ff89)
  rename + report: breaks together
    only together: import of "./lib/math.js" in src/report.js:1 resolves to no file (src/report.js:1@3d296f701265)

Merge order: body -> report -> rename

Notes:
  body: In rename, src/app.js:1 imports src/lib/arith.js, which this lane changes. In report, src/report.js:1 imports src/lib/math.js, which this lane changes.
  rename: src/app.js:1 imports src/lib/arith.js, which body changes.
  report: src/report.js:1 imports src/lib/math.js, which body changes.
```

The real output also lists a `Gaps:` section and a closing paragraph on how the
evidence was read. Both are left out here. The exit code was 1 because of the
`breaks-together` pair.

How to read it:

- `rename + report` is the pair git would merge without complaint. Mirofy built
  that merge (`@3d296f701265`), scanned it, and found the import in
  `src/report.js` line 1 resolves to nothing.
- `body + rename` and `body + report` are `coupled`. `body` changes a file the
  others import, so `body` goes first in the merge order.
- Adding the `conflict` branch (which edits `src/app.js`, like `rename` does)
  makes `conflict + rename` a `conflict`, with the line "unproven: the two sides
  do not merge cleanly, so the merged state was not scanned". Its coupling to
  the other lanes is still reported.

Two branches that edit different lines of a busy file are not a text conflict,
but a file both change links them: the pair is `coupled`, and the file is a hub
when it is also changed often:

```
$ mirofy lanes hub-a hub-b --base main
...
Hubs (changed by several lanes, often changed in recent history):
  CHANGELOG.md  6 commit(s), 60% of recent history  [hub-a, hub-b]
```

## Proof mode

A static finding says the merge looks broken. `--prove` runs a command so you
can see it. It runs your command in a temporary checkout of each side as it
lands on the base and of the merge, then reports pass, fail, timeout or skipped
for each. A lane that does not land cleanly has no state to run, so its side is
`null` in the JSON and reads "not run (does not land on main)" in the views:

```
$ mirofy lanes rename report --base main --prove "node test/run.js"
...
Pairs:
  rename + report: breaks together
    only together: import of "./lib/math.js" in src/report.js:1 resolves to no file (src/report.js:1@3d296f701265)
    proven by running the command: each side passes alone and the merge fails
    proof  A: pass  B: pass  merge: fail

Proof: node test/run.js  timeout 600s
  ran `node test/run.js` in the temporary checkout of d2d518e1abbe for lane rename: pass (exit 0)
  ran `node test/run.js` in the temporary checkout of fac9bd16eb6c for lane report: pass (exit 0)
  ran `node test/run.js` in the temporary checkout of 3d296f701265 for merge of rename + report: fail (exit 1)
```

The JSON report carries the exit code and the last 40 lines of each run's
output. Text and Markdown print those lines for a run that fails, times out or
whose setup fails (collapsed in Markdown). A run that did not happen, because
setup failed or a `--share` link could not be made, is reported with `ran:
false` and a `setup` record (`command`, `ran`, `exitCode`).

A proof checkout is a plain `git worktree` of one commit: no Git LFS content
(pointer files only), no submodules and no untracked files. `durationMs` in the
JSON varies from run to run; it is the only non-deterministic field, and it
appears only with `--prove`.

Flags:

- `--prove "cmd"` is the command to run.
- `--setup "cmd"` runs first in each checkout, for example `npm ci`. If setup
  fails, the command is not run for that state.
- `--share dir` links a directory from your checkout into each temporary one,
  for example `--share node_modules`. It can be repeated.
- `--timeout seconds` stops a run after that long. The default is 600.

### `{tests}`

`{tests}` in `--prove` becomes the test files each side reaches through
imports, found from the files that side changed. Each path is quoted as one
word, so `{tests}` must stand unquoted: write `node test/run.js {tests}`. A
command with `{tests}` inside quotes (`"{tests}"`, or `'{tests}'` on POSIX) is
refused with exit 2 before anything runs, because quotes around it would undo
the quoting of each path and let a hostile file name run commands. `{tests}` in
`--setup` is not expanded; it is passed through literally.

A test is a file whose path matches one of impact's default patterns:
`**/*.test.*`, `**/*.spec.*`, `**/__tests__/**`, `**/test/**`, `**/tests/**`,
`**/spec/**`, `**/test_*.py`, `**/*_test.py`, `**/*_test.go`, `**/*Test.java`,
`**/*Tests.java`, `**/*Test.kt`, `**/*Test.cs`, `**/*Tests.cs`, `**/*_spec.*`,
`**/*_test.ts`, `**/*_test.js`, `**/*_test.rb`, `**/*Test.php`. A repository whose tests
are named otherwise would have every `{tests}` side skipped, so
`--test-pattern glob` (repeatable, the same flag as `mirofy impact`) replaces that
list with your own. The patterns in use are in the JSON report: `testPatterns`
when you pass the flag, and `proof.testPatterns` (defaults included) with
`--prove`, so a short test list can be traced to them.

If a side reaches no test files, that side is reported `skipped`. The command
is never run with an empty list. In the fixture above, no test imports the
changed files, so `--prove "node test/run.js {tests}"` reports all three as
`skipped`. That is why the example runs the whole suite instead.

On Windows, a test path containing `"`, `%`, `!` or a control character is
refused: cmd.exe cannot quote it safely. That side is reported `skipped` with
the reason, and the command is not run for it.

### Safety rules

The short version: Mirofy runs only what you typed, and only away from your
checkout. [SECURITY.md](../SECURITY.md) has the full account, including why
supply-chain scanners flag the shell access. This is what to rely on:

- Only the commands you pass as `--prove` and `--setup` run. Mirofy never
  guesses `npm test`.
- They run in temporary checkouts, never in your working tree. The checkouts
  are removed afterwards, including when a run fails or times out.
- `--share` directories are linked into each checkout and unlinked before the
  checkout is removed. Removal never deletes through a link. If a link cannot
  be removed, the checkout is left where it is and a warning says so, rather
  than risk deleting your shared directory.
- The repository being tested may be untrusted. The `{tests}` paths come from
  it, which is why they are quoted or refused as described above. Your own
  command is not sandboxed: it runs with your shell and environment, so run
  Proof only on code you would be willing to run.

## The map

`mirofy lanes feature-a feature-b --base main --format html` writes one page
with no network access and one inline script (the theme toggle). The diagram is
the architecture of the **base**, not of any merge. Under it are the pairs
table (verdict, why, cited links, conflicts, the Proof matrix when `--prove`
ran), notes, merge order, hub files, gaps, unproven reasons and warnings. The
JSON report is unchanged.

When `--prove` ran, a Proof section follows the pairs table. It states the
command, the setup, the directories shared into each checkout and the timeout.
Then, for each run, it names the side or the merge, the command as it ran, the
setup's exit code, the checkout and commit, the outcome and the exit code, and
the last lines of the run's output in a collapsed block.

On a scopes page, nothing is merged, so a pair with nothing in its Why cell
says "no import links them at the base" (or that an import does, for a coupled
pair). It never says "nothing fails only together".

`--lang` translates the page's own words. Text that comes from the report
(the merge-checks line, the claim, the notes, and the reasons given for gaps,
unproven pairs and conflicts) is data and stays as the engine wrote it, in
English, as delta's gap messages do.

**What is drawn.** The components the lanes change, plus their direct
neighbours, up to `--budget` (default 24, at least 2). Changed components
come first; neighbours fill the space left; external packages are never
neighbours. Scopes (`--scope`) are drawn from the base too.

**The marks.** Never colour alone.

- Each lane is a letter (A, B, C ... in the order you gave the refs), an outline
  style and a badge shape. With more than four lanes, colours repeat, so E to H
  reuse A to D's colours with a dashed outline and a square badge; the letter is
  the identity.
- A component two or more lanes change is a collision: a `×` glyph, a
  dash-dot outline and the words "collision" in its accessible name.
- An import link between two lanes is drawn on the base relationship it runs
  along: a dotted path with a lettered badge at its midpoint.

**Changed but not on the diagram.** Every changed file the diagram does not
show is listed with its lane and a reason: `no-component` (no component owns
it, such as a README at the root; it is never guessed onto one),
`not-in-base` (no component of the base owns the file; the component that does
exists only on the lane) or `budget` (over `--budget`). Coupling links that
cannot be placed on a relationship are listed too, as `same-component`,
`no-relationship`, `no-component`, `not-in-base` or `budget`. The page shows
each reason as a sentence, not as its code. If no lane changes a component,
the page still holds every table and says why there is no diagram.

A signal (Ctrl-C, SIGTERM) that arrives while the page is built, the diagram
render included, removes the scratch directory, writes no page and exits as an
interruption (130 or 143). `--out` naming a directory is refused.

## Over MCP

The MCP server offers two tools, `lanes` (`refs`, optional `base` and
`testPatterns`) and `lanes_plan` (`scopes`: lane name to globs, optional
`base` and `testPatterns`). Both are structural only: they never run a
command, and they have no `prove`, `setup` or `share` argument. A command an
agent sends is not one you typed, and `--prove` runs a command with your shell
and environment. A glob longer than 512 characters, in `scopes` or
`testPatterns`, is refused, as it is by `mirofy lanes` (exit 2). Globs are
matched without backtracking, so no glob an agent sends can stall the server.

The answer is text (the report as `mirofy lanes` prints it, plus warnings, a
count of unproven pairs and a line saying no command was run), followed by the
JSON report as a second text item. A host with no repository access answers
that it has none.

When an agent needs a pair proved, it should ask you to run
`mirofy lanes <refs> --prove "<command>"` in a terminal and read the result
afterwards.

## Limits

- **Imports, not calls.** Coupling is import reachability. Mirofy does not read
  a call graph, and it does not decide whether the code still behaves the same.
  A pair that shares a function's behaviour but no import is not flagged. That
  is what `--prove` is for.
- **A text conflict means no merge.** Structural checks on the merge are
  `unproven` for that pair. Coupling between the two sides is still reported.
  The same holds for every pair of a lane that does not land cleanly on the
  base.
- **`independent` is narrow.** It means no file is changed by both lanes, no
  import links them, and nothing relevant was left unread. It does not mean the changes are unrelated.
- **Files no adapter reads.** READMEs, data and configuration hold no imports.
  They are listed as not read. A program that reads them at run time is not
  seen.
- **Replay, first results.** [docs/replay.md](replay.md) rebuilds 81 concurrent
  pull-request pairs from three real projects. A same-file check flagged 8
  pairs and Lanes 28. Of the 8 pairs reworked afterwards, the same-file check
  flagged 5 and Lanes 8. Lanes flagged 20 pairs the same-file check missed: 3
  were reworked (all in one project, all by one follow-up commit) and 17 were
  not. That is three cases, not a rate. 26 pairs were `unproven`. The tests of
  those projects were not run.
