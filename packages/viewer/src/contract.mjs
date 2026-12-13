// The renderer -> consumer contract for data-* attributes.
//
// Three surfaces consume what the renderers emit, and conflating them is
// how this check turns vacuous:
//   viewer    -- read by the viewer JS, or matched by a CSS selector, in
//                packages/viewer/src/{js,css,html}
//   validator -- read by scripts/check-render-output.mjs (the post-render
//                quality gates)
//   tooling   -- read by delta/architecture-delta.mjs, bin/visual-check.mjs,
//                or bin/mirofy.mjs (the `deliver` command inspects
//                data-engineering-profile on the rendered artifact)
//
// An attribute may have several consumers. An attribute with *none* is
// either dead weight in the rendered SVG or a consumer that was deleted
// without removing its producer -- both are defects, and both are what
// this file exists to surface.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const viewerSrc = here;
const coreRoot = path.resolve(here, '../../core');

const ATTR = /data-[a-z0-9-]+/g;

function readAll(dir, extensions) {
  const out = [];
  const walk = (abs) => {
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const next = path.join(abs, entry.name);
      if (entry.isDirectory()) walk(next);
      else if (extensions.some((ext) => entry.name.endsWith(ext))) out.push(fs.readFileSync(next, 'utf8'));
    }
  };
  walk(dir);
  return out.join('\n');
}

export function scanEmitted() {
  const text = readAll(path.join(coreRoot, 'renderers'), ['.mjs']);
  return new Set(text.match(ATTR) ?? []);
}

export function scanConsumed() {
  const surfaces = {
    viewer: readAll(viewerSrc, ['.js', '.css', '.html']),
    validator: fs.readFileSync(path.join(coreRoot, 'scripts/check-render-output.mjs'), 'utf8'),
    tooling: [
      fs.readFileSync(path.join(coreRoot, 'delta/architecture-delta.mjs'), 'utf8'),
      fs.readFileSync(path.join(coreRoot, 'bin/visual-check.mjs'), 'utf8'),
      fs.readFileSync(path.join(coreRoot, 'bin/mirofy.mjs'), 'utf8'),
    ].join('\n'),
  };
  const consumed = new Map();
  for (const [surface, text] of Object.entries(surfaces)) {
    for (const attr of new Set(text.match(ATTR) ?? [])) {
      if (!consumed.has(attr)) consumed.set(attr, []);
      consumed.get(attr).push(surface);
    }
  }
  return consumed;
}

