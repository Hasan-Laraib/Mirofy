// Row 5.16. A byte-identity check alone would stay green if all 19 modules
// were concatenated back into one file -- it only proves the *output* is
// right, never that the source is actually modular. These assertions are
// about the source tree, so that "modularized viewer" cannot quietly
// regress to a monolith while the build keeps passing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PARTS } from '../../viewer/src/parts.mjs';
import { SRC_ROOT, TEMPLATE_PATH } from '../../viewer/build.mjs';
import { emitPalette } from '../../viewer/src/tokens/emit.mjs';

const jsParts = PARTS.filter((p) => p.kind === 'file' && p.path.startsWith('js/') && p.path !== 'js/boot.js');

test('the viewer ships as 20 separate module files, not one blob (5.16)', () => {
  assert.equal(jsParts.length, 20, 'expected 20 viewer JS modules in the part manifest');
  for (const part of jsParts) {
    assert.ok(fs.existsSync(path.join(SRC_ROOT, part.path)), `${part.path} is listed in PARTS but does not exist`);
  }
});

test('no single viewer module exceeds 2000 lines (5.16)', () => {
  // The monolith was 9400 lines. The largest extracted block (04-export)
  // is 1455. This ceiling is what stops a future change from re-growing a
  // module back toward the size the extraction existed to remove.
  for (const part of jsParts) {
    const lines = fs.readFileSync(path.join(SRC_ROOT, part.path), 'utf8').split('\n').length - 1;
    assert.ok(lines <= 2000, `${part.path} is ${lines} lines; split it rather than raising this ceiling`);
  }
});

test('every part listed in the manifest is a file that exists, and every file is listed (5.16)', () => {
  const listed = new Set(PARTS.filter((p) => p.kind === 'file').map((p) => p.path));
  const onDisk = [];
  for (const dir of ['js', 'css', 'html']) {
    const abs = path.join(SRC_ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const name of fs.readdirSync(abs)) onDisk.push(`${dir}/${name}`);
  }
  // An orphan file is dead source that no build consumes -- the exact
  // failure mode that lets someone "fix" the viewer and see no effect.
  for (const rel of onDisk) {
    assert.ok(listed.has(rel), `${rel} exists under src/ but no PARTS entry consumes it`);
  }
});

