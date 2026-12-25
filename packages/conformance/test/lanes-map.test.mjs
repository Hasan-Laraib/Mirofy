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
  ];
  const drawing = mkDrawing(['x', 'y'], [comp('a'), comp('b'), comp('c'), comp('d')], [rel('a', 'b'), rel('a', 'd')], {
    'a/1.js': owned('a'), 'a/2.js': owned('a'), 'b/1.js': owned('b'), 'c/1.js': owned('c'), 'README.md': { component: null, where: null },
  });
  const drawn = selectLanesDrawn(drawing, mkReport({ x: ['a/1.js'], y: ['b/1.js'] }, links));
  assert.deepEqual(drawn.edges.find((e) => e.id === 'a->b').links.map((l) => l.importer), ['a/1.js']);
  const reasons = Object.fromEntries(drawn.unplaced.map((u) => [`${u.link.importer}>${u.link.imported}`, u.reason]));
  assert.deepEqual(reasons, {
    'a/2.js>a/1.js': 'same-component',
    'b/1.js>c/1.js': 'no-relationship',
    'a/1.js>README.md': 'no-component',
    'a/1.js>c/1.js': 'no-relationship',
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
