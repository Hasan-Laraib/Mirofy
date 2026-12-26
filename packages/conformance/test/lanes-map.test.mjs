// Rows 6.94-6.98. `lanes` as a map: the drawing data and the surfaces built on it.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeLanesFixture } from './helpers/lanes-fixture.mjs';
import { lanesForRepository } from '../../explain/src/lanes-repo.mjs';
import { LANE_LETTERS, laneKeys, lanesDrawing, selectLanesDrawn } from '../../explain/src/lanes-map.mjs';
import { MAX_LANES } from '../../explain/src/lanes.mjs';
import { DEFAULT_TEST_PATTERNS, MAX_GLOB_LENGTH, compileGlob } from '../../explain/src/impact.mjs';
import { SUPPORTED_LOCALES, catalogKeys, escapeHtml, translateMessage } from '../../core/renderers/shared/i18n.mjs';
import { resolveTokens } from '../../viewer/src/tokens/tokens.mjs';
import { contrastRatio, compositeOver } from '../src/color-science.mjs';
import { PRESETS, THEMES, canvasSamples } from '../src/palette-audit.mjs';
import * as mcpServer from '../../mcp/src/server.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-lanes-map-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
const { dir, refs } = makeLanesFixture(tmp);

test('[6.94] lanesForRepository hands the drawing the base model and the component of every changed file, and the report is unchanged', async () => {
  const { report, drawing } = await lanesForRepository(dir, { refs: ['report', 'docs', 'rename'], base: 'main' });
  assert.equal(drawing.base.sha, refs.main);
  const ids = drawing.components.map((c) => c.id);
  assert.ok(ids.includes('src') && ids.includes('src/lib'));
  assert.ok(drawing.relationships.some((r) => r.from === 'src' && r.to === 'src/lib'));
  assert.deepEqual(drawing.files['src/report.js'], { component: 'src', where: 'base' });
  assert.equal(drawing.files['src/lib/arith.js'].component, 'src/lib');
  assert.deepEqual(drawing.files['README.md'], { component: null, where: null });
  assert.deepEqual(drawing.keys.map((k) => k.letter + k.name), ['Areport', 'Bdocs', 'Crename']);
  assert.equal('drawing' in report, false);

  const reversed = await lanesForRepository(dir, { refs: ['rename', 'docs', 'report'], base: 'main' });
  assert.deepEqual(reversed.report, report);
  assert.equal(reversed.drawing.keys[0].name, 'rename');
});

test('[6.94] planned scopes are drawn from the base too, with letters in the order the scopes are given', async () => {
  const { drawing } = await lanesForRepository(dir, {
    scopes: [{ name: 'app', globs: ['src/app.js'] }, { name: 'lib', globs: ['src/lib/**'] }], base: 'main' });
  assert.deepEqual(drawing.keys.map((k) => k.letter + k.name), ['Aapp', 'Blib']);
  assert.equal(drawing.files['src/app.js'].component, 'src');
});

test('[6.94] a lane that changes only files no component owns maps them to no component, never to a guessed one', async () => {
  const { drawing } = await lanesForRepository(dir, { refs: ['hub-a', 'hub-b'], base: 'main' });
  assert.deepEqual(drawing.files['CHANGELOG.md'], { component: null, where: null });
});

// ---- Task 2: pure selector, synthetic data ----

const comp = (id, kind = 'module') => ({ id, label: id, kind });
const rel = (from, to) => ({ id: `${from}->${to}`, from, to, label: null });
const owned = (component) => ({ component, where: 'base' });
const mkReport = (lanes, links = []) => ({
  lanes: Object.entries(lanes).map(([name, changed]) => ({ name, changed })),
  pairs: links.length ? [{ a: links[0].from, b: links[0].to, coupling: links }] : [],
});
const mkDrawing = (names, components, relationships, files) => ({
  schemaVersion: 1, base: { sha: 'abc', ref: 'main' }, keys: laneKeys(names), components, relationships, files,
});
const link = (from, to, importer, imported) => ({ from, to, importer, imported, chain: [importer, imported], cite: `${importer}:1@abc` });

test('[6.95] a component two lanes change is one collision node carrying both letters', () => {
  const drawing = mkDrawing(['x', 'y', 'z'], [comp('a'), comp('b'), comp('c')], [rel('a', 'b')], {
    'a/1.js': owned('a'), 'a/2.js': owned('a'), 'b/1.js': owned('b'), 'c/1.js': owned('c'),
  });
  const report = mkReport({ z: ['b/1.js'], y: ['a/2.js', 'c/1.js'], x: ['a/1.js'] });
  const drawn = selectLanesDrawn(drawing, report);
  const a = drawn.nodes.find((n) => n.id === 'a');
  assert.deepEqual(a.lanes, ['x', 'y']);
  assert.equal(a.collision, true);
  assert.deepEqual(drawn.nodes.find((n) => n.id === 'b').lanes, ['z']);
  assert.equal(drawn.nodes.find((n) => n.id === 'b').collision, false);
  assert.equal(drawn.nodes[0].id, 'a', 'collisions are drawn first');
});

test('[6.95] a coupling link is placed on the base relationship it runs along, and one inside a single component is listed, not drawn', () => {
  const links = [
    link('x', 'y', 'a/1.js', 'b/1.js'),
    link('x', 'y', 'a/2.js', 'a/1.js'),
    link('y', 'x', 'b/1.js', 'c/1.js'),
    link('x', 'y', 'a/1.js', 'README.md'),
    link('x', 'y', 'a/1.js', 'c/1.js'),
    link('y', 'x', 'new/x.js', 'a/1.js'),
    link('y', 'x', 'new/x.js', 'README.md'),
  ];
  const drawing = mkDrawing(['x', 'y'], [comp('a'), comp('b'), comp('c'), comp('d')], [rel('a', 'b'), rel('a', 'd')], {
    'a/1.js': owned('a'), 'a/2.js': owned('a'), 'b/1.js': owned('b'), 'c/1.js': owned('c'), 'README.md': { component: null, where: null },
    'new/x.js': { component: 'newc', where: 'lane' },
  });
  const drawn = selectLanesDrawn(drawing, mkReport({ x: ['a/1.js'], y: ['b/1.js'] }, links));
  assert.deepEqual(drawn.edges.find((e) => e.id === 'a->b').links.map((l) => l.importer), ['a/1.js']);
  const reasons = Object.fromEntries(drawn.unplaced.map((u) => [`${u.link.importer}>${u.link.imported}`, u.reason]));
  assert.deepEqual(reasons, {
    'a/2.js>a/1.js': 'same-component',
    'b/1.js>c/1.js': 'no-relationship',
    'a/1.js>README.md': 'no-component',
    'a/1.js>c/1.js': 'no-relationship',
    // A component only a lane has is not in the base; a file no component owns at all is the plainer reason.
    'new/x.js>a/1.js': 'not-in-base',
    'new/x.js>README.md': 'no-component',
  });
  const tight = selectLanesDrawn(mkDrawing(['x', 'y'], [comp('a'), comp('b')], [rel('a', 'b')], { 'a/1.js': owned('a'), 'b/1.js': owned('b') }),
    mkReport({ x: ['a/1.js'], y: ['b/1.js'] }, [link('x', 'y', 'a/1.js', 'b/1.js')]), { budget: 1 });
  assert.equal(tight.unplaced[0].reason, 'budget');
  assert.equal(tight.edges.length, 0);
});

