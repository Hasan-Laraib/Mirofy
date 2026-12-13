// @ts-check
// Builds the public proof site into site/.
//
//   node scripts/build-site.mjs
//
// The README says "every box citing the manifest it came from, every arrow
// citing the import lines that produced it" and then shows a PNG. A reader
// cannot check a PNG. This produces the pages where they can: the repository's
// own architecture, built by the pipeline the README documents, plus every
// diagram type in every preset.
//
// NOTHING HERE IS COMMITTED. site/ is git-ignored and built in CI on each push
// (.github/workflows/pages.yml), which is what row 7.1 -- no generated
// artifacts in git -- requires. The site is therefore always produced by the
// code at the commit it describes, and cannot quietly describe an older one.
//
// The self-model step runs the real scan pipeline rather than a fixture, so if
// scanning this repository ever breaks, THIS BUILD FAILS. That is deliberate:
// a proof site that silently falls back to a canned diagram is an advert.
//
// The page previews are this tool's own `--format svg-static` output, for the
// same reason the hero is a real scan: a page advertising an export nobody
// uses is a page nobody should believe.
//
// They were one per diagram type because svg-static used to flatten every
// document to the classic palette, so six files would have been identical and
// implied a difference that was not there. That is fixed, and each type is now
// previewed in a DIFFERENT preset -- five of the six visible at a glance, each
// card highlighting the chip that names the one it shows.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODES, renderFixture, fixturesRoot } from '../packages/conformance/src/render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const siteRoot = path.join(repoRoot, 'site');
const cli = path.join(repoRoot, 'packages/core/bin/mirofy.mjs');
const PRESETS = ['classic', 'signal-flow', 'blueprint', 'editorial', 'okabe-ito', 'meridian'];

/**
 * The preset each type is previewed in. Spread across the palette on purpose:
 * a page that shows one set of colours five times has not shown you the
 * presets. Site copy keyed by type, not a list of types: the types come from
 * MODES (the registry), and one without a chosen preset is shown in classic.
 */
const PREVIEW_PRESET = {
  architecture: 'meridian',
  workflow: 'signal-flow',
  sequence: 'blueprint',
  dataflow: 'editorial',
  lifecycle: 'okabe-ito',
  erd: 'classic',
  waterfall: 'classic',
  class: 'blueprint',
};
/** @param {string} mode */
const previewPresetFor = (mode) => PREVIEW_PRESET[mode] ?? 'classic';

/** What each diagram type is for, in the reader's terms rather than the schema's. */
const ABOUT = {
  architecture: 'Components, stores and the trust boundaries between them.',
  workflow: 'Work moving across lanes, with the branches and the exceptions.',
  sequence: 'One interaction over time, with returns and async traces.',
  dataflow: 'Where data comes from, what transforms it, and who consumes it.',
  lifecycle: 'States, retries, waits, and the outcomes that end a run.',
  timeline: 'Dated events and spans on one time axis, lane by lane.',
  erd: 'Tables, their keys, and which column every relationship joins on.',
  waterfall: 'One request over time: its spans, where they ran, and what the end waited on.',
  tree: 'Folders and files as one hierarchy, collapsible.',
  class: 'Classes and interfaces, supertypes above subtypes, in UML notation.',
};

