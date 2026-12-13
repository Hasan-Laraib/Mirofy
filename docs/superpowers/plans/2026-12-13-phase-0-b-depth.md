# Phase 0 + B (depth) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clear the open PRs. Then add four language adapters (C/C++, C#, PHP, Ruby), a reusable GitHub Action that reports architecture drift and rule results on PRs, and Mermaid, PDF and PPTX export. Release v0.7.0.

**Architecture:** Adapters follow `packages/scanner/src/adapter.mjs` (facts, gaps, inventory) and register in `packages/scanner/bin/scan.mjs`. Exporters follow the `EXPORTERS` map in `packages/export/src/drawio.mjs` (`(document, type) => {content, extension, dropped}`). The Action is a composite `action.yml` at the repo root that runs this checkout's own CLI.

**Tech Stack:** Node ≥20.12, ESM, `node:test`, zero runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-13-mirofy-beyond-archify-design.md`

## Global Constraints

- NEVER guess: anything an adapter cannot analyse is a Gap naming the path and line.
- Zero runtime dependencies in every package. The PPTX zip is written by hand.
- Never hand-edit `packages/core/assets/template.html`. Run `npm run build:template`.
- Never `--update` a golden or drift manifest without a reason in the commit body.
- Every new adapter must be named in the README "What it reads" list, in the `map` coverage note in `packages/core/bin/mirofy.mjs` (between "files were not read by any adapter" and "Every unread file is named in"), and in both maps in `scripts/check-readme-claims.mjs`.
- Every new conformance row gets an entry in `packages/conformance/src/matrix.mjs`, whose `testTitle` equals the test's title exactly. README numbers that count rows must be updated (`npm run check:readme` re-derives them).
- `CHANGELOG.md` gets an entry for each change (`check:changelog`).
- Commits are authored as Hasan-Laraib <lxh417bham@gmail.com>, with no co-author trailer.
- Ship each task as its own branch and PR. Merge only when the PR's CI is green.

## Review Focus

1. CRLF sources: every adapter must read Windows line endings (split on `/\r?\n/`). Each adapter test includes a CRLF case.
2. Commented-out imports (`// #include "x.h"`, `# require 'x'`, `/* using X; */`) are not facts. Each adapter test has a comment case.
3. A repo with zero files of the language returns `{facts:[],gaps:[],inventory:[]}` without throwing, and without reading manifests. Each adapter test has an empty-repo case.
4. The Action on a PR whose base has no `architecture-rules.json` must report "no rules file", not failure. Covered in Task 6's test.
5. Labels with XML/Mermaid-special characters (`&`, `<`, `"`, `[`, `]`, `|`) are escaped in Mermaid and PPTX. Tests in Tasks 7 and 9.

---

### Task 0: Clear the open PRs

**Files:** whatever each PR's fallout needs.

- [ ] For each of #36, #43, #46, #48 (patch/minor bumps): `gh pr update-branch`, wait for CI, then `gh pr merge --squash`.
- [ ] #45 (eslint 10) and #47 (setup-node 7): check out the branch, run `npm ci && npm run lint`, fix config or code fallout on the branch, push, merge when green. If it can't be made safe, close it with a comment saying why.
- [ ] #37 (axe-core) and #44 (simple-icons): read the failing job log with `gh run view --log-failed`. Fix the cause on the branch; for simple-icons, regenerate brand marks through their script, never by hand. Merge when green.
- [ ] #27: rebase onto main, resolve conflicts, `npm run check`, push, merge when green.
- [ ] `git pull` on main; `npm ci && npm run check` passes locally.

### Task 1: C/C++ include adapter — row 2.22

**Files:**
- Create: `packages/scanner/src/adapters/cpp.mjs`
- Create: `packages/conformance/test/cpp-scanner.test.mjs`
- Modify: `packages/scanner/bin/scan.mjs` (ADAPTERS), `packages/model/src/derive.mjs` (`classifyTarget`: `package:cpp:` → node-builtin), `packages/conformance/src/matrix.mjs`, README, `packages/core/bin/mirofy.mjs` note, `scripts/check-readme-claims.mjs` (key `cpp`, text `**C and C++** includes` / `C and C++ includes`), CHANGELOG.

