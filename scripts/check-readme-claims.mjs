// @ts-check
// The README states numbers about this repository. This checks they are true.
//
//   node scripts/check-readme-claims.mjs
//
// Written after a review found three of them wrong at once: the conformance
// matrix had grown from 97 rows to 99 and from 77 proved to 79, and the test
// count was 29 behind. None of it was dishonest -- the numbers were true when
// they were written, and the repository moved.
//
// That is exactly the failure this project exists to refuse. The README says
// "a row whose proof file passes while its own test was renamed counts as
// UNPROVEN, never as passing", and a page that miscounts its own rows while
// saying so is arguing against itself. A claim nobody checks is a claim that
// is true until it isn't, and nobody finds out.
//
// So every number in the README is either derived here from the repository, or
// written as a floor ("1,000+ tests") that stays true as the repository grows
// and fails loudly if it ever shrinks past it. A number that can only be kept
// true by remembering to update it does not belong in the README.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMPORTED_ROWS } from '../packages/conformance/src/matrix.mjs';
import { TOOLS } from '../packages/mcp/src/server.mjs';
import { VERBS } from '../packages/explain/src/query.mjs';
import { SUPPORTED_LOCALES } from '../packages/core/renderers/shared/i18n.mjs';
import { DIAGRAM_TYPES } from '../packages/core/renderers/shared/diagram-types.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');

// The page npmjs.com renders. It had no gate at all, and drifted for a week:
// every route added -- the skill, the MCP server, the plugin, the mcp command
// itself -- was invisible on the surface most people land on. The root README
// stayed correct across the same week precisely because this file watches it.
const npmReadme = fs.readFileSync(path.join(repoRoot, 'packages/core/README.md'), 'utf8');

// SKILL.md is how an agent decides whether to invoke this at all, and its
// frontmatter version has now rotted twice: it said 0.1.0 against a package on
// 0.5.5, was fixed, and said 0.5.5 against a package on 0.6.0 two days later.
// Both times a person had to notice. Nothing else in this file needs a human
// to remember it, and neither does this.
const skill = fs.readFileSync(path.join(repoRoot, 'packages/core/SKILL.md'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages/core/package.json'), 'utf8'));
const serverJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'server.json'), 'utf8'));

/** @type {Array<{claim: string, ok: boolean, detail: string}>} */
const results = [];

/**
 * Assert the README contains `expected`, and say what it should have said.
 *
 * @param {string} claim what is being checked, for the report
 * @param {string} expected the exact text the repository's own state produces
 */
function mustContain(claim, expected) {
  const ok = readme.includes(expected);
  results.push({
    claim,
    ok,
    detail: ok ? expected : `README does not contain: ${JSON.stringify(expected)}`,
  });
}

/**
 * As mustContain, for the page npmjs.com shows.
 *
 * @param {string} claim @param {string} expected
 */
function npmMustContain(claim, expected) {
  const ok = npmReadme.includes(expected);
  results.push({
    claim: `npm page: ${claim}`,
    ok,
    detail: ok ? expected : `packages/core/README.md does not contain: ${JSON.stringify(expected)}`,
  });
}

/** @param {string} claim @param {boolean} ok @param {string} detail */
function assertThat(claim, ok, detail) {
  results.push({ claim, ok, detail });
}

// ---------------------------------------------------------------------------
// The conformance matrix
// ---------------------------------------------------------------------------
const rows = IMPORTED_ROWS;
const browserRows = rows.filter((row) => row.browser).length;
const provedWithoutBrowser = rows.filter((row) => !row.browser && row.proof).length;
const unprovable = rows.filter((row) => !row.proof);

mustContain('conformance row count', `**${rows.length} rows**`);
mustContain('rows proved without a browser', `**${provedWithoutBrowser} are proved without a browser**`);
mustContain('browser-deferred rows', `${browserRows} more need headless Chrome`);
mustContain('total with a browser', `total to ${provedWithoutBrowser + browserRows}`);
// The badge at the top repeats the number, and is the copy most people read.
mustContain('conformance badge', `conformance-${provedWithoutBrowser}%20rows%20proved`);
assertThat(
  'the unproven row is named',
  unprovable.length === 1 && readme.includes(unprovable[0].id),
  unprovable.length === 1
    ? `row ${unprovable[0].id} is unproven and named in the README`
    : `expected exactly one unprovable row, found ${unprovable.length}`,
);

// ---------------------------------------------------------------------------
// Packages, dependencies, tools, presets
// ---------------------------------------------------------------------------
const packages = fs.readdirSync(path.join(repoRoot, 'packages'))
  .filter((name) => fs.existsSync(path.join(repoRoot, 'packages', name, 'package.json')))
  .sort();
const missing = packages.filter((name) => !readme.includes(`\`${name}\``));
assertThat(
  'every package appears in the package table',
  missing.length === 0,
  missing.length ? `not mentioned: ${missing.join(', ')}` : `all ${packages.length} packages listed`,
);

const withDeps = packages.filter((name) => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'packages', name, 'package.json'), 'utf8'),
  );
  return Object.keys(manifest.dependencies ?? {}).length > 0;
});
assertThat(
  'zero runtime dependencies',
  withDeps.length === 0,
  withDeps.length ? `packages with runtime deps: ${withDeps.join(', ')}` : 'no package declares one',
);

// Counted from the exported array the server actually serves, not from a
// pattern in its source: a regex over the file counted ten, because one of
// them was the server's own name.
assertThat(
  'MCP tool count',
  saysCount(TOOLS.length, 'tools'),
  `the server exports ${TOOLS.length} tools: ${TOOLS.map((tool) => tool.name).join(', ')}`,
);

const unnamedTools = TOOLS.filter((tool) => !VERBS.includes(tool.name)).filter((tool) => !readme.includes(`\`${tool.name}\``));
assertThat(
  'every MCP tool that is not a query verb is named in the README',
  unnamedTools.length === 0,
  unnamedTools.length ? `the README never names: ${unnamedTools.map((tool) => tool.name).join(', ')}` : 'all named',
);

const presets = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'packages/core/schemas/architecture.schema.json'), 'utf8'),
).properties.meta.properties.visual_preset.enum;
assertThat(
  'preset count',
  saysCount(presets.length, 'presets'),
  `the schema declares ${presets.length} presets: ${presets.join(', ')}`,
);

