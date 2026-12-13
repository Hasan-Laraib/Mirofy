// The palette audit behind row 4.18: every colour the diagram paints, measured
// against what is actually behind it, for every preset in both themes.
//
// The point of this file is the SURFACE MODEL -- which colour sits on which --
// because a contrast number is only as honest as the backdrop it was measured
// against. Each pairing below was traced to the renderer or stylesheet rule
// that draws it (cited inline), and every translucent layer is composited over
// what it really sits on before anything is measured:
//
//   canvas       .diagram-container's background over the page --bg
//                (01-structure.css `.diagram-container { background:
//                var(--panel) }`, with the preset overrides in CANVAS_LAYERS)
//   mask         the opaque `.c-mask` rect every renderer draws under a node,
//                an edge label, a boundary title and a workflow phase label,
//                so those never sit on the canvas directly
//   node         `.c-<kind>` (translucent --<kind>-fill) painted over the mask
//                (render-architecture.mjs renderComponent: mask rect, then
//                fill rect, then the text)
//   lane         `.c-lane` (--lane-fill) over the canvas: workflow lane and
//                group titles (render-workflow.mjs renderLane/renderGroup)
//   region       `.c-region`'s tint over the canvas: edges run across it
//
// No text in any renderer reaches WCAG's large-text size (24px, or 18.66px
// bold): the largest is the 12px legend title (shared/legend.mjs) and node
// labels are fitted between 8 and 11px (fittedNodeFontSize). So the 3:1
// large-text allowance is never used here; every text pair needs 4.5:1.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveTokens } from '../../viewer/src/tokens/tokens.mjs';
import { colorMixSrgb, compositeOver, contrastRatio, deltaE2000, hexToLab } from './color-science.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const STRUCTURE_CSS = path.resolve(here, '../../viewer/src/css/01-structure.css');

export const PRESETS = Object.freeze(['classic', 'signal-flow', 'blueprint', 'editorial', 'okabe-ito', 'meridian']);
/** @type {ReadonlyArray<'light' | 'dark'>} */
export const THEMES = Object.freeze(['light', 'dark']);

// The seven node kinds that own a hue. `module` is drawn with the external
// tokens (`.c-module`, `.t-module`) and differs from it by its solid stroke,
// so it adds no colour of its own to tell apart.
export const KINDS = Object.freeze(['frontend', 'backend', 'database', 'cloud', 'security', 'messagebus', 'external']);

// Edge variants and the token each one strokes with (01-structure.css
// `.a-default` ... `.a-dashed`; the `.m-*` arrowheads use the same tokens).
export const EDGE_TOKENS = Object.freeze({
  default: '--arrow',
  emphasis: '--arrow-emphasis',
  security: '--security-stroke',
  dashed: '--database-stroke',
});

// Floors. WCAG 2.1 SC 1.4.3 (text) and SC 1.4.11 (non-text: a component's
// boundary and any graphic needed to understand it).
export const TEXT_FLOOR = 4.5;
export const NON_TEXT_FLOOR = 3;
// Pairwise separation of the kind hues. 15 dE00 is about six just-noticeable
// differences: two kinds that close would read as one category at a glance.
export const KIND_SEPARATION = 15;
// Under simulated protanopia and deuteranopia (Machado 2009, severity 1.0),
// separation is held to a lower floor, because a dichromat's colour space is
// two-dimensional and seven hues cannot all stay 15 apart in it. A pair that
// falls below even this must be listed in CVD_SHAPE_CUES with the non-colour
// channel that tells it apart.
export const CVD_SEPARATION = 8;
export const CVD_TYPES_CHECKED = Object.freeze(['protan', 'deutan']);

// Canvas layers that differ from the plain `var(--panel)` over `var(--bg)`.
// Each `evidence` string is copied verbatim from 01-structure.css, and the
// test asserts it is still there, so this model cannot silently outlive the
// stylesheet it describes.
/** @type {Record<string, Record<string, {evidence: string, layers: (t: Record<string,string>) => string[][]}>>} */
export const CANVAS_LAYERS = {
  'signal-flow': {
    dark: {
      // A vertical gradient; both ends are measured.
      evidence: 'background: linear-gradient(180deg, rgba(8, 20, 38, 0.82), rgba(3, 8, 18, 0.94));',
      layers: () => [['rgba(8, 20, 38, 0.82)'], ['rgba(3, 8, 18, 0.94)']],
    },
    light: {
      evidence: 'background: linear-gradient(180deg, rgba(255, 255, 255, 0.9), rgba(237, 246, 250, 0.94));',
      layers: () => [['rgba(255, 255, 255, 0.9)'], ['rgba(237, 246, 250, 0.94)']],
    },
  },
  editorial: {
    // A security-fill wash over the left 12% of the panel, then the panel.
    both: {
      evidence: 'linear-gradient(90deg, color-mix(in srgb, var(--security-fill) 58%, transparent), transparent 12%),',
      layers: (t) => [[t['--panel']], [t['--panel'], colorMixSrgb(t['--security-fill'], 58, 'transparent')]],
    },
  },
};

