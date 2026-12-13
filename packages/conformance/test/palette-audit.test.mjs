// Row 4.18. The palette is accessible, and that is measured, not asserted.
//
// For every preset in both themes: text on whatever it is drawn on clears
// WCAG 1.4.3's 4.5:1; every boundary and edge that carries meaning clears
// 1.4.11's 3:1 against the canvas; and the seven node kinds stay pairwise
// apart, by 15 dE00 for typical colour vision and by 8 under simulated
// protanopia and deuteranopia, with any pair below that named and shown to
// differ by its sigil. The surface model -- which colour sits on which, with
// translucent fills composited over their real backdrop -- lives in
// ../src/palette-audit.mjs, where each pairing cites the rule that draws it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CANVAS_LAYERS, CVD_SEPARATION, CVD_SHAPE_CUES, CVD_TYPES_CHECKED, KIND_SEPARATION,
  PRESETS, REGION_FILL, STRUCTURE_CSS, THEMES, auditPalette,
} from '../src/palette-audit.mjs';
import { colorMixSrgb, compositeOver, contrastRatio, deltaE2000, parseCssColor } from '../src/color-science.mjs';
import { resolveTokens } from '../../viewer/src/tokens/tokens.mjs';
import { renderSemanticSigil } from '../../core/renderers/shared/utils.mjs';

test('compositing a translucent colour gives the pixel a browser paints (4.18)', () => {
  // Half-black over white is mid-grey: 127.5 rounds to 0x80.
  assert.equal(compositeOver('rgba(0, 0, 0, 0.5)', '#ffffff'), '#808080');
  // An opaque colour is unchanged by what is behind it.
  assert.equal(compositeOver('#123456', '#ffffff'), '#123456');
  // Contrast measured on the bare hex of a translucent fill overstates it:
  // this is the error the composite exists to prevent.
  const bare = contrastRatio('#0f172a', '#22d3ee');
  const real = contrastRatio('#0f172a', compositeOver('rgba(34, 211, 238, 0.15)', '#ffffff'));
  assert.ok(real > bare, 'a 15% cyan wash over white is nearly white, not cyan');
  // color-mix with transparent keeps the hue and scales alpha (premultiplied).
  const mixed = parseCssColor(colorMixSrgb('rgba(255, 0, 0, 0.4)', 50, 'transparent'));
  assert.deepEqual(mixed.rgb, [255, 0, 0]);
  assert.ok(Math.abs(mixed.alpha - 0.2) < 1e-9);
  assert.throws(() => compositeOver('#000000', 'rgba(0, 0, 0, 0.5)'), /opaque backdrop/);
});

test('CIEDE2000 reproduces Sharma, Wu and Dalal (2005) Table 1 (4.18)', () => {
  // Pairs 1, 17 and 25 of the paper's published test data: a small blue
  // difference, a large one across hue and lightness, and a green pair.
  const table = [
    [[50.0, 2.6772, -79.7751], [50.0, 0.0, -82.7485], 2.0425],
    [[50.0, 2.5, 0.0], [73.0, 25.0, -18.0], 27.1492],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
  ];
  for (const [lab1, lab2, expected] of table) {
    // @ts-ignore tuples
    assert.ok(Math.abs(deltaE2000(lab1, lab2) - expected) < 1e-4, `${lab1} vs ${lab2}`);
  }
});

test('--text-faint keeps more contrast than --text-dim on the canvas in every palette (4.18)', () => {
  // The classic dark block's own comment says UI chrome needs more contrast
  // than SVG .t-dim accents. Raising --text-dim to 4.5:1 overtook
  // --text-faint in three light presets, so faint was darkened with it.
  for (const preset of PRESETS) {
    for (const theme of THEMES) {
      const t = resolveTokens(preset, theme).tokens;
      const canvas = compositeOver(t['--panel'], t['--bg']);
      assert.ok(contrastRatio(t['--text-faint'], canvas) >= contrastRatio(t['--text-dim'], canvas),
        `${preset} ${theme}: --text-faint ${t['--text-faint']} is fainter than --text-dim ${t['--text-dim']}`);
    }
  }
});

test('the canvas model still matches the stylesheet it was read from (4.18)', () => {
  const css = fs.readFileSync(STRUCTURE_CSS, 'utf8');
  const evidence = [
    'background: var(--panel);',
    ...Object.values(CANVAS_LAYERS).flatMap((byTheme) => Object.values(byTheme).map((x) => x.evidence)),
    ...Object.values(REGION_FILL).map((x) => x.evidence),
    '.c-mask       { fill: var(--mask); stroke: none; }',
    'opacity: 0.76;',
  ];
  for (const line of evidence) {
    assert.ok(css.includes(line), `01-structure.css no longer contains "${line}"; update palette-audit.mjs`);
  }
});

