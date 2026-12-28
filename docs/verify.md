# mirofy verify

A diagram in a README says `web --> api`. `mirofy verify` reads that arrow as a
claim, "web depends on api", and looks for a path of imports or model
relationships in the code that makes it true. Every arrow gets a verdict, and
every verdict is cited: the code side as `path:line@sha`, the diagram side as
`file:line`. No model and no network are involved, and nothing is run: the
files are read, and git is asked for the HEAD commit and the working-tree
state.

```
mirofy verify <diagram.md|diagram.mmd> [directory]
              [--repo path] [--model scan/model.json --graph scan/evidence-graph.json]
              [--rules path] [--mapping mirofy-verify.json] [--depth 1]
              [--format text|json|markdown|mermaid] [--block n]
              [--out file] [--badge file.svg] [--json] [--ci]
```

- `directory` (or `--repo path`, the same thing; give one) is the project to
  check against. It defaults to the working directory and must be a git
  repository with a commit, or the command exits 2 and says so.
- The working tree is scanned in place, so a diagram is checked against the
  code in front of its reader, not against the last commit.
- `--model` and `--graph` (both or neither) check against a scan you already
  have, as `mirofy claims` does, instead of scanning the directory.
- `--rules` names the rule file whose `acknowledgedGaps` apply. The default is
  `architecture-rules.json` in the directory.

## What it reads

- A Markdown file (`.md`, `.markdown`, `.mdx`): every fenced block (backticks
  or `~~~`, at most three spaces of indent) whose info string starts with
  `mermaid`, in any case. Each block is verified on its own and reported with
  the file line it starts on, so an arrow is cited as `docs/architecture.md:9`.
- A `.mmd` or `.mermaid` file: one block, from line 1.
- Any other extension, and a file with no mermaid block, exit 2.
- Leading YAML front matter is blanked and line numbers are kept.
- A fence that is never closed is read to the end of the file, and the report
  carries a file gap saying so.