// `.c-region`'s tint, per preset (01-structure.css).
/** @type {Record<string, {evidence: string, fill: (t: Record<string,string>) => string}>} */
export const REGION_FILL = {
  default: { evidence: '.c-region         { fill: rgba(251, 191, 36, 0.05);', fill: () => 'rgba(251, 191, 36, 0.05)' },
  editorial: { evidence: 'fill: color-mix(in srgb, var(--cloud-fill) 48%, transparent);', fill: (t) => colorMixSrgb(t['--cloud-fill'], 48, 'transparent') },
  blueprint: { evidence: 'fill: color-mix(in srgb, var(--cloud-fill) 58%, transparent);', fill: (t) => colorMixSrgb(t['--cloud-fill'], 58, 'transparent') },
};

// Kind pairs that fall below CVD_SEPARATION under a simulated deficiency,
// each with the non-colour channel that keeps them apart. Every node carries
// a per-kind Semantic Sigil (shared/utils.mjs SIGIL_SHAPE: a browser window,
// angle brackets, a cylinder, a cloud, a shield, three rails, an outbound
// arrow), and `external` alone is dashed (`.c-external`). The test checks that
// both kinds of every listed pair really have different sigils, and that
// every listed pair really is below the floor -- a stale entry fails.
/** @type {Record<string, Record<string, Record<string, string[]>>>} */
export const CVD_SHAPE_CUES = {
  'okabe-ito': {
    // Light: yellow cannot be light on a light ground and still be 4.5:1
    // text, so messagebus and cloud share one dark-amber band, and a
    // dichromat cannot hold them 8 apart there. Messagebus is kept as light
    // as that band allows (#6e6e36, olive, within 6 degrees of the published
    // #f0e442 hue) at the cost of this pair; row 4.13's floor of 4 still holds.
    light: { protan: ['cloud/messagebus'], deutan: ['cloud/messagebus'] },
    // Dark: moving the published #cc79a7 by an invisible 0.5 dE would clear
    // this pair, and would also stop the preset being the published palette.
    dark: { protan: ['database/external'] },
  },
  editorial: {
    // External is a warm grey, the paper-and-ink neutral the preset is built
    // on. It is also the one kind drawn dashed (.c-external).
    light: { deutan: ['backend/external'] },
  },
};

/** Paint layers bottom-up over an opaque base. */
function paint(base, layers) {
  return layers.reduce((under, layer) => compositeOver(layer, under), base);
}

/**
 * Every opaque canvas colour a diagram can show in this preset and theme.
 * @param {string} preset
 * @param {'light'|'dark'} theme
 * @param {Record<string,string>} t resolved tokens
 */
export function canvasSamples(preset, theme, t) {
  const override = CANVAS_LAYERS[preset]?.[theme] ?? CANVAS_LAYERS[preset]?.both;
  const stacks = override ? override.layers(t) : [[t['--panel']]];
  return stacks.map((stack) => paint(t['--bg'], stack));
}

/**
 * The full audit for one preset and theme.
 * @param {string} preset
 * @param {'light'|'dark'} theme
 * @param {Record<string, string>} [overrides] tokens to substitute, so a test
 *   can show the audit failing on a palette it must reject
 */
