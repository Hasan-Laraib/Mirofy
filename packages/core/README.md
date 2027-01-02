# mirofy-cli

**Proof, not prose, for the code your agents and teammates write.**

Every statement cited `path:line@commit`. Anything it could not read is a gap,
and a gap is never a pass. No model in the loop.

```bash
npx mirofy-cli map .
```

Point it at a repository. It reads the code into an evidence graph, builds a
model from that graph, and writes **one self-contained HTML file** you can open,
search, share and check. Every relationship it draws carries the file, the line
range and the commit it came from.

Zero runtime dependencies. The artifact opens from disk, with no server.

## What it checks

```bash
npx mirofy-cli verify docs/architecture.md --ci        # each Mermaid arrow: proven, contradicted or unproven
npx mirofy-cli claims claims.json --ci                 # claims about the code: pass, fail or unproven
npx mirofy-cli receipt --format markdown               # one cited receipt for a change
npx mirofy-cli lanes feature-a feature-b --base main   # which branches collide, or break only together
npx mirofy-cli autorun --ci                            # what runs by itself, and hidden Unicode in instruction files
```

With `--ci`, `verify` exits 1 on a contradicted arrow, `claims` on a failed
claim (and on an unproven one unless `--allow-unproven`), `lanes` on a pair that
conflicts or breaks together, and `autorun` on hidden Unicode. `claims` reads
the scan `map` wrote.

## Gate and guard: one policy, three checkpoints