- A mermaid fence inside a block quote (`` > ```mermaid ``), or indented four
  spaces or more (as in a list item), is not read. Each one is a file gap
  naming its line, so the status cannot be `matches`; with no other block the
  command exits 2 and lists those lines.
- Only `flowchart` and `graph` diagrams are checked. A sequence, state or other
  diagram in the same file is listed as `not checkable` and checks nothing.
- Lines the reader cannot turn into a box or a link are listed as unread with
  their line number, never dropped. That includes `--x` and `--o` links, a
  node id holding a space (`a b --> c`, `x --> evil stuff["y"]`), and text
  after the `}` that closes an `accDescr { … }` block.
- A statement may end with one `;` (`graph TD;`, `A-->B;`), as Mermaid allows.
- `&` groups are bounded: a line that would draw more than 1,000 links, and
  every line with a link once a block holds 20,000, is listed as unread with
  the reason.
- Display lines are styling, not claims, and are counted rather than listed as
  unread: `style`, `classDef`, `class`, `linkStyle`, `click`, `accTitle`,
  `accDescr`, and a multi-line `accDescr { … }` from its opener to its closer.
  They are not redrawn.

## Arrows are dependency claims

`A --> B` reads "the box at A depends on the box at B": imports, or
relationships in the model, lead from the code under A to the code under B.
That holds for `-->`, `-.->`, `==>` at any length, and for the labelled forms
`-- text -->`, `-. text .->`, `== text ==>` and `-->|text|`. Labels are kept
for display only and never change a verdict.

- **Direction counts.** `B --> A` is a different claim from `A --> B`.
- **Undirected links** (`---`, `-.-`, `===`, `~~~`) and **bidirectional** ones
  (`<-->`, `<-.->`, `<==>`) state no direction. They are listed as
  `not a dependency arrow`, never judged and never counted as passing.
- **Boxes mapped to `null`** (see below) are outside the code. Their arrows are
  listed as `outside the code`, not judged and not counted as unproven.
- `--depth n` (a whole number from 1 to 64, default 1) is how many hops an
  arrow may span and still be proven.

## Matching boxes to code

Each box is matched to a component of the scan by the first rule that finds
anything:

1. **The mapping file**, `mirofy-verify.json`. An explicit statement beats an
   inferred one.
2. **Exact component id** (`src/store`, `@acme/api`).
3. **Normalised name.** NFKC, lower case, a leading `@scope/` dropped, every
   whitespace character and each of `_ - . / : \` removed, then one trailing
   `s` dropped when more than three characters remain. Both sides are
   normalised alike, so the box `Stores` matches the component `src/store`,
   and `Auth Service` matches `auth-service`. A box is compared by its node id
   and its label; a component by its labels, its id and the last `/` segment
   of its id.
4. **Path segment.** The box's normalised names against each normalised
   segment of the component's directory.

External components take part: a box `React` can match `node:react`.

The first rule that yields any component decides. Two or more distinct
components by that rule make the box `ambiguous`, and every candidate is
listed, sorted. None by any rule is `unmatched`. Nothing guesses between
candidates, because a wrong guess turns an arrow into a verdict about the
wrong module. Name the one you mean in the mapping file.

### The mapping file

```json
{
  "schemaVersion": 1,
  "boxes": {
    "util": "src/util",
    "Browser": null
  }
}
```

A key applies to the box whose Mermaid node id equals it, otherwise to the box
whose label equals it (exact, case-sensitive). The value is a component id, or
`null` to say the box is not code. The file is read from
`<directory>/mirofy-verify.json` when it exists; `--mapping file` names another.

A stale mapping fails loudly rather than being ignored: an unknown field, a
`schemaVersion` other than 1, a value that is neither a string nor `null`, or a
component id the model does not hold is an error naming the key, and the
command exits 2.

## Verdicts

| Verdict | Reason | Meaning |
|---|---|---|
| proven | `path` | A path of imports or model relationships runs from tail to head within `--depth`. The chain, the hop count and one citation per hop are given. |
| contradicted | `no-path` | Both boxes match a component, no path exists at any length, and no unread file could hide one. When a path runs the other way, it is shown with its citations as `reversed`, since the arrow may be drawn backwards. A contradiction that rests on `acknowledgedGaps` from the rule file says how many. |
| unproven | `unmatched` | A box matches no component. |
| unproven | `ambiguous` | A box matches several components; each is listed. |
| unproven | `same-component` | Both boxes match one component, so there is no dependency between them to check. |
| unproven | `indirect` | A path exists, but longer than `--depth`. The chain and citations are given. It is never contradicted: the diagram draws a direct dependency and the code holds an indirect one. Unread files that could hide a shorter path are named. |
| unproven | `blocked` | Unread files stand in the way of an answer; each is named. |
| unproven | `unselectable` | The matched component's id cannot be named in a claim (it starts `label:`, `kind:` or `file:`, is exactly `*`, holds a control character, is empty, or is too long). It is never sent as a claim. |
| not judged | | Undirected, bidirectional, or outside the code. Listed, never counted. |

Unproven does not mean false. It means the code did not settle the arrow, and
the reason says why.

The overall status is `contradicted` when any arrow is; otherwise `matches`
when at least one arrow was judged, every judged arrow is proven, no line is
unread, every block is checkable and there is no file gap; otherwise
`unproven`.

## What the diagram leaves out

The report also lists relationships in the model between two components the
diagram draws, where no directed arrow runs between boxes of those components
in that direction. One entry per component pair, with the first box matched to
each and the citations of every such relationship. These are listed as
`omitted`, and are drawn in the redraw as dashed edges.

Components the diagram does not draw at all are not listed: only dependencies
between boxes that are on the page.

## Output

`--format text` (the default) prints each arrow with its verdict, diagram line
and code citations, then the links not judged, the omitted dependencies and the
unread lines, and a count line:

```
docs/architecture.md:6  ✓ proven  "explain" -> "import": a path in 1 hop(s), within --depth 1
    packages/explain/src/verify-view.mjs:28@e053a02…
docs/architecture.md:7  ✗ contradicted  "import" -> "explain": No path from …
    reverse: packages/explain/src/verify-view.mjs:28@e053a02…
```

- `--format json` (or `--json`) is the full report: every box with how it was
  matched, every arrow, `omitted`, `unread`, `counts` and `status`.
- `--format markdown` is a pull-request-sized body: a marker comment, per block
  a heading, the redrawn diagram in a `mermaid` fence and a table of verdicts,
  fitted to GitHub's body limit by shrinking rows, never by dropping counts.
- `--format mermaid` redraws one block with each arrow labelled by its verdict
  and coloured: proven `#067a50`, contradicted `#ca2247`, unproven `#9e5a00`,
  omitted `#7c3aed` (dashed), not judged `#606875`. Each verdict is a glyph and
  a word as well as a colour (`✓ proven`, `✗ contradicted`, `? unproven`,
  `+ omitted`, `not judged`). It redraws the first checkable block;
  `--block n` (1-based over all blocks, only with `--format mermaid`) picks
  another, and a block out of range or not checkable exits 2.
- `--out file` writes the output there (parents are created) and prints one
  summary line instead.
- `--badge file.svg` writes an SVG badge whatever the format: `diagram` on the
  left, and on the right `matches @first 7 of the sha`, `<n> contradicted`
  or `unproven`. The same report gives the same bytes.

### Exit codes

`--ci` exits 1 only when an arrow is contradicted, and prints each one to
stderr. Without `--ci` the exit is 0 whatever the verdicts. Exit 2 means input
the command cannot use: a usage error, a missing diagram, a file it cannot
write, or a stale mapping. `--out` and `--badge` are written together: each
goes to a temporary file beside its target, and both are renamed into place
only once both are written. If either cannot be written the command exits 2
and leaves both targets as they were.