export function auditPalette(preset, theme, overrides = {}) {
  const t = { ...resolveTokens(preset, theme).tokens, ...overrides };
  const canvases = canvasSamples(preset, theme, t);
  const mask = paint('#000000', [t['--mask']]);
  const region = (REGION_FILL[preset] ?? REGION_FILL.default).fill(t);
  const regionCanvases = canvases.map((c) => compositeOver(region, c));
  const lanes = canvases.map((c) => compositeOver(t['--lane-fill'], c));
  const stroke = (kind) => t[`--${kind}-stroke`];
  const node = (kind) => compositeOver(t[`--${kind}-fill`], mask);

  /** @type {Array<{check: string, fg: string, bg: string, ratio: number, floor: number}>} */
  const pairs = [];
  const add = (check, fg, bg, floor) => pairs.push({ check, fg, bg, ratio: contrastRatio(fg, bg), floor });

  // ---- Text (4.5:1) ----
  for (const kind of KINDS) {
    const surface = node(kind);
    // Node label (.t-primary), sublabel (.t-muted), and the kind-coloured tag
    // (.t-<kind>), all on the node's own composited fill.
    add(`text: ${kind} node label on its fill`, t['--text'], surface, TEXT_FLOOR);
    add(`text: ${kind} node sublabel on its fill`, t['--text-muted'], surface, TEXT_FLOOR);
    add(`text: ${kind} node tag on its fill`, stroke(kind), surface, TEXT_FLOOR);
    // Kind-coloured text on a mask: edge labels (variantAccent), boundary
    // titles (t-security / t-cloud), workflow phase labels.
    add(`text: ${kind}-coloured label on its mask`, stroke(kind), mask, TEXT_FLOOR);
    // Semantic Lens chip: `em { color: var(--lens-color) }` on the resting
    // chip (panel 76% over the lens's --toolbar-menu-bg) and the pressed chip
    // (lens colour 11% into the panel).
    const menu = t['--toolbar-menu-bg'];
    add(`text: ${kind} lens chip at rest`, stroke(kind), paint(menu, [colorMixSrgb(t['--panel'], 76, 'transparent')]), TEXT_FLOOR);
    add(`text: ${kind} lens chip pressed`, stroke(kind), paint(menu, [colorMixSrgb(stroke(kind), 11, t['--panel'])]), TEXT_FLOOR);
  }
  add('text: muted edge label on its mask', t['--text-muted'], mask, TEXT_FLOOR);
  // .t-dim on a mask: sequence segment labels and notes, dataflow edge
  // classifications and lifecycle transition notes are drawn beside a label
  // whose .c-mask can sit under them.
  add('text: dim note on its mask', t['--text-dim'], mask, TEXT_FLOOR);
  canvases.forEach((c, i) => {
    // Legend title (.t-primary) and entry labels (.t-muted); stage and note
    // annotations (.t-dim) sit on the bare canvas too.
    add(`text: legend title on canvas #${i}`, t['--text'], c, TEXT_FLOOR);
    add(`text: legend label on canvas #${i}`, t['--text-muted'], c, TEXT_FLOOR);
    add(`text: dim annotation on canvas #${i}`, t['--text-dim'], c, TEXT_FLOOR);
  });
  lanes.forEach((l, i) => {
    // Workflow lane titles (.t-dim, or .t-security for an exception lane) and
    // group titles (variantAccent) on the lane fill.
    for (const fg of ['--text-dim', '--text-muted', '--security-stroke', '--backend-stroke', '--messagebus-stroke']) {
      add(`text: ${fg.slice(2)} lane title on lane #${i}`, t[fg], l, TEXT_FLOOR);
    }
  });
  if (preset === 'editorial') {
    // The "plate" badge (.diagram-container::after): --arrow-emphasis on --panel.
    add('text: editorial plate badge', t['--arrow-emphasis'], paint(t['--bg'], [t['--panel']]), TEXT_FLOOR);
  }

  // ---- Non-text (3:1, WCAG 1.4.11) ----
  // A node's translucent fill is barely distinct from the canvas by design; it
  // is the STROKE that draws the boundary, so the stroke is what is measured.
  // The same stroke outlines the legend swatch. Edges are strokes too.
  for (const c of [...canvases, ...regionCanvases]) {
    for (const kind of KINDS) add(`non-text: ${kind} stroke (node and legend swatch boundary)`, stroke(kind), c, NON_TEXT_FLOOR);
    for (const [variant, token] of Object.entries(EDGE_TOKENS)) add(`non-text: ${variant} edge`, t[token], c, NON_TEXT_FLOOR);
  }
  for (const kind of KINDS) {
    // The Semantic Sigil is the non-colour cue for a kind, so it has to be
    // visible: its stroke at the sigil's 0.76 opacity, on the node fill.
    const surface = node(kind);
    const sigil = compositeOver(colorMixSrgb(stroke(kind), 76, 'transparent'), surface);
    add(`non-text: ${kind} sigil on its fill`, sigil, surface, NON_TEXT_FLOOR);
  }

  // ---- Separation ----
  /** @type {Array<{a: string, b: string, vision: string, dE: number}>} */
  const separations = [];
  for (const vision of ['normal', ...CVD_TYPES_CHECKED]) {
    for (let i = 0; i < KINDS.length; i += 1) {
      for (let j = i + 1; j < KINDS.length; j += 1) {
        const a = KINDS[i];
        const b = KINDS[j];
        separations.push({
          a, b, vision,
          // @ts-ignore vision is one of the CVD names
          dE: deltaE2000(hexToLab(stroke(a), vision), hexToLab(stroke(b), vision)),
        });
      }
    }
  }

  return { tokens: t, canvases, mask, pairs, separations };
}