// Attributes deliberately emitted with no consumer. Each needs a reason a
// reviewer can disagree with -- an empty allowlist entry is how this check
// gets neutered one attribute at a time.
/** @type {Record<string, string>} */
export const RESERVED = {
  'data-brand-mark': 'brand-mark badge provenance stamp; test/brand-marks.test.mjs asserts the preset/captured mark identity it records. No runtime surface reads it.',
  'data-brand-sha256': 'supply-chain provenance stamp for a captured brand asset; test/brand-marks.test.mjs asserts the sha256 of the fetched mark. No runtime surface reads it.',
  'data-brand-status': '"preset" vs "captured" brand-mark provenance, asserted by test/brand-marks.test.mjs. No runtime surface reads it.',
  'data-brand-title': 'brand-mark provenance title (source host/name), asserted by test/brand-marks.test.mjs. No runtime surface reads it.',
  'data-node-brand-source': 'node-level brand provenance (vs the badge group); test/brand-marks.test.mjs asserts it appears for captured marks with a live source URL. No runtime surface reads it.',
  'data-legend-baseline': 'legend swatch layout geometry (y baseline); test/legend-contract.test.mjs asserts swatches do not overlap. No runtime surface reads it.',
  'data-legend-width': 'legend swatch layout geometry (width); test/legend-contract.test.mjs asserts swatches do not overlap. No runtime surface reads it.',
  'data-legend-x': 'legend swatch layout geometry (x position); test/legend-contract.test.mjs asserts swatches do not overlap. No runtime surface reads it.',
  'data-legend-semantic-kind': 'legend swatch semantic-kind tag verified by test/legend-contract.test.mjs; distinct from the viewer-read data-legend-kind container attribute.',
  'data-segment-id': 'sequence-diagram segment index; test/layout-rules.test.mjs asserts segment labels stay ordered above lifelines. No runtime surface reads it.',
  'data-semantic-sigil': 'semantic icon kind; test/animation.test.mjs and test/geometry.test.mjs assert it. The viewer styles the sigil via its .semantic-sigil class, not this attribute.',
  // Waterfall marks. Each names one visual claim the waterfall makes, so the
  // tests can find that claim in the artifact; the viewer reads none of them.
  'data-waterfall-tick': 'waterfall axis tick value; test/waterfall.test.mjs and conformance waterfall.test.mjs (row 4.19) assert ticks are 1/2/5 steps. No runtime surface reads it.',
  'data-waterfall-critical': 'waterfall critical-path rule under a span; row 4.19 asserts it marks exactly the spans the documented walk picks. No runtime surface reads it.',
  'data-waterfall-error': 'waterfall error glyph; row 4.19 asserts every error span carries it, so error is never marked by colour alone. No runtime surface reads it.',
  'data-waterfall-error-outline': 'waterfall error outline; row 4.19 asserts it accompanies the glyph on every error span and on no other. No runtime surface reads it.',
  'data-waterfall-duration': 'waterfall duration label placement (inside or beside the bar); test/waterfall.test.mjs asserts the placement rule. No runtime surface reads it.',
  'data-waterfall-overrun': 'waterfall mark on a span that outlives its parent; test/waterfall.test.mjs asserts it. No runtime surface reads it.',
  'data-flow': 'not an attribute: a regex false-positive matching the prose substring "data-flow" ("data-flow diagram") in render-dataflow.mjs and i18n.mjs.',
  'data-erd-column': 'ERD column row identity (the column name); packages/conformance/test/erd-diagram.test.mjs asserts each column renders as its own row, in order. No runtime surface reads it.',
  'data-erd-row': 'ERD column row index; erd-diagram.test.mjs asserts it matches the declared column order. No runtime surface reads it.',
  'data-erd-from-end': 'crow\'s-foot notation drawn at a relationship\'s from end; erd-diagram.test.mjs asserts it follows the cardinality and the key\'s nullability. No runtime surface reads it.',
  'data-erd-to-end': 'crow\'s-foot notation drawn at a relationship\'s to end; erd-diagram.test.mjs asserts it. No runtime surface reads it.',
  'data-erd-from-row': 'the column row a relationship\'s from end attaches to; erd-diagram.test.mjs asserts it is the foreign-key row or the row the key names. No runtime surface reads it.',
  'data-erd-to-row': 'the column row a relationship\'s to end attaches to; erd-diagram.test.mjs asserts it. No runtime surface reads it.',
  'data-class-kind': 'class-diagram box kind (class, interface, abstract, enum, external); packages/conformance/test/class-diagram.test.mjs asserts it. No runtime surface reads it.',
  'data-class-member': 'class-diagram member row kind (field or method); class-diagram.test.mjs asserts each member is a row in its compartment. No runtime surface reads it.',
  'data-class-visibility': 'class-diagram member visibility glyph (+, -, #, ~); class-diagram.test.mjs asserts it. No runtime surface reads it.',
  'data-class-compartment': 'class-diagram compartment (fields or methods); class-diagram.test.mjs asserts members sit in theirs. No runtime surface reads it.',
  'data-class-relation': 'class-diagram relation kind on its end-notation group; class-diagram.test.mjs asserts it. No runtime surface reads it.',
  'data-class-from-end': 'end glyph drawn at a class relation\'s from end (none, filled-diamond, hollow-diamond); class-diagram.test.mjs asserts it follows the kind. No runtime surface reads it.',
  'data-class-to-end': 'end glyph drawn at a class relation\'s to end (none, triangle, open-arrow); class-diagram.test.mjs asserts it. No runtime surface reads it.',
  'data-class-multiplicity': 'which end a class relation\'s multiplicity text belongs to; class-diagram.test.mjs asserts it. No runtime surface reads it.',
  'data-brand-source': 'unclassified at P1a; see task report',
  'data-node-brand-id': 'unclassified at P1a; see task report',
  'data-node-brand-status': 'unclassified at P1a; see task report',
};