### What it will not overwrite

`--out` and `--badge` refuse to write over the diagram, the mapping file, the
rule file whose `acknowledgedGaps` it reads (`architecture-rules.json` or
`--rules`, whether or not it exists yet), each other, anything inside `.git`,
or a source file the scan reads as code (including a `package.json` or a
Compose file). Name a path outside the code.

### Citations and the working tree

Code citations name the HEAD commit when the working tree differs from HEAD in
nothing but the files this command reads or writes (the diagram, the mapping,
`--out`, `--badge`, none of which is code). Any other change and the citations
say `working-tree`, because no commit holds the lines cited.

A diagram inside the scanned directory is cited relative to it. One outside is
cited relative to the working directory (`../notes/arch.md`), and absolute only
when there is no relative path at all, as across drives.

A badge or `--out` file written into the repository and left uncommitted counts
as a change to a run that does not name it, so that run cites `working-tree`.
Write it to an ignored path or outside the tree; a run that names the same
file with `--out` or `--badge` does not count it.

### Untrusted diagram text

Labels, node ids, link text and the diagram's path come from a repository, so
they are treated as untrusted in every format. Text output writes control and
bidirectional characters as escapes. JSON writes them as `\uXXXX`. Markdown
output escapes each string for the table or code span it lands in. In the
redraw, a label is entity-escaped inside its quotes, controls become `#<n>;`,
invisible characters are written `\u{XXXX}`, braces are escaped, and a node id
that Mermaid reads as a keyword (`click`, `class`, `accDescr`, `href` and the
like) is renamed. No emitted line starts a directive, `click`, `style` or
`classDef`, and `%%{` appears nowhere.

## In CI

```yaml
name: architecture-diagram
on: [pull_request]
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: npx mirofy-cli verify README.md --ci
```

The step fails the pull request when an arrow in the README diagram is
contradicted. Unproven arrows do not fail it. A `matches` badge names the commit
it was checked at (`matches @<sha7>`), so its bytes change with every commit;
a committed badge goes stale at the next commit and would need a commit of its
own each time. Write it to an ignored path, or regenerate it in CI and publish
it from there (as a build artifact or to a pages branch). Either way the badge
is not a change to the tree, so the citations keep naming the commit.

## Over MCP

`verify_diagram` takes `mermaid` (the text, 1 to 200,000 characters), an
optional `markdown` boolean (read the text as Markdown and verify every
mermaid block), `depth` (1 to 64) and `mapping` (box id or label to component
id or `null`). It checks against the scan the session already holds, with the
session's `acknowledgedGaps`, and answers the text report and the JSON report,
both escaped. The source is named `diagram`. It reads the session's scan only:
nothing is written and nothing is run, a command argument or unknown argument is
refused first, and a session with no evidence graph is a tool error. It takes
text, not a path, so an agent cannot point it at a file it was not given.

## Gaps and limits

- **Imports are not calls.** A path is a chain of imports or model
  relationships. There is no call graph and no data flow, so an arrow that
  means "sends a message to" or "calls" is checked as a dependency and may be
  contradicted or unproven though the behaviour is real.
- **Reachability, not behaviour.** A proven arrow says an import path exists,
  not that the code at the head runs when the tail does.
- **Only `flowchart` and `graph`** diagrams are checked. `--x` and `--o` links
  and other diagram kinds are listed as unread or not checkable.
- **The never-guess rule.** A box is matched to a component only by one of the
  four rules above, and several candidates are never reduced to one. An arrow
  is contradicted only when both ends matched, no path exists at any length,
  and no unread file could hide one. Anything weaker is unproven with its
  reason, so a gap in the scan shows up as `unproven` or `blocked`, not as a
  false contradiction.
- Dynamic imports with a computed specifier and similar import-hiding
  constructs are gaps of the scan; an arrow they could affect is `blocked`
  rather than contradicted.
- **What holds a contradiction back.** Besides those scan gaps, an arrow is
  `blocked`, never contradicted, by an unread source file (`.vue`, `.svelte`,
  `.astro`, `.mdx` and the like) or an import the scan could not resolve
  (`@/lib/x`, `~/lib/x`, `#lib/x`, or on the repository path a bare name no
  manifest declares) in a component the tail reaches, the tail included. The
  same file in a component the tail does not reach cannot hide the path, so
  it changes nothing, and `--ci` can still fail in such a repository.
- **Over `--model/--graph` and MCP** there is no manifest list, so an
  undeclared import whose name could be a package (a tsconfig `baseUrl`
  import such as `components/Button`) is not counted as a gap; there, a
  contradiction over one is possible. Scan the directory to count it.