test('[6.95] the budget keeps changed components first and names every one it cannot draw', () => {
  const id = (n) => `m${String(n).padStart(2, '0')}`;
  const components = [...Array.from({ length: 60 }, (_, n) => comp(id(n))), ...Array.from({ length: 5 }, (_, n) => comp(`ext${n}`, 'external'))];
  const relationships = [
    ...Array.from({ length: 59 }, (_, n) => rel(id(n), id(n + 1))),
    ...Array.from({ length: 5 }, (_, n) => rel(id(n), `ext${n}`)),
  ];
  const files = {};
  const changed = [];
  for (let n = 0; n < 30; n += 1) { files[`${id(n)}/f.js`] = owned(id(n)); changed.push(`${id(n)}/f.js`); }
  const drawing = mkDrawing(['A'], components, relationships, files);
  const drawn = selectLanesDrawn(drawing, mkReport({ A: changed }), { budget: 24 });
  assert.equal(drawn.nodes.length, 24);
  assert.ok(drawn.nodes.every((n) => n.lanes.length === 1));
  assert.ok(drawn.nodes.every((n) => n.kind !== 'external'));
  assert.deepEqual(drawn.offMap.map((o) => o.path), Array.from({ length: 6 }, (_, n) => `${id(24 + n)}/f.js`));
  assert.ok(drawn.offMap.every((o) => o.reason === 'budget' && o.lane === 'A'));

  const one = selectLanesDrawn(drawing, mkReport({ A: [`${id(30)}/f.js`] }), { budget: 24 });
  assert.equal(one.nodes.length, 0, 'a path with no owner is not a node');
  assert.deepEqual(one.offMap, [{ lane: 'A', path: 'm30/f.js', reason: 'no-component' }]);
  const files2 = { ...files, 'm30/f.js': owned('m30') };
  const solo = selectLanesDrawn({ ...drawing, files: files2 }, mkReport({ A: ['m30/f.js'] }), { budget: 24 });
  assert.equal(solo.nodes[0].id, 'm30');
  assert.deepEqual(solo.nodes.slice(1).map((n) => n.id).sort(), ['m29', 'm31']);
  assert.ok(solo.nodes.every((n) => n.kind !== 'external'));
  assert.equal(solo.offMap.length, 0);
  assert.equal(selectLanesDrawn(drawing, mkReport({ A: changed }), { budget: -3 }).nodes.length, 0);
});

test('[6.95] eight lanes get eight letters, in the order given, whatever order the report lists them', () => {
  assert.equal(LANE_LETTERS.length, MAX_LANES);
  const names = ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a'];
  assert.deepEqual(laneKeys(names).map((k) => k.letter + k.name), ['Ah', 'Bg', 'Cf', 'De', 'Ed', 'Fc', 'Gb', 'Ha']);
  assert.throws(() => laneKeys([...names, 'i']), TypeError);
  assert.throws(() => laneKeys(['a', 'a']), TypeError);
  const files = {};
  const lanes = {};
  const comps = [];
  for (const name of names) { comps.push(comp(`c-${name}`)); files[`${name}.js`] = owned(`c-${name}`); lanes[name] = [`${name}.js`]; }
  const drawn = selectLanesDrawn(mkDrawing(names, comps, [], files), mkReport(Object.fromEntries(Object.entries(lanes).reverse())));
  assert.deepEqual(drawn.nodes.map((n) => n.lanes[0]), names, 'equal footing: ties break by key index');
});

test('[6.95] a lane that changes no component is reported off the map with its files, and an all-off-map run draws nothing', () => {
  const drawing = mkDrawing(['docs', 'other'], [comp('a')], [], {
    'README.md': { component: null, where: null }, 'new/x.js': { component: 'newc', where: 'lane' },
  });
  const drawn = selectLanesDrawn(drawing, mkReport({ other: ['new/x.js'], docs: ['README.md'] }));
  assert.deepEqual(drawn.nodes, []);
  assert.deepEqual(drawn.edges, []);
  assert.deepEqual(drawn.offMap, [
    { lane: 'docs', path: 'README.md', reason: 'no-component' },
    { lane: 'other', path: 'new/x.js', reason: 'not-in-base' },
  ]);
});

test('[6.95] the selection is deterministic and ignores the order of the model\'s arrays', () => {
  const components = [comp('a'), comp('b'), comp('c'), comp('d'), comp('e', 'external')];
  const relationships = [rel('a', 'b'), rel('b', 'c'), rel('c', 'd'), rel('a', 'e')];
  const files = { 'a/1.js': owned('a'), 'c/1.js': owned('c'), 'c/2.js': owned('c'), 'b/1.js': owned('b') };
  const links = [link('x', 'y', 'a/1.js', 'b/1.js'), link('y', 'x', 'c/1.js', 'b/1.js')];
  const report = mkReport({ x: ['a/1.js', 'c/1.js', 'c/2.js'], y: ['c/1.js'] }, links);
  const one = selectLanesDrawn(mkDrawing(['x', 'y'], components, relationships, files), report, { budget: 3 });
  const shuffled = mkDrawing(['x', 'y'], [...components].reverse(), [...relationships].reverse(),
    Object.fromEntries(Object.entries(files).reverse()));
  const two = selectLanesDrawn(shuffled, { lanes: [...report.lanes].reverse(), pairs: report.pairs }, { budget: 3 });
  assert.deepEqual(two, one);
});

test('[6.95] a file only a lane\'s own scan owns is drawn as that lane\'s, never the base\'s, and the model comes out sorted and labelled', () => {
  const baseSide = {
    componentOf: (p) => (p.startsWith('src/') ? 'src' : null),
    model: {
      components: [{ id: 'src/lib', labels: ['lib'], kind: 'module' }, { id: 'src', labels: [], kind: 'module' }],
      relationships: [{ id: 'z', from: 'src', to: 'src/lib', labels: ['uses'] }, { id: 'b', from: 'src/lib', to: 'src', labels: [] }],
    },
  };
  const laneSides = new Map([['one', { componentOf: (p) => (p.startsWith('new/') ? 'new' : null) }], ['two', { componentOf: () => null }]]);
  const report = { lanes: [{ name: 'one', changed: ['new/a.js', 'src/b.js', 'docs/c.md'] }, { name: 'two', changed: [] }], pairs: [] };
  const d = lanesDrawing({ base: { sha: 'abcdef0123456789' }, given: ['one', 'two'], baseSide, laneSides, report });
  assert.deepEqual(d.files['new/a.js'], { component: 'new', where: 'lane' });
  assert.deepEqual(d.files['src/b.js'], { component: 'src', where: 'base' });
  assert.deepEqual(d.files['docs/c.md'], { component: null, where: null });
  assert.deepEqual(d.components, [{ id: 'src', label: 'src', kind: 'module' }, { id: 'src/lib', label: 'lib', kind: 'module' }]);
  assert.deepEqual(d.relationships.map((r) => [r.id, r.label]), [['b', null], ['z', 'uses']]);
});

// ---- Task 3: the view -- marks, tokens, page and strings ----

