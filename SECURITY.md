# Security Policy

## Reporting a vulnerability

Use **[private vulnerability reporting](https://github.com/Hasan-Laraib/Mirofy/security/advisories/new)**
on this repository. It is enabled, and it is the only channel — please do not
open a public issue for a security problem.

Include what you did, what happened, and what you expected. Please do **not**
include working exploits, credentials, or anyone's private data; a description
of the class of problem is enough to act on, and the rest only widens the blast
radius while the fix is being written.

Expect an acknowledgement within 5 working days.

## What is in scope

The CLI, the renderers, the validators, the scan pipeline, and the artifacts
they produce.

**A rendered artifact is the interesting surface**, because it is a single HTML
file that people open from disk and send to each other. Anything that lets a
diagram document put executable script into that file, or reach the network
from it, is a real finding. So is anything that makes the CLI read or write
outside the paths it was given.

## What is out of scope

- Vulnerabilities in whatever a diagram *describes*. Drawing an insecure system
  is not the same as being one.
- Anything requiring a machine that is already compromised. If an attacker can
  edit the JSON you render, they did not need this tool.
- Exhausting your own machine by handing the tool an enormous document. It is a
  local command-line program; the resource limit is your patience.

## What this project does not do

Worth stating plainly, because these remove whole categories of risk rather
than mitigating them:

- **No runtime dependencies.** Every package declares zero, so there is no
  transitive supply chain to audit.
- **No network access at runtime.** The CLI downloads nothing, uploads
  nothing, and has no update check — a tool that reaches the network to tell you
  about itself is a tool that reaches the network.
  The GitHub Action (`action.yml`), not the CLI, is what lists the open pull
  requests (`gh api`) and fetches their heads (`git fetch`), read-only, with
  the token you give it.
- **The page `mirofy mcp` shows inside a host loads nothing from the
  network.** The viewer is self-contained, a page travels only in the tool
  result's `_meta`, not in the text the model reads, and a result without a page
  is shown as plain text, never as markup.
- **What `mirofy scent` keeps stays on this machine.** Its store lives in the
  git directory, holds only paths, commit shas and times, and is never
  committed.
- **No telemetry.** Nothing is collected, so nothing can leak.
- **The published artifact is one file.** It opens from disk with no server.
  Its only external reference is an optional webfont (JetBrains Mono), loaded
  so that it never blocks or changes what the diagram says; without it the
  artifact falls back to system fonts. Nothing else is requested.

## What it does do: shell access

Supply-chain scanners flag this package for **shell access**, and the flag is
correct. It is worth explaining rather than explaining away, because a project
that asks you to check its claims should be able to account for its own alerts.

It spawns three things, and only these three:

- **`git`**, four times: `rev-parse HEAD` for the commit an artifact cites,
  `check-ignore --stdin` so the walk respects your `.gitignore`, and `-C
  <repo> …` for the file and line evidence behind each edge. This one is not
  removable. The product's whole claim is that every relationship names the
  commit it came from, and nothing can answer that but git.
- **Node itself** (`process.execPath`), for the pipeline steps and, on request,
  Chrome for `visual-check`.
- **Your own command, only when you ask.** `mirofy lanes --prove "<cmd>"` (and
  `--setup "<cmd>"`) runs the command you typed, through your platform shell,
  inside a temporary checkout of each branch and of their merge, never in your
  own working tree, and never without those flags. Both strings are yours,
  with one addition: `{tests}` in `--prove` is replaced by test file paths
  read from the repository being analysed, which may be untrusted. Each path
  is quoted as one word (single quotes on POSIX), and that guarantee covers `{tests}` written as a plain word. A command
  with quoting around it, a backslash before it, or a command substitution
  (`$(`, `$'`, a backtick) or cmd escape (`^`) before it is refused (exit 2)
  before anything runs, because that syntax can undo the quoting. On Windows, cmd.exe has no
  way to quote a double quote and expands `%NAME%` even inside quotes, so a
  path containing `"`, `%`, `!` or a control character is refused: that
  state is reported as skipped (unproven) and the command is not run for it.

What it does not do, which is the part the alert cannot distinguish:

- **No shell of its own.** The only `shell: true` is the `--prove` runner
  above (`packages/explain/src/proof.mjs`), and it runs your command, not ours.
  Every other call is
  `execFileSync`/`spawnSync` with an argument array, so nothing is
  shell-interpolated and, outside `--prove`, no metacharacter in a path or branch name is executed.
- **No command built from a string.** No `exec()` with a template literal, and
  no command assembled from repository content, apart from the quoted `{tests}`
  paths described above.

`npm run check:shell` holds both of those to be true, with one stated
exemption: it allows `shell: true` in `packages/explain/src/proof.mjs` and
nowhere else. Within that file the `--prove` rules above are held by tests, not
by that check.

## Supported versions

The latest release. This project is at `0.16.0` and moves quickly; fixes go to
`main` and into the next version rather than back to older ones.