From 0.18.0. The guard's hook runs `npx -y mirofy-cli@<the installing
version>`, so an older or newer published version is never picked up; a
mirofy-cli older than 0.18.0 answers `guard` with an error, which some agents
read as a deny.

```bash
npx mirofy-cli gate --range main..HEAD --ci              # one verdict: pass, block or unproven
npx mirofy-cli guard install --agent claude,codex --git  # the same policy as the agents' hook, and at pre-push
```

One file the repository owns, `mirofy-gate.json`, checked while a coding agent
edits (the guard denies the edit or shell command, with the reason), at push,
and on the pull request (the GitHub Action). It reads whether the change
weakens its own checks (a skipped or focused test, removed assertions,
`@ts-ignore` and other silencers, `continue-on-error`, a loosened script,
strictness or coverage setting), whether a new npm or PyPI name is one typo from
a well-known package or missing from the lockfile, and new automatic triggers,
hidden Unicode and protected paths. Every reason is cited `file:line@commit`
with a fix. The policy is read from the base side, so a pull request cannot
loosen it. Offline by default: `--registry` reads npm and PyPI for new names,
the only network access. The guard supports six coding agents (`claude`,
`codex`, `cursor`, `gemini`, `copilot`, `antigravity`), from each one's hook
documentation as of 2027-01-01, not yet tried in live sessions, and fails open
if Mirofy itself breaks. `gate init` drafts the policy from CONTRIBUTING,
AGENTS.md and the pull-request template.

## What it reads

JavaScript and TypeScript imports · Python imports · Go imports · Java imports ·
Rust imports · Kotlin imports · C# usings and project references ·
PHP uses and includes · Ruby requires · `package.json` workspaces · Express and Next
routes · `docker-compose`.

That is the whole list, and the list is the point. Everything else is
**reported, not skipped**: the run writes a `coverage.md` naming every file no
adapter opened, grouped by type, and `map` says so on its way out when the
unread files outnumber the read ones. A repository this cannot read gets an
honest empty answer, never a confident small one.

Where analysis genuinely stops, it stops out loud. An unparseable file is a
recorded **gap**, never a silent omission. A computed import is a gap naming its
line rather than a guess at the target. A Python specifier that matches two
source roots is a gap naming both, because which one wins depends on `sys.path`,
which is configuration and not in the source.

## Commands

```bash
npx mirofy-cli map . [out.html] [--out dir]   # a repository, end to end
npx mirofy-cli demo                           # a finished artifact, to look at
npx mirofy-cli init                           # a starter document to edit
npx mirofy-cli render architecture doc.json   # render a document you wrote
npx mirofy-cli validate architecture doc.json # check one without rendering
npx mirofy-cli guide "an API request with a cache miss"
npx mirofy-cli mcp                            # serve the map to an agent
```

Once a repository is mapped, four commands read the evidence it produced:

```bash
npx mirofy-cli explain callers api     # what points at something, with citations
npx mirofy-cli explain gaps            # what the scan could not read
npx mirofy-cli assert                  # architecture rules: pass, fail, unproven
npx mirofy-cli timeline                # how often each component's cited files change
npx mirofy-cli drift --base a.json --head b.json   # what two scans say differently
```

And one draws a change between two revisions, Before / Delta / After, with
every mark citing the file, line and commit it came from:

```bash
npx mirofy-cli delta --base main --head HEAD       # architecture-delta.html
```

`assert` has **three** outcomes, not two. A rule that found no violation over a
scan with unread files has not been *shown* to hold, so `unproven` is its own
result and never counts as passing. On a repository that already breaks its
rules, `assert --update-baseline` records today's violations and `assert
--baseline architecture-baseline.json` fails only on a new one; `--format
sarif` writes SARIF 2.1.0 for code scanning.

One more reads git history as well as the code, and needs no map first:

```bash
npx mirofy-cli hotspots                # churn × complexity × fan-in, and files that change together
```

It ranks files and components by commits in the window times indentation-weighted
size times fan-in, prints that formula with every answer, and lists pairs that
change in the same commits — marking as **hidden** the pairs with no recorded
dependency between them, which no import graph can show.

Reverts leave marks that fade, in a store inside the git directory:

```bash
npx mirofy-cli scent backfill             # read the reverts in the last 12 months
npx mirofy-cli scent --why src/token.js   # marks on a file, and on what it imports
```

And one answers the question a review starts with — what does this change reach?

```bash
npx mirofy-cli impact --base main      # files, components, tests, cycles and rules the change reaches by imports
```

Every reached file comes with its depth and the chain of imports that leads to
the change, each link a file, line and commit. Tests are listed as import
reachability, never as coverage; imports the scan could not resolve are listed
as *may also be affected, not proven*; there is no risk score. `--format markdown`
is ready for a pull-request comment.

## Give it to your agent

The same tool, reached three other ways. All of them run this package — the
agent never draws the diagram, it runs the command you would have run, so
nothing it reports can drift from what the CLI reports.

**As a skill**, for around seventy coding agents:

```bash
npx skills add Hasan-Laraib/Mirofy
```

**As an MCP server** — twenty-two tools that answer what depends on what, each answer
carrying a file, a line and a commit rather than a recollection. Listed in the
official registry as `io.github.Hasan-Laraib/mirofy`:

```json
{ "mcpServers": { "mirofy": { "command": "npx", "args": ["-y", "mirofy-cli", "mcp"] } } }
```

It reads `./scan` — whatever `map --out ./scan` last wrote — relative to the
directory the client starts it in. `--model` and `--graph` override that.

**As a plugin**, in an agent that installs plugins from a marketplace, which
carries the skill and the MCP server together:

```
/plugin marketplace add Hasan-Laraib/Mirofy
/plugin install mirofy@mirofy
```

`map --out <dir>` keeps the diagram and the intermediates out of your
repository; without it the intermediates land in `<target>/scan`. Naming an
output path still wins over both.

Citations need a pinned repository to verify against, which `map` reads from
your `origin` remote. A checkout without one -- a bare `git init`, a mirror --
has no repository to name, so pass `--repo-url` and `--revision` and the
citations are kept instead of dropped.

## Pin it if you build on it

`npx mirofy-cli` resolves to the newest version every time it runs. This is
moving fast enough that two people reviewing the same repository a day apart
reached different conclusions, and the earlier one was already out of date
when it was written. If anything you do depends on the output -- a CI step, a
committed diagram, a comparison over time -- name the version:

```bash
npx mirofy-cli@0.17.0 map .
```

Installed globally with `npm install -g mirofy-cli`, the command is **`mirofy`**.
The package carries the `-cli` suffix because npm refused the bare name as too
close to the existing `minify`.

## More

Full documentation, the live gallery, and the numbers this project publishes
about itself: **https://github.com/Hasan-Laraib/Mirofy**

MIT. `LICENSE` in this directory carries the required copyright notice and must
never be edited.

---

<details>
<summary>Notes for contributors working in this directory</summary>

- **Do not refactor here during P0.** Parity is proved first (golden +
  conformance); refactoring happens in P1 against those proofs.
- `MIROFY_*` is the environment-variable namespace; do not reintroduce any
  earlier prefix.
- Beyond the P1 identifier rename, the only P0 modification is `package.json`
  scripts, which referenced the original project's repo-root build scripts.

</details>