const viewMarks = () => import('../../core/lanes/lanes-map-view.mjs');
const nodeSvg = (id, label, x) => `<g id="node-${id}" data-node-id="${id}" aria-label="Focus ${label}">`
  + `<rect x="${x}" y="10" width="100" height="40" rx="6" class="c-mask"/><rect x="${x}" y="10" width="100" height="40" rx="6" class="c-k" stroke-width="1.5"/>`
  + `<text data-node-label="" x="${x + 50}" y="34" class="t-primary">${label}</text></g>`;
const edgeSvg = (id, from, to, points) => `<path data-edge-from="${from}" data-edge-to="${to}" data-edge-id="${id}" data-composition-points="${points}" d="M0 0" class="a-default" stroke-width="1.5"/>`;
const svgOf = (...parts) => `<svg viewBox="0 0 900 200" role="graphics-document">\n${parts.join('\n')}\n        <!-- Legend -->\n</svg>`;
const groupOf = (svg, id) => {
  const at = svg.indexOf(` data-node-id="${id}"`);
  assert.ok(at > 0, `no node ${id}`);
  const start = svg.lastIndexOf('<g', at);
  const after = svg.indexOf(' data-node-id="', at + 1);
  return svg.slice(start, after === -1 ? svg.length : svg.lastIndexOf('<g', after));
};
const node = (id, lanes, label = id) => ({ id, label, kind: 'module', lanes, collision: lanes.length >= 2 });
const sameIds = (drawn) => ({
  nodeIds: new Map(drawn.nodes.map((n) => [n.id, n.id])),
  edgeIds: new Map(drawn.edges.map((e, i) => [e.id, `lanes-edge-${i + 1}`])),
});
const SHA = (c) => c.repeat(40);
const mkPair = (a, b, extra = {}) => ({
  a, b, verdict: 'independent', overlap: [], conflicts: [], together: null, coupling: [], unproven: [], notRead: [], proof: null, merged: false, ...extra,
});
const fullReport = (names, pairs, extra = {}) => ({
  schemaVersion: 1,
  base: { sha: SHA('a') },
  lanes: names.map((name, i) => ({ name, sha: SHA(String(i + 1)), changed: [] })),
  hubs: [],
  pairs,
  order: [...names],
  notes: Object.fromEntries(names.map((name) => [name, `note for ${name}`])),
  gaps: [],
  claim: 'Import evidence only.',
  mode: 'refs',
  baseRef: 'main',
  mergeChecks: 'Each pair was merged in memory.',
  ...extra,
});

test('[6.96] every lane mark is a letter and a line style as well as a colour, and lanes past the fourth reuse a colour with a dashed outline and a square badge', async () => {
  const { annotateLanesSvg, LANES_MARK_CSS } = await viewMarks();
  const names = ['l0', 'l1', 'l2', 'l3', 'l4', 'l5'];
  const keys = laneKeys(names);
  const drawn = { budget: 24, nodes: names.map((name, i) => node(`n${i}`, [name])), edges: [], offMap: [], unplaced: [] };
  const svg = svgOf(...drawn.nodes.map((n, i) => nodeSvg(n.id, n.id, i * 140)));
  const out = annotateLanesSvg(svg, drawn, keys, sameIds(drawn));
  assert.match(out, /^<svg[^>]*class="lanes-marks"/);
  for (const [i, key] of keys.entries()) {
    const group = groupOf(out, `n${i}`);
    assert.match(group, new RegExp(`<rect [^>]*class="c-k lanes-outline-${i}"`), `n${i} outline`);
    const badge = group.match(new RegExp(`<g class="lanes-badge lanes-badge-${i}"[^>]*>(<circle|<rect)[^>]*/><text[^>]*>([^<]*)</text></g>`));
    assert.ok(badge, `n${i} badge`);
    assert.equal(badge[2], key.letter);
    assert.equal(badge[1], i < 4 ? '<circle' : '<rect', `n${i} badge shape`);
    assert.match(group.match(/aria-label="([^"]*)"/)[1], /changed by lane/);
  }
  assert.match(LANES_MARK_CSS, /\.lanes-outline-4\{[^}]*stroke-dasharray:8 4/);
  assert.match(LANES_MARK_CSS, /\.lanes-outline-0\{(?![^}]*dasharray)[^}]*stroke:var\(--lane-0\)/);
  assert.match(LANES_MARK_CSS, /\.lanes-outline-5\{[^}]*stroke:var\(--lane-1\)/);
});

test('[6.96] a collision node says so in its accessible name, its outline and a glyph, and a link edge carries both letters', async () => {
  const { annotateLanesSvg, LANES_MARK_CSS, COLLISION_GLYPH } = await viewMarks();
  const keys = laneKeys(['x', 'y', 'z']);
  const links = [link('x', 'y', 'a/1.js', 'b/1.js'), link('z', 'y', 'a/2.js', 'b/2.js'), link('x', 'y', 'a/3.js', 'b/1.js')];
  const drawn = {
    budget: 24,
    nodes: [node('a', ['x', 'z']), node('b', ['y'])],
    edges: [{ id: 'a->b', from: 'a', to: 'b', label: null, links }, { id: 'b->a', from: 'b', to: 'a', label: null, links: [] }],
    offMap: [], unplaced: [],
  };
  const svg = svgOf(nodeSvg('a', 'a', 0), nodeSvg('b', 'b', 300), edgeSvg('lanes-edge-1', 'a', 'b', '100,30;300,30'), edgeSvg('lanes-edge-2', 'b', 'a', '300,40;100,40'));
  const out = annotateLanesSvg(svg, drawn, keys, sameIds(drawn));
  const a = groupOf(out, 'a');
  assert.match(a, /class="c-k lanes-outline-collision"/);
  assert.doesNotMatch(a, /lanes-outline-\d/);
  const name = a.match(/aria-label="([^"]*)"/)[1];
  assert.ok(name.includes(translateMessage('en', 'lanes.status.collision')), name);
  assert.ok(name.includes('changed by lane A') && name.includes('changed by lane C'), name);
  const glyph = a.indexOf(`>${COLLISION_GLYPH}</text>`);
  assert.ok(glyph > 0, 'a collision glyph');
  assert.match(a, /<g class="lanes-badge lanes-badge-collision"/);
  assert.ok(glyph < a.indexOf('>A</text>') && a.indexOf('>A</text>') < a.indexOf('>C</text>'), 'the glyph comes before the letters');
  assert.match(out, /<path [^>]*data-edge-id="lanes-edge-1"[^>]*class="a-default lanes-link"/);
  assert.doesNotMatch(out, /data-edge-id="lanes-edge-2"[^>]*lanes-link/);
  assert.match(out, /<g class="lanes-badge lanes-badge-link"[^>]*><rect[^>]*\/><text[^>]*>A\u2192B,C\u2192B<\/text><\/g>/);
  assert.match(LANES_MARK_CSS, /\.lanes-outline-collision\{[^}]*stroke-dasharray:10 3 2 3/);
  assert.match(LANES_MARK_CSS, /\.lanes-link\{[^}]*stroke-dasharray:1 5[^}]*stroke-linecap:round/);
});