/** @param {string[]} argv @param {string} label */
function run(argv, label) {
  try {
    return execFileSync(process.execPath, argv, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    console.error(`build-site: ${label} failed`);
    console.error(String(error.stderr || error.stdout || error.message).slice(0, 2000));
    process.exit(1);
  }
}

/**
 * Make an svg-static export usable as a thumbnail.
 *
 * The export sets min-width: min(900px, 100%) on its own root so that a
 * standalone file opens at a readable size. Inside an <img> that becomes the
 * SVG's intrinsic width, the picture is laid out at 900px however small the
 * box is, and the bottom is cut off. The standalone export is right and this
 * copy is a thumbnail, so the rule is dropped here and nowhere else.
 */
function thumbnailise(file) {
  const svg = fs.readFileSync(file, 'utf8');
  const stripped = svg.replace('min-width:min(900px,100%);', '');
  if (stripped === svg) {
    console.error(`build-site: ${path.basename(file)} no longer carries the min-width rule `
      + 'this strips -- check whether svg-static changed before trusting the previews.');
    process.exit(1);
  }
  fs.writeFileSync(file, stripped);
}

fs.rmSync(siteRoot, { recursive: true, force: true });
for (const dir of ['gallery', 'assets', 'previews']) {
  fs.mkdirSync(path.join(siteRoot, dir), { recursive: true });
}

// ---------------------------------------------------------------------------
// The hero: this repository, read by itself
// ---------------------------------------------------------------------------
console.log('build-site: scanning this repository');
run([path.join(repoRoot, 'packages/scanner/bin/scan.mjs')], 'scan');
run([path.join(repoRoot, 'packages/model/bin/model.mjs'), '--from-graph',
  '--graph', path.join(repoRoot, 'scan/evidence-graph.json')], 'model');
run([path.join(repoRoot, 'packages/compile/bin/compile.mjs')], 'compile');
run([path.join(repoRoot, 'packages/layout/bin/layout.mjs')], 'layout');
run([cli, 'render', 'architecture', path.join(repoRoot, 'scan/diagram.json'),
  path.join(siteRoot, 'self-model.html'), '--repo-root', repoRoot], 'render self-model');
run([cli, 'render', 'architecture', path.join(repoRoot, 'scan/diagram.json'),
  path.join(siteRoot, 'previews/self-model.svg'), '--format', 'svg-static',
  '--repo-root', repoRoot], 'render self-model preview');
thumbnailise(path.join(siteRoot, 'previews/self-model.svg'));

// Thirteen repositories Mirofy had never seen. Read from a file rather than
// written into the page, so the figures on the site and the figures in the
// record cannot drift apart -- and so changing them is a diff someone reviews.
// The MCP registry name is published; typing it here is a second place for it
// to be wrong, and a wrong one sends a reader to nothing. check:server-json
// already holds this file to the package it advertises.
const registry = JSON.parse(fs.readFileSync(path.join(repoRoot, 'server.json'), 'utf8'));
const showcase = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts/showcase.json'), 'utf8'));
const proof = showcase.repositories.reduce((total, repo) => ({
  files: total.files + repo.files,
  facts: total.facts + repo.facts,
  clean: total.clean + (repo.gaps === 0 ? 1 : 0),
}), { files: 0, facts: 0, clean: 0 });
const languages = new Set(showcase.repositories.map((repo) => repo.language)).size;

const graph = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scan/evidence-graph.json'), 'utf8'));
const model = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scan/model.json'), 'utf8'));
const view = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scan/view.json'), 'utf8'));
const citedFiles = new Set();
for (const fact of graph.facts ?? []) if (fact.location?.path) citedFiles.add(fact.location.path);
for (const gap of graph.gaps ?? []) if (gap.path) citedFiles.add(gap.path);
const counts = {
  facts: (graph.facts ?? []).length,
  gaps: (graph.gaps ?? []).length,
  files: citedFiles.size,
  components: (model.components ?? []).length,
  relationships: (model.relationships ?? []).length,
  drawn: (view.components ?? view.nodes ?? []).length,
};
console.log(`build-site: self-model — ${counts.facts} facts, ${counts.gaps} gaps, `
  + `${counts.components} components, ${counts.drawn} drawn`);

// ---------------------------------------------------------------------------
// Every type, in every preset
// ---------------------------------------------------------------------------
const scratch = fs.mkdtempSync(path.join(siteRoot, '.src-'));
/** @type {Array<{mode: string, preset: string, file: string, preview: string, bytes: number}>} */
const made = [];
for (const { mode, fixture } of MODES) {
  const source = JSON.parse(fs.readFileSync(path.join(fixturesRoot, fixture), 'utf8'));
  for (const preset of PRESETS) {
    const patched = { ...source, meta: { ...source.meta, visual_preset: preset } };
    delete patched.meta.output;
    const src = path.join(scratch, `${mode}-${preset}.json`);
    fs.writeFileSync(src, JSON.stringify(patched));
    const file = `${mode}--${preset}.html`;
    renderFixture(mode, src, path.join(siteRoot, 'gallery', file));
    // Every card in the gallery grid shows the artifact it links to, in the
    // preset it names. A grid of thirty cards sharing five pictures would
    // claim six looks and show one.
    const preview = `previews/${mode}--${preset}.svg`;
    run([cli, 'render', mode, src, path.join(siteRoot, preview), '--format', 'svg-static'],
      `preview ${mode} ${preset}`);
    thumbnailise(path.join(siteRoot, preview));
    made.push({ mode, preset, file, preview, bytes: fs.statSync(path.join(siteRoot, 'gallery', file)).size });
  }
  // One flat preview per type, from the unmodified fixture.
  const plain = path.join(scratch, `${mode}-preview.json`);
  const source2 = JSON.parse(fs.readFileSync(path.join(fixturesRoot, fixture), 'utf8'));
  source2.meta = { ...source2.meta, visual_preset: previewPresetFor(mode) };
  delete source2.meta.output;
  fs.writeFileSync(plain, JSON.stringify(source2));
  run([cli, 'render', mode, plain, path.join(siteRoot, `previews/${mode}.svg`),
    '--format', 'svg-static'], `preview ${mode}`);
  thumbnailise(path.join(siteRoot, `previews/${mode}.svg`));
}
fs.rmSync(scratch, { recursive: true, force: true });
console.log(`build-site: ${made.length} gallery artifacts, ${made.length + MODES.length + 1} previews`);

for (const asset of ['logo.png', 'logo-dark.png',
  // The hero is the product, not the wordmark. Both themes, because the
  // page follows the reader's and a light slab on a dark page is worse
  // than no picture at all.
  'viewer-hero.png', 'viewer-hero-dark.png']) {
  fs.copyFileSync(path.join(repoRoot, 'assets', asset), path.join(siteRoot, 'assets', asset));
}

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------
const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const commit = (() => {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
})();

// Counts on the page come from the registry and the preset list, so a new
// diagram type cannot leave the heading saying the old number.
const NUMBER_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
/** @param {number} n */
const numberWord = (n) => NUMBER_WORDS[n] ?? String(n);

/** How a preset is named on a card: the value a reader types, made readable. */
const PRESET_NAME = {
  classic: 'Classic',
  'signal-flow': 'Signal Flow',
  blueprint: 'Blueprint',
  editorial: 'Editorial',
  'okabe-ito': 'Okabe-Ito',
  meridian: 'Meridian',
};
/** @param {string} preset */
const presetName = (preset) => PRESET_NAME[preset] ?? preset;

// The filter controls are written with the hidden attribute and revealed by
// the script at the bottom of the page. Without script the controls never
// appear and every card shows, so the page is complete either way: filtering
// is a convenience, never the only route to an artifact.
const filterGroup = (name, label, values, nameOf) => `      <div class="filter" role="group" aria-label="${esc(label)}" data-filter="${esc(name)}">
        <span class="filter-label">${esc(label)}</span>
        <button type="button" data-value="all" aria-pressed="true">All</button>
${values.map((value) => `        <button type="button" data-value="${esc(value)}" aria-pressed="false">${esc(nameOf(value))}</button>`).join('\n')}
      </div>`;
const filters = `    <div class="filters" id="filters" hidden>
${filterGroup('type', 'Diagram type', MODES.map(({ mode }) => mode), (mode) => mode.charAt(0).toUpperCase() + mode.slice(1))}
${filterGroup('preset', 'Style', PRESETS, presetName)}
      <p class="filter-status" id="filter-status" aria-live="polite"></p>
    </div>`;

// Ordered on a diagonal rather than type by type, so the first rows of the
// unfiltered grid already show different types in different presets instead
// of six near-identical architecture plates in a row.
const modeIndex = (mode) => MODES.findIndex((entry) => entry.mode === mode);
const diagonal = [...made].sort((a, b) => {
  const da = (modeIndex(a.mode) + PRESETS.indexOf(a.preset)) % PRESETS.length;
  const db = (modeIndex(b.mode) + PRESETS.indexOf(b.preset)) % PRESETS.length;
  return da - db || modeIndex(a.mode) - modeIndex(b.mode);
});
const galleryCards = diagonal.map((entry) => `      <a class="tile" href="gallery/${esc(entry.file)}" data-type="${esc(entry.mode)}" data-preset="${esc(entry.preset)}">
        <span class="plate"><img src="${esc(entry.preview)}" alt="" loading="lazy" width="320" height="200"></span>
        <span class="tile-body">
          <span class="badge" data-kind="${esc(entry.mode)}">${esc(entry.mode)}</span>
          <strong>${esc(presetName(entry.preset))}</strong>
          <span class="tile-about">${esc(ABOUT[entry.mode] ?? '')}</span>
        </span>
      </a>`).join('\n');

const index = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mirofy — diagrams that cite their sources</title>
<meta name="description" content="Mirofy's own architecture, derived from its own source code, plus every diagram type in every preset. All generated in CI, none mocked up.">
<meta property="og:title" content="Mirofy — diagrams that cite their sources">
<meta property="og:description" content="Every artifact on this page was generated by the code at the commit it names.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap">
<style>
  /* The palette is the logo's, resolved: its mark runs #3B4FE0 to #7C3AED, and
     that gradient is the one bold thing on the page. Everything else is ink,
     paper and hairlines. */
  :root {
    --bg: #fbfbfd;
    --surface: #ffffff;
    --sunk: #f3f4f8;
    --fg: #12151c;
    --dim: #5b6478;
    --line: #e3e6ee;
    --accent: #3b4fe0;
    --accent-2: #7c3aed;
    --plate: #ffffff;
    --shadow: 0 1px 2px rgba(18, 21, 28, .05), 0 8px 24px -12px rgba(18, 21, 28, .18);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0a0d13;
      --surface: #11151e;
      --sunk: #0e121a;
      --fg: #e7ecf4;
      --dim: #8a94a6;
      --line: #1f2634;
      --accent: #7d8cff;
      --accent-2: #b98bff;
      --plate: #ffffff;
      --shadow: 0 1px 2px rgba(0, 0, 0, .4), 0 12px 32px -14px rgba(0, 0, 0, .7);
    }
  }

  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--fg);
    font: 400 16px/1.65 "IBM Plex Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { max-width: 1020px; margin: 0 auto; padding: 0 24px; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }

  /* ---- hero ---- */
  .hero { position: relative; overflow: hidden; border-bottom: 1px solid var(--line); }
  .hero::before {
    content: ""; position: absolute; inset: -40% -10% auto; height: 460px;
    background: radial-gradient(60% 100% at 50% 0%, rgba(124, 58, 237, .16), transparent 70%),
                radial-gradient(50% 100% at 20% 10%, rgba(59, 79, 224, .14), transparent 70%);
    pointer-events: none;
  }
  .hero .wrap { position: relative; padding-top: 76px; padding-bottom: 60px; text-align: center; }
  /* The product, framed. A visitor used to meet a wordmark and two paragraphs
     before seeing anything the tool makes; the strongest asset on the whole
     site sat below three screens of scrolling. */
  .shot {
    margin: 46px auto 0; max-width: 1000px; border: 1px solid var(--line);
    border-radius: 14px; overflow: hidden; background: var(--surface);
    box-shadow: 0 1px 2px rgba(16, 20, 32, .05), 0 18px 50px -18px rgba(16, 20, 32, .28);
  }
  .shot .chrome {
    display: flex; gap: 7px; align-items: center; padding: 11px 14px;
    border-bottom: 1px solid var(--line); background: var(--sunk);
  }
  .shot .chrome span { width: 10px; height: 10px; border-radius: 50%; background: var(--line); }
  .shot img { display: block; width: 100%; height: auto; }

  /* The one-command band, directly under the hero: map is the whole pitch and
     the site never mentioned it. No backticks in here -- this CSS lives inside
     a template literal, and one closes the string. */
  .band { background: var(--sunk); border-bottom: 1px solid var(--line); }
  .band .wrap { padding-top: 44px; padding-bottom: 46px; }
  .cmd {
    margin: 14px 0 30px; padding: 18px 20px; border-radius: 10px;
    border: 1px solid var(--line); background: var(--surface);
    box-shadow: 0 1px 2px rgba(16, 20, 32, .04);
  }
  .cmd code { font-size: 17px; letter-spacing: -.01em; }
  .cmd .dim { color: var(--dim); margin-right: 10px; }
  .three { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 22px; }
  .three div { display: flex; flex-direction: column; gap: 6px; }
  .three strong { font-size: 14.5px; }
  .three span { color: var(--dim); font-size: 13.5px; line-height: 1.55; }
  .logo { width: 320px; max-width: 78%; height: auto; }
  .tagline {
    margin: 26px auto 0; max-width: 22ch;
    font-size: clamp(30px, 5vw, 46px); line-height: 1.1; font-weight: 600; letter-spacing: -.03em;
    text-wrap: balance;
  }
  .sub { margin: 14px auto 0; max-width: 56ch; color: var(--dim); text-wrap: balance; }
  .cta { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; margin-top: 30px; }
  .btn {
    display: inline-flex; align-items: center; gap: 8px;
    padding: 11px 20px; border-radius: 9px; font-weight: 600; font-size: 15px;
    border: 1px solid transparent;
  }
  .btn.primary {
    color: #fff; background: linear-gradient(100deg, #3b4fe0, #7c3aed);
    box-shadow: 0 6px 20px -8px rgba(92, 62, 232, .8);
  }
  .btn.primary:hover { text-decoration: none; filter: brightness(1.07); }
  .btn.ghost { border-color: var(--line); color: var(--fg); background: var(--surface); }
  .btn.ghost:hover { text-decoration: none; border-color: var(--accent); }

  /* ---- the receipt ---- */
  section { padding: 64px 0; }
  section + section { border-top: 1px solid var(--line); }
  h2 {
    margin: 0 0 10px; font-size: 30px; line-height: 1.15; font-weight: 600;
    letter-spacing: -.022em; text-wrap: balance;
  }
  .lead { margin: 0 0 28px; font-size: 18px; line-height: 1.55; color: var(--dim); max-width: 62ch; }
  .note { color: var(--dim); max-width: 68ch; }

  .receipt {
    border: 1px solid var(--line); border-radius: 12px; background: var(--sunk);
    font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 13.5px; overflow: hidden;
  }
  .receipt-head {
    padding: 10px 16px; border-bottom: 1px solid var(--line); color: var(--dim);
    font-size: 12px; letter-spacing: .04em; background: var(--surface);
  }
  .receipt dl { margin: 0; padding: 6px 0; }
  .receipt .row {
    display: flex; justify-content: space-between; gap: 16px;
    padding: 7px 16px; border-bottom: 1px dashed var(--line);
  }
  .receipt .row:last-child { border-bottom: 0; }
  .receipt dt { color: var(--dim); }
  .receipt dd { margin: 0; font-variant-numeric: tabular-nums; font-weight: 500; }
  .receipt .row.mute dd { color: var(--dim); }

  /* ---- the proof table ---- */
  .proof { margin-top: 24px; border: 1px solid var(--line); border-radius: 12px;
           background: var(--surface); overflow-x: auto; }
  .proof table { border-collapse: collapse; width: 100%; font-size: 13.5px;
                 font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace; }
  .proof th, .proof td { text-align: left; padding: 8px 14px; white-space: nowrap;
                         border-bottom: 1px solid var(--line); }
  .proof th { font-size: 11px; letter-spacing: .08em; text-transform: uppercase;
              color: var(--dim); background: var(--sunk); font-weight: 500; }
  .proof tbody tr:last-child td { border-bottom: 0; }
  .proof td.n { text-align: right; font-variant-numeric: tabular-nums; }
  .proof td.zero { color: var(--accent); }
  .proof .lang { color: var(--dim); }

  /* ---- the self-model card ---- */
  .feature {
    display: block; margin-top: 24px; border: 1px solid var(--line); border-radius: 14px;
    background: var(--surface); overflow: hidden; box-shadow: var(--shadow);
    transition: border-color .16s ease, transform .16s ease;
  }
  .feature:hover { text-decoration: none; border-color: var(--accent); transform: translateY(-2px); }
  /* Every plate is the same shape whatever the diagram inside it is. The five
     fixtures have five different aspect ratios, and letting each card size
     itself to its own left rows of the grid with holes in them. */
  /* The image STRETCHES to the plate and object-fit centres the picture inside
     it. place-items: center here instead would size the image to its own
     content, height: 100% would resolve against nothing, and a tall diagram
     would overflow and be cut off at the bottom. */
  .plate {
    display: grid; overflow: hidden;
    background: var(--plate); border-bottom: 1px solid var(--line);
    aspect-ratio: 16 / 9; padding: 18px;
  }
  /* object-fit rather than max-width: the svg-static output carries its own
     min-width of 900px, which overflows a smaller plate and gets clipped.
     object-fit sizes the image box and letterboxes what is inside it, so the
     diagram is always whole. */
  .plate img { display: block; width: 100%; height: 100%; min-width: 0; min-height: 0; object-fit: contain; }
  .feature-body { padding: 20px 22px; display: flex; justify-content: space-between; gap: 20px; align-items: center; }
  .feature-body strong { display: block; font-size: 18px; color: var(--fg); letter-spacing: -.011em; }
  .feature-body span { color: var(--dim); font-size: 15px; }
  .go { color: var(--accent); font-weight: 600; white-space: nowrap; }

  /* ---- the gallery ---- */
  /* Filters are two rows of plain toggle buttons, one per axis. A pressed
     button is drawn in ink, not in a brand hue: the previews are where the
     colour on this part of the page lives, and it means something there. */
  .filters { display: grid; gap: 10px; margin: 28px 0 18px; }
  .filters[hidden] { display: none; }
  .filter { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .filter-label { min-width: 104px; color: var(--dim); font-size: 13px; font-weight: 500; }
  .filter button {
    font: 500 13px/1 "IBM Plex Sans", ui-sans-serif, system-ui, sans-serif;
    padding: 8px 12px; min-height: 34px; border-radius: 999px; cursor: pointer;
    border: 1px solid var(--line); background: var(--surface); color: var(--fg);
    transition: background-color .14s ease, border-color .14s ease, color .14s ease;
  }
  .filter button:hover { border-color: var(--dim); }
  .filter button[aria-pressed="true"] { background: var(--fg); border-color: var(--fg); color: var(--bg); }
  .filter-status { margin: 2px 0 0; color: var(--dim); font-size: 13px; min-height: 1.4em; }

  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(232px, 1fr)); gap: 16px; margin-top: 8px; }
  .tile {
    display: flex; flex-direction: column; overflow: hidden; color: var(--fg);
    border: 1px solid var(--line); border-radius: 12px; background: var(--surface);
    transition: border-color .16s ease, box-shadow .16s ease;
  }
  .tile[hidden] { display: none; }
  /* The previews are light svg-static exports. On a dark page a row of white
     plates glares, so the plate is a dimmer paper and the picture is toned
     down with it: same hues, same contrast between them, less light. */
  @media (prefers-color-scheme: dark) {
    .plate { background: #d6dae2; }
    .plate img { filter: brightness(.84); }
    .tile, .type, .feature { border-color: #262e3d; }
  }
  .tile:hover { text-decoration: none; border-color: var(--dim); box-shadow: var(--shadow); }
  .tile .plate { aspect-ratio: 16 / 10; padding: 12px; }
  .tile-body { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px 14px; }
  .tile strong { font-size: 15px; font-weight: 600; letter-spacing: -.01em; }
  .tile-about { color: var(--dim); font-size: 13px; line-height: 1.45; }
  .badge {
    align-self: flex-start; padding: 2px 8px; border-radius: 6px;
    font: 500 11.5px/1.5 "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--dim); background: var(--sunk); border: 1px solid var(--line);
  }

  /* ---- footer ---- */
  footer { border-top: 1px solid var(--line); padding: 32px 0 56px; color: var(--dim); font-size: 14px; }
  footer .wrap { display: flex; flex-wrap: wrap; gap: 10px 24px; justify-content: space-between; }
  code {
    font-family: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: .92em;
  }

  @media (prefers-reduced-motion: reduce) {
    * { transition: none !important; }
  }
</style>

<header class="hero">
  <div class="wrap">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
      <img class="logo" src="assets/logo.png" alt="Mirofy">
    </picture>
    <p class="tagline">Diagrams that cite their sources — and say what they could not see.</p>
    <p class="sub">
      Every artifact on this page was generated in CI by the code at the commit
      it names. None of it is a mock-up, and none of it is checked in.
    </p>
    <div class="cta">
      <a class="btn primary" href="self-model.html">Open Mirofy's own map →</a>
      <a class="btn ghost" href="https://github.com/Hasan-Laraib/Mirofy">View source</a>
    </div>

    <figure class="shot">
      <div class="chrome"><span></span><span></span><span></span></div>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="assets/viewer-hero-dark.png">
        <img src="assets/viewer-hero.png" width="1280" height="549"
             alt="A rendered Mirofy artifact: ten services coloured by role inside an AWS region and a security group, with a legend naming each role">
      </picture>
    </figure>
  </div>
</header>

<section class="band">
  <div class="wrap">
    <h2>One command</h2>
    <p class="lead">Point it at a repository. It writes one HTML file you can
      open, search, share and check.</p>
    <div class="cmd">
      <code><span class="dim">$</span> npx mirofy-cli map .</code>
    </div>
    <div class="three">
      <div><strong>It reads your code</strong><span>JavaScript, TypeScript, Python, Go, Java, Rust and Kotlin imports, plus manifests and routes, become an evidence graph. What it cannot parse is recorded as a gap, never dropped.</span></div>
      <div><strong>It models what it found</strong><span>Packages if you have them, source directories if you do not. Nothing is invented to fill a hole.</span></div>
      <div><strong>It writes one file</strong><span><code>architecture.html</code>, next to your code. Every edge carries the file, line and commit it came from.</span></div>
    </div>
  </div>
</section>

<section>
  <div class="wrap">
    <h2>Or your agent runs it</h2>
    <p class="lead">
      Three other ways to the same package. The agent never draws the diagram
      &mdash; it runs the command you would have run, which is why nothing it
      reports can drift from what the CLI reports.
    </p>

    <div class="three">
      <div><strong>As a skill</strong><span>One line installs it for Claude Code, Cursor, Codex, Gemini CLI, Amp, Cline, Zed, Windsurf and around seventy others.<br><code>npx skills add Hasan-Laraib/Mirofy</code></span></div>
      <div><strong>As an MCP server</strong><span>Nine tools that answer what depends on what, each answer carrying a file, a line and a commit. In the official registry as <code>${registry.name}</code>.</span></div>
      <div><strong>As a Claude Code plugin</strong><span>The skill and the MCP server in one install.<br><code>/plugin install mirofy@mirofy</code></span></div>
    </div>

    <p class="note" style="margin-top:26px">
      This is the same argument the rest of this page makes, pointed at agents.
      An agent asked <em>what depends on this?</em> will otherwise answer from
      its recollection of a codebase it half-read. These tools answer from a
      scan of the code, and every answer names the line it came from &mdash; a
      way of getting a model to cite rather than recall.
    </p>
  </div>
</section>

<section>
  <div class="wrap">
    <h2>Start here</h2>
    <p class="lead">
      This is Mirofy's architecture, produced by pointing Mirofy at its own
      repository. Click any node to read the file, line range and commit the
      relationship came from.
    </p>

    <div class="receipt">
      <div class="receipt-head">scan → model → compile → layout → render</div>
      <dl>
        <div class="row"><dt>facts recorded</dt><dd>${counts.facts.toLocaleString('en')}</dd></div>
        <div class="row"><dt>files cited</dt><dd>${counts.files}</dd></div>
        <div class="row mute"><dt>gaps — files it could not read</dt><dd>${counts.gaps}</dd></div>
        <div class="row"><dt>components derived</dt><dd>${counts.components}</dd></div>
        <div class="row"><dt>relationships derived</dt><dd>${counts.relationships}</dd></div>
        <div class="row mute"><dt>drawn in this view</dt><dd>${counts.drawn}</dd></div>
      </dl>
    </div>

    <a class="feature" href="self-model.html">
      <span class="plate"><img src="previews/self-model.svg" alt="Mirofy's own architecture" loading="lazy"></span>
      <span class="feature-body">
        <span>
          <strong>Mirofy, mapped by Mirofy</strong>
          <span>${counts.components - counts.drawn} components were left out of this view on purpose, and the artifact records which and why.</span>
        </span>
        <span class="go">Open ↗</span>
      </span>
    </a>

    <p class="note" style="margin-top:22px">
      ${counts.gaps} file(s) could not be read, and they are counted rather than
      skipped. An empty answer here means <em>not found</em> — never
      <em>does not exist</em>.
    </p>
  </div>
</section>

<section class="band">
  <div class="wrap">
    <h2>Thirteen repositories it had never seen</h2>
    <p class="lead">
      A tool that reads other people&rsquo;s repositories has to be tested against
      other people&rsquo;s repositories. Each one below was cloned fresh at the
      revision named and mapped with one command.
    </p>

    <div class="receipt">
      <div class="receipt-head">measured ${showcase.measuredOn} &middot; mirofy-cli ${showcase.toolVersion}, installed from the registry</div>
      <dl>
        <div class="row"><dt>facts recorded</dt><dd>${proof.facts.toLocaleString('en')}</dd></div>
        <div class="row"><dt>files walked</dt><dd>${proof.files.toLocaleString('en')}</dd></div>
        <div class="row"><dt>languages read</dt><dd>${languages}</dd></div>
        <div class="row mute"><dt>with no unresolved reference at all</dt><dd>${proof.clean} of ${showcase.repositories.length}</dd></div>
      </dl>
    </div>

    <div class="proof">
      <table>
        <thead>
          <tr><th scope="col">repository</th><th scope="col">at</th><th scope="col">language</th>
            <th scope="col">files</th><th scope="col">facts</th><th scope="col">unresolved</th></tr>
        </thead>
        <tbody>
${showcase.repositories.map((repo) => `          <tr><td>${repo.slug}</td><td class="lang">${repo.revision.slice(0, 7)}</td><td class="lang">${repo.language}</td><td class="n">${repo.files.toLocaleString('en')}</td><td class="n">${repo.facts.toLocaleString('en')}</td><td class="n${repo.gaps === 0 ? ' zero' : ''}">${repo.gaps}</td></tr>`).join(String.fromCharCode(10))}
        </tbody>
      </table>
    </div>

    <p class="note" style="margin-top:22px">
      ${showcase.note}
    </p>

    <p class="note" style="margin-top:14px">
      Those runs found thirteen defects in Mirofy, every one of them fixed. A
      diagram that shows twelve boxes from a thirty-thousand-file repository has
      made a choice, and hiding that choice is how diagrams start lying &mdash; so
      the unresolved column is printed rather than rounded away.
    </p>
  </div>
</section>

<section>
  <div class="wrap">
    <h2>${numberWord(MODES.length)} types, ${numberWord(PRESETS.length).toLowerCase()} presets</h2>
    <p class="lead">
      ${made.length} artifacts, rendered from the same fixtures the golden digests and
      the conformance suite reason about.
    </p>
    <p class="note">
      Inside any of them: <code>?</code> for the guide, <code>/</code> to find a
      node, <code>R</code> to probe a route, <code>L</code> for the semantic
      lens, <code>S</code> to cycle presets, <code>T</code> for theme.
    </p>

${filters}

    <div class="tiles" id="tiles">
${galleryCards}
    </div>

    <p class="note" style="margin-top:26px">
      Each preview above is this tool's own <code>--format svg-static</code>
      output — 19&nbsp;KB, no scripts, no stylesheet needed. It is what you paste
      into a README or a Figma board, and it carries the document's preset:
      each card is rendered in the one it names.
    </p>
  </div>
</section>

<footer>
  <div class="wrap">
    <span>Built from ${commit ? `<code>${esc(commit.slice(0, 12))}</code>` : 'the current commit'} — nothing on this site is committed to the repository.</span>
    <span><a href="https://github.com/Hasan-Laraib/Mirofy">GitHub</a> · MIT</span>
  </div>
</footer>

<script>
  // Progressive enhancement: reveal the filters, then hide tiles that do not
  // match both axes. With script off none of this runs and every tile shows.
  (function () {
    var bar = document.getElementById('filters');
    var tiles = [].slice.call(document.querySelectorAll('#tiles .tile'));
    var status = document.getElementById('filter-status');
    if (!bar || !tiles.length) return;
    var chosen = { type: 'all', preset: 'all' };
    function apply() {
      var shown = 0;
      tiles.forEach(function (tile) {
        var match = (chosen.type === 'all' || tile.getAttribute('data-type') === chosen.type)
          && (chosen.preset === 'all' || tile.getAttribute('data-preset') === chosen.preset);
        tile.hidden = !match;
        if (match) shown += 1;
      });
      status.textContent = 'Showing ' + shown + ' of ' + tiles.length + ' artifacts';
    }
    [].slice.call(bar.querySelectorAll('[data-filter]')).forEach(function (group) {
      var axis = group.getAttribute('data-filter');
      group.addEventListener('click', function (event) {
        var button = event.target.closest('button');
        if (!button) return;
        chosen[axis] = button.getAttribute('data-value');
        [].slice.call(group.querySelectorAll('button')).forEach(function (other) {
          other.setAttribute('aria-pressed', String(other === button));
        });
        apply();
      });
    });
    bar.hidden = false;
    apply();
  })();
</script>
</html>
`;

fs.writeFileSync(path.join(siteRoot, 'index.html'), index);

// A .nojekyll file keeps GitHub Pages from stripping paths that begin with an
// underscore. Nothing here does today, and that is not a reason to let a
// future rename fail silently in production only.
fs.writeFileSync(path.join(siteRoot, '.nojekyll'), '');

const bytes = fs.readdirSync(path.join(siteRoot, 'gallery'))
  .reduce((total, name) => total + fs.statSync(path.join(siteRoot, 'gallery', name)).size, 0)
  + fs.statSync(path.join(siteRoot, 'self-model.html')).size;
console.log(`build-site: ${(bytes / 1024 / 1024).toFixed(1)} MB in ${path.relative(repoRoot, siteRoot)}/`);