test('the palette file holds exactly the twelve preset/theme blocks (4.12)', () => {
  // Task 6 replaced the hand-written css/00-palette.css with a generated
  // emitter (see packages/viewer/src/tokens/); this test now reads the
  // emitter's output rather than a file on disk, but keeps every original
  // assertion -- it is the only check that all ten blocks still exist.
  // Grew from eight to ten in P1a Task 7 (the okabe-ito preset's dark/light
  // pair).
  const css = emitPalette();
  // Palette selectors carry the 4-space base indentation every part file
  // keeps from the monolith's <style> tag (see js/01-preamble.js), so the
  // match is anchored to that indentation rather than column 0 -- an
  // unanchored [a-z:] start would also catch mid-comment continuation
  // lines like "so the arrows drawn underneath...".
  const selectors = css.match(/^ {4}\[?[a-z:][^{]*\{/gm) ?? [];
  assert.equal(selectors.length, 12, `expected 12 palette blocks, found ${selectors.length}`);
  for (const needle of [
    ':root',
    '[data-theme="light"]',
    '[data-preset="signal-flow"][data-theme="dark"]',
    '[data-preset="signal-flow"][data-theme="light"]',
    '[data-preset="blueprint"][data-theme="dark"]',
    '[data-preset="blueprint"][data-theme="light"]',
    '[data-preset="editorial"][data-theme="dark"]',
    '[data-preset="editorial"][data-theme="light"]',
    '[data-preset="okabe-ito"][data-theme="dark"]',
    '[data-preset="okabe-ito"][data-theme="light"]',
  ]) {
    assert.ok(css.includes(needle), `palette block missing: ${needle}`);
  }
  // 01-structure.css must not have absorbed any custom-property block, or the
  // token generator would silently stop covering part of the palette.
  //
  // This used to test one literal selector, which only ever caught the single
  // block someone thought to name. P1a recorded it as "backstopped by the
  // count assertion" above; it is not -- that count reads emitPalette()'s
  // output, and a palette block sitting in structural CSS never appears
  // there. Neither check could see the standing counter-example: the print
  // block below, 27 custom properties, living in 01-structure.css the whole
  // time.
  //
  // So scan for the SHAPE instead: any rule declaring four or more custom
  // properties is palette-like, and the set of them must match this
  // allowlist exactly. An eleventh block then fails this gate by existing,
  // rather than by happening to match a string someone remembered to add.
  const ALLOWED_PROPERTY_BLOCKS = new Map([
    [':root, [data-theme="dark"], [data-theme="light"], html[data-preset][data-theme]',
      'The @media print palette. It must restate the full light palette rather than '
      + 'inherit it, because printing from dark theme would otherwise put dark fills and '
      + 'neon strokes on white paper, and @media contributes no specificity of its own. '
      + 'tokens.test.mjs separately proves it outranks every preset palette.'],
  ]);

  const structure = fs.readFileSync(path.join(SRC_ROOT, 'css/01-structure.css'), 'utf8');
  const withoutComments = structure.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(withoutComments)) !== null) {
    const declared = (match[2].match(/(^|[\s;])--[\w-]+\s*:/g) ?? []).length;
    if (declared >= 4) found.push(match[1].trim().replace(/\s+/g, ' '));
  }

  const unexpected = found.filter((sel) => !ALLOWED_PROPERTY_BLOCKS.has(sel));
  assert.deepEqual(unexpected, [],
    'a palette-like block (4+ custom properties) appeared in 01-structure.css without an '
    + 'allowlist entry. Either move it into the token model (packages/viewer/src/tokens/), '
    + 'or add it to ALLOWED_PROPERTY_BLOCKS above with a written reason it must live in '
    + 'structural CSS.');
  const missing = [...ALLOWED_PROPERTY_BLOCKS.keys()].filter((sel) => !found.includes(sel));
  assert.deepEqual(missing, [],
    'an allowlisted palette block is gone from 01-structure.css. If that is deliberate, '
    + 'remove its entry; if not, the print palette has been lost.');
});

// Row 6.28. Print / PDF is the one export that never builds a blob: it hands
// the live page to the browser's own print pipeline, which is what makes the
// result a vector PDF rather than a picture of one. So the stylesheet IS the
// export, and these two tests read the BUILT template rather than the source
// parts -- a print rule that exists under src/ but never reaches
// template.html prints the whole viewer chrome onto paper, and check:template
// is a separate gate a reader of this row should not have to remember.
const PRINT_TEMPLATE = fs.readFileSync(TEMPLATE_PATH, 'utf8');

// Every `@media print { ... }` body in the template, brace-matched. A regex
// cannot find the end of a block that contains nested rules, and the first
// print block nests dozens of them.
function printBlocks(css) {
  const blocks = [];
  const opener = /@media\s+print\s*\{/g;
  while (opener.exec(css) !== null) {
    let depth = 1;
    let i = opener.lastIndex;
    while (i < css.length && depth > 0) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      i += 1;
    }
    blocks.push(css.slice(opener.lastIndex, i - 1));
  }
  return blocks;
}

// selector -> concatenated declarations, for every rule inside print media.
function printRules(css) {
  const rules = [];
  for (const block of printBlocks(css.replace(/\/\*[\s\S]*?\*\//g, ''))) {
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let match;
    while ((match = ruleRe.exec(block)) !== null) {
      for (const selector of match[1].split(',')) {
        rules.push({ selector: selector.trim().replace(/\s+/g, ' '), body: match[2] });
      }
    }
  }
  return rules;
}

test('the export menu offers Print / PDF and dispatches it to window.print (6.28)', () => {
  const menuStart = PRINT_TEMPLATE.indexOf('id="export-menu"');
  assert.ok(menuStart > 0, 'the built template has no export menu');
  const menuEnd = PRINT_TEMPLATE.indexOf('<div class="container">', menuStart);
  const menu = PRINT_TEMPLATE.slice(menuStart, menuEnd);
  assert.match(menu, /<button[^>]*data-action="print"[^>]*role="menuitem"/,
    'the export menu does not offer a Print / PDF item');
  // Localised, not hard-coded: the zh-CN artifact gets its own label.
  assert.match(menu, /\{\{i18n:viewer\.export\.print\}\}/, 'the Print / PDF label is not drawn from the catalog');

  // The dispatcher. Markup alone would stay green with a dead button --
  // that is the caveat rows 6.4-6.6 carry. This row asserts the click
  // branch exists and that it is the browser's print, not a raster.
  const exportJs = fs.readFileSync(path.join(SRC_ROOT, 'js/04-export.js'), 'utf8');
  assert.match(exportJs, /closest\('button\[data-action="print"\]'\)/, 'no click branch handles data-action="print"');
  assert.match(exportJs, /window\.print\(\)/, 'the print action does not call window.print()');
  assert.ok(PRINT_TEMPLATE.includes('window.print()'), 'window.print() never reached the built template');
});

test('the built template prints the stage with the viewer chrome stripped, light, landscape, evidence kept (6.28)', () => {
  const rules = printRules(PRINT_TEMPLATE);
  assert.ok(rules.length > 0, 'the built template has no @media print rules at all');
  const hidden = new Set(rules.filter((r) => /display\s*:\s*none/.test(r.body)).map((r) => r.selector));

  // Named one by one rather than trusted to the .no-print class: a panel
  // added later without that class would otherwise print over the diagram.
  for (const chrome of ['.toolbar', '.diagram-nav', '.node-finder', '.overview-map', '.semantic-lens',
    '.route-probe', '.diagram-guide', '.focus-chip', '.guided-views', '.attribution']) {
    assert.ok(hidden.has(chrome), `print media does not hide ${chrome}`);
  }
  for (const stage of ['.container', '.diagram-container', '.diagram-container svg', 'svg', '.print-evidence-caption']) {
    assert.ok(!hidden.has(stage), `print media hides ${stage}, which is the thing being printed`);
  }

  // The camera writes an inline transform; a zoomed reader would otherwise
  // print a cropped, scaled diagram.
  const svgRule = rules.find((r) => r.selector === '.diagram-container svg' && /transform\s*:\s*none\s*!important/.test(r.body));
  assert.ok(svgRule, 'print does not neutralise the camera transform on the stage');

  // Nor does a keyboard-focused node print with its focus glow.
  assert.ok(rules.some((r) => r.selector === '.diagram-container svg [data-node-id]:focus-visible'
    && /filter\s*:\s*none\s*!important/.test(r.body)), 'print keeps the focus glow on a keyboard-focused node');

  // The repository and revision survive onto paper as a small caption.
  const caption = rules.find((r) => r.selector === '.print-evidence-caption:not([hidden])' && /display\s*:\s*block/.test(r.body));
  assert.ok(caption, 'print media does not show the evidence caption');
  assert.match(PRINT_TEMPLATE, /<p class="print-evidence-caption" id="print-evidence-caption" hidden/,
    'the template has no evidence caption element');

  // Landscape on whatever paper the reader picked (A4 or Letter): naming a
  // size would force one of them to scale.
  assert.match(PRINT_TEMPLATE, /@page\s*\{\s*size:\s*landscape;/, 'the print page is not landscape');
  // The light palette is forced (tokens.test.mjs proves it outranks every
  // preset); this only guards that the block is still in the template.
  assert.ok(rules.some((r) => r.selector === 'html[data-preset][data-theme]' && /--bg:\s*#ffffff/.test(r.body)),
    'print media no longer forces the light palette');
});