test('[6.96] the lane marks clear WCAG AA against every preset canvas in both themes', async () => {
  const { LANE_TOKENS } = await viewMarks();
  const failures = [];
  for (const preset of PRESETS) {
    for (const theme of THEMES) {
      const tokens = resolveTokens(preset, theme).tokens;
      const marks = LANE_TOKENS[theme];
      const grounds = [...canvasSamples(preset, theme, tokens), compositeOver(tokens['--mask'], tokens['--bg'])];
      for (const name of ['--lane-0', '--lane-1', '--lane-2', '--lane-3', '--lanes-collision', '--lanes-link']) {
        const colour = marks[name];
        assert.ok(colour, `${theme} ${name}`);
        for (const ground of grounds) {
          const ratio = contrastRatio(colour, ground);
          if (ratio < 3) failures.push(`${preset}/${theme} ${name} ${colour} on ${ground}: ${ratio.toFixed(2)}`);
        }
        const letter = contrastRatio(marks['--lanes-on-mark'], colour);
        if (letter < 4.5) failures.push(`${preset}/${theme} ${name} letter: ${letter.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('[6.96] every lanes string is translated in all 12 locales', () => {
  const keys = catalogKeys().filter((key) => key.startsWith('lanes.'));
  assert.ok(keys.length >= 40, `only ${keys.length} lanes keys`);
  assert.equal(SUPPORTED_LOCALES.length, 12);
  for (const key of keys) {
    for (const locale of SUPPORTED_LOCALES) assert.ok(translateMessage(locale, key).trim(), `${key} is empty in ${locale}`);
  }
  const seen = ['lanes.page.title', 'lanes.claim', 'lanes.legend.collision', 'lanes.pairs.title',
    ...keys.filter((key) => key.startsWith('lanes.verdict.'))];
  assert.equal(seen.length, 9);
  for (const key of seen) {
    for (const locale of SUPPORTED_LOCALES.filter((entry) => entry !== 'en')) {
      assert.notEqual(translateMessage(locale, key), translateMessage('en', key), `${key} is English in ${locale}`);
    }
  }
});

test('[6.96] names and labels with HTML specials are escaped everywhere on the page', async () => {
  const { annotateLanesSvg, renderLanesHtml } = await viewMarks();
  const evil = '<img src=x onerror=alert(1)>&"\'';
  const label = '<b>a&b</b>';
  const keys = laneKeys([evil, 'ok']);
  const coupling = [link(evil, 'ok', 'c/x.js', 'd/y.js')];
  const drawn = {
    budget: 24,
    nodes: [node('c', [evil], label), node('d', ['ok'])],
    edges: [{ id: 'c->d', from: 'c', to: 'd', label: null, links: coupling }],
    offMap: [{ lane: evil, path: '<p>.md', reason: 'no-component' }],
    unplaced: [{ link: link(evil, 'ok', 'c/x.js', 'c/z.js'), reason: 'same-component', component: label }],
  };
  const svg = svgOf(nodeSvg('c', '&lt;b&gt;a&amp;b&lt;/b&gt;', 0), nodeSvg('d', 'd', 300), edgeSvg('lanes-edge-1', 'c', 'd', '100,30;300,30'));
  const ids = sameIds(drawn);
  const annotated = annotateLanesSvg(svg, drawn, keys, ids);
  const report = fullReport([evil, 'ok'], [mkPair(evil, 'ok', { verdict: 'coupled', overlap: ['<p>.md'], coupling,
    unproven: [{ path: '<q>.js', reason: 'a <reason>', cite: '<q>.js:3@' + SHA('b') }] })], {
    baseRef: '<trunk>', hubs: [{ path: '<p>.md', share: 0.5, commits: 3, lanes: [evil, 'ok'] }],
    gaps: [{ kind: 'order-cycle', path: null, lanes: [evil, 'ok'], reason: `${evil} waits` }],
  });
  const html = renderLanesHtml({ report, drawn, keys, svg: annotated, css: '', title: label,
    locale: 'en', theme: 'light', preset: 'classic', repository: 'https://github.com/o/r.git', warnings: [`lane ${evil} warns`] });
  for (const out of [annotated, html]) {
    assert.doesNotMatch(out, /<img\b/);
    assert.doesNotMatch(out, /<b>a&b/);
    assert.doesNotMatch(out, /<p>\.md|<q>\.js|<trunk>|<reason>/);
    for (const [, value] of out.matchAll(/aria-label="([^"]*)"/g)) assert.ok(!value.includes('<'), value);
  }
  assert.ok(html.includes('&lt;img src=x'));
  assert.ok(annotated.includes('&lt;img src=x'));
  // A cited link on a known forge goes to the blob at the cited commit.
  assert.ok(html.includes(`href="https://github.com/o/r/blob/${SHA('b')}/%3Cq%3E.js#L3"`), 'a forge link');
});

test('[6.96] a page with nothing to draw still holds the pairs table and says why there is no diagram', async () => {
  const { renderLanesHtml } = await viewMarks();
  const keys = laneKeys(['docs', 'hub']);
  const drawn = { budget: 24, nodes: [], edges: [], offMap: [
    { lane: 'docs', path: 'README.md', reason: 'no-component' }, { lane: 'hub', path: 'CHANGELOG.md', reason: 'no-component' }],
  unplaced: [{ link: link('hub', 'docs', 'new/x.js', 'README.md'), reason: 'not-in-base' }] };
  const html = renderLanesHtml({ report: fullReport(['docs', 'hub'], [mkPair('docs', 'hub')]), drawn, keys, svg: null, css: '',
    title: 'repo', locale: 'en', theme: 'light', preset: 'classic', repository: null, warnings: [] });
  assert.match(html, new RegExp(`new/x\\.js[\\s\\S]*?— ${escapeHtml(translateMessage('en', 'lanes.offMap.linkNotInBase'))}</li>`),
    'a link to a component only a lane has says so as a sentence');
  assert.doesNotMatch(html, /<figure/);
  assert.ok(html.includes(`<p class="lanes-empty">${escapeHtml(translateMessage('en', 'lanes.empty'))}</p>`));
  assert.match(html, /<table class="lanes-pairs">[\s\S]*<tbody>\s*<tr/);
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'lanes.lane.offMap'))), 'the legend says the lane changes no component');
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'lanes.offMap.noComponent'))));
  assert.match(html, /README\.md/);
  assert.match(html, /<html lang="en" dir="ltr" data-theme="light" data-preset="classic">/);
  assert.equal((html.match(/<script\b/g) ?? []).length, 1, 'one inline script, for the theme');
  assert.doesNotMatch(html, /<(?:link|img|iframe)\b|src=|https?:\/\/(?!www\.w3\.org)/);
});

test('[6.96] a conflicting pair is tabled with its conflicted files and no merge result, and the merge order says to rebase', async () => {
  const { renderLanesHtml } = await viewMarks();
  const keys = laneKeys(['rename', 'conflict']);
  const reason = 'the two sides do not merge cleanly, so the merged state was not scanned';
  const pass = { outcome: 'pass', exitCode: 0, durationMs: 1, command: 'npm test', ran: true, tail: [] };
  const pair = mkPair('rename', 'conflict', { verdict: 'conflict', overlap: ['src/app.js'], conflicts: ['src/app.js'],
    unproven: [{ path: null, reason, cite: null }], proof: { a: pass, b: pass, merge: null } });
  const report = fullReport(['rename', 'conflict'], [pair], {
    proof: { command: 'npm test', setup: null, share: [], timeoutSeconds: 600, testPatterns: [],
      runs: [{ sha: SHA('1'), states: ['lane rename'], ...pass }, { sha: SHA('2'), states: ['lane conflict'], ...pass }] },
  });
  const drawn = { budget: 24, nodes: [node('src', ['rename', 'conflict'])], edges: [], offMap: [], unplaced: [] };
  const html = renderLanesHtml({ report, drawn, keys, svg: svgOf(nodeSvg('src', 'src', 0)), css: '',
    title: 'repo', locale: 'en', theme: 'dark', preset: 'classic', repository: null, warnings: [] });
  const conflicts = html.match(/<td class="lanes-conflicts">([\s\S]*?)<\/td>/)?.[1] ?? '';
  assert.match(conflicts, /src\/app\.js/);
  const proof = html.match(/<td class="lanes-proof">([\s\S]*?)<\/td>/)?.[1] ?? '';
  assert.ok(proof.includes(escapeHtml(translateMessage('en', 'lanes.proof.notRun'))), proof);
  assert.ok(proof.includes(escapeHtml(reason)), proof);
  assert.match(proof, /pass[\s\S]*pass/);
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'lanes.order.rebase'))));
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'lanes.verdict.conflict'))));
  // Every sha the page rests on is listed in full.
  for (const sha of [SHA('a'), SHA('1'), SHA('2')]) assert.ok(html.includes(sha), sha);
  assert.match(html, /data-theme="dark"/);
});

test('[6.96] the page states which Proof commands ran where, with each exit code and the escaped tail of their output', async () => {
  const { renderLanesHtml } = await viewMarks();
  const keys = laneKeys(['a', 'b']);
  const runA = { sha: SHA('1'), states: ['lane a'], outcome: 'pass', ran: true, command: 'npm test -- t/a.test.js',
    setup: { command: 'npm ci', ran: true, exitCode: 0 }, exitCode: 0, durationMs: 5, tail: ['ok 1'], checkout: 'temporary checkout of 111111111111' };
  const runB = { sha: SHA('2'), states: ['lane b'], outcome: 'setup-failed', ran: false, command: 'npm test -- t/b.test.js',
    setup: { command: 'npm ci', ran: true, exitCode: 2 }, exitCode: null, durationMs: 3, tail: ['npm ERR! missing'], checkout: 'temporary checkout of 222222222222' };
  const runM = { sha: SHA('3'), states: ['merge of a + b'], outcome: 'fail', ran: true, command: 'npm test -- t/a.test.js t/b.test.js',
    setup: { command: 'npm ci', ran: true, exitCode: 0 }, exitCode: 1, durationMs: 9, tail: ['<script>alert(1)</script>', 'a & b failed'],
    checkout: 'temporary checkout of 333333333333' };
  const strip = ({ sha: _sha, states: _states, checkout: _checkout, ...result }) => result;
  const pair = mkPair('a', 'b', { verdict: 'coupled', proof: { a: strip(runA), b: strip(runB), merge: strip(runM) } });
  const proof = { command: 'npm test', setup: 'npm ci', share: ['node_modules'], timeoutSeconds: 600, testPatterns: [], runs: [runA, runB, runM] };
  const drawn = { budget: 24, nodes: [], edges: [], offMap: [], unplaced: [] };
  const page = (locale, report) => renderLanesHtml({ report, drawn, keys, svg: null, css: '', title: 'repo', locale, theme: 'light',
    preset: 'classic', repository: null, warnings: [] });
  const html = page('en', fullReport(['a', 'b'], [pair], { proof }));
  const section = html.match(/<section aria-labelledby="lanes-proof-title">([\s\S]*?)<\/section>/)?.[1] ?? '';
  assert.ok(section.includes(escapeHtml(translateMessage('en', 'lanes.proof.title'))), 'a Proof section with its heading');
  for (const text of ['npm test', 'npm ci', 'node_modules', translateMessage('en', 'lanes.proof.timeout', { seconds: 600 }),
    ...[runA, runB, runM].flatMap((run) => [run.command, run.checkout, run.sha])]) {
    assert.ok(section.includes(escapeHtml(text)), `the Proof section names ${text}`);
  }
  assert.ok(section.includes(escapeHtml(translateMessage('en', 'lanes.proof.exit', { code: 1 }))), 'the merge run\'s exit code');
  assert.ok(section.includes(escapeHtml(translateMessage('en', 'lanes.proof.exit', { code: 2 }))), 'the failed setup\'s exit code');
  for (const outcome of ['pass', 'setup-failed', 'fail']) assert.ok(section.includes(`>${outcome}<`), outcome);
  assert.match(section, /lanes-key-0[\s\S]*lanes-key-1/, 'each run names its side by letter');
  assert.ok(section.includes(escapeHtml(translateMessage('en', 'lanes.proof.merge'))), 'the merge run says it is the merge');
  const tails = [...section.matchAll(/<details[^>]*>[\s\S]*?<pre[^>]*>([\s\S]*?)<\/pre>[\s\S]*?<\/details>/g)].map((match) => match[1]);
  assert.equal(tails.length, 3, 'every run\'s output tail, collapsed');
  assert.ok(tails.includes('&lt;script&gt;alert(1)&lt;/script&gt;\na &amp; b failed'), tails.join('|'));
  assert.doesNotMatch(html, /<script>alert/);
  assert.equal((html.match(/<script\b/g) ?? []).length, 1, 'one inline script, for the theme');
  // The run results are not left in English on a translated page.
  const ja = page('ja', fullReport(['a', 'b'], [pair], { proof }));
  assert.ok(ja.includes(escapeHtml(translateMessage('ja', 'lanes.proof.exit', { code: 1 }))));
  assert.doesNotMatch(ja, /\(exit \d/);
  assert.doesNotMatch(page('en', fullReport(['a', 'b'], [mkPair('a', 'b')])), /lanes-proof-title/, 'no Proof section without --prove');
});

// ---- Task 4: mirofy lanes --format html ----
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CLI = fileURLToPath(new URL('../../core/bin/mirofy.mjs', import.meta.url));
const runLanes = (args, cwd) => spawnSync(process.execPath, [CLI, 'lanes', '--repo', dir, ...args], { encoding: 'utf8', cwd });
const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).stdout;
const scratchNow = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('mirofy-lanes-map-') && path.join(os.tmpdir(), name) !== tmp).sort();
/** The svg group of one node: from its data-node-id to the next node. */
const nodeSlice = (html, id) => {
  const at = html.indexOf(`data-node-id="${id}"`);
  assert.ok(at >= 0, `node ${id} is on the page`);
  const next = html.indexOf('data-node-id="', at + 10);
  return html.slice(at, next < 0 ? at + 3000 : next);
};
const repoState = () => `${git('worktree', 'list', '--porcelain')}|${git('for-each-ref', 'refs/mirofy')}`;

test('[6.97] mirofy lanes --format html writes one offline page: the base drawn, each lane lettered in the order given, pairs tabled', () => {
  const out = path.join(tmp, 'nested', 'deeper', 'lanes.html');
  const scratchBefore = scratchNow();
  const stateBefore = repoState();
  const run = runLanes(['report', 'docs', 'rename', '--base', 'main', '--format', 'html', '--out', out]);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /^mirofy lanes: 3 lane\(s\), 3 pair\(s\): .* -> /);
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /<html lang="en" dir="ltr"/);
  assert.doesNotMatch(html, /<script src|<link\b/);
  assert.doesNotMatch(html.replaceAll('http://www.w3.org/2000/svg', ''), /https?:\/\//);
  const around = nodeSlice(html, 'src');
  assert.match(around, /lanes-outline-collision/);
  assert.match(around, /lanes-badge-0[\s\S]*>A</);
  assert.match(around, />C</);
  assert.doesNotMatch(around, />B</);
  assert.match(nodeSlice(html, 'src-lib'), />C</);
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'lanes.lane.offMap'))));
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'lanes.offMap.title'))));
  assert.match(html, /README\.md/);
  const row = html.split('<tr').find((chunk) => chunk.includes(escapeHtml(translateMessage('en', 'lanes.verdict.breaks-together')))) ?? '';
  assert.match(row, /src\/report\.js:1@/);
  const again = path.join(tmp, 'again.html');
  assert.equal(runLanes(['report', 'docs', 'rename', '--base', 'main', '--format', 'html', '--out', again]).status, 0);
  assert.deepEqual(fs.readFileSync(again), fs.readFileSync(out));
  assert.deepEqual(scratchNow(), scratchBefore, 'no scratch left behind');
  assert.equal(repoState(), stateBefore);
});

test('[6.97] mirofy lanes --format html draws planned scopes from the base, and a conflicting pair with no merge', async () => {
  const out = path.join(tmp, 'scopes.html');
  const run = runLanes(['--base', 'main', '--scope', 'x<y>&"z"=src/lib/**', '--scope', 'app=src/app.js', '--format', 'html', '--out', out]);
  assert.equal(run.status, 0, run.stderr);
  const html = fs.readFileSync(out, 'utf8');
  assert.ok(html.includes('x&lt;y&gt;&amp;&quot;z&quot;'));
  assert.ok(!html.includes('x<y>'));
  // No merge is built for scopes, so no Why cell may claim a merge result.
  const why = html.match(/<td class="lanes-why">([\s\S]*?)<\/td>/)?.[1] ?? '';
  assert.ok(!html.includes(escapeHtml(translateMessage('en', 'lanes.why.none'))), why);
  assert.ok(why.includes(escapeHtml(translateMessage('en', 'lanes.why.linkedScopes'))), `the coupled scopes say an import links them: ${why}`);
  const { renderLanesHtml } = await viewMarks();
  const planned = renderLanesHtml({ report: fullReport(['a', 'b'], [mkPair('a', 'b')], { mode: 'scopes' }),
    drawn: { budget: 24, nodes: [], edges: [], offMap: [], unplaced: [] }, keys: laneKeys(['a', 'b']), svg: null, css: '', title: 'repo' });
  assert.ok(planned.includes(escapeHtml(translateMessage('en', 'lanes.why.noneScopes'))));
  assert.ok(!planned.includes(escapeHtml(translateMessage('en', 'lanes.why.none'))));
  const conflictOut = path.join(tmp, 'conflict.html');
  const conflict = runLanes(['rename', 'conflict', '--base', 'main', '--format', 'html', '--out', conflictOut]);
  assert.equal(conflict.status, 0, conflict.stderr);
  const page = fs.readFileSync(conflictOut, 'utf8');
  const row = page.match(/<td class="lanes-conflicts">([\s\S]*?)<\/td>/)?.[1] ?? '';
  assert.match(row, /src\/app\.js/);
  assert.ok(page.includes(escapeHtml(translateMessage('en', 'lanes.order.rebase'))));
  assert.match(nodeSlice(page, 'src'), /lanes-outline-collision/);
});

test('[6.97] html-only flags are refused without --format html, and a bad --budget, --theme or --lang exits 2', () => {
  const stateBefore = repoState();
  const out = path.join(tmp, 'never.html');
  /** @type {Array<[string[], RegExp]>} */
  const cases = [
    [['rename', 'report', '--base', 'main', '--out', out], /--out only applies with --format html/],
    [['rename', 'report', '--base', 'main', '--theme', 'dark'], /--theme only applies/],
    [['rename', 'report', '--base', 'main', '--budget', '9'], /--budget only applies/],
    [['rename', 'report', '--base', 'main', '--lang', 'en'], /--lang only applies/],
    [['rename', 'report', '--base', 'main', '--format', 'html', '--out', out, '--budget', '1'], /--budget/],
    [['rename', 'report', '--base', 'main', '--format', 'html', '--out', out, '--budget', 'abc'], /--budget/],
    [['rename', 'report', '--base', 'main', '--format', 'html', '--out', out, '--budget', 'NaN'], /--budget/],
    [['rename', 'report', '--base', 'main', '--format', 'html', '--out', out, '--theme', 'blue'], /--theme/],
    [['rename', 'report', '--base', 'main', '--format', 'html', '--out', out, '--lang', 'xx'], /--lang[\s\S]*zh-CN/],
    [['rename', 'report', '--base', 'main', '--format', 'html', '--out', tmp], /lanes: --out names a directory: .*Name a file, such as lanes\.html\./],
    [['rename', 'report', '--base', 'main', '--json', '--format', 'html', '--out', out], /^lanes: --json and --format html ask for two outputs/],
    [['rename', 'report', '--base', 'main', '--format', 'html', '--out', out, '--json'], /^lanes: --json and --format html ask for two outputs/],
  ];
  for (const [args, pattern] of cases) {
    const result = runLanes(args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, pattern);
  }
  assert.equal(fs.existsSync(out), false);
  assert.equal(fs.existsSync(path.join(process.cwd(), 'lanes.html')), false);
  assert.equal(repoState(), stateBefore);
});

test('[6.97] a signal sent to mirofy lanes while the diagram renders exits as interrupted, with no page written and no scratch left', { skip: process.platform === 'win32' && 'POSIX signals' }, () => {
  // The renderer child signals its parent and then renders to the end, so the
  // parent's handler can only run after the synchronous render returns.
  const signalDir = fs.mkdtempSync(path.join(tmp, 'signal-'));
  const preload = path.join(signalDir, 'signal-parent.mjs');
  fs.writeFileSync(preload, "if (process.argv.some((arg) => arg.endsWith('lanes.architecture.json'))) process.kill(process.ppid, process.env.MIROFY_TEST_SIGNAL);\n");
  const scratchRoot = path.join(signalDir, 'tmp');
  fs.mkdirSync(scratchRoot);
  for (const { signal, code } of [{ signal: 'SIGTERM', code: 143 }, { signal: 'SIGINT', code: 130 }]) {
    const out = path.join(signalDir, `${signal}.html`);
    const ran = spawnSync(process.execPath, [CLI, 'lanes', '--repo', dir, 'report', 'rename', '--base', 'main', '--format', 'html', '--out', out], {
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, MIROFY_TEST_SIGNAL: signal, TMPDIR: scratchRoot },
    });
    assert.equal(ran.status, code, `${signal}: ${ran.stderr}${ran.stdout}`);
    assert.match(ran.stderr, new RegExp(`lanes: interrupted \\(${signal}\\)`));
    assert.equal(fs.existsSync(out), false, 'no page is written');
    assert.deepEqual(fs.readdirSync(scratchRoot), [], 'no scratch is left');
  }
});

test('[6.97] --lang renders the lanes page in that locale, right to left for Arabic, with the diagram kept left to right', () => {
  const out = path.join(tmp, 'ar.html');
  const run = runLanes(['report', 'rename', '--base', 'main', '--format', 'html', '--lang', 'ar', '--out', out]);
  assert.equal(run.status, 0, run.stderr);
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /<html lang="ar" dir="rtl"/);
  assert.ok(html.includes('<figure class="lanes-stage" dir="ltr">'));
  assert.ok(html.includes(escapeHtml(translateMessage('ar', 'lanes.verdict.breaks-together'))));
});

test('[6.97] mirofy lanes --json is unchanged by the map: no drawing data in the report', async () => {
  const run = runLanes(['report', 'docs', 'rename', '--base', 'main', '--json']);
  assert.equal(run.status, 0, run.stderr);
  const cli = JSON.parse(run.stdout);
  assert.equal('drawing' in cli, false);
  const { report } = await lanesForRepository(dir, { refs: ['report', 'docs', 'rename'], base: 'main' });
  assert.deepEqual(cli, JSON.parse(JSON.stringify(report)));
});

test('[6.97] a verdict with no translation is shown as written, a lane named __proto__ prints no [object Object], and a missing base ref does not print the sha twice', async () => {
  const { renderLanesHtml } = await viewMarks();
  const keys = laneKeys(['__proto__', 'b']);
  const report = fullReport(['__proto__', 'b'], [mkPair('__proto__', 'b', { verdict: 'odd<verdict>' })], { baseRef: undefined, notes: { b: 'plain' } });
  const drawn = { budget: 24, nodes: [], edges: [], offMap: [], unplaced: [] };
  const html = renderLanesHtml({ report, drawn, keys, svg: null, css: '', title: 'repo', locale: 'en', theme: 'light', preset: 'classic', repository: null, warnings: [] });
  assert.ok(html.includes('odd&lt;verdict&gt;'));
  assert.doesNotMatch(html, /\[object Object\]/);
  const sha = SHA('a').slice(0, 12);
  const head = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
  assert.equal(head.split(sha).length - 1, 1, head);
});

// ---- Task 5: MCP lanes and lanes_plan ----

const CMD_FLAGS = ['prove', 'setup', 'share', 'timeout', 'command'];
const mcpCall = async (name, args, context = {}) => {
  const response = await mcpServer.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { model: { components: [], relationships: [] }, graph: null, ...context });
  return response.result;
};
const realLanes = (recorded = []) => (options) => {
  recorded.push(options);
  return lanesForRepository(dir, { ...options, base: options.base ?? 'main' });
};

test('[6.98] lanes and lanes_plan are advertised, structural only, and say they never run a command', async () => {
  for (const name of ['lanes', 'lanes_plan']) {
    const tool = mcpServer.TOOLS.find((entry) => entry.name === name);
    assert.ok(tool, `${name} is not advertised`);
    assert.match(tool.description, /never runs a command/);
    assert.match(tool.description, /--prove/);
    for (const flag of CMD_FLAGS) assert.equal(flag in tool.inputSchema.properties, false, `${name} offers ${flag}`);
    assert.equal(tool.inputSchema.additionalProperties, false);
    const refused = await mcpCall(name, name === 'lanes' ? { refs: ['body', 'report'] } : { scopes: { a: ['x'], b: ['y'] } });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /no access to the repository/);
  }
  const lanes = mcpServer.TOOLS.find((entry) => entry.name === 'lanes');
  assert.equal(lanes.inputSchema.properties.refs.maxItems, MAX_LANES);
  assert.equal(lanes.inputSchema.properties.refs.minItems, 2);
  assert.deepEqual(lanes.inputSchema.required, ['refs']);
  assert.deepEqual(mcpServer.TOOLS.find((entry) => entry.name === 'lanes_plan').inputSchema.required, ['scopes']);
});

test('[6.98] lanes over MCP answers from the repository with gaps and unproven pairs in the text, and refuses a command', async () => {
  const recorded = [];
  const lanesFor = realLanes(recorded);
  const answer = await mcpCall('lanes', { refs: ['body', 'report'] }, { lanesFor });
  assert.equal(answer.isError, false);
  assert.ok(answer.content[0].text.includes('body + report: coupled'), answer.content[0].text);
  assert.ok(answer.content[0].text.includes(mcpServer.LANES_NO_COMMANDS));
  assert.equal(JSON.parse(answer.content[1].text).pairs.length, 1);
  assert.equal(recorded.length, 1);
  assert.equal('prove' in recorded[0], false);
  assert.deepEqual(recorded[0].refs, ['body', 'report']);

  const before = recorded.length;
  for (const args of [{ refs: ['body', 'report'], prove: 'npm test' }, { refs: ['body', 'report'], command: 'x' },
    { refs: ['rename'] }, { refs: Array.from({ length: MAX_LANES + 1 }, (_, i) => `r${i}`) }, { refs: ['a', 5] }]) {
    const refused = await mcpCall('lanes', args, { lanesFor });
    assert.equal(refused.isError, true, JSON.stringify(args));
  }
  const noCommand = await mcpCall('lanes', { refs: ['body', 'report'], prove: 'npm test' }, { lanesFor });
  assert.match(noCommand.content[0].text, /never runs a command|LANES_NO_COMMANDS|Structural only/);
  assert.match(noCommand.content[0].text, /--prove/);
  assert.equal(recorded.length, before);

  const real = await lanesForRepository(dir, { refs: ['body', 'report'], base: 'main' });
  const report = JSON.parse(JSON.stringify(real.report));
  report.pairs[0].verdict = 'unproven';
  report.pairs[0].unproven = [{ path: 'src/x.js', reason: 'computed import specifier', cite: null }];
  const stub = await mcpCall('lanes', { refs: ['body', 'report'] }, { lanesFor: async () => ({ report, warnings: ['w1'] }) });
  assert.match(stub.content[0].text, /warning: w1/);
  assert.match(stub.content[0].text, /1 pair\(s\) unproven/);
  assert.match(stub.content[0].text, /computed import specifier/);

  const thrown = await mcpCall('lanes', { refs: ['no-such-ref', 'report'] }, {
    lanesFor: async () => { throw new Error('"no-such-ref" names no commit'); } });
  assert.equal(thrown.isError, true);
  assert.match(thrown.content[0].text, /no-such-ref/);
});

test('[6.98] lanes_plan turns named globs into planned scopes, keeps their order, and takes backslashes', async () => {
  const recorded = [];
  const answer = await mcpCall('lanes_plan', { scopes: { lib: ['src\\lib\\**'], app: ['src/app.js'] } }, { lanesFor: realLanes(recorded) });
  assert.equal(answer.isError, false);
  assert.deepEqual(recorded[0].scopes, [{ name: 'lib', globs: ['src\\lib\\**'] }, { name: 'app', globs: ['src/app.js'] }]);
  assert.equal('prove' in recorded[0], false);
  assert.ok(answer.content[0].text.includes('app + lib: coupled'), answer.content[0].text);
  const before = recorded.length;
  for (const scopes of [{ lib: [] }, { lib: ['src/**'] }, { a: ['x'], b: [] }, { a: ['x'], b: [3] }, ['x', 'y']]) {
    const refused = await mcpCall('lanes_plan', { scopes }, { lanesFor: realLanes(recorded) });
    assert.equal(refused.isError, true, JSON.stringify(scopes));
  }
  const withCommand = await mcpCall('lanes_plan', { scopes: { a: ['x'], b: ['y'] }, setup: 'make' }, { lanesFor: realLanes(recorded) });
  assert.equal(withCommand.isError, true);
  assert.equal(recorded.length, before);
});

/** The regex compilation globs had before the matcher replaced it, kept here as the reference for what a glob means. */
function regexGlob(glob) {
  let out = '';
  const text = String(glob);
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (ch === '*' && text[index + 1] === '*') {
      if (text[index + 2] === '/') { out += '(?:.*/)?'; index += 2; } else { out += '.*'; index += 1; }
    } else if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

test('[6.98] an agent-sent glob cannot stall the server: globs match without backtracking, meaning what they meant, and a glob over 512 characters is refused', async () => {
  // Each case runs in a child with a deadline, so a regression fails here
  // instead of hanging the run. With regex matching, each took from 8 s to
  // more than 100 s.
  const impactUrl = new URL('../../explain/src/impact.mjs', import.meta.url).href;
  const dirs = (n) => `${'a/'.repeat(n)}b`;
  /** @type {Array<[string, string, boolean]>} */
  const cases = [
    ['**/'.repeat(12) + 'zz', dirs(24), false],
    ['**/'.repeat(12) + 'zz', `${'a/'.repeat(24)}zz`, true],
    ['**/a**/'.repeat(10) + 'zz', dirs(30), false],
    ['**/a/'.repeat(12) + 'zz', dirs(30), false],
    ['*a'.repeat(20) + '*b', 'a'.repeat(60), false],
    ['*a'.repeat(20) + '*b', `${'a'.repeat(60)}b`, true],
    ['*?'.repeat(30) + 'b', 'a'.repeat(60), false],
    ['**a'.repeat(15) + 'b', 'a'.repeat(60), false],
    ['**/*/'.repeat(10) + 'zz', dirs(30), false],
    ['***/'.repeat(12) + 'zz', dirs(30), false],
    ['**/?/'.repeat(10) + 'zz', dirs(30), false],
  ];
  const timed = spawnSync(process.execPath, ['--input-type=module', '-e', `
import { compileGlob } from ${JSON.stringify(impactUrl)};
const out = [];
for (const [glob, path] of ${JSON.stringify(cases)}) {
  const started = performance.now();
  const matched = compileGlob(glob).test(path);
  out.push({ matched, ms: performance.now() - started });
}
console.log(JSON.stringify(out));`], { encoding: 'utf8', timeout: 60000 });
  assert.equal(timed.status, 0, `the matches did not finish: ${timed.signal ?? ''} ${timed.stderr}`);
  const results = JSON.parse(timed.stdout);
  for (const [index, [glob, , expected]] of cases.entries()) {
    assert.equal(results[index].matched, expected, glob);
    assert.ok(results[index].ms < 2000, `${glob}: ${results[index].ms} ms`);
  }

  // The matcher means what the regex meant, for the globs in use and for any small glob at all.
  const globs = [...DEFAULT_TEST_PATTERNS, 'src/**', '**/*.test.js', 'test/**/*.mjs', '*.md', 'src/lib/**', '**/__tests__/**', '?',
    'src/app.js', 'src/**.js', 'a**/b', 'src/*/x?.js', 'README.md', '**', '*', '**/', 'docs/**/*.md', '(a)+[b].js', 'a\\b',
    '***/**', '****/x', 'a***b', 'x/**/**/y', '**/**/x.js', 'src/**/**', '*a*/b?', ''];
  const paths = ['README.md', 'src/app.js', 'src/lib/arith.js', 'src/lib/deep/x.test.js', 'test/engine.test.js', 'test/a/b.mjs',
    'pkg/a_test.go', 'a/__tests__/b.js', 'src/contest.js', 'a', 'ab', 'abc', 'a/b', 'a//b', 'a/bc', 'x/y', 'x/a/b/y', 'x.js', 'a/b/x.js',
    'docs/a.md', 'docs/x/y/a.md', '(a)+[b].js', 'a\\b', 'a\nb', 'src/x\n/y.js', 'src/q/x1.js', '', '/', '\u00e9/\u00fc.md', 'srcb/x1.js'];
  const differ = [];
  for (const glob of globs) {
    const matcher = compileGlob(glob);
    const reference = regexGlob(glob);
    for (const file of paths) if (matcher.test(file) !== reference.test(file)) differ.push(`${JSON.stringify(glob)} ~ ${JSON.stringify(file)}`);
  }
  let seed = 7;
  const pick = (alphabet, most) => {
    let text = '';
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const length = seed % (most + 1);
    for (let n = 0; n < length; n += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      text += alphabet[seed % alphabet.length];
    }
    return text;
  };
  for (let n = 0; n < 4000; n += 1) {
    const glob = pick(['a', 'b', '/', '*', '?', '.'], 7);
    const file = pick(['a', 'b', '/', '.', '\n'], 8);
    if (compileGlob(glob).test(file) !== regexGlob(glob).test(file)) differ.push(`${JSON.stringify(glob)} ~ ${JSON.stringify(file)}`);
  }
  assert.deepEqual(differ, []);
  // A run of three stars before a slash needs a slash, as it did: it is `**` then `*/`.
  assert.equal(compileGlob('***/**').test('abc'), false);
  assert.equal(compileGlob('***/**').test('a/bc'), true);

  assert.equal(MAX_GLOB_LENGTH, 512);
  const long = `src/${'x'.repeat(MAX_GLOB_LENGTH - 3)}`;
  assert.equal(long.length, MAX_GLOB_LENGTH + 1);
  assert.throws(() => compileGlob(long), TypeError);
  assert.doesNotThrow(() => compileGlob(long.slice(1)));
  const recorded = [];
  for (const [name, args] of [
    ['lanes_plan', { scopes: { a: [long], b: ['src/app.js'] } }],
    ['lanes_plan', { scopes: { a: ['src/lib/**'], b: ['src/app.js'] }, testPatterns: [long] }],
    ['lanes', { refs: ['body', 'report'], testPatterns: [long] }],
  ]) {
    const refused = await mcpCall(name, args, { lanesFor: realLanes(recorded) });
    assert.equal(refused.isError, true, `${name} ${JSON.stringify(args).slice(0, 80)}`);
    assert.match(refused.content[0].text, /512 characters/);
  }
  assert.equal(recorded.length, 0, 'the host is never asked');
  for (const args of [['--base', 'main', '--scope', `a=${long}`, '--scope', 'b=src/app.js'], ['body', 'report', '--base', 'main', '--test-pattern', long]]) {
    const run = runLanes(args);
    assert.equal(run.status, 2, run.stderr + run.stdout);
    assert.match(run.stderr, /512 characters/);
  }
});
