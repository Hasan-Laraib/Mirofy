# Lanes Map and MCP Tools Implementation Plan

**Goal:** `mirofy lanes ... --format html` writes one offline page that draws the base architecture, marks each lane's changed components with its letter and line style, marks collisions and the relationships that carry a cited import link between two lanes, and tables every pair beneath it; and two MCP tools, `lanes` and `lanes_plan`, give agents the same structural answer and never run a command.

**Architecture:** `lanesForRepository` already scans the base; it additionally returns `drawing`, a JSON-safe description of the base model, the lane letters in the order given, and the component that owns every changed file. The report itself is untouched. A pure selector (`packages/explain/src/lanes-map.mjs`) chooses what to draw under a budget, like `selectDrawn` for delta. A core view module (`packages/core/lanes/lanes-map-view.mjs`) mirrors `repository-delta-view.mjs`: it builds an architecture document through `viewToDocument`/`safeId`, the CLI renders it with `rendererPath('architecture')` through `runNode` exactly as `commandDelta` does, and the view annotates the svg and wraps it in the page. The MCP server gains two tools that reach the repository through a host-supplied `context.lanesFor`, as `change_impact` does through `impactFor`.

**Tech Stack:** Node 20.12+, ESM, zero runtime dependencies, `node:test`, git 2.38+.

**Spec:** `docs/superpowers/specs/2026-12-23-mirofy-proof-design.md`, section "3. Lanes surfaces", build-order step 4, under its Constraints, Non-goals and Anti-goals.

## Decisions (made by the owner's delegate; binding)

1. `mirofy lanes ... --format html [--out file]` writes ONE offline HTML file (default `lanes.html`). It draws the BASE architecture: the components the lanes touch plus their direct neighbours, under `--budget` (default 24, as delta). Each lane's changed components carry the lane's letter badge (A, B, C ... in the order the lanes are given) and the lane's outline; a component changed by two or more lanes gets a distinct collision mark; relationships carrying a cited coupling link between two lanes are marked. Never colour alone. Under the diagram: the pairs table (verdict, why, cited links, conflicts, Proof matrix when present), notes, merge order, hub files, gaps and unproven reasons, warnings, commit shas. Rendering path is `commandDelta`'s, unchanged.
2. The base model reaches the drawing as an additive return value of `lanesForRepository` (`drawing`); the JSON report's keys do not change and `--json` output is byte-identical.
3. Scopes mode (`--scope`) also draws, from the base.
4. New page strings go into all 12 locales in `packages/core/renderers/shared/i18n.mjs`.
5. MCP: `lanes` (refs; optional base, testPatterns) and `lanes_plan` (scopes: name -> globs) are structural only. No prove/setup/share over MCP: a command an agent sends is not one the user typed. The tool description says so and points to the CLI's `--prove`. The answer is text (`renderLanesText` plus warnings, unproven counts and the no-command line) followed by the JSON report as a second text item (the convention of every tool at protocol 2024-11-05). Respects `MAX_LANES`; "unavailable" without a host function.
6. Every new flag in the CLI usage; prepublish-guard WALK runs `--format html`; conformance rows 6.94-6.98 with `testTitle` equal to the test titles; README and docs/lanes.md updated under `npm run check:readme`; CHANGELOG entry dated 2026-12-25; the 10 MB budget holds.
7. Tests use `makeLanesFixture` from `packages/conformance/test/helpers/lanes-fixture.mjs`.