test('[4.18] every preset clears WCAG AA text and non-text contrast in both themes, translucent fills composited', () => {
  const failures = [];
  let measured = 0;
  for (const preset of PRESETS) {
    for (const theme of THEMES) {
      const { pairs } = auditPalette(preset, theme);
      measured += pairs.length;
      for (const p of pairs) {
        if (p.ratio < p.floor) {
          failures.push(`${preset} ${theme} ${p.check}: ${p.fg} on ${p.bg} is ${p.ratio.toFixed(2)}:1, needs ${p.floor}:1`);
        }
      }
    }
  }
  // A floor on the count, so the audit cannot pass by measuring nothing.
  assert.ok(measured > 1000, `only ${measured} pairs were measured`);
  assert.deepEqual(failures, []);
});

test('[4.18] the audit rejects a palette that fails it', () => {
  // The pre-4.18 classic light cloud stroke: 3.19:1 as text on white.
  const { pairs } = auditPalette('classic', 'light', { '--cloud-stroke': '#d97706' });
  const failing = pairs.filter((p) => p.ratio < p.floor && p.fg === '#d97706');
  assert.ok(failing.length > 0, 'the audit passed a stroke that is 3.19:1 as text');
  // And a fill too opaque for its label: a 90% rose wash under dark theme's
  // white text is 2.6:1. At 40%, over the dark mask, the same hue clears.
  const label = (fill) => auditPalette('classic', 'dark', { '--security-fill': fill }).pairs
    .find((p) => p.check === 'text: security node label on its fill');
  assert.ok(label('rgba(251, 113, 133, 0.9)').ratio < 4.5, 'the audit ignored the node fill');
  assert.ok(label('rgba(251, 113, 133, 0.4)').ratio >= 4.5, 'the audit did not composite the fill over the mask');
});

test('[4.18] the seven node kinds stay at least 15 dE00 apart in every preset and theme', () => {
  const close = [];
  for (const preset of PRESETS) {
    for (const theme of THEMES) {
      for (const s of auditPalette(preset, theme).separations) {
        if (s.vision === 'normal' && s.dE < KIND_SEPARATION) close.push(`${preset} ${theme} ${s.a}/${s.b}: ${s.dE.toFixed(1)}`);
      }
    }
  }
  assert.deepEqual(close, []);
});

test('[4.18] under protanopia and deuteranopia each kind pair stays 8 dE00 apart or differs by its sigil', () => {
  const unexplained = [];
  const listed = new Set();
  for (const preset of PRESETS) {
    for (const theme of THEMES) {
      for (const s of auditPalette(preset, theme).separations) {
        if (!CVD_TYPES_CHECKED.includes(/** @type {any} */ (s.vision))) continue;
        const cue = CVD_SHAPE_CUES[preset]?.[theme]?.[s.vision] ?? [];
        const key = `${s.a}/${s.b}`;
        if (cue.includes(key)) {
          listed.add(`${preset} ${theme} ${s.vision} ${key}`);
          // An exemption is only honest while it is needed.
          assert.ok(s.dE < CVD_SEPARATION,
            `${preset} ${theme} ${s.vision} ${key} is ${s.dE.toFixed(1)} dE00 apart and no longer needs its exemption`);
          // And only true while the two kinds really do draw different sigils.
          const sigil = (kind) => renderSemanticSigil(kind).replace(/data-semantic-sigil="[^"]*"|class="[^"]*"/g, '');
          assert.notEqual(sigil(s.a), sigil(s.b), `${s.a} and ${s.b} draw the same sigil`);
        } else if (s.dE < CVD_SEPARATION) {
          unexplained.push(`${preset} ${theme} ${s.vision} ${key}: ${s.dE.toFixed(1)}`);
        }
      }
    }
  }
  assert.deepEqual(unexplained, []);
  const declared = Object.entries(CVD_SHAPE_CUES).flatMap(([preset, byTheme]) => Object.entries(byTheme)
    .flatMap(([theme, byVision]) => Object.entries(byVision)
      .flatMap(([vision, keys]) => keys.map((key) => `${preset} ${theme} ${vision} ${key}`))));
  assert.deepEqual(declared.filter((d) => !listed.has(d)), [], 'an exemption names a pair the audit never measured');
});
