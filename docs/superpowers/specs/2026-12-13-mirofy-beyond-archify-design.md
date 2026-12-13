# Mirofy beyond archify: design

Date: 2026-12-13 · Author: Larib Hassan

## Intent

Make Mirofy the strongest open-source "repository to architecture diagram" tool,
ahead of archify (tt-a1i/archify) on capability, accuracy and looks, so the
community chooses it. The target is **everything archify has, done better,
plus what archify cannot easily copy**: evidence that cites its sources and
says what it could not read.

The work is a stream of small, reviewed, merged pull requests on
`Hasan-Laraib/Mirofy`, with a release at the end of each phase. It is not one
big branch.

## What exists today (verified against the code, v0.6.0)

- Pipeline: scan → evidence graph → model → compile → layout → one HTML file.
- Scanner adapters: JS/TS, Python, Go, Java, Rust, Kotlin imports; workspaces;
  Express/Next routes; docker-compose. Unread files are listed in
  `coverage.md`.
- 5 diagram types (architecture, workflow, sequence, dataflow, lifecycle), one
  schema family, one validator, golden renders, an 85-row conformance matrix.
- Viewer: finder (`/`), route probe, semantic lens, radar minimap,
  presentation, guided views, source-evidence panel, PNG/SVG/WebP/WebM export.
- Rules (`architecture-rules.json`, `npm run assert`), drift between two
  scans, architecture delta, an MCP server, a judge, draw.io export, Mermaid
  import, a library API, a Claude Code plugin and an agent Skill.
- 2 UI locales (en, zh-CN).

## What archify has that Mirofy lacks (from the 2026-12-13 research)

10 diagram types (adds ERD, class, tree, timeline, waterfall); 7 UI locales;
C and C++ diagnosis; Excalidraw, PPTX, PDF and long-image export; a GitHub
Action that comments architecture diffs on PRs and can fail on drift;
explainer charts. Open archify requests that nobody ships yet: a PHP adapter,
a Japanese locale, multi-series accessible chart palettes (WCAG AA).

## Goals

