# mirofy scent

A change that was reverted is worth knowing about before the same files are
edited again, and it is easy to miss: the revert is one commit among many.
`mirofy scent` leaves a **mark** on each file of a reverted change. The mark
names the two commits that justify it, and it fades with time.

Phase 1 reads reverts only; hooks come later. No benefit is claimed: nothing
here has been shown to change how a coding agent or a person works, and nothing
will be claimed until a paired study (the same tasks with and without the
marks) has been run and reported.

```
mirofy scent backfill [directory] [--since spec] [--json]
mirofy scent tidy     [directory] [--now iso] [--json]
mirofy scent --why <path> [directory] [--now iso] [--no-spread]
             [--format text|markdown|json] [--json]
```

## What a mark is

One line in the store: a path, a time, a deposit, a half-life, and the two
commits that are its evidence. The fields are `v`, `kind` (`alarm`), `source`
(`revert`), `path`, `t` (the reverting commit's committer time), `deposit` (1),
`halfLife` in milliseconds, and `evidence` (`reverted` and `revert`, both full
40-character shas). A line is at most 1024 bytes.

A mark is a fact about history, not a judgement about the file or about anyone.

**Never stored:** commit messages, file contents, commands, prompts, author
names or addresses.

## Where the marks live

`<git-common-dir>/mirofy/scent.jsonl`, normally `.git/mirofy/scent.jsonl`. It
is one append-only file of JSON lines that every linked worktree of the
repository shares. It is inside the git directory, so it is never committed,
pushed or cloned: each machine builds its own with `backfill`.

`backfill` and `tidy` are the only commands that write it. They take turns
through `scent.lock` beside it: a writer retries for 2 seconds, then stops with
an error; a lock older than 60 seconds is treated as stale and taken over.

## Strength

```
strength = deposit × 0.5 ^ ((now − t) / half_life)
```

The half-life of a revert alarm is **30 days**. It is a starting value, not a
measured one. A mark is 1.00 on the day of the revert, 0.50 after 30 days and
0.25 after 60. Below **0.05** (after about 130 days) it is no longer shown,
and `tidy` removes it. A `now` earlier than the mark counts as age zero.

`--now <ISO time>` fixes the clock for `--why` and `tidy`, so the same store
gives the same output. A time needs a zone (`2027-07-02T09:00:00Z` or
`…+01:00`); a date alone (`2027-07-02`) is midnight UTC.

## Spread to importers

A mark on a file also reaches the files that **import** it, at half its
strength, one hop only. If `session.js` imports `token.js`, a mark on
`token.js` shows on `session.js`; a mark on `session.js` does not show on
`token.js`.

The imports come from a scan of the working tree, so they are as good as the
[scan](../README.md#what-it-reads): what it cannot resolve does not spread. A Go
import names a package and cites one file of it, so only that file's marks
spread. The scan runs only when the store holds a mark; `--no-spread` skips it
and shows direct marks alone.

## Backfill

`mirofy scent backfill` reads the history reachable from `HEAD` and appends an
alarm for every file of every reverted change.

- **What counts as a revert:** a commit whose message has the line
  `This reverts commit <40-hex sha>.`, which `git revert` writes. A revert of a
  revert counts like any other. A subject saying "revert" with no sha is not
  evidence and is not read.
- **Which files:** those the reverted commit changed against its parent, under
  the names that commit gave them. A rename marks both the old and the new name,
  since reverting it restores the old one. Later renames are not followed.
- **Window:** `--since` takes `all`, `<n>.days`, `<n>.weeks`, `<n>.months`,
  `<n>.years` or an ISO date; the default is `12.months`. It applies to the
  reverting commit and is counted back from `HEAD`'s committer date, not from
  today.
- **Repeatable:** a mark is identified by its kind, source, path and reverting
  commit. Running backfill again adds only what is missing. A mark that `tidy`
  removed is added again if its revert is still in the window; it is below 0.05,
  so `--why` does not show it.

## Gaps

What could not be read is named, never skipped in silence.

`backfill` prints these and does not store them:

- the reverted commit is not in this repository's history;
- the reverted commit is a merge, which has no single change set;
- the reverted commit is at a shallow clone's boundary, or has no parent in a
  shallow clone whose boundary list cannot be read, so what it changed is
  unknown;
- git could not list the commit's files, or a file name cannot be stored.

`--why` reports these:

- a line of the store that cannot be read (too long, not JSON, or not a mark);
  `tidy` drops it;
- records from a newer Mirofy (a version, kind or source this one does not
  know), reported once however many there are; `tidy` keeps those lines as they
  are and does not count them;
- a path outside the repository;
- the scan for imports failed, in which case only direct marks are shown.

## Reading the marks

```console
$ mirofy scent backfill
scent backfill: added 1, already 0, gaps 0 (<git-common-dir>/mirofy/scent.jsonl)
```

Each line gives the strength, the kind, the file, the reverting and reverted
commits, the age in whole days and, for a mark that spread, the import it came
through:

```console
$ mirofy scent --why src/token.js
src/token.js
0.53  alarm  src/token.js  reverted in 914f9f3 (reverts 4fee93b), 27 days ago

$ mirofy scent --why src/session.js
src/session.js
0.26  alarm  src/session.js  reverted in 914f9f3 (reverts 4fee93b), 27 days ago, through an import of src/token.js
```

`--why` may be given more than once; a path is taken from the directory the
command is run in. It never writes, and it does not backfill: with an empty
store it says `no marks on <path>`. Text and Markdown show at most eight marks
for a path and count the rest; `--format json` carries every mark, with full
shas.

## Over MCP

The `scent_smell` tool of `mirofy mcp` gives the same answer, as text with the
JSON beside it. It takes `paths` (1 to 50, relative to the repository top, with
no `..` segment) and `spread` (default `true`). It reads only: it never writes,
backfills or runs a command. Run `mirofy scent backfill` first. As for the other
tools, the server starts only once the repository has been mapped
(`mirofy map . out.html --out ./scan`).

## Exit codes

0 when the command ran, whether or not there are marks or gaps. 2 when it could
not: bad arguments, not a git repository, or a lock it could not take. Scent
never gates a build.