Resolved ambiguities: `--out` is a file (one page, as delta's `--out file`), not the spec's `--out dir`. Lanes are outlined, not tinted (a fill tint would change node text contrast measured by row 4.18). Structured content is the JSON as a second text item; `structuredContent` waits for build step 5. The drawing data is a separate return value, not part of the report (an existing test requires the same report whatever the ref order). A run where no lane touches a component still writes the page and exits 0, holding the tables and saying why there is no diagram.

Not in this plan: static SVG for a lanes map, a browser accessibility run (row 6.43 style), and the pull-request "Collisions" line (spec step 9).

## Global Constraints

- Zero runtime dependencies; Node 20.12 or later; ESM; deterministic: same inputs and same lane order give the same bytes. Every list is sorted; no wall-clock values or scratch paths in the page.
- No language model. No network: the page loads nothing, links only to the repository host's blob URLs when `origin` names a known forge, and holds one inline script (the theme toggle).
- No score. A verdict is the report's verdict; the page adds no ranking.
- Nothing dropped: every changed file not on the diagram is listed with its reason (`no-component`, `not-in-base`, `budget`); every coupling link that cannot be placed on a relationship is listed with its reason (`same-component`, `no-relationship`, `no-component`, `not-in-base`, `budget`).
- Never colour alone: each lane is a letter, an outline style and a badge shape; a collision is a × glyph plus a dash-dot outline plus words in the accessible name; a link is a lettered midpoint badge plus a dotted path.
- MCP never runs a command and never passes `prove` to the host.
- The report JSON is unchanged. Existing lanes tests keep their expectations, except one 6.84 case that used `--format html` as the example of a bad format; it moves to `--format pdf`.
- Temporary directories only from `fs.mkdtempSync` on the default `fs` import (`scripts/check-scratch.mjs`), removed in `finally`, on SIGINT and on SIGTERM, with `maxRetries: 3` for Windows locks.
- `packages/core` changes are re-baselined with `npm run check:drift -- --update`, each re-baseline explained in its commit body. `packages/core/package.json` `files` gains `"lanes"`.
- Commits authored by Hasan-Laraib <lxh417bham@gmail.com>, no co-author trailer, no mention of AI tools. Do not push.
- Conformance rows 6.94-6.98 (`origin: 'N'`, `phase: 'P5'`, `proof: 'lanes-map.test.mjs'`); confirm free with `grep "id: '6.9" packages/conformance/src/matrix.mjs`. Test titles carry the row id in brackets.

## Review Focus (likeliest real-world failure inputs)

1. **A lane that touches no component, or only root files** (`docs` changes `README.md`; `hub-a`/`hub-b` change `CHANGELOG.md`). Their files map to no component, never guessed onto one; listed under "Changed but not on the diagram" with `no-component`; the legend says the lane changes no component on the diagram. When no lane touches a component, the page still holds every table and says why there is no diagram (exit 0). Pinned: Task 1 (third 6.94 test), Task 2 (`[6.95] a lane that changes no component ...`), Task 3 (`[6.96] a page with nothing to draw ...`).
2. **More lanes than colours** (`MAX_LANES` = 8, `LANE_COLOURS` = 4): lanes E-H reuse A-D's colours with a dashed outline and a square badge; the letter is the identity; each (colour, dash, shape) triple is distinct. Pinned: Task 2 (`[6.95] eight lanes get eight letters ...`), Task 3 (`[6.96] every lane mark is a letter and a line style ...`).
3. **Names with HTML/Markdown specials**: refs allow `& < > " '`, scope names are free text, component labels are directory names. Escaped in text, attributes, svg `aria-label`s and the legend. Pinned: Task 3 (`[6.96] names and labels with HTML specials are escaped everywhere on the page`), Task 4 (scope named `x<y>&"z"` end to end).
4. **A conflicting pair with no merge to draw** (`rename` + `conflict`; a lane that does not land): the base is still drawn with `src` marked as a collision; the pair row lists the conflicted files, the merge cell says "not run" with the report's reason, and the merge order says merge one, rebase the other, re-run. Pinned: Task 3 (`[6.96] a conflicting pair is tabled ...`), Task 4 (`[6.97] ... and a conflicting pair with no merge`).
5. **A huge repository over budget**: changed components drawn first, the rest listed with `budget`; neighbours fill only the space left; externals are never neighbours; `--budget` below 2 exits 2. Pinned: Task 2 (`[6.95] the budget keeps changed components first ...`), Task 4 (`[6.97] html-only flags are refused ...`).

Platform: on Windows `--out` may be a backslash path into a directory that does not exist yet, scratch removal can hit EBUSY, and `lanes_plan` globs may use backslashes. Pinned: Task 4 (nested `--out` built with `path.join`, scratch gone afterwards), Task 5 (`[6.98] lanes_plan ... takes backslashes`).

---

## Shared Interfaces (used across tasks)

```js
// packages/explain/src/lanes-map.mjs (pure)
export const LANE_LETTERS;            // Object.freeze(['A','B','C','D','E','F','G','H']); length === MAX_LANES
export const DEFAULT_BUDGET;          // 24
export function laneKeys(given: string[]): Array<{name: string, letter: string, index: number}>
  // given order; TypeError when given.length > MAX_LANES or names repeat
export function lanesDrawing({ base, given, baseSide, laneSides, report }): LanesDrawing
export function selectLanesDrawn(drawing: LanesDrawing, report: LanesReport, { budget = DEFAULT_BUDGET } = {}): LanesDrawn

/** @typedef LanesDrawing
 * { schemaVersion: 1,
 *   base: { sha: string, ref: string },
 *   keys: Array<{name, letter, index}>,
 *   components: Array<{id, label, kind}>,              // base model, sorted by id
 *   relationships: Array<{id, from, to, label}>,       // base model, sorted by id
 *   files: Record<string, {component: string|null, where: 'base'|'lane'|null}> }  // every changed path and every coupling-link endpoint, '/'-separated
 *
 * @typedef Link  // a report coupling link: {from: lane, to: lane, importer, imported, chain, cite}
 * @typedef LanesDrawn
 * { budget: number,
 *   nodes: Array<{id, label, kind, lanes: string[], collision: boolean}>,   // lanes in key order
 *   edges: Array<{id, from, to, label, links: Link[]}>,
 *   offMap: Array<{lane: string, path: string, reason: 'no-component'|'not-in-base'|'budget'}>,
 *   unplaced: Array<{link: Link, reason: 'same-component'|'no-relationship'|'no-component'|'not-in-base'|'budget', component?: string}> }
 */

// packages/explain/src/lanes-repo.mjs
export async function lanesForRepository(dir, settings): Promise<{report, warnings: string[], drawing: LanesDrawing}>

// packages/core/lanes/lanes-map-view.mjs
export const LANE_COLOURS;            // 4
export const COLLISION_GLYPH;         // '\u00d7'
export const LANE_TOKENS;             // {light: {'--lane-0'..'--lane-3','--lanes-collision','--lanes-link','--lanes-on-mark'}, dark: {...}}
export function lanesTokenCss(): string
export const LANES_MARK_CSS: string   // class selectors only
export function lanesDocument(drawn, { viewToDocument, safeId, title, subtitle, locale }): {document, nodeIds: Map<string,string>, edgeIds: Map<string,string>}
export function annotateLanesSvg(svg, drawn, keys, { nodeIds, edgeIds }, { locale = 'en' } = {}): string
export function renderLanesHtml({ report, drawn, keys, svg /* string|null */, css, nodeIds, title, locale, theme, preset, repository, warnings }): string

// packages/mcp/src/server.mjs
// context.lanesFor?: (options: {refs?: string[], scopes?: Array<{name, globs}>, base?: string, testPatterns?: string[]}) => Promise<{report, warnings: string[]}>
export const LANES_NO_COMMANDS: string
export function lanesToolText(report, warnings: string[]): string
```

---

### Task 1: The drawing data from `lanesForRepository`

**Files:**
- Create: `packages/explain/src/lanes-map.mjs` (`LANE_LETTERS`, `laneKeys`, `lanesDrawing` only)
- Modify: `packages/explain/src/lanes-repo.mjs` (`refsMode`/`scopesMode` return `{report, drawing}`; `lanesForRepository` returns `{report, warnings, drawing}`; JSDoc updated)
- Create (test): `packages/conformance/test/lanes-map.test.mjs` (builds `makeLanesFixture(tmp)` once, like lanes.test.mjs)
- Modify: `packages/conformance/src/matrix.mjs` (row 6.94)

**Interfaces:**
- Consumes: the base scan's `side` (`componentOf`, `model.components`, `model.relationships`), each lane's scanned `side` (landed state, or its own commit when it does not land), and the report.
- `lanesDrawing` rules: component label `labels[0] ?? id`; relationship label `labels[0] ?? null`. Per path: if `baseSide.componentOf(path)` is a base component id → `{component, where:'base'}`; else if the side of a lane that changes the path (or either lane of a link) owns it → `{component, where:'lane'}`; else `{component:null, where:null}`. Paths normalised with `replaceAll('\\','/')`. `keys` = `laneKeys(given)`: `refs` as given (refs mode) or scope names as given (scopes mode).
- The report is untouched: the existing `assert.deepEqual(reversed.report, report)` still holds.

- [ ] Step 1: failing tests:
  - `'[6.94] lanesForRepository hands the drawing the base model and the component of every changed file, and the report is unchanged'` — refs `['report','docs','rename']`, base `main`: `drawing.base.sha === refs.main`; component ids include `src` and `src/lib`; a relationship `src`→`src/lib` exists; `files['src/report.js']` deep-equals `{component:'src', where:'base'}`; `files['src/lib/arith.js'].component === 'src/lib'`; `files['README.md']` deep-equals `{component:null, where:null}`; `keys.map(k => k.letter + k.name)` deep-equals `['Areport','Bdocs','Crename']`; `'drawing' in report` is false; refs reversed → report deep-equals the first run's and `keys[0].name === 'rename'`.
  - `'[6.94] planned scopes are drawn from the base too, with letters in the order the scopes are given'` — scopes `app=src/app.js`, `lib=src/lib/**` → keys `app` A, `lib` B; `files['src/app.js'].component === 'src'`.
  - `'[6.94] a lane that changes only files no component owns maps them to no component, never to a guessed one'` (Review Focus 1) — refs `['hub-a','hub-b']`: `files['CHANGELOG.md']` deep-equals `{component:null, where:null}`.
- [ ] Step 2: `node --test packages/conformance/test/lanes-map.test.mjs` → fail (no `drawing`).
- [ ] Step 3: implement; add row 6.94 (`name: 'lanes hands the map the base model and each changed file\'s component, leaving the report unchanged'`, `testTitle` = the three titles).
- [ ] Step 4: `node --test packages/conformance/test/lanes-map.test.mjs packages/conformance/test/lanes.test.mjs packages/conformance/test/replay.test.mjs && npm run test:conformance` → PASS, no existing expectation changed.
- [ ] Step 5: commit `feat(lanes): hand the base model and file owners to the map, report unchanged`.

### Task 2: What to draw (`selectLanesDrawn`, pure)

**Files:**
- Modify: `packages/explain/src/lanes-map.mjs` (add `DEFAULT_BUDGET`, `selectLanesDrawn`)
- Test: `packages/conformance/test/lanes-map.test.mjs` (synthetic `drawing`/`report` objects; no git)
- Modify: `packages/conformance/src/matrix.mjs` (row 6.95)

**Rules the tests pin:**
- Node `lanes` = lanes with a changed path whose `files[path]` is `{where:'base', component: id}`, in key order; `collision` = `lanes.length >= 2`.
- Draw order: (1) changed components — collisions first, then more lanes, then lowest key index, then id; (2) endpoints of relationships that carry a link; (3) direct neighbours of changed components over base relationships, excluding `kind === 'external'`, by degree (externals not counted) descending then id. Cut at `Math.max(0, budget)`.
- A link maps to the base relationship `files[importer].component` → `files[imported].component`. Same component both ends → `unplaced` `same-component`; either end without component → `no-component`; no such relationship → `no-relationship`; relationship not drawn → `budget`.
- `edges` = base relationships with both ends drawn, each with its `links` sorted by key index of `from`, then importer.
- `offMap`: changed paths with `component:null` → `no-component`; `where:'lane'` → `not-in-base`; component cut → `budget`; sorted by lane key index, then path.

- [ ] Step 1: failing tests:
  - `'[6.95] a component two lanes change is one collision node carrying both letters'`
  - `'[6.95] a coupling link is placed on the base relationship it runs along, and one inside a single component is listed, not drawn'`
  - `'[6.95] the budget keeps changed components first and names every one it cannot draw'` (Review Focus 5) — 60 module components in a chain plus 5 externals; lane A changes files in 30 of them; `budget: 24` → 24 nodes, all changed; the 6 cut components' files in `offMap` with `budget`; no external drawn. Second case: one changed component, budget 24 → it plus neighbours by degree, no external.
  - `'[6.95] eight lanes get eight letters, in the order given, whatever order the report lists them'` (Review Focus 2) — `LANE_LETTERS.length === MAX_LANES`; `laneKeys` of 8 names → A-H in given order; 9 names or a repeated name → `TypeError`.
  - `'[6.95] a lane that changes no component is reported off the map with its files, and an all-off-map run draws nothing'` (Review Focus 1) — `nodes`/`edges` empty, `offMap` lists `README.md` `no-component` and a `where:'lane'` path `not-in-base`.
  - `'[6.95] the selection is deterministic and ignores the order of the model\'s arrays'` — shuffled `components`, `relationships`, `files` → deep-equal result.
- [ ] Step 2: run the file → failures.
- [ ] Step 3: implement; add row 6.95 (`name: 'the lanes map draws changed components first under a budget, marks collisions and places links on base relationships, and names what it cannot draw'`).
- [ ] Step 4: run the file and `npm run test:conformance` → PASS.
- [ ] Step 5: commit `feat(lanes): choose what the lanes map draws, under a budget, naming the rest`.

### Task 3: The view: marks, tokens, page and strings

**Files:**
- Create: `packages/core/lanes/lanes-map-view.mjs`
- Modify: `packages/core/delta/repository-delta-view.mjs` — export `nodeGroupRanges`, `addClass`, `midpoint` (no behaviour change) so lanes reuses rather than copies.
- Modify: `packages/core/renderers/shared/i18n.mjs` — `lanes.*` keys, each a 12-string tuple, before the closing `};` of `MESSAGE_PAIRS`.
- Modify: `packages/core/package.json` — `files` gains `"lanes"`.
- Modify: `scripts/core-manifest.json` via `npm run check:drift -- --update`.
- Test: `packages/conformance/test/lanes-map.test.mjs`
- Modify: `packages/conformance/src/matrix.mjs` (row 6.96)

**Marks (binding):**
- Lane `i`: outline class `lanes-outline-<i>` on the node's second (stroked) `<rect>` as delta does: `stroke: var(--lane-<i % 4>)`, width 3.5, solid for `i < 4`, `stroke-dasharray: 8 4` for `i >= 4`. Badge `<g class="lanes-badge lanes-badge-<i>">`: circle for `i < 4`, rounded square for `i >= 4`, filled `var(--lane-<i % 4>)`, letter in `--lanes-on-mark`; several badges right to left along the top edge, 20px apart. Group `aria-label` gains `, ` + `lanes.status.changedBy`.
- Collision: outline class `lanes-outline-collision` (`stroke: var(--lanes-collision)`, width 4, `stroke-dasharray: 10 3 2 3`) replaces the per-lane outline; a × badge in `--lanes-collision` before the letters; `aria-label` gains `lanes.status.collision`.
- Link edge: path gets `lanes-link` (`stroke: var(--lanes-link)`, width 3, `stroke-dasharray: 1 5`, round caps) and a midpoint badge (rounded rect in `--lanes-link`) showing `<consumer letter>→<producer letter>`, several links on one edge joined by `,`.
- No fill tint (node text contrast, row 4.18, untouched). svg root gets `class="lanes-marks"`.
- Candidate colours (the contrast test decides; adjust within the existing palette until it passes): light `#0550ae`, `#8250df`, `#953800`, `#116329`, collision `#a40e26`, link `#1f2328`, on-mark `#ffffff`; dark `#58a6ff`, `#d2a8ff`, `#ffa657`, `#56d364`, collision `#ff7b72`, link `#e6edf3`, on-mark `#0d1117`.

**Page (`renderLanesHtml`)** — `renderDeltaHtml`'s structure: `<html lang dir data-theme data-preset>`; artifact CSS + `lanesTokenCss()` + `LANES_MARK_CSS` + page CSS; one inline script for the theme toggle only (reuse `delta.theme.*` strings). Header: title, base ref + short sha, mode, `report.mergeChecks` (data). Legend: each key's badge, `<bdi>` name, `@sha12`, landing state, and "changes no component on this diagram" when no node carries it; collision and link entries. Diagram: `<figure class="lanes-stage" dir="ltr">` around the svg, or `<p class="lanes-empty">` when `svg === null`. Pairs table: pair (letters + names), verdict, why (`overlap`, `together` items, proof-proven line, `notRead`, with localized prefixes and paths in `<code dir="ltr">`), cited links (`cite` parsed `path:line@sha` → `hostOrLocal(repository).blobUrl` link when the host is known, else plain `<code>`), conflicts, and Proof A / B / merge only when `report.proof` (missing side → `lanes.proof.notRun` + the report's reason). Then: notes per lane (data), merge order `<ol>` with `lanes.order.rebase` for conflict/breaks-together pairs, hubs, "Changed but not on the diagram" (`offMap` + `unplaced`, each with its reason), gaps and unproven (`report.gaps` and every pair's `unproven` with path, reason, cite), warnings, commits (full shas of base, each lane's sha, fork and landed, plus Proof runs' shas), `lanes.claim` with `report.claim` in a `<details>`. Every value through `escapeHtml`.

**i18n keys** (all 12 locales; `lanes.page.title`, `lanes.claim`, every `lanes.verdict.*`, `lanes.legend.collision`, `lanes.pairs.title` must differ from English in every other locale):
`lanes.page.title`, `lanes.against`, `lanes.mode.refs`, `lanes.mode.scopes`, `lanes.legend.title`, `lanes.legend.collision`, `lanes.legend.link`, `lanes.lane.offMap`, `lanes.status.changedBy`, `lanes.status.collision`, `lanes.verdict.conflict`, `lanes.verdict.breaks-together`, `lanes.verdict.coupled`, `lanes.verdict.unproven`, `lanes.verdict.independent`, `lanes.pairs.title`, `lanes.col.pair`, `lanes.col.verdict`, `lanes.col.why`, `lanes.col.links`, `lanes.col.conflicts`, `lanes.col.proof`, `lanes.why.both`, `lanes.why.unresolved`, `lanes.why.cycle`, `lanes.why.rule`, `lanes.why.proof`, `lanes.why.notRead`, `lanes.why.none`, `lanes.proof.notRun`, `lanes.notes.title`, `lanes.order.title`, `lanes.order.rebase`, `lanes.hubs.title`, `lanes.offMap.title`, `lanes.offMap.noComponent`, `lanes.offMap.notInBase`, `lanes.offMap.budget`, `lanes.offMap.sameComponent`, `lanes.offMap.noRelationship`, `lanes.gaps.title`, `lanes.warnings.title`, `lanes.commits.title`, `lanes.commits.base`, `lanes.empty`, `lanes.claim`.
Report data (reasons, notes, `mergeChecks`, `claim`) stays as the engine wrote it, as delta's gap messages do.

- [ ] Step 1: failing tests (synthetic svg built the way the existing `[6.41] the Before view ...` test builds it):
  - `'[6.96] every lane mark is a letter and a line style as well as a colour, and lanes past the fourth reuse a colour with a dashed outline and a square badge'` (Review Focus 2) — annotate six single-lane nodes: each has `lanes-outline-<i>` and a badge whose `<text>` is its letter; badge 4 is a `<rect`; `LANES_MARK_CSS` matches `/\.lanes-outline-4\{[^}]*stroke-dasharray:8 4/`; each `aria-label` contains `changed by lane`.
  - `'[6.96] a collision node says so in its accessible name, its outline and a glyph, and a link edge carries both letters'`
  - `'[6.96] the lane marks clear WCAG AA against every preset canvas in both themes'` — copy of the 6.41 loop over `PRESETS × THEMES` with `canvasSamples` and the composited mask: every `--lane-*`, `--lanes-collision`, `--lanes-link` ≥ 3:1; `--lanes-on-mark` ≥ 4.5:1 against each.
  - `'[6.96] every lanes string is translated in all 12 locales'` — `catalogKeys()` has ≥ 40 `lanes.` keys, none empty, the listed keys differ from English.
  - `'[6.96] names and labels with HTML specials are escaped everywhere on the page'` (Review Focus 3) — lane name `<img src=x onerror=alert(1)>&"'`, component label `<b>a&b</b>`: output of `renderLanesHtml` + `annotateLanesSvg` does not match `/<img\b/` or `/<b>a&b/`, contains `&lt;img src=x`, and every `aria-label="..."` contains no raw `<`.
  - `'[6.96] a page with nothing to draw still holds the pairs table and says why there is no diagram'` (Review Focus 1) — `svg: null` → no `<figure`, the `lanes.empty` text, a pairs table row.
  - `'[6.96] a conflicting pair is tabled with its conflicted files and no merge result, and the merge order says to rebase'` (Review Focus 4) — synthetic conflict pair with `proof: {a: pass, b: pass, merge: null}` shows `src/app.js` in the conflicts cell, `lanes.proof.notRun` in the merge cell, `lanes.order.rebase`.
- [ ] Step 2: run → failures.
- [ ] Step 3: implement view, i18n keys, delta exports, `files` entry; `npm run check:drift -- --update` (commit body: `packages/core/lanes/` added; three delta-view helpers exported, no behaviour change); add row 6.96 (`name: 'lanes map marks: a letter, a line style and a shape per lane, collisions and links named, contrast-measured, escaped and translated'`).
- [ ] Step 4: `node --test packages/conformance/test/lanes-map.test.mjs packages/conformance/test/architecture-delta-repo.test.mjs && npm run test:golden && npm run check:drift && npm run test:conformance` → PASS.
- [ ] Step 5: commit `feat(lanes): the lanes map view — lettered lane marks, collisions and links, measured for contrast`.

### Task 4: `mirofy lanes --format html`

**Files:**
- Modify: `packages/core/bin/mirofy.mjs` — usage line (`--format text|json|markdown|html` and `[--out file] [--budget 24] [--theme light|dark] [--lang en]   (html: one offline page of the base architecture with each lane lettered)`), `commandLanes` flags, new `lanesPage(...)` helper.
- Modify: `scripts/prepublish-guard.mjs` — `WALK.lanes.also` gains `["lanes", "left", "right", "--base", "main", "--format", "html", "--out", path.join(probe, "lanes.html")]` run on `lanesRepo`.
- Modify: `packages/conformance/test/lanes.test.mjs` — in the 6.84 bad-input case, `--format html` → `--format pdf` (same `/--format/` assertion; explain in commit body).
- Modify: `scripts/core-manifest.json` (re-baseline)
- Test: `packages/conformance/test/lanes-map.test.mjs`
- Modify: `packages/conformance/src/matrix.mjs` (row 6.97)

**Interfaces:**
- Flags: `--out`, `--budget`, `--theme`, `--lang` valid only with `--format html`, else exit 2 `lanes: --<flag> only applies with --format html.`; `--budget` whole number ≥ 2 (delta's message); `--theme` light|dark; `--lang` a supported locale, else exit 2 naming the list; `--out` default `lanes.html` in the cwd, resolved, parent directories created.
- `lanesPage({ analysed, given, flags, target })`: modules via `bundledModule('explain/src/lanes-map.mjs')`, `bundledModule('layout/src/document.mjs')`, `import('../lanes/lanes-map-view.mjs')`. `drawn = selectLanesDrawn(drawing, report, {budget})`. When `drawn.nodes.length`: scratch `fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-lanes-map-')))`, write the document, `runNode([rendererPath('architecture'), documentFile, artifactFile], {stdio:['ignore','pipe','pipe']})`, extract svg/css/preset with `commandDelta`'s three regexes, `annotateLanesSvg`; else `svg = null`. `repository` from `originWithoutCredentials(target)` (null on failure). Write `renderLanesHtml(...)`. Print `mirofy lanes: <headline> -> <path>` (headline `N lane(s), M pair(s): ...`, same counts as the text view). `finally`: remove scratch `{recursive, force, maxRetries: 3, retryDelay: 200}`; SIGINT/SIGTERM listeners remove scratch and exit 130/143; listeners removed after. Failed render → exit 1 with the first 2000 characters of stderr, no page written.
- `--ci` keeps its exit 1 rule with html. `given` = `refs` in CLI order, or scope names in CLI order.

- [ ] Step 1: failing tests:
  - `'[6.97] mirofy lanes --format html writes one offline page: the base drawn, each lane lettered in the order given, pairs tabled'` — `report docs rename --base main --format html --out <tmp>/nested/deeper/lanes.html` (parents missing): exit 0, file exists; `<html lang="en" dir="ltr"`; no `<script src`, no `<link`, no `http` other than the svg namespace; `data-node-id="src"` in a group with `lanes-collision` and badges A and C; `src/lib` carries C; the docs legend entry says `lanes.lane.offMap` and `README.md` is listed under `lanes.offMap.title`; the `breaks together` row cites `src/report.js:1@`; a second run writes identical bytes; no new `mirofy-lanes-map-*` in `os.tmpdir()`; `git worktree list` and `for-each-ref refs/mirofy` unchanged.
  - `'[6.97] mirofy lanes --format html draws planned scopes from the base, and a conflicting pair with no merge'` (Review Focus 3, 4) — `--scope 'x<y>&"z"=src/lib/**' --scope app=src/app.js` exit 0, page has `x&lt;y&gt;&amp;&quot;z&quot;` and no `x<y>`; refs `rename conflict`: the conflict row lists `src/app.js`, the rebase line is present, `src` is a collision.
  - `'[6.97] html-only flags are refused without --format html, and a bad --budget, --theme or --lang exits 2'` — `--out x.html` (text), `--budget 1 --format html`, `--format html --theme blue`, `--format html --lang xx`: each exit 2, stderr names the flag, nothing written.
  - `'[6.97] --lang renders the lanes page in that locale, right to left for Arabic, with the diagram kept left to right'` — `<html lang="ar" dir="rtl"`, `<figure class="lanes-stage" dir="ltr">`, `translateMessage('ar','lanes.verdict.breaks-together')` present.
  - `'[6.97] mirofy lanes --json is unchanged by the map: no drawing data in the report'` — CLI JSON has no `drawing` key and deep-equals `JSON.parse(JSON.stringify((await lanesForRepository(dir, {refs, base:'main'})).report))`.
- [ ] Step 2: run → fail.
- [ ] Step 3: implement, usage, WALK, the 6.84 case; `npm run check:drift -- --update`; row 6.97 (`name: 'mirofy lanes --format html writes one offline page of the base architecture with each lane lettered, refs and scopes alike'`).
- [ ] Step 4: `node --test packages/conformance/test/lanes-map.test.mjs packages/conformance/test/lanes.test.mjs && npm run test:conformance && node scripts/prepublish-guard.mjs` → PASS, the guard walking `lanes --format html` from the installed tarball.
- [ ] Step 5: commit `feat(cli): mirofy lanes --format html, the lanes map as one offline page`.

### Task 5: MCP `lanes` and `lanes_plan`

**Files:**
- Modify: `packages/mcp/src/server.mjs` — two `TOOLS` entries, `lanesTool`, `lanesPlanTool`, `lanesToolText`, `LANES_NO_COMMANDS`, `callTool` dispatch, `handleMessage` JSDoc (`lanesFor`); import `MAX_LANES` from `../../explain/src/lanes.mjs` and `renderLanesText` from `../../explain/src/lanes-view.mjs`.
- Modify: `packages/mcp/bin/mcp.mjs` — `lanesFor: (options) => lanesForRepository(repoRoot, { ...options, prove: null })`.
- Modify: `packages/core/bin/mirofy.mjs` — `commandMcp`: same `lanesFor` on `process.cwd()` via `bundledModule('explain/src/lanes-repo.mjs')`; `scripts/core-manifest.json` re-baseline.
- Modify: `packages/conformance/test/mcp-server.test.mjs` — `NON_VERB_TOOLS` gains `lanes`, `lanes_plan`.
- Modify: `README.md` — "14 tools" → "16 tools" at both places (`check:readme` counts `TOOLS.length`).
- Test: `packages/conformance/test/lanes-map.test.mjs`
- Modify: `packages/conformance/src/matrix.mjs` (row 6.98)

**Interfaces:**
- `lanes` input schema: `refs` (array of strings, `minItems: 2`, `maxItems: MAX_LANES`, required), `base` (string), `testPatterns` (array of strings); no other properties. Description: which branches collide (conflict, breaks together, coupled, unproven, independent), each finding cited `path:line@sha`, a merge order, import reachability not behaviour; "never runs a command: tests run only when the user types `mirofy lanes <refs> --prove "<command>"` in a terminal"; an `unproven` pair is not independent.
- `lanes_plan` input schema: `scopes` (object, values non-empty arrays of glob strings, 2..`MAX_LANES` entries, required), `base`, `testPatterns`. Description: planned work before branches exist; no merge is built, so "independent" means only no shared file and no import at the base; never runs a command.
- Refusals (`isError: true` content, host never called): no `context.lanesFor` → `lanes: this session has no access to the repository. Start the server from inside the repository the model was built from.`; any of `prove`, `setup`, `share`, `timeout`, `command` among the arguments → text naming `LANES_NO_COMMANDS` and the CLI form; `refs` not 2..`MAX_LANES` strings; `scopes` not 2..`MAX_LANES` names, or a name with empty/non-string globs.
- `lanesTool` → `context.lanesFor({ refs, base, testPatterns })`; `lanesPlanTool` → `scopes: Object.entries(args.scopes).map(([name, globs]) => ({ name, globs }))`, insertion order kept (`lanesForRepository` already normalises backslashes). Undefined keys omitted; `prove` never present.
- `lanesToolText(report, warnings)`: `warning: <w>` lines, then `renderLanesText(report)`, then, when any pair is `unproven`, `<n> pair(s) unproven: something either side changed could not be read, so they are not independent.`, then `LANES_NO_COMMANDS` (`Structural only: no command was run. To run the tests each side reaches on each side and on the merge, run mirofy lanes <refs> --prove "<command>" yourself.`).
- Content: `[{type:'text', text: lanesToolText(...)}, {type:'text', text: JSON.stringify(report, null, 2)}]`, `isError: false`. A rejection becomes tool content with `isError: true` through `handleMessage`'s existing path.

- [ ] Step 1: failing tests:
  - `'[6.98] lanes and lanes_plan are advertised, structural only, and say they never run a command'` — both in `TOOLS`; descriptions match `/never runs a command/` and `/--prove/`; neither `inputSchema.properties` has `prove`, `setup`, `share`, `timeout`, `command`; `refs.maxItems === MAX_LANES`; without `lanesFor` both answer `isError` `/no access to the repository/`.
  - `'[6.98] lanes over MCP answers from the repository with gaps and unproven pairs in the text, and refuses a command'` — context `lanesFor` wraps `(o) => lanesForRepository(dir, { ...o, base: o.base ?? 'main' })` and records `o`; `refs ['body','report']` → text includes `body + report: coupled` and `LANES_NO_COMMANDS`, content[1] parses to the report, recorded options have no `prove` key; `{refs:['body','report'], prove:'npm test'}`, `refs:['rename']`, and 9 refs → `isError`, no recorded call; a stub returning one `unproven` pair (reason `computed import specifier`) and warnings `['w1']` → text contains `warning: w1`, `1 pair(s) unproven` and the reason; a stub throwing `"no-such-ref" names no commit` → `isError` `/no-such-ref/`.
  - `'[6.98] lanes_plan turns named globs into planned scopes, keeps their order, and takes backslashes'` — `scopes: {lib:['src\\lib\\**'], app:['src/app.js']}` records `scopes` deep-equal `[{name:'lib', globs:['src\\lib\\**']}, {name:'app', globs:['src/app.js']}]` and the real run's text includes `app + lib: coupled`; `{lib: []}` and a one-scope object → `isError`.
- [ ] Step 2: run → fail.
- [ ] Step 3: implement; `NON_VERB_TOOLS` and the README tool count; `npm run check:drift -- --update`; row 6.98 (`name: 'lanes and lanes_plan over MCP: structural only, never a command, unproven stated in the text'`).
- [ ] Step 4: `node --test packages/conformance/test/lanes-map.test.mjs packages/conformance/test/mcp-server.test.mjs packages/conformance/test/impact.test.mjs && npm run test:conformance && npm run check:readme` → PASS.
- [ ] Step 5: commit `feat(mcp): lanes and lanes_plan tools — structural only, never a command`.

### Task 6: Documentation, claims and budget

**Files:**
- Modify: `README.md` — lanes section gains `mirofy lanes feature-a feature-b --base main --format html   # one offline page: the base architecture, each branch lettered` and one sentence (each lane is a letter and a line style; a component two lanes change is marked as a collision; import links between lanes are drawn on the relationship they run along); the MCP prose names `lanes` and `lanes_plan` and says they never run a command.
- Modify: `docs/lanes.md` — usage block gets `[--format text|json|markdown|html] [--out file] [--budget 24] [--theme light|dark] [--lang en]`; new "## The map" (what is drawn: base, touched components, neighbours, budget; the marks; what "Changed but not on the diagram" means; scopes drawn from the base); new "## Over MCP" (the two tools, the no-command rule and why, how to ask the user for `--prove`).
- Modify: `CHANGELOG.md` — new `## 2026-12-25` entries `### mirofy lanes --format html: the lanes map` and `### lanes and lanes_plan over MCP`, each recording the decision (letters and line styles, never colour alone; the base and not the merge is drawn; MCP never runs a command because a command an agent sends is not one the user typed), the JSON report unchanged, conformance rows 6.94-6.98. (If a `## 2026-12-25` heading already exists, add the entries under it.)
- Modify: `scripts/check-readme-claims.mjs` — one assertion `'every MCP tool that is not a query verb is named in the README'`: compute `TOOLS.filter(t => !VERBS.includes(t.name))` (import `VERBS` from `packages/explain/src/query.mjs`) and require each `` `name` `` in the README.

- [ ] Step 1: docs and changelog; add the assertion.
- [ ] Step 2: `npm run check:readme && npm run check:changelog && npm run check:size` → PASS (size under 10 MB; report the measured figure in the commit body).
- [ ] Step 3: commit `docs: the lanes map and the lanes MCP tools`.

### Task 7: Verification

- [ ] Step 1: `npm run check` → exit 0. Fix anything it reports; every re-baseline (`npm run check:drift -- --update`, `npm run test:golden -- --update`) explained in its commit body.
- [ ] Step 2: `node scripts/prepublish-guard.mjs` → `walked N advertised command(s)`, including `lanes` with `--format html`.
- [ ] Step 3: by hand, render the fixture's `lanes.html` (refs `report docs rename`) in light and dark and with `--lang ar`; check the letters, the collision on `src`, the table and the off-diagram list; confirm `git worktree list` and `git for-each-ref refs/mirofy` in the fixture are unchanged.
- [ ] Step 4: if Step 1 needed fixes, commit them as `fix(lanes): ...` with the reason.
