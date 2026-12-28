# mirofy receipt and mirofy claims

A change is easy to describe and hard to check. "I only touched the math
helpers" says nothing about what imports them, which architecture rule the edit
crossed, or whether the statement a reviewer is about to trust is true.

Two commands answer that from the code, with no model and no score:

- `mirofy claims` checks statements you write down, as JSON, against the scan.
  Each is `pass`, `fail` or `unproven`.
- `mirofy receipt` writes one receipt for one change: what the architecture
  shows differently, what the change reaches by imports, which rules it crossed,
  what your claims say at the head, and, only when you ask, the outcome of your
  own command on both sides.

Every item is cited `path:line@sha`. A receipt is import reachability, not
behaviour: it is not a risk score, not a merge recommendation and not a claim
that the change is safe.

- [Claims](#claims)
- [The receipt](#the-receipt)
- [Proof](#proof)
- [Over MCP](#over-mcp)
- [Hook recipes](#hook-recipes)

## Claims

A claims file is JSON: an object with a `claims` array, or a bare array.

```json
{
  "schemaVersion": 1,
  "claims": [
    { "kind": "imports", "from": "src/app", "to": "src/lib" },
    { "kind": "no-path", "from": "src/ui", "to": "src/db" },
    { "kind": "no-cycle" },
    { "kind": "route-exists", "method": "GET", "path": "/users/:id" },
    { "kind": "uses-package", "package": "lodash", "from": "src/ui" },
    { "kind": "service-exists", "service": "web" }
  ]
}
```

```bash
mirofy claims claims.json                 # report, exit 0
mirofy claims claims.json --ci            # exit 1 on a failed or an unproven claim
mirofy claims - --format markdown < claims.json
```

`mirofy claims <file.json|-> [--model scan/model.json] [--graph scan/evidence-graph.json] [--rules architecture-rules.json] [--json | --format text|json|markdown] [--ci] [--allow-unproven]`
(`--json` is `--format json`).
reads the scan `mirofy map` wrote (`./scan` by default). The evidence graph is
required: a claim is answered from its facts and gaps, and without a graph a
missing import and an unread one look the same. The rule file is read only for
its `acknowledgedGaps`.

The file is read strictly. At most 200 claims; every string at most 512
characters with no control character; an unknown field or kind is refused
(`form` for `from`, `__proto__`). An `id` is optional: without one Mirofy
derives it from what the claim says (`imports:src/app->src/lib`,
`route-exists:GET /users/:id`, `no-cycle:*`), and a duplicate gets `#2`. Two
ids you wrote that collide are refused.

### Kinds

Three outcomes, and unproven is never counted as passing. A gap is a file the
scan could not read or an import it could not resolve; only a gap that could
hide an import, in a file the claim is about, holds a claim back.

**Files no reader reads.** A source file no import reader opens (a `.vue`,
`.svelte`, `.mdx`, `.lua` or `.sh` file, a notebook, an extension Mirofy
does not know, a script with no extension such as `bin/www`, or any file
under a dot directory the scanner skips, such as `.storybook/main.js`) is
such a gap: what it imports is not known. It holds back an `imports` claim
from a `file:` endpoint that matches it, a `path-exists` or `no-path` walk
from a `file:` end that reaches it (by an import into it, or as a file of
either end), and a `uses-package` claim whose scope holds it. Between
components, a `path-exists`, `no-path` or `no-cycle` claim is held back by
such source (`.vue`, `.svelte`, `.astro`, `.mdx` and the like), and by an
import the scan could not resolve (`@/lib/x`, `~/lib/x`, `#lib/x`), only in a
component the tail reaches over the model, the tail included (for `no-cycle`,
what `among` reaches): a hidden import can only add an edge out of a
component already reached, so one anywhere else changes nothing. In a `file:` scope every such file
counts but a shell script; over a component or the whole repository only
source in a language that imports packages counts (`.vue`, `.svelte`,
`.astro`, `.mdx`, notebooks and the like), so a script or a dot-directory
config file there does not. Each such answer is `unproven` and names the
files, never a fail. Stylesheets, images, fonts, data and documents (`.css`,
`.scss`, `.svg`, `.png`, `.json`, `.yaml`, `.md`, `.html`, `.wasm`,
`.map`, lock files and the like), dot files with no extension (`.gitignore`,
`.npmrc`) and a short list of names with no extension that hold no code
(`LICENSE`, `README`, `CHANGELOG`, `NOTICE`, `Dockerfile`, `Makefile`,
`Procfile` and the like) hold no import a reader models: they count as read,
importing nothing, so a script importing its own stylesheet does not hold a
walk back. In a receipt "read" means analysed by the head's own scan;
`mirofy claims` and `check_claims` go by the file's name.

| kind | fields | pass | fail | unproven |
|---|---|---|---|---|
| `imports` | `from`, `to` | an import statement from a `from` file or component to a `to` one; every line cited | none found, and no gap could hide one | none found, but a gap in a `from` file could hide one |
| `depends-on` | `from`, `to` | a model relationship `from -> to` of any provenance (imports, Compose `depends_on`, authored), cited by its evidence | none, no gap could hide one | as `imports` |
| `path-exists` | `from`, `to`, optional `maxHops` 1..64 | a directed path in the model: the chain of ids and each hop's first citation; with a `file:` endpoint, a path by imports file by file, each hop's import line cited | no path (within `maxHops`), and no gap that could hide an import in a file a component owns (with a `file:` endpoint: in a file the walk reaches) | otherwise |
| `no-path` | `from`, `to` | no path from any `from` to any `to`, and no such gap | a path exists: the cited chain | none found, but such a gap exists |
| `no-cycle` | optional `among` (default `*`) | no import cycle among those components, and no such gap | a cycle: its members, the cycle, the cited sites | the rule could not be settled |
| `route-exists` | `path` (starts with `/`), optional `method` | a registration with that path and method (a registered `ALL` or `ANY` answers any method), cited | **never** | not found; the reason names what the route reader cannot see |
| `uses-package` | `package`, optional `from` | an import of the package or `package/...` from a file in scope, line cited, and the specifier the scan recorded | none in scope, and no gap could hide one (never for a Python or Ruby name: see below) | as `imports` |
| `service-exists` | `service` | the Compose declaration, `file:line@commit` | not declared, every Compose file in the tree was read and none has a gap | a Compose file was not read, a Compose gap (a second YAML document in one file is one), or the file list is unknown |
| `calls` | `from`, `to` (free text) | **never** | **never** | **always** |

A pass that rests on a gap someone acknowledged with a written reason (in the
rule file's `acknowledgedGaps`) says so.

A `depends-on`, `path-exists` or `no-path` claim between Compose services is
also held back by a gap in a Compose file, though no component owns that file.

**Package names.** A Python or Ruby reader records what the code imports or
requires (`yaml`, `active_support`), not the name it is installed as
(`pyyaml`, `activesupport`), and the two often differ. A `uses-package` for a
name those readers did not record is `unproven` with that reason, as for Java
and PHP, never a fail, when the claim's scope holds a Python or Ruby file that
imports a package and the name could be a distribution or gem name. A file
importing only Python's standard library imports no distribution, and a name
no distribution can have (`@vue/reactivity`, `lodash/fp`, `com.example:lib`)
is compared as written. So one Python script with a third-party import makes
a repository-wide `uses-package moment` unproven; scope the claim with
`from` (a component or a `file:` glob without the script) for a definite
answer.

### Endpoints and globs

An endpoint is a component selector exactly as `mirofy assert` reads it (an
exact id, `kind:module`, `label:text` for a label containing it, `*`) or `file:<path-or-glob>`. A
`file:` glob is compiled by the same non-backtracking matcher as `impact`, and
backslashes read as `/`, so `file:src\lib\*.js` works on Windows. A set of
components means "some member" for `imports`, `depends-on` and `path-exists`,
and "no member" for `no-path`.

**`path-exists` and `no-path` with a `file:` end** walk the imports file by
file, from every file of `from` at once, and never fall back to components:
in a one-package repository every file is one component, so a component-level
answer would say both "there is a path" and "there is none". A file endpoint
on one side and a component on the other means the component's files. The
answer is the shortest chain, each hop's import line cited; a gap that could
hide an import in a file the walk reaches (or one with no path) holds a "no
path" back as `unproven`. A component on both ends keeps the component-level
answer.

### A claim about nothing is an error

If a selector or a `file:` endpoint matches nothing, the whole set is rejected
(exit 2, `isError` over MCP), naming the claim's index and id. A typo'd
component, or a module renamed last week, must never pass: `no-path payments ->
db` with no `payments` would hold forever. A missing route, package or service
is different: that is what those claims are about, and they answer pass, fail
or unproven.

### Why `calls` is never checked

Mirofy reads imports, routes, packages and Compose services. It has no call
graph. Answering "A calls B" from an import would report a guess as a fact, so
the claim is accepted and always `unproven`, with the reason saying so. Ask
`imports` or `depends-on` for what the code can show.

### Why `route-exists` never fails

The route reader knows six receivers (`app`, `router`, `server`, `api`,
`fastify`, `express`) and Next.js route files, and it does not compose mount
prefixes. A route it did not read can still be registered, so absence is not
evidence. The answer lists the limits, offers as `candidates` the registrations
that could be the route under a mount prefix (`GET /users/:id` for `GET
/api/users/:id`) and the same path under other methods, and names the route
gaps. A gate still fails on the `unproven`.

### The gate

`mirofy claims` reports and exits 0. With `--ci` it exits 1 on a failed claim
and on an unproven one unless `--allow-unproven` (a failure is never forgiven
by that flag). It exits 2 on input it cannot read, an unknown flag, or a claim
naming nothing.

## The receipt

```bash
mirofy receipt                                         # the working tree against HEAD, as text
mirofy receipt --staged                                # the index against HEAD
mirofy receipt --range main..HEAD --format markdown    # a pull-request description
mirofy receipt --range main..HEAD --claims claims.json --ci
mirofy receipt --range main..HEAD --format html --out receipt.html
```

The change is one of three:

| mode | what it compares |
|---|---|
| default | the working tree against HEAD; untracked files that are not ignored are in the change and flagged `untracked` |
| `--staged` | the index against HEAD |
| `--range a..b` (or `a...b`, the same) | from the merge base of `a` and `b` to `b`, as `mirofy impact --base a --head b` |

`--staged` with `--range` is refused. A file the receipt itself writes
(`--out`) is never part of the change it describes, even when the last run left
it in the repository.

### One scan per side

Each side of the change is scanned once. The architecture delta is computed
from the two models the reach analysis already derives, not from two more
scans. A change with no changed file reuses the head as its base, so the
receipt says nothing changed. Citations are pinned to the side's label: a sha,
`index` or `working-tree`; links to a forge's blobs appear only when the head
is a commit.

### Rules crossed

The head's rule file (`architecture-rules.json`, or `--rules path`) is judged
on both sides. A rule is **crossed** when its outcome got worse (pass to fail,
pass to unproven, unproven to fail) or the head has a violation the base did
not, or had smaller (more imports along a forbidden pair, a higher fan-in or
fan-out): those violations are listed with their sites, a grown one with its
size at the base ("7 imports, 2 at the base"). A rule that got better is
listed as improved. A baseline marks a grown violation `updated`, not
accepted, as `mirofy assert --baseline` does.

**The baseline.** The `architecture-baseline.json` beside the head's rule file
is applied automatically when it exists, and every format names the file it
applied (or says none was). A violation the baseline accepts is still listed,
marked `unchanged`. `--baseline file` reads a baseline from your disk instead;
`--no-baseline` turns it off. This differs from `mirofy assert`, which applies a
baseline only when given one: the receipt prints the file it used in its own
output, so an acceptance is visible where it is read. `--baseline` with no rule
file at the head is said not to have been applied.

**A change that edits its own gate.** The rule file and the baseline beside it
are compared between the base and the head, as git holds them at each side
(and the working tree for a working-tree change), for any file in the
repository: an absolute `--rules`, or one above the directory the receipt runs
in, included. A file git ignores is in no commit and not in the change set,
so it is read the same on both sides and never counts as changed. Every format
warns when the change adds, edits or removes either. `--ci` stops on three of them
unless `--allow-gate-changes`, since each lets a change pass the gate by
editing what defines it:

- the base had a rule file and the head has none;
- a rule id at the base is gone at the head (or the base's rule file cannot be
  read, so that cannot be told);
- the baseline that judges the change is added, edited or removed by it: the
  default one beside the rules, or a `--baseline` file inside the repository
  that the change touches (named in any spelling: relative, absolute, another
  case on Windows).

A `--baseline` from outside the change, or one in the repository the change
leaves alone, judges it instead: an edit to the default one is then only
named. A change that adds the rule file where the base had none (adopting
rules, with the baseline `assert --update-baseline` wrote for them) had no gate
to switch off: it is named, and does not stop `--ci`. Over MCP the receipt
has no `--ci` and no such allowance: it reports the same warnings and the
same `gateChanges` in its JSON.

A rule whose selector matches nothing at the head, but evaluated at the base,
is crossed with "the rule no longer applies at the head": the change removed
what the rule names, and no baseline can accept that. A rule that did not
apply at the base but does at the head is `unchanged` with a note, never
counted as improved. Any other rule the receipt cannot evaluate (an unknown
kind, a selector that matches nothing at either side) is refused naming it, as
`assert` refuses it.

### Claims at the head

Claims (`--claims file|-`) are checked at the head only, with the same engine
as `mirofy claims`, in the head's own scan.

### Formats

- `text` (default) prints the two sides, the delta with each change's first
  citation, the reach, the rules crossed, the claims, Proof and the gaps; each
  list is cut at `--top` (default 40) with how many more there are.
- `json` is the receipt, schema `change-receipt`, for tools.
- `markdown` starts with `<!-- mirofy:receipt -->` and is a pull-request
  description. It is re-rendered with shorter lists until it fits 60,000
  characters, writes outcomes as a glyph and a word (`✓ pass`, `✗ fail`,
  `? unproven`), and escapes everything a repository or a claim supplied (no raw
  HTML, mentions broken, pipes escaped).
- `html` writes one offline page (default `receipt.html`): the delta drawn as
  `mirofy delta` draws it, then the changes, the reach, the rules, the claims,
  Proof when it ran, the gaps, the warnings and the commits, in any of the 12
  locales. `--out`, `--budget`, `--theme` and `--lang` apply only with
  `--format html`; any of them without it exits 2.

Every format is the same bytes for the same inputs. Proof durations appear only
in JSON.

### The gate: `--ci`

Without `--ci` the receipt reports and exits 0. With `--ci` it exits 1, and
prints each reason to stderr, when:

- a claim fails;
- a claim is unproven, unless `--allow-unproven`;
- a crossed rule has a **new** or grown violation, one the baseline does not accept;
- a rule crossed into fail with no violation listed;
- a rule crossed into unproven, unless `--allow-unproven`;
- a rule no longer applies at the head (always: nothing can accept that);
- the change edits its own gate (above), unless `--allow-gate-changes`;
- with `--prove`, the head run failed, timed out or its setup failed (always);
- with `--prove`, the head gave no result (no snapshot could be made, or a
  test path the shell cannot take safely), unless `--allow-unproven`: the
  check you asked for never ran there, and that is not a pass.

A head run skipped because the change reaches no test file (a `{tests}`
command on a docs-only change) does not fail the gate: there was nothing to
run, it is reported as skipped with that reason, and the claims and rules
still gate. A base side that did not complete while the head passed does not
fail it either: the check held at the head.

Exit 2 is input the command cannot read: an unknown flag, `--staged` with
`--range`, `--baseline` with `--no-baseline`, `--setup`, `--share` or
`--timeout` without `--prove`, a claim naming nothing, a rule it cannot
evaluate.

## Proof

Proof is opt-in and **CLI only**. A receipt without `--prove` runs no command,
and says so.

```bash
mirofy receipt --range main..HEAD --prove "npm test" --setup "npm ci" --share node_modules --timeout 900
```

`--prove "cmd"` runs your command on the base (HEAD, or the range's merge base)
and on the head (the range's head, or a snapshot of the index or working tree),
each in its own temporary checkout. `--setup`, `--share dir` and `--timeout
seconds` (default 600) are the flags `mirofy lanes` takes, validated the same
way before anything is scanned. `{tests}` in the command is replaced with the
tests the change reaches (at the base, those that exist there). There is no
config file and no inferred command: only what you typed runs. The command's
output names the temporary checkout `<checkout>`, never its path, and
Markdown shows the output of runs that did not pass.

**The snapshot.** An uncommitted change has no commit to check out, so Mirofy
makes one: a copy of the index in a temporary file, `git add -A` into the copy,
`git write-tree`, and `git commit-tree` on top of HEAD with a fixed identity
and 1970 dates. The commit is dangling: no branch, tag or ref names it, and
your index, working tree, refs and `git worktree list` are byte for byte as
they were. The same state on the same HEAD gives the same sha. Hooks are off
while it is made. Because it is built the way `git add -A` builds a commit,
**ignored files are not in it**: a run that needs `node_modules` or a build
output must `--share` them (or `--setup` rebuild them). A change mid-merge has
no tree to snapshot: Proof is `not-run` with the reason, and the receipt is
still written.

**Verdicts.** The verdict compares two completed runs only.

| verdict | meaning |
|---|---|
| `pass` | the command passes on both sides |
| `fixed` | it fails at the base and passes at the head |
| `broken-by-change` | it passes at the base and fails at the head |
| `failing-before-and-after` | it fails on both sides |
| `not-run` | a side was skipped, its setup failed or it timed out: the two cannot be compared, and the reason names the side |

The verdict is the outcome of your command, nothing more: not a statement that
the change is safe.

## Over MCP

Two tools give an agent the structural answer.

- `check_claims` takes a `claims` array (1 to 200) and answers from the
  session's model and graph, the `acknowledgedGaps` in the session's rules and
  the repository's file list. Over MCP an unproven claim is never tolerated.
- `receipt` takes `staged`, `range`, `claims`, `format` (`text` or `markdown`),
  `top` and `testPatterns`, and answers the same receipt `mirofy receipt`
  prints, its warnings and `gateChanges` included. It has no gate of its own,
  so it takes no `allowGateChanges`: an agent reads a change that edits its own
  gate as the warning says. Over MCP it caps the walk at 2,000 files and writes no file.

Both answer text, then the JSON as a second text item.

**No command, ever.** `prove`, `setup`, `share`, `timeout` and `command` are
refused before the host is called, as `lanes` refuses them, and the host forces
Proof off. A command an agent sends is not one you typed, and a prompt-injected
instruction in a file the agent read could send one; the only command that runs
is one you typed in a terminal. The receipt's last line says no command was run
and how to run Proof.

**Asking the user for `--prove`.** When Proof would help, an agent says so in
words and gives the exact line to run, for example: "The receipt reaches 3
tests. To run them on both sides, run `mirofy receipt --prove "npm test"` in a
terminal and tell me the verdict." It does not run the command itself.

## Hook recipes

Both recipes write the receipt where the next turn can read it. A file named
`.mirofy-receipt.md` inside the repository would itself be an untracked file
and so part of the change the next receipt describes; add it to `.gitignore`
(or write it outside the tree).

```gitignore
.mirofy-receipt.md
```

### An agent's end-of-turn hook

Run once at the end of each turn:

```bash
npx mirofy-cli receipt --format markdown > .mirofy-receipt.md
```

For an agent whose end-of-turn hooks live in a settings file, the entry is a
command hook on the stop event:

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "npx mirofy-cli receipt --format markdown > .mirofy-receipt.md" }] }
    ]
  }
}
```

A variant that also checks claims and gates:

```bash
npx mirofy-cli receipt --claims claims.json --ci --format markdown > .mirofy-receipt.md
```

**Warning:** a hook that exits non-zero may hand its output back to the agent,
which then tries again and trips the hook again. Use `--ci` in an end-of-turn
hook only with a bounded retry (a counter file, or a limit of two or three
attempts), or the loop does not end.

### A pre-push hook

`.git/hooks/pre-push`, executable:

```sh
#!/bin/sh
exec npx mirofy-cli receipt --range @{u}..HEAD --ci
```

It checks the commits about to be pushed against the branch's upstream and
blocks the push on any reason listed under [the gate](#the-gate---ci). A branch
with no upstream has no `@{u}`; give the range explicitly there.

### A CI step

A step that writes the Markdown into the pull-request description (on GitHub,
for example):

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
- run: npx mirofy-cli receipt --range origin/${{ github.base_ref }}...HEAD --claims claims.json --format markdown > receipt.md
- run: gh pr edit ${{ github.event.pull_request.number }} --body-file receipt.md
  env: { GH_TOKEN: "${{ github.token }}" }
```

Fetch the full history (`fetch-depth: 0`): the range needs a merge base. Add
`--ci` as a separate step after the description is written, so a failing gate
does not stop the receipt from being posted.