**Interfaces:** Produces `export const cppAdapter = {id:'cpp', scan}`, `export const CPP_EXTENSIONS` (`.c .h .cc .cpp .cxx .hh .hpp .hxx .ipp .inl`), and `export function includeDirs(repoRoot, files): string[]` (from `CMakeLists.txt` `include_directories(...)` / `target_include_directories(... <dirs>)` with literal relative paths, and `compile_commands.json` `-I` flags that are inside the repo).

- [ ] Write tests (titles prefixed `[2.22]`, the row's testTitle `[2.22] a quoted include resolves to a file that is there, or it is a Gap`):
  - `#include "b.h"` in `src/a.c` with `src/b.h` present → fact `src/a.c depends-on src/b.h`, provenance `statically-derived`, `lines [n,n]`.
  - `#include "util/x.h"` resolved through `include_directories(include)` in CMakeLists → `include/util/x.h`.
  - `#include <stdio.h>` → fact object `package:cpp:stdio.h`. `#include <boost/asio.hpp>` with no repo file → `package:cpp:boost/asio.hpp`. (Angle-bracket targets are system/third-party by the language's own lookup rule. An angle include that DOES resolve inside a repo include dir becomes the file edge.)
  - `#include "missing.h"` resolving nowhere → Gap mentioning `missing.h` and the line.
  - `#include MACRO_HEADER` (computed) → Gap with reason containing `computed include`.
  - The comment, CRLF and empty-repo cases from Review Focus.
- [ ] Run `node --test packages/conformance/test/cpp-scanner.test.mjs`: FAIL (module missing).
- [ ] Implement. Strip `//` and `/* */` comments character by character (string-aware, keeping newlines, as in `go.mjs`). Search order for a quoted include: the including file's directory, then the include dirs. For an angle include: the include dirs only.
- [ ] Tests pass. Then wire up the registration, matrix row, README, note, check-readme and CHANGELOG. `npm run check` passes.
- [ ] Commit `feat(scanner): read C and C++ includes`, push the branch, open a PR, merge when green.

### Task 2: C# adapter — row 2.23

**Files:** `packages/scanner/src/adapters/csharp.mjs`, `packages/conformance/test/csharp-scanner.test.mjs`, plus the same wiring list as Task 1 (key `csharp`, text `**C#** usings and project references` / `C# usings and project references`; `package:dotnet:` → node-builtin).

**Interfaces:** `export const csharpAdapter = {id:'csharp', scan}`. `export function namespaceIndex(repoRoot, files): Map<string, string[]>` maps namespace → declaring files, read from `namespace X.Y` and file-scoped `namespace X.Y;` declarations.

- [ ] Tests (`[2.23] a using resolves to the files that DECLARE that namespace`):
  - A `using Acme.Billing;` where `Billing/Invoice.cs` declares `namespace Acme.Billing` → a fact to that file (one fact per declaring file, cited at the using line).
  - `using System.Text;` / `Microsoft.*` → `package:dotnet:System.Text`.
  - `using Newtonsoft.Json;` not declared in the repo → `package:Newtonsoft.Json`.
  - `using static`, aliases (`using X = A.B;`) and `global using` are parsed the same way.
  - `.csproj` `<ProjectReference Include="..\Core\Core.csproj" />` → fact from the csproj to the referenced csproj, provenance `config-derived`. A missing target → Gap.
  - The comment, CRLF and empty cases.
- [ ] Fail → implement → pass → wire → `npm run check` → commit `feat(scanner): read C# usings and project references` → PR → merge.

### Task 3: PHP adapter — row 2.24

**Files:** `packages/scanner/src/adapters/php.mjs`, `packages/conformance/test/php-scanner.test.mjs`, plus wiring (key `php`, text `**PHP** uses and includes`; `package:php:` → node-builtin for unqualified core classes).

**Interfaces:** `export const phpAdapter = {id:'php', scan}`. `export function autoloadRoots(repoRoot, files): {prefix:string, dir:string}[]` from every `composer.json` `autoload` and `autoload-dev` `psr-4` (array values allowed), longest prefix first.

- [ ] Tests (`[2.24] a use resolves through the composer autoload map`):
  - With PSR-4 `App\\` → `src/`: `use App\Http\Kernel;` → `src/Http/Kernel.php` if present. If that file is missing → Gap.
  - A grouped use `use App\Models\{User, Post};` → two facts.
  - `use Illuminate\Support\Str;` (outside every autoload root) → `package:Illuminate\Support`, grouped at two segments.
  - `require __DIR__ . '/helpers.php';` and `require_once 'lib/x.php';` → facts to those files. `require $path;` → Gap `computed include`.
  - `use function` / `use const` are parsed; a leading backslash is dropped.
  - Comment (`//`, `#`, `/* */`), CRLF and empty cases. Heredoc contents are not parsed (one test).
- [ ] Fail → implement → pass → wire → check → commit `feat(scanner): read PHP uses through the composer autoload map` → PR → merge.

### Task 4: Ruby adapter — row 2.25

**Files:** `packages/scanner/src/adapters/ruby.mjs`, `packages/conformance/test/ruby-scanner.test.mjs`, plus wiring (key `ruby`, text `**Ruby** requires`; `package:ruby:` → node-builtin).

**Interfaces:** `export const rubyAdapter = {id:'ruby', scan}`. `export function loadPaths(repoRoot, files): string[]` gives `lib` and every `*.gemspec` `require_paths` literal.

- [ ] Tests (`[2.25] require_relative resolves against the file, require against the load path`):
  - `require_relative '../models/user'` → `app/models/user.rb`. Missing → Gap.
  - `require 'acme/client'` with `lib/acme/client.rb` present → a fact to that file.
  - `require 'json'` (resolving to no repo file) → `package:json` (top segment only).
  - `require File.expand_path(...)` or `require some_var` → Gap `computed require`.
  - `.rb`, `.rake`, `Rakefile` and `Gemfile` in the inventory. Comments (`#`, `=begin/=end`), CRLF and empty cases.
- [ ] Fail → implement → pass → wire → check → commit `feat(scanner): read Ruby requires` → PR → merge.

### Task 5: Verify the adapters on real repositories

- [ ] Shallow-clone one real repo per language into the scratchpad (redis/redis or a small C/C++ repo; a .NET sample; laravel/laravel; a Rails sample). Run `node packages/core/bin/mirofy.mjs map <repo> --out <scratch>/out`. Check the gap counts look sane and the diagram renders. Fix any adapter bug as a follow-up PR with a regression test.

### Task 6: GitHub Action — row 6.30 (or the next free 6.x)

**Files:**
- Create: `action.yml`, `packages/explain/src/pr-report.mjs`, `packages/conformance/test/pr-report.test.mjs`, `docs/github-action.md`, `examples/workflows/mirofy-pr.yml`, `examples/workflows/mirofy-pr-fork-safe.yml` (the `pull_request` + `workflow_run` pair).
- Modify: `.github/workflows/evidence-drift.yml` (use `./`), README (an "In CI" section), CHANGELOG.

**Interfaces:** `export function prReport({drift, assertResult, hasRules, artifactUrl}): {markdown: string, violations: number}`. The markdown begins with the marker `<!-- mirofy:pr-report -->`. `drift` is what `packages/explain/src/drift.mjs` returns. `assertResult` is what `assert.mjs` returns (read both to take their exact shapes).

- [ ] Tests: the marker is present; no rules file gives a "No `architecture-rules.json` — rules not checked" line and `violations: 0`; one violated rule gives `violations: 1` and lists the rule id; an UNPROVEN rule is listed as unproven and not counted; empty drift gives "No architecture facts changed".
- [ ] Implement `pr-report.mjs`, plus a bin `packages/explain/bin/pr-report.mjs --base --head [--rules] [--out]`.
- [ ] `action.yml` (composite). Inputs: `rules` (default `architecture-rules.json`), `fail-on` (`none`|`rule-violation`, default `none`), `comment` (default `true`), `github-token` (default `${{ github.token }}`). Steps: setup-node 22 → scan head into `$RUNNER_TEMP` → `git worktree add` base → scan base → pr-report → upsert the sticky comment with `gh api` (find the comment carrying the marker and PATCH it, else POST) only when `comment` is true and the token can write → write the step summary → exit 1 only when `fail-on == rule-violation && violations > 0`. Use the action's own checkout via `${{ github.action_path }}`.
- [ ] Switch `evidence-drift.yml` to `uses: ./` with `comment: false` (the repo stays read-only), then check the job passes on the PR itself.
- [ ] Commit `feat(action): a GitHub Action that reports architecture drift and rule results on pull requests` → PR → merge.

### Task 7: Mermaid export

**Files:** `packages/export/src/mermaid.mjs`, `packages/conformance/test/mermaid-export.test.mjs`. Modify: register in `EXPORTERS` (re-export through `drawio.mjs` or move the map to `packages/export/src/index.mjs` and update the importers), the README export table, CHANGELOG.

**Interfaces:** `export function toMermaid(document, diagramType): {content, extension:'.mmd', dropped}`, using `toGraph`/`lossReport` from `drawio.mjs`.

- [ ] Tests: architecture/workflow/dataflow/lifecycle → `flowchart LR` (lifecycle → `stateDiagram-v2`); sequence → `sequenceDiagram`; boundaries → `subgraph`; labels with `"[]|<>&` escaped as `#quot;` etc.; **round-trip**: `importMermaid(toMermaid(doc).content)` (from `packages/import/src/mermaid.mjs`) yields the same node ids and edges for the flowchart fixture; `dropped` lists evidence/sources when present.
- [ ] Fail → implement → pass → check → commit `feat(export): Mermaid export, round-trips through the importer` → PR → merge.

### Task 8: Print / PDF from the viewer

**Files:** `packages/viewer/src/css/*` (a new `@media print` block in the right file), `packages/viewer/src/js/04-export.js` (a "Print / PDF" action calling `window.print()`), `packages/viewer/src/html/02-markup.html` (the button), i18n keys in `packages/core/renderers/shared/i18n.mjs` (en + zh-CN), then `npm run build:template`. Test: extend `viewer-modules.test.mjs` (the export menu offers `print`) and a static test that the built template contains `@media print` hiding the chrome (toolbar, finder, radar) and keeping the stage.

- [ ] Write the tests → fail → implement → `npm run build:template` → pass. Golden/artifact digests will change: run `npm run test:golden -- --update` and `check:artifacts` re-baseline, with the commit body stating "template gained print stylesheet + Print/PDF action". `npm run check` passes.
- [ ] Commit `feat(viewer): print to PDF with the chrome stripped` → PR → merge.

### Task 9: PPTX export

**Files:** `packages/export/src/zip.mjs` (`export function zipStore(entries: {name:string, data:Uint8Array|string}[]): Uint8Array`, STORE method, CRC32 by table), `packages/export/src/pptx.mjs` (`toPptx(document, type): {content: Uint8Array, extension:'.pptx', dropped}`), `packages/conformance/test/pptx-export.test.mjs`. Modify: EXPORTERS, `export.mjs` (write a binary buffer when `content` is a Uint8Array), README, CHANGELOG.

- [ ] Tests: CRC32 of `"123456789"` is `0xCBF43926`; the zip parses (walk the local headers in the test, check names and sizes, central directory count = entries); the package contains `[Content_Types].xml`, `_rels/.rels`, `ppt/presentation.xml`, `ppt/slides/slide1.xml`, `ppt/slideLayouts/slideLayout1.xml`, `ppt/slideMasters/slideMaster1.xml`, `ppt/theme/theme1.xml`; slide 1 holds one `p:sp` per component and one `p:cxnSp` per connection with `stCxn`/`endCxn` ids; one extra slide per `meta.views` entry; labels are XML-escaped; EMU = px × 9525.
- [ ] Fail → implement → pass. Manual check: open one output in LibreOffice (`soffice --headless --convert-to pdf`) if available, else validate by re-reading the zip.
- [ ] Commit `feat(export): editable PowerPoint export, no dependencies` → PR → merge.

### Task 10: Release v0.7.0

- [ ] Bump `packages/core/package.json` and the root version per the existing release convention (look at the v0.6.0 commit), move the CHANGELOG Unreleased section to `0.7.0 — 2026-12-13`, `npm run check`, PR, merge, then tag `v0.7.0` on main and push the tag. Watch `publish.yml` succeed.