1. Parity with every archify feature listed above.
2. Beyond parity: more languages (C/C++, C#, PHP, Ruby), CI rule
   enforcement, and accessible palettes proved by the existing
   color-science conformance checks.
3. A visibly more polished viewer, gallery and README.

## Non-goals

- Explainer charts as a separate product. They come after A, as an extra
  if time allows.
- Any hosted service or account system.

## Anti-goals (a failure even if it works)

- Weakening the evidence promise: no guessed edges, no unlisted unread files,
  no percentages without denominators (AGENTS.md rules 1–7 stand).
- Adding a runtime dependency. PPTX and Excalidraw are written by hand.
- Re-baselining golden digests or drift manifests to turn a gate green
  without a stated reason in the diff.
- Copying archify's code, names or look. We match capabilities, not
  implementations.

## Approaches considered

- **A. Breadth first** (new diagram types, locales). This matches archify
  item by item quickly, but leans on authored diagrams where archify is already
  strong.
- **B. Depth first** (languages, the CI Action, exports). This builds on the
  evidence moat that archify cannot copy quickly.
- **C. Polish first.** Better looks, the same feature set.

**Chosen by Larib: B, then C, then A. Everything ships eventually.**

## Phase 0: clear the open PRs (first)

- Dependabot #36, #43, #45, #46, #47, #48: rebase each onto main and merge
  once CI is green. #45 (eslint 9→10) and #47 (setup-node 4→7) are majors.
  Fix any lint or config fallout in the same PR, or close it with a written
  reason if it cannot be done safely.
- #37 (axe-core) and #44 (simple-icons) have failing checks. Diagnose each.
  Fix it, or regenerate derived artifacts (brand marks) through their build
  script, never by hand-editing.
- #27 (self-hosted forges, own PR): review against current main, rebase,
  merge if green.

## Phase B: depth

**B1. New language adapters**, each following `packages/scanner/src/adapter.mjs`
(facts, gaps and inventory; NEVER guess):

| Adapter | Edges from | Resolution | Becomes a Gap |
|---|---|---|---|
| C/C++ | `#include "x"` | relative to the including file, then include dirs read from `CMakeLists.txt` `include_directories`/`target_include_directories` and `compile_commands.json` if present | a quoted include that resolves nowhere. `<x>` system includes are not edges and are not gaps |
| C# | `using` + `.csproj` `ProjectReference` | project-to-project from csproj (config-derived); namespace→file index built from `namespace` declarations | a `using` whose namespace is declared in no scanned file and is not from a NuGet package |
| PHP | `use`, `require`/`include` with literal paths | composer.json PSR-4/PSR-0 autoload maps | a computed include, or a class outside every autoload root |
| Ruby | `require_relative`, `require` | relative path; `require` against `lib/` and gemspec `require_paths` | a `require` resolving to no repo file and no gem in the Gemfile |

Each adapter gets fixtures, unit tests, a row in the README "What it reads"
list (kept honest by `check:readme`) and a CHANGELOG entry.

**B2. `Hasan-Laraib/Mirofy` GitHub Action** (composite `action.yml` at repo root):

- Scans base and head. Posts **one sticky PR comment** with the drift
  report, the rule results from `architecture-rules.json` (if present), and
  links to the rendered head diagram uploaded as a workflow artifact.
- Inputs: `rules` (path), `fail-on` = `none` (default) | `rule-violation`.
  **Drift itself never fails a build**, as the evidence-drift workflow already
  argues. Only an explicit rule violation can. An UNPROVEN rule (unread files)
  is reported as unproven, never as passing.
- Dogfooded by replacing the body of `.github/workflows/evidence-drift.yml`.

**B3. Exports** (in `packages/export`, plus viewer menu entries where they fit):

- Excalidraw (`.excalidraw` JSON from the laid-out document; arrows bound to
  shapes so they stay editable).
- Mermaid export (the inverse of the existing import; round-trip tested).
- PDF: a print stylesheet plus a viewer "Print / PDF" action. No headless
  browser, no dependency.
- PPTX: a hand-written minimal OOXML zip (stored entries, CRC32 by hand). One
  slide per guided view, shapes editable. This is the biggest item in B3 and
  may move to Phase A if B runs long.

Release at the end of B: `v0.7.0`, by pushing the tag; `publish.yml` already
publishes to npm with provenance.

## Phase C: polish

- A design pass on the viewer and gallery using the frontend-design skill:
  typography, spacing, motion, dark theme, the empty and error states.
- Palette tokens: up to 8 categorical colours per style × light/dark, each
  pair checked for WCAG AA in `packages/conformance/src/color-science.mjs`
  (extend it if it does not already cover this). Colour keeps meaning "what a
  thing is", never decoration.
- An accessibility audit (axe-core is already a dev dependency) with fixes.
- Refresh the hero, screenshots, gallery and README (a comparison table
  against archify, stating only verifiable facts).
- Golden re-baselines in this phase are expected, and each one carries its
  reason in the commit.

Release: `v0.8.0`.

## Phase A: breadth

- Five diagram types: **ERD, class, tree, timeline, waterfall**. Each needs a
  schema, validator rules, a renderer, conformance rows, golden renders,
  gallery entries, i18n strings and Mermaid import/export where Mermaid has an
  equivalent. **ERD and class get an evidence path as well as an authored
  one**: class from the Java/Kotlin/C#/TS type declarations the adapters
  already index, ERD from SQL migrations and Prisma schema files. This is what
  archify does not have.
- Locales: ja, ko, es, de, fr, pt-BR, plus ar with real RTL support in the
  viewer chrome. `i18n.mjs` keeps "every locale in one tuple" (missing strings
  are impossible). Translations are marked as machine-drafted in the locale
  docs, and community corrections are invited.
- PPTX, if it moved here from B.

Release: `v0.9.0`, then `v1.0.0` when parity is complete.

## How each item ships

Branch → implementation with tests first → `npm run check` locally → PR
→ code review (a subagent review plus my own) → fixes → CI green on all
three OSes → merge → pull main. Commits and PRs are authored as
**Hasan-Laraib <lxh417bham@gmail.com>**, with no AI co-author trailer and no
other names.

## Calls made after the builder check (author's calls, open to correction)

1. **Class and ERD go through the evidence graph.** They are new fact
   predicates (`extends`, `implements`, `declares-member`, `has-column`,
   `references`) with provenance, gaps and coverage, so drift, assert and MCP
   see them for free. Class diagrams show inheritance, implementation and
   public member names (not types or bodies). `jvm-index.mjs` today records
   only names, so Phase A extends it. TypeScript declarations get indexed
   too.
2. **ERD from SQL:** the PostgreSQL, MySQL and SQLite dialects, plus Prisma
   `schema.prisma`. Migrations are replayed in filename order:
   `CREATE TABLE`, `ALTER TABLE ADD/DROP COLUMN`, `ADD CONSTRAINT … FOREIGN
   KEY`, `DROP TABLE`, `RENAME`. Any statement that touches a table and is
   not understood is a Gap naming the file and line.
3. **Packages in C#, Ruby and PHP are never matched by name.** A `using`
   or `require` that resolves to no repository file becomes an
   *external reference*. It is not drawn as an edge. It is counted in
   `coverage.md` under its own heading ("external, unresolved: N of M
   imports") with its denominator, and it is not a Gap, since nothing was
   left unread. Only constructs that cannot be analysed (computed paths,
   preprocessor-built includes) are Gaps.
4. **Action trust model:** never `pull_request_target`. Same-repo PRs get
   the sticky comment directly. Fork PRs use the documented two-workflow
   split: a read-only `pull_request` job uploads the report and a
   `workflow_run` job posts it. Both are shipped as examples.
5. **The Action runs the Mirofy code at the Action's own ref** (`uses:
   Hasan-Laraib/Mirofy@v0.7.0`), not a separately installed npm version.
   This needs no publish before dogfooding. Inside this repo it uses `./`.
6. **Excalidraw is built new in B3.** AGENTS.md wrongly says it exists, and
   that line is corrected in the same PR.

## Left to the builder

File layout inside packages, test fixture design, exact CLI flag names
(consistent with the existing CLI), internal ordering of the items within a
phase, and whether a single item is split into several PRs.