// ---------------------------------------------------------------------------
// Artifact sizes, measured rather than remembered
// ---------------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-readme-claims-'));
try {
  const example = path.join(repoRoot, 'packages/core/examples/web-app.architecture.json');
  const cli = path.join(repoRoot, 'packages/core/bin/mirofy.mjs');
  const html = path.join(tmp, 'a.html');
  const svg = path.join(tmp, 'a.svg');
  execFileSync(process.execPath, [cli, 'render', 'architecture', example, html], { stdio: 'ignore' });
  execFileSync(process.execPath, [cli, 'render', 'architecture', example, svg, '--format', 'svg-static'], { stdio: 'ignore' });
  const htmlKb = Math.round(fs.statSync(html).size / 1024);
  const svgKb = Math.round(fs.statSync(svg).size / 1024);
  // The README quotes a round number; this reads the number it quoted and
  // allows 8% of drift. Quoting an exact byte count would fail the build every
  // time a stylesheet gained a rule, which trains people to stop reading it.
  sizeWithin('interactive artifact size', /~(\d+) KB and earns it/, htmlKb);
  sizeWithin('static SVG size', /(\d+) KB standalone SVG/, svgKb);

  // The README says the artifact opens "with no server and no network". The
  // first version of this check tested that literally and FAILED on the very
  // first run: the viewer pulls JetBrains Mono from fonts.googleapis.com.
  //
  // The artifact does render completely without it -- the link is loaded with
  // media="print" onload, so it never blocks paint, and the body stack falls
  // back to system monospace. But "it degrades nicely" is not "no network", and
  // a page that opens your architecture also tells Google you opened it.
  //
  // So this checks the guarantee that is actually true and is worth more than
  // the flat one: NOTHING THE ARTIFACT NEEDS COMES FROM THE NETWORK. Every
  // external reference must be a font, and every font reference must be in a
  // form that cannot block or change what the diagram says. A CDN script, a
  // remote image, an analytics beacon, a CSS url(), or that same font link with
  // its async attributes dropped all fail here -- which is the difference
  // between a real check and one written around the thing that broke it.
  const artifact = fs.readFileSync(html, 'utf8');
  const external = [...artifact.matchAll(/<(link|script|img|iframe)\b[^>]*>/gi)]
    .map((match) => match[0])
    .filter((tag) => /(?:href|src)=["'](?:https?:)?\/\//i.test(tag))
    .concat([...artifact.matchAll(/url\(\s*["']?(?:https?:)?\/\/[^)]*\)/gi)].map((m) => m[0]))
    .concat([...artifact.matchAll(/@import\s+(?:url\()?["']?https?:[^;]*/gi)].map((m) => m[0]));

  const FONT_HOST = /fonts\.(?:googleapis|gstatic)\.com/i;
  // A reference is harmless only if it is a font AND cannot affect first paint:
  // a connection hint, an async stylesheet, or one behind <noscript> (and this
  // viewer does not run without script at all).
  const harmless = (tag) => FONT_HOST.test(tag) && (
    /rel=["'](?:preconnect|dns-prefetch)["']/i.test(tag)
    || (/media=["']print["']/i.test(tag) && /onload=/i.test(tag))
    || artifact.includes(`<noscript>
    ${tag}`)
  );
  const blocking = external.filter((tag) => !harmless(tag));
  assertThat(
    'nothing the artifact needs comes from the network',
    blocking.length === 0,
    blocking.length === 0
      ? `${htmlKb} KB; ${external.length} external ref(s), all optional webfont`
      : `${blocking.length} blocking: ${blocking.map((t) => t.slice(0, 64)).join(' | ')}`,
  );

  // And the README has to SAY there is a webfont, rather than claim a purity
  // the artifact does not have. If the fetch is ever removed for real, this
  // flips and demands the sentence be strengthened -- the check refuses to let
  // the prose drift in either direction.
  const fetchesAFont = external.some((tag) => FONT_HOST.test(tag) && !/preconnect|dns-prefetch/i.test(tag));
  assertThat(
    'the README describes what the artifact fetches',
    fetchesAFont === /it does not wait for and does not need/.test(readme),
    fetchesAFont ? 'the artifact requests a webfont, and the README says so'
      : 'the artifact requests nothing; the README should drop the webfont caveat',
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// The scan of this repository, re-run
// ---------------------------------------------------------------------------
// The whole pipeline takes under three seconds, so there is no reason to quote
// these from memory. The volatile ones -- facts and cited files, which move
// every time a file is added -- are checked against what the README quotes with
// a tolerance, so ordinary growth does not fail the build. The structural ones
// are exact, because when THOSE change the README genuinely needs rewriting.
run([path.join(repoRoot, 'packages/scanner/bin/scan.mjs')], 'scan');
run([path.join(repoRoot, 'packages/model/bin/model.mjs'), '--from-graph',
  '--graph', path.join(repoRoot, 'scan/evidence-graph.json')], 'model');
run([path.join(repoRoot, 'packages/compile/bin/compile.mjs')], 'compile');

const graph = readJson('scan/evidence-graph.json');
const model = readJson('scan/model.json');
const view = readJson('scan/view.json');
const citedFiles = new Set();
for (const fact of graph.facts ?? []) if (fact.location?.path) citedFiles.add(fact.location.path);
for (const gap of graph.gaps ?? []) if (gap.path) citedFiles.add(gap.path);

within('fact count', /\*\*([\d,]+) facts\*\*/, (graph.facts ?? []).length);
within('cited file count', /across \*\*([\d,]+) files\*\*/, citedFiles.size);
mustContain('recorded gaps', `**${(graph.gaps ?? []).length} gaps**`);
mustContain(
  'components and relationships derived',
  `**${(model.components ?? []).length} components and ${(model.relationships ?? []).length}
relationships**`,
);
mustContain('components drawn', `draws
**${numberWord((view.components ?? view.nodes ?? []).length)}**`);

// The README quotes what the model DECLINED to draw, as evidence that it counts
// rather than drops. That number was written as "734 imports of `node:fs`" and
// had drifted to 784 -- and was never node:fs alone, it was every Node builtin.
// A figure about honesty that is quietly wrong is the worst one to leave
// unchecked.
const notModelled = model.notModelled ?? [];
const builtins = notModelled.find((entry) => /builtin/i.test(entry.what ?? ''));
within('Node builtin imports not drawn', /([\d,]+) imports of Node builtins/, builtins?.count ?? 0);
// The adapter list is a promise about what the tool can read. A new adapter
// that nobody adds to the README is a capability users never learn about; a
// removed one is a lie.
const adapterFiles = fs.readdirSync(path.join(repoRoot, 'packages/scanner/src/adapters'))
  .filter((name) => name.endsWith('.mjs')).map((name) => name.replace(/\.mjs$/, ''))
  // autorun is read on request and is not one of the scan's ADAPTERS, so it is
  // not part of what a default scan or an empty `map` note promises.
  .filter((name) => name !== 'autorun');
// Plain substrings, not regexes: a pattern written across a line break lost its
// escape on the way into this file and became an unterminated literal. There is
// nothing here that needs a regex.
const namedInReadme = {
  imports: 'JavaScript and TypeScript** imports',
  python: '**Python** imports',
  go: '**Go** imports',
  java: '**Java** imports',
  rust: '**Rust** imports',
  kotlin: '**Kotlin** imports',
  cpp: '**C and C++** includes',
  csharp: '**C#** usings and project references',
  php: '**PHP** uses and includes',
  ruby: '**Ruby** requires',
  workspace: 'workspaces ',
  routes: 'Express and Next routes',
  compose: 'docker-compose',
};
const unlisted = adapterFiles.filter((name) => !(name in namedInReadme)
  || !readme.includes(namedInReadme[name]));
assertThat(
  'every scanner adapter is named in the README',
  unlisted.length === 0,
  unlisted.length === 0 ? `${adapterFiles.length} adapters, all listed`
    : `not described: ${unlisted.join(', ')}`,
);
// The same promise, in the place it matters more. When `map` reads nothing it
// prints this list, and that is the one moment a user is actively asking what
// the tool can do. It said "JavaScript and TypeScript imports, package.json
// workspaces, Express and Next routes, and docker-compose" for five releases
// after Python shipped -- so anyone who pointed it at a Python repository and
// hit an unread file was told Python was not supported.
const cliSource = fs.readFileSync(
  path.join(repoRoot, 'packages/core/bin/mirofy.mjs'), 'utf8');
const noteStart = cliSource.indexOf('files were not read by any adapter');
const noteEnd = cliSource.indexOf('Every unread file is named in', noteStart);
const coverageNoteText = noteStart < 0 || noteEnd < 0 ? ''
  : cliSource.slice(noteStart, noteEnd);
const namedInNote = {
  imports: 'JavaScript and TypeScript imports',
  python: 'Python imports',
  go: 'Go imports',
  java: 'Java imports',
  rust: 'Rust imports',
  kotlin: 'Kotlin imports',
  cpp: 'C and C++ includes',
  csharp: 'C# usings and project references',
  php: 'PHP uses and includes',
  ruby: 'Ruby requires',
  workspace: 'workspaces',
  routes: 'Express and Next routes',
  compose: 'docker-compose',
};
const missingFromNote = adapterFiles.filter((name) => !(name in namedInNote)
  || !coverageNoteText.includes(namedInNote[name]));
assertThat(
  'every scanner adapter is named in the note `map` prints when it reads nothing',
  coverageNoteText.length > 0 && missingFromNote.length === 0,
  coverageNoteText.length === 0
    ? 'could not find the coverage note in bin/mirofy.mjs'
    : (missingFromNote.length === 0 ? `${adapterFiles.length} adapters, all named`
      : `the note does not mention: ${missingFromNote.join(', ')}`),
);

// ---------------------------------------------------------------------------
// The two graphics at the top of the README
// ---------------------------------------------------------------------------
// assets/pipeline.svg was carrying "230 files", "987 facts", "8 gaps" while the
// repository had moved to 196 / 1,089 / 10. Nobody had lied; the numbers were
// right when they were drawn, and an SVG is not somewhere anyone thinks to look
// for stale figures. That is the same defect this file was written to kill in
// the README prose, so the graphics now answer to it too.
const pipelineSvg = fs.readFileSync(path.join(repoRoot, 'assets/pipeline.svg'), 'utf8');
const svgFigure = (claim, re, actual, tolerance = 0) => {
  const found = pipelineSvg.match(re);
  if (!found) return assertThat(claim, false, `pipeline.svg no longer contains ${re}`);
  const quoted = Number(found[1].replace(/,/g, ''));
  const ok = tolerance ? Math.abs(quoted - actual) <= actual * tolerance : quoted === actual;
  return assertThat(claim, ok, `pipeline.svg says ${found[1]}, the scan says ${actual}`);
};
const drawn = (view.components ?? view.nodes ?? []).length;
const components = (model.components ?? []).length;
svgFigure('pipeline.svg: files', /([\d,]+) files</, citedFiles.size, 0.15);
svgFigure('pipeline.svg: facts', /([\d,]+) facts/, (graph.facts ?? []).length, 0.15);
svgFigure('pipeline.svg: gaps', /· ([\d,]+) gaps</, (graph.gaps ?? []).length);
svgFigure('pipeline.svg: components', /([\d,]+) components</, components);
svgFigure('pipeline.svg: drawn', /([\d,]+) drawn/, drawn);
// The graphic says "12 drawn · 7 named": the seven a bounded view leaves out are
// named in the artifact rather than dropped. If that arithmetic stops holding,
// the sentence the graphic is making has stopped being true.
svgFigure('pipeline.svg: named', /· ([\d,]+) named</, components - drawn);

// Every picture the README points at has to be there. A renamed or regenerated
// asset leaves a broken image on the project's front page, which is both the
// most visible possible defect and the one nothing was watching for.
// srcset as well as src: a <picture> source that points at a missing file
// fails silently for exactly the readers it was added for, and unlike a broken
// <img> it does not even leave alt text behind.
const referenced = [...new Set([
  ...[...readme.matchAll(/src="(assets\/[^"]+)"/g)].map((m) => m[1]),
  ...[...readme.matchAll(/srcset="(assets\/[^"]+)"/g)].map((m) => m[1]),
])];
const brokenImages = referenced.filter((rel) => !fs.existsSync(path.join(repoRoot, rel)));
assertThat(
  'every image the README points at exists',
  brokenImages.length === 0,
  brokenImages.length === 0 ? `${referenced.length} referenced, all present`
    : `broken: ${brokenImages.join(', ')}`,
);
// The "Ten diagram types" showcase. It is a grid of tiles, one per type, and
// the way it goes stale is quiet: a type is registered and never gets a tile,
// or a type is renamed and its tile keeps the old name, a picture of a file
// that still exists, and a link to a gallery page that no longer does. So the
// tiles are held to the registry as a set, each tile's picture, name and link
// have to agree on which type they are, and each picture has to carry the
// marker scripts/build-type-previews.mjs writes, so a hand-made one fails.
// That the files exist is the check just above.
const showcaseHeading = /^## (\S+) diagram types$/m.exec(readme);
const showcaseStart = showcaseHeading ? showcaseHeading.index : -1;
const showcaseEnd = showcaseStart < 0 ? -1 : readme.indexOf('\n## ', showcaseStart + 1);
const showcase = showcaseStart < 0 ? '' : readme.slice(showcaseStart, showcaseEnd < 0 ? undefined : showcaseEnd);
assertThat('type showcase: the section is there, counted from the registry',
  showcaseHeading !== null
    && showcaseHeading[1].toLowerCase() === numberWord(DIAGRAM_TYPES.length).toLowerCase(),
  showcaseHeading === null ? 'README has no "## <n> diagram types" section'
    : `heading says "${showcaseHeading[1]}", the registry declares ${DIAGRAM_TYPES.length}`);
const showcaseSlug = showcaseHeading ? `#${showcaseHeading[0].slice(3).toLowerCase().replace(/\s+/g, '-')}` : '';
assertThat('type showcase: the section-link row points at it',
  showcaseSlug !== '' && readme.includes(`href="${showcaseSlug}"`),
  `no link to ${showcaseSlug || 'the showcase'} in the README`);

const tiles = [...showcase.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => {
  const cell = m[1];
  return {
    image: /src="assets\/types\/([^"/]+)\.svg"/.exec(cell)?.[1] ?? null,
    name: /<strong>(?:<a [^>]*>)?([^<]+)/.exec(cell)?.[1]?.trim() ?? null,
    links: [...cell.matchAll(/\/gallery\/([^"/]+)--classic\.html"/g)].map((link) => link[1]),
  };
});
const tileTypes = tiles.map((tile) => tile.image);
const untiled = DIAGRAM_TYPES.filter((type) => !tileTypes.includes(type));
const unknownTiles = tileTypes.filter((type) => !DIAGRAM_TYPES.includes(type ?? ''));
const repeatedTiles = tileTypes.filter((type, i) => tileTypes.indexOf(type) !== i);
assertThat('type showcase: one tile per registered type',
  untiled.length === 0 && unknownTiles.length === 0 && repeatedTiles.length === 0,
  [untiled.length ? `no tile for: ${untiled.join(', ')}` : '',
    unknownTiles.length ? `tile for a type the registry does not declare: ${unknownTiles.join(', ')}` : '',
    repeatedTiles.length ? `more than one tile for: ${repeatedTiles.join(', ')}` : '']
    .filter(Boolean).join('; ') || `${tiles.length} tiles, ${DIAGRAM_TYPES.length} types`);
const mismatchedTiles = tiles.filter((tile) => tile.name !== tile.image
  || tile.links.length === 0 || tile.links.some((link) => link !== tile.image));
assertThat('type showcase: each tile names, shows and links the same type',
  mismatchedTiles.length === 0,
  mismatchedTiles.length === 0 ? 'picture, name and gallery link agree on every tile'
    : mismatchedTiles.map((tile) => `${tile.image}: named ${tile.name}, links ${tile.links.join('/') || 'nothing'}`)
      .join('; '));
const handMadeTiles = DIAGRAM_TYPES.filter((type) => {
  const file = path.join(repoRoot, 'assets/types', `${type}.svg`);
  return fs.existsSync(file)
    && !fs.readFileSync(file, 'utf8').includes('<!-- generated by scripts/build-type-previews.mjs -->');
});
assertThat('type showcase: every tile came from build-type-previews.mjs',
  handMadeTiles.length === 0,
  handMadeTiles.length === 0 ? 'the generator marker is in every tile'
    : `no generator marker in: ${handMadeTiles.join(', ')} -- run: npm run build:type-previews`);

// The captures are a set: build-screenshots.mjs writes all five in one run, so
// a missing one means somebody committed a partial run.
const captures = ['hero', 'hero-dark', 'search', 'passport', 'trace', 'lens']
  .map((name) => `assets/viewer-${name}.png`);
const missingCaptures = captures.filter((rel) => !fs.existsSync(path.join(repoRoot, rel)));
assertThat(
  'the viewer captures are a complete set',
  missingCaptures.length === 0,
  missingCaptures.length === 0 ? 'all five present'
    : `run: npm run build:screenshots -- missing ${missingCaptures.join(', ')}`,
);

// assets/self-model.svg is generated output that a script then decorates, which
// is a shape that rots quietly: anyone re-running the CLI over scan/diagram.json
// writes a perfectly valid hero with the animation silently gone, and no error
// anywhere. So the committed copy has to prove it came from scripts/build-hero.mjs
// and still describes the model this repository has now.
const hero = fs.readFileSync(path.join(repoRoot, 'assets/self-model.svg'), 'utf8');
assertThat(
  'self-model.svg came from build-hero.mjs',
  hero.includes('/* build-hero */'),
  hero.includes('/* build-hero */') ? 'the decoration marker is present'
    : 'the hero looks like a plain render -- run: node scripts/build-hero.mjs',
);
const heroEdges = (hero.match(/a-default h-e\d+/g) ?? []).length;
const heroPaths = (hero.match(/class="a-default/g) ?? []).length;
assertThat(
  'every edge in the hero is animated',
  heroEdges > 0 && heroEdges === heroPaths,
  `${heroEdges} of ${heroPaths} dependency edges carry a reveal`,
);
// Structural staleness is the one that matters: a hero drawn before a package
// existed is a picture of a system this repository no longer is.
const undrawnInHero = (view.components ?? view.nodes ?? [])
  .map((node) => node.label ?? node.id)
  .filter((label) => label && !hero.includes(String(label).split('/').pop()));
assertThat(
  'the hero shows the components the model draws',
  undrawnInHero.length === 0,
  undrawnInHero.length === 0 ? `all ${(view.components ?? view.nodes ?? []).length} present`
    : `missing from the hero: ${undrawnInHero.join(', ')}`,
);

// assets/evidence.svg quotes ONE fact, in full, as the proof that every drawn
// edge carries its source. It has to be a fact this repository actually holds:
// a graphic arguing "nothing is inferred silently", illustrated with an invented
// citation, would be a small demonstration of the opposite.
const evidenceSvg = fs.readFileSync(path.join(repoRoot, 'assets/evidence.svg'), 'utf8');
const citation = evidenceSvg.match(/>([\w./-]+\.mjs):(\d+)</);
if (!citation) {
  assertThat('evidence.svg: cites a source line', false, 'no file:line found in the graphic');
} else {
  const [, citedPath, citedLine] = citation;
  // The lookup is bound to the relation the graphic DRAWS, not just to the file
  // and line. Moving the citation from line 3 to line 4 used to pass this check,
  // because line 4 is also an import -- so a fact existed there, just a
  // different one, pointing somewhere else entirely. Only the object check
  // downstream noticed. A check named "the cited fact is in the evidence graph"
  // has to fail when the citation stops naming the drawn edge.
  const arrow = evidenceSvg.match(/>[^<>]*→\s*([\w./-]+)</);
  const target = arrow ? arrow[1] : null;
  const backing = (graph.facts ?? []).find((fact) => fact.location?.path === citedPath
    && (fact.location?.lines ?? [])[0] === Number(citedLine)
    && Boolean(target) && String(fact.object).endsWith(target));
  assertThat(
    'evidence.svg: the cited fact is in the evidence graph',
    Boolean(backing),
    backing ? `${citedPath}:${citedLine} is ${backing.id} (${backing.predicate})`
      : `${citedPath}:${citedLine} is not a fact this repository records`,
  );
  if (backing) {
    assertThat(
      'evidence.svg: the quoted provenance matches the fact',
      evidenceSvg.includes(`>${backing.provenance}<`),
      `the graph calls ${backing.id} ${backing.provenance}`,
    );
    assertThat(
      'evidence.svg: the quoted object matches the fact',
      evidenceSvg.includes(path.posix.basename(backing.object)),
      `${backing.id} points at ${backing.object}`,
    );
  }
}

// The gap is the other half of the argument, and it is quoted verbatim, so it
// has to still be a gap. A scanner that learns to resolve this import should
// break this graphic rather than leave it advertising a limit that is gone.
const quotedGap = evidenceSvg.match(/>(computed import specifier at line \d+[^<]*)</);
assertThat(
  'evidence.svg: the quoted gap is still recorded',
  Boolean(quotedGap) && (graph.gaps ?? []).some((gap) => gap.reason === quotedGap[1]),
  quotedGap ? `"${quotedGap[1].slice(0, 52)}..."` : 'no gap reason quoted in the graphic',
);

// ---------------------------------------------------------------------------
// Install instructions that actually work
// ---------------------------------------------------------------------------
// A README telling somebody to run `npx mirofy` before `mirofy` is published
// sends them to a 404 on their first contact with the project. A README still
// apologising for not being published a month after it was is just as wrong,
// and much likelier, because nobody goes back to delete a caveat.
//
// So the registry decides which of the two this file is allowed to be. When
// npm cannot be reached the question is not asked -- being offline is not
// evidence about anything.
// The version the package README tells people to pin to has to be a version
// that exists. It is an example, so it goes stale silently -- and stale advice
// about pinning is worse than none, because the person following it gets a
// version older than the one being described around it.
const packageReadme = fs.readFileSync(
  path.join(repoRoot, 'packages/core/README.md'), 'utf8');
const shipped = JSON.parse(fs.readFileSync(
  path.join(repoRoot, 'packages/core/package.json'), 'utf8')).version;
const pinExample = `npx mirofy-cli@${shipped} map .`;
assertThat(
  'the pinning example names the version this repository ships',
  packageReadme.includes(pinExample),
  packageReadme.includes(pinExample) ? `pins ${shipped}`
    : `packages/core/README.md does not contain: "${pinExample}"`,
);

// The locale line names a count and a list. Both come from the catalogue the
// renderer loads, so adding a locale without saying so here fails, and so does
// a README that advertises one the renderer would reject.
mustContain('viewer locale count', `**${SUPPORTED_LOCALES.length} Viewer locales**`);
mustContain('viewer locale list', SUPPORTED_LOCALES.map((locale) => `\`${locale}\``).join(', '));

// ---------------------------------------------------------------------------
// The comparison with archify
// ---------------------------------------------------------------------------
// A comparison table is the claim most tempting to round up. Mirofy's column
// is read here from the repository, so a cell cannot run ahead of what has
// merged: the diagram-type count was written while four more types sat in
// open pull requests, and the honest number then was the registry's. The
// archify column is cited in an HTML comment beside the table instead,
// because it describes a repository this script cannot see.
assertThat('diagram type count (prose)', saysCount(DIAGRAM_TYPES.length, 'diagram types'),
  `the registry declares ${DIAGRAM_TYPES.length}: ${DIAGRAM_TYPES.join(', ')}`);

// NL is declared further down, with the command walk; it is not yet bound here.
const LF = String.fromCharCode(10);
const compareStart = readme.indexOf('## Mirofy and archify');
const compareEnd = compareStart < 0 ? -1 : readme.indexOf(LF + '---' + LF, compareStart);
const compareSection = compareStart < 0 || compareEnd < 0 ? '' : readme.slice(compareStart, compareEnd);
assertThat('comparison: the section is there', compareSection.length > 0,
  'README has no "## Mirofy and archify" section ending in a rule');

/** The cells of the comparison row whose first cell is `label`, or null. */
function comparisonRow(label) {
  for (const line of compareSection.split(LF)) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells[0] === label) return cells;
  }
  return null;
}

/** Assert the Mirofy cell of row `label` passes `test`. */
function mirofyCell(claim, label, test, detail) {
  const row = comparisonRow(label);
  assertThat(`comparison: ${claim}`, row !== null && test(row[1], row),
    row === null ? `no row "${label}"` : `Mirofy cell says "${row[1]}"; ${detail}`);
}

mirofyCell('diagram types match the registry', 'diagram types',
  (cell) => cell === `✅ ${DIAGRAM_TYPES.length}`,
  `the registry declares ${DIAGRAM_TYPES.length}`);

// Each scanner adapter that reads a programming language names that language
// in the row. The others (workspaces, routes, compose) read configuration.
const ADAPTER_LANGUAGES = {
  imports: ['JavaScript', 'TypeScript'], python: ['Python'], go: ['Go'], java: ['Java'],
  rust: ['Rust'], kotlin: ['Kotlin'], cpp: ['C', 'C++'], csharp: ['C#'], php: ['PHP'],
  ruby: ['Ruby'], workspace: [], routes: [], compose: [],
};
const languageAdapters = adapterFiles.filter((name) => !(name in ADAPTER_LANGUAGES)
  || ADAPTER_LANGUAGES[name].length > 0);
const expectedLanguages = languageAdapters.flatMap((name) => ADAPTER_LANGUAGES[name] ?? [`<${name}?>`]);
mirofyCell('languages match the scanner adapters', 'languages read from source',
  (cell) => {
    const named = cell.replace(/^✅\s*/, '').split(',').map((part) => part.trim());
    return named.length === expectedLanguages.length
      && expectedLanguages.every((language) => named.includes(language));
  },
  `the adapters read: ${expectedLanguages.join(', ')}`);

const mcpRow = comparisonRow('MCP server');
assertThat('comparison: MCP tool count', mcpRow !== null && mcpRow[1] === '✅'
  && mcpRow[3].startsWith(`${TOOLS.length} tools`),
  `the server exports ${TOOLS.length} tools`);

const localeList = SUPPORTED_LOCALES.map((locale) => `\`${locale}\``).join(', ');
mirofyCell('UI locales match the catalogue', 'UI locales',
  (cell, row) => cell === `✅ ${SUPPORTED_LOCALES.length}` && row[3].includes(`Mirofy: ${localeList}.`),
  `the catalogue has ${SUPPORTED_LOCALES.length}: ${SUPPORTED_LOCALES.join(', ')}`);

// The palette row rests on conformance row 4.18, so that row must exist and
// name a proof, or the cell is citing a test that is not there.
const paletteRow = rows.find((row) => row.id === '4.18');
mirofyCell('the WCAG palette row cites a proved conformance row', 'WCAG-audited palette',
  (cell, row) => cell === '✅' && row[3].includes('conformance row 4.18')
    && paletteRow !== undefined && Boolean(paletteRow.proof),
  paletteRow ? `row 4.18 proof: ${paletteRow.proof ?? 'none'}` : 'the matrix has no row 4.18');

// Same rule for the long-image row: its tick rests on row 6.30, which must
// exist and name a proof.
const longImageRow = rows.find((row) => row.id === '6.30');
mirofyCell('the long-image row cites a proved conformance row', 'export: long images (PNG, WebP, JPG)',
  (cell, row) => cell === '✅' && row[3].includes('conformance row 6.30')
    && longImageRow !== undefined && Boolean(longImageRow.proof),
  longImageRow ? `row 6.30 proof: ${longImageRow.proof ?? 'none'}` : 'the matrix has no row 6.30');

// The walkthrough row cites the delta rows; each must exist and name a proof,
// or the tick rests on a test that is not there.
const deltaRows = ['6.40', '6.41', '6.42', '6.43'].map((id) => rows.find((row) => row.id === id));
mirofyCell('the PR-walkthrough row cites proved conformance rows', 'pull-request walkthrough on the diagram',
  (cell, row) => cell === '✅' && row[3].includes('conformance rows 6.40 to 6.43')
    && deltaRows.every((entry) => entry !== undefined && Boolean(entry.proof)),
  `rows 6.40-6.43: ${deltaRows.map((entry) => (entry ? entry.proof : 'missing')).join(', ')}`);

const rootLicense = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).license
  ?? manifest.license;
mirofyCell('licence matches the manifest', 'licence',
  (cell) => cell === manifest.license && cell === rootLicense,
  `packages/core/package.json says ${manifest.license}`);

const i18nSource = fs.readFileSync(
  path.join(repoRoot, 'packages/core/renderers/shared/i18n.mjs'), 'utf8');
// The passport line the README quotes has to be the line the viewer renders.
// A README arguing that a capped list must announce its cap, illustrated with
// a phrase the artifact does not use, is the same defect one level up.
// Read with indexOf rather than a regular expression. Every regex written
// into this repository through a generated patch has had its backslashes
// collapse at least once, and a pattern that quietly matches nothing turns a
// check into a decoration.
const KEY = "'viewer.passport.source.partial': ['";
const keyAt = i18nSource.indexOf(KEY);
const partial = keyAt < 0 ? null
  : i18nSource.slice(keyAt + KEY.length, i18nSource.indexOf("'", keyAt + KEY.length));
const quotedPassport = partial
  && partial.split('{shown}').join('3').split('{total}').join('43');
assertThat(
  'the passport line the README quotes is the one the viewer renders',
  Boolean(quotedPassport) && readme.includes(quotedPassport),
  quotedPassport
    ? (readme.includes(quotedPassport) ? `README quotes "${quotedPassport}"`
      : `README does not contain: "${quotedPassport}"`)
    : 'viewer.passport.source.partial is not in the i18n table',
);

const readmeTellsYouToNpx = /^\s*npx mirofy-cli /m.test(readme);
const readmeSaysNotLive = /`npx mirofy-cli` is not live yet/.test(readme);
let published = null;
let unreachable = 'npm was not run';
const npmCli = (() => {
  const fromEnv = process.env.npm_execpath;
  if (fromEnv && fromEnv.endsWith('.js') && fs.existsSync(fromEnv)) return fromEnv;
  const nodeDir = path.dirname(process.execPath);
  for (const candidate of [
    path.join(nodeDir, 'node_modules/npm/bin/npm-cli.js'),
    path.join(nodeDir, '../lib/node_modules/npm/bin/npm-cli.js'),
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
})();
if (npmCli) {
  try {
    execFileSync(process.execPath, [npmCli, 'view', 'mirofy-cli', 'version'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000,
    });
    published = true;
  } catch (error) {
    const detail = String(error.stderr || error.message);
    if (/E404|404 Not Found/.test(detail)) published = false;
    else unreachable = detail.split(String.fromCharCode(10))[0].slice(0, 120);
  }
} else {
  unreachable = 'npm-cli.js not found';
}

if (published === null) {
  // Reported as its own outcome rather than folded into a pass. A check that
  // could not run is not a check that succeeded, and the first version of this
  // said "ok" while silently answering nothing -- both planted faults walked
  // straight through it.
  assertThat(`install instructions match the registry (NOT CHECKED: ${unreachable})`,
    true, 'the registry could not be reached; this claim was not verified');
} else if (published) {
  assertThat('install instructions match the registry', readmeTellsYouToNpx && !readmeSaysNotLive,
    readmeTellsYouToNpx && !readmeSaysNotLive
      ? 'mirofy-cli is published and the README says npx'
      : 'mirofy-cli IS published now — lead with `npx mirofy-cli` and delete the "not live yet" note');
} else {
  const why = readmeTellsYouToNpx
    ? 'the README tells a reader to run `npx mirofy-cli`, which 404s: mirofy-cli is not on npm yet'
    : 'mirofy-cli is not published, and the README no longer says so — a reader has no way '
      + 'to know why there is no npx command';
  assertThat('install instructions match the registry', !readmeTellsYouToNpx && readmeSaysNotLive,
    !readmeTellsYouToNpx && readmeSaysNotLive
      ? 'mirofy-cli is unpublished and the README says so instead of telling you to npx it'
      : why);
}

// ---------------------------------------------------------------------------
// The benchmark, re-measured
// ---------------------------------------------------------------------------
// Re-run rather than read a stored result. The rate is a claim about THIS
// tool, and a stored number stops being one the moment the tool changes --
// which is the whole reason the replay mode exists.
const corpus = path.join(repoRoot, 'benchmarks/corpus/claude-cli');
if (fs.existsSync(path.join(corpus, 'authored-by.json'))) {
  const out = path.join(os.tmpdir(), `mirofy-readme-benchmark-${process.pid}.json`);
  try {
    execFileSync(process.execPath, [
      path.join(repoRoot, 'scripts/benchmark.mjs'), '--replay', corpus, '--out', out,
    ], { stdio: 'ignore' });
    const run = JSON.parse(fs.readFileSync(out, 'utf8'));
    // The bold form, and only the bold form: the prose mentions the rate more
    // than once, and matching anywhere let an overstated headline pass because
    // the true figure still appeared further down the page.
    mustContain('first-pass usable rate', `**${run.usable} of ${run.total}**`);
  } finally {
    fs.rmSync(out, { force: true });
  }
} else {
  assertThat('benchmark corpus present', false, `no replay corpus at ${corpus}`);
}

// ---------------------------------------------------------------------------
/** Small counts read better as words, and that is how the README writes them. */
function numberWord(n) {
  return ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven',
    'eight', 'nine', 'ten', 'eleven', 'twelve'][n] ?? String(n);
}

/** Whether the README says "<n> <noun>", as a word or a numeral. */
function saysCount(n, noun) {
  // Built with String.raw and an explicit alternation, because \b inside an
  // ordinary template literal is a BACKSPACE character rather than a word
  // boundary -- which silently produced a regex that matched nothing at all.
  const pattern = new RegExp(
    String.raw`\b(` + numberWord(n) + `|${n})` + String.raw`\s+` + noun + String.raw`\b`,
    'i',
  );
  return pattern.test(readme);
}

/** Compare a size the README quotes against the size just measured. */
function sizeWithin(claim, pattern, measuredKb) {
  within(claim, pattern, measuredKb, 0.08, 'KB');
}

/**
 * Check a number the README quotes against one just measured, with slack.
 *
 * Quoting an exact count of anything that grows would fail the build on every
 * commit that adds a file, which trains people to stop reading this.
 */
function within(claim, pattern, measured, tolerance = 0.1, unit = '') {
  const quoted = Number((pattern.exec(readme)?.[1] ?? '').replace(/,/g, ''));
  if (!Number.isFinite(quoted)) {
    assertThat(claim, false, `README quotes no number matching ${pattern} (measured ${measured}${unit})`);
    return;
  }
  const drift = Math.abs(quoted - measured) / (measured || 1);
  assertThat(claim, drift <= tolerance,
    `README says ${quoted}${unit}, measured ${measured}${unit} (${(drift * 100).toFixed(1)}% off)`);
}

/** @param {string} relative */
function readJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, relative), 'utf8'));
}

/** Run a repository script, failing loudly rather than checking a stale file. */
/**
 * The commands the CLI advertises, read from its own --help.
 *
 * Parsed rather than listed here, because a list here is a second place to
 * forget. The publish guard reads the same text for the same reason.
 *
 * @returns {Set<string>}
 */
function cliCommands() {
  const help = run([path.join(repoRoot, 'packages/core/bin/mirofy.mjs'), '--help'], 'mirofy --help');
  const found = new Set();
  for (const line of help.split(String.fromCharCode(10))) {
    const match = /mirofy(?:[.]mjs)?[ ]+([a-z][a-z-]*)/.exec(line);
    if (match) found.add(match[1]);
  }
  return found;
}

function run(argv, label) {
  try {
    return execFileSync(process.execPath, argv, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    console.error(`readme-claims: ${label} failed, so its numbers cannot be checked`);
    console.error(String(error.stderr || error.stdout || error.message).slice(0, 1200));
    process.exit(2);
  }
}

// ---------------------------------------------------------------------------
// The page npmjs.com renders
// ---------------------------------------------------------------------------
// The pinned example is the claim most likely to rot: it names an exact
// version, so it is wrong the moment one ships without it being edited. It was
// edited by hand on six consecutive releases in a single day. Remembering is
// not a mechanism.
npmMustContain(`the pinned example names the current version`,
  `npx mirofy-cli@${manifest.version} map .`);

// Every command the page teaches must exist. Read the commands OUT of the
// page rather than listing them here: a list here checks that the CLI has the
// commands this file remembers, which is not the same claim and cannot fail
// when the page changes. The first version of this check made exactly that
// mistake and passed while the page documented a command called `serve`.
const documented = new Set();
for (const line of npmReadme.split(String.fromCharCode(10))) {
  const match = /npx mirofy-cli ([a-z][a-z-]*)/.exec(line);
  if (match) documented.add(match[1]);
}
const advertised = cliCommands();
assertThat(`npm page: it documents at least the core commands`,
  documented.size >= 5, `${documented.size} command(s) documented`);
for (const command of [...documented].sort()) {
  assertThat(`npm page: the CLI has the ${command} command it documents`,
    advertised.has(command),
    advertised.has(command) ? `${command} is advertised by --help`
      : `packages/core/README.md documents ${command}, which the CLI does not advertise`);
}

// The registry name is published; a wrong one sends people to nothing.
npmMustContain(`the MCP registry name matches server.json`, serverJson.name);

// Zero runtime dependencies is a claim the manifest can settle.
assertThat(`npm page: zero runtime dependencies is true`,
  Object.keys(manifest.dependencies ?? {}).length === 0
    && npmReadme.includes('Zero runtime dependencies'),
  `${Object.keys(manifest.dependencies ?? {}).length} dependencies declared`);

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// SKILL.md
// ---------------------------------------------------------------------------
/**
 * One frontmatter field, read without a regular expression.
 *
 * Every regex in this area was written twice: the first version lost its
 * backslashes on the way into the file and matched nothing.
 *
 * @param {string} name
 * @returns {string|null}
 */
function frontmatterField(name) {
  const marker = name + ':';
  for (const line of skill.split(String.fromCharCode(10))) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(marker)) continue;
    return trimmed.slice(marker.length).trim().replace(/^"|"$/g, '');
  }
  return null;
}

const skillVersion = frontmatterField('version');
assertThat(`SKILL.md: the version it reports is the version that ships`,
  skillVersion === manifest.version,
  `SKILL.md says ${skillVersion ?? '(none)'}, the package is ${manifest.version}`);

// The description is the field an agent matches on, and its limit is hard.
// A longer one is truncated or rejected depending on the runtime, and either
// way the trigger phrases at the end are the ones lost.
const skillDescription = frontmatterField('description');
assertThat(`SKILL.md: the description fits the 1024-character limit`,
  skillDescription !== null && skillDescription.length <= 1024,
  `${skillDescription ? skillDescription.length : 0} characters`);

// The name is what an agent invokes, and what the plugin and the skills
// registry both key on.
const skillName = frontmatterField('name');
assertThat(`SKILL.md: its name matches the package it drives`,
  skillName === 'mirofy', `SKILL.md declares ${skillName ?? '(none)'}`);

// ---------------------------------------------------------------------------
// Commands a reader is told to run must be commands that reader can run
// ---------------------------------------------------------------------------
// The npm page has been checked for this since 0.5. The ROOT README never was,
// and that is where it went wrong: `explain`, `assert`, `timeline` and `drift`
// were written, tested and shipped inside the tarball, and the front page
// documented all four in the product's own feature voice --
//
//     ### It checks architecture rules — with three outcomes, not two
//     npm run assert
//
// `npm run` works inside a clone of this monorepo and nowhere else. Anyone who
// read that page and installed the package found no such command, and the
// shipped README did not mention the four at all. Every gate passed
// throughout: this file checked the root README's NUMBERS and the npm page's
// COMMANDS, and nothing checked the root README's commands.
//
// The rule below is about the reader, not the string. A command shown in a
// code block is an instruction, and an instruction that cannot be followed is
// the same unchecked claim this page argues against making.

const NL = String.fromCharCode(10);

/**
 * Commands a page tells its reader to run, from fenced code blocks only --
 * prose that happens to contain the word is not an instruction.
 *
 * String operations rather than a pattern: this file is edited by tools that
 * collapse backslash escapes, and a character class that quietly lost a
 * bracket would match nothing and pass every time.
 *
 * @param {string} page
 * @returns {Map<string, number>} command -> first line it appears on
 */
function shownCommands(page) {
  const found = new Map();
  let inFence = false;
  let lineNo = 0;
  for (const line of page.split(NL)) {
    lineNo += 1;
    if (line.trimStart().startsWith('```')) { inFence = !inFence; continue; }
    if (!inFence) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith('#')) continue;
    const tokens = trimmed.split(' ').filter(Boolean);
    for (let i = 0; i < tokens.length - 1; i += 1) {
      const token = tokens[i];
      if (token !== 'mirofy' && token !== 'mirofy-cli' && !token.endsWith('mirofy.mjs')) continue;
      const next = tokens[i + 1];
      if (!next || next.startsWith('-') || next.startsWith('<') || next.startsWith('[')) continue;
      if (!found.has(next)) found.set(next, lineNo);
    }
  }
  return found;
}

// A walk over an empty set passes vacuously. The CLI has advertised more than
// ten commands since 0.4, and the root README shows several.
assertThat(`readme: the CLI advertises a command list to check against`,
  advertised.size >= 10, `--help yielded ${advertised.size} command(s)`);

const rootShown = shownCommands(readme);
assertThat(`README.md: it shows commands to check`,
  rootShown.size >= 5, `${rootShown.size} command(s) shown in code blocks`);

const rootUnreachable = [...rootShown.entries()].filter(([command]) => !advertised.has(command));
assertThat(`README.md: every command it shows is one the CLI advertises`,
  rootUnreachable.length === 0,
  rootUnreachable.map(([command, line]) => `line ${line}: "${command}"`).join(', '));

// The npm page's reader installed a package. They have no npm scripts, so an
// instruction to run one is an instruction they cannot follow.
assertThat(`npm page: it never tells an installed reader to \`npm run\``,
  !npmReadme.includes('npm run'),
  'the page npmjs.com renders points at scripts only a checkout has');

// Named explicitly, so the four that were unreachable cannot quietly leave the
// page they were missing from.
for (const command of ['explain', 'assert', 'timeline', 'drift']) {
  assertThat(`npm page: it documents \`${command}\``,
    documented.has(command), `packages/core/README.md does not show ${command}`);
}

// Wherever the root README does say `npm run`, the script must exist. It is
// allowed to -- a checkout is a real audience -- but naming a script that was
// renamed is the same rot in a different place.
const scripts = new Set(Object.keys(JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).scripts ?? {}));
const namedScripts = new Set();
for (const line of readme.split(NL)) {
  let from = 0;
  for (;;) {
    const at = line.indexOf('npm run ', from);
    if (at === -1) break;
    // The name ends at whitespace, at the closing backtick when the mention is
    // inline prose, or at sentence punctuation. Taking the token whole read
    // "build:template`." as a script name and failed on a script that exists.
    let name = line.slice(at + 'npm run '.length).trim().split(' ')[0];
    const tick = name.indexOf(String.fromCharCode(96));
    if (tick !== -1) name = name.slice(0, tick);
    // And at a closing tag, when the mention sits in HTML (<code>...</code>).
    const tag = name.indexOf('<');
    if (tag !== -1) name = name.slice(0, tag);
    while (name.length && '.,;:)]"\''.includes(name[name.length - 1])) name = name.slice(0, -1);
    if (name) namedScripts.add(name);
    from = at + 1;
  }
}
const missingScripts = [...namedScripts].filter((name) => !scripts.has(name));
assertThat(`README.md: every \`npm run\` it names is a script that exists`,
  missingScripts.length === 0, `no such script: ${missingScripts.join(', ')}`);

// The claim that actually catches the bug.
//
// The three above do not, and it is worth saying why rather than leaving a
// reassuring row. The defect was `npm run assert` in the root README, offered
// as the way to use the product. It contains no `mirofy` token, so the
// "commands it shows" walk never sees it; `assert` is a real script, so the
// walk above passes. Both were green while the page was wrong.
//
// What was actually wrong is narrower: `assert` had become a CLI command, and
// the page still taught the checkout-only spelling. So -- when a name is BOTH
// something the CLI advertises and an npm script, the page must teach the CLI.
const SAME_NAME_DIFFERENT_THING = new Set([
  // `npm run check` is this repository's whole gate -- lint, types, tests,
  // conformance, size, audit. `mirofy check` validates one rendered artifact.
  // They share four letters and nothing else, and the README means the gate.
  'check',
]);
const shouldBeCli = [...namedScripts]
  .filter((name) => advertised.has(name) && !SAME_NAME_DIFFERENT_THING.has(name));
assertThat(`README.md: teaches \`mirofy <cmd>\`, not \`npm run <cmd>\`, for commands the CLI has`,
  shouldBeCli.length === 0,
  `${shouldBeCli.join(', ')} — the CLI advertises these, so a reader who installed the `
    + 'package cannot follow an `npm run` instruction for them');

const failed = results.filter((result) => !result.ok);
for (const result of results) {
  console.log(`  ${result.ok ? 'ok  ' : 'FAIL'}  ${result.claim}`);
  if (!result.ok) console.log(`          ${result.detail}`);
}
console.log(`\nreadme-claims: ${results.length - failed.length}/${results.length} verified`);
if (failed.length) {
  console.log('\nThe README states something this repository no longer supports. Fix the README,');
  console.log('or fix the repository -- but do not leave a page that argues for checking claims');
  console.log('while making unchecked ones.');
  process.exit(1);
}
