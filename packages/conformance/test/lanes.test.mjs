// Rows 6.80-6.86. `lanes` -- which parallel git changes collide.
// The fixture is built by helpers/lanes-fixture.mjs; see it for the branches.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeLanesFixture } from './helpers/lanes-fixture.mjs';
import { mergeTrees, mergeCommit, diffChanges } from '../../explain/src/git-history.mjs';
import { readRevisionSide } from '../../explain/src/impact-repo.mjs';
import { ruleOutcomes, hidesImports } from '../../explain/src/impact.mjs';
import { pairFindings } from '../../explain/src/lanes-view.mjs';
import { analyseLanes, HUB_SHARE, MAX_LANES, NOTE_MAX_WORDS } from '../../explain/src/lanes.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-lanes-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { dir, refs } = makeLanesFixture(tmp);

test('[6.80] readRevisionSide scans a revision as a clean checkout, whatever the working tree holds', async () => {
  fs.writeFileSync(path.join(dir, 'src/app.js'), "export const total = 0;\n");
  try {
    const { side, ruleFile, scannedAt } = await readRevisionSide(dir, 'main');
    // The model rolls imports up to directories: src -> src/lib, sourced at the import's line.
    const edge = side.model.relationships.find((r) => r.from === 'src' && r.to === 'src/lib'
      && r.sources.some((s) => s.path === 'src/app.js' && s.line === 1));
    assert.ok(edge, 'src/app.js:1 importing ./lib/math.js is read from main, not from the dirty file');
    assert.equal(side.state.revision, refs.main);
    assert.equal(ruleFile.rules.length, 1);
    assert.match(scannedAt, /temporary checkout/);
  } finally {
    fs.writeFileSync(path.join(dir, 'src/app.js'), "import { add } from './lib/math.js';\nexport const total = add(1, 2);\n");
  }
});

// The fixture's rule file acknowledges the computed import() in test/run.js (a
// scan gap by design); without that, every outcome here would be `unproven`.
test('[6.80] ruleOutcomes judges each side by the rule file it is given', async () => {
  const a = await readRevisionSide(dir, 'cyc-a');
  const b = await readRevisionSide(dir, 'cyc-b');
  assert.equal(ruleOutcomes(a.side, a.ruleFile).get('no-cycles').outcome, 'pass');
  assert.equal(ruleOutcomes(b.side, b.ruleFile).get('no-cycles').outcome, 'pass');
  assert.equal(ruleOutcomes(a.side, null).size, 0);

  // Merge the two in memory: a dangling commit, no ref, no branch touched.
  const { tree } = mergeTrees(dir, refs['cyc-a'], refs['cyc-b']);
  const merged = mergeCommit(dir, tree, refs['cyc-a'], refs['cyc-b']);
  const m = await readRevisionSide(dir, merged);
  const outcome = ruleOutcomes(m.side, m.ruleFile).get('no-cycles');
  assert.equal(outcome.outcome, 'fail');
  assert.equal(outcome.violations, 1);
});

const snapshot = () => ['status --porcelain', 'for-each-ref'].map((c) => execFileSync('git', c.split(' '), { cwd: dir, encoding: 'utf8' })).join('\n--\n');

test('[6.81] mergeTrees reports a clean merge and a text conflict without changing any ref or file', () => {
  const before = snapshot();
  const clean = mergeTrees(dir, refs.rename, refs.report);
  assert.equal(clean.clean, true);
  assert.deepEqual(clean.conflicts, []);
  assert.match(clean.tree, /^[0-9a-f]{40,64}$/);
  const bad = mergeTrees(dir, refs.rename, refs.conflict);
  assert.equal(bad.clean, false);
  assert.deepEqual(bad.conflicts, ['src/app.js']);
  assert.equal(snapshot(), before);
});

test('[6.81] mergeCommit gives the same sha for the same merge every time', () => {
  const { tree } = mergeTrees(dir, refs.rename, refs.report);
  const first = mergeCommit(dir, tree, refs.rename, refs.report);
  assert.match(first, /^[0-9a-f]{40,64}$/);
  assert.equal(mergeCommit(dir, tree, refs.rename, refs.report), first);
});

test('[6.81] mergeCommit gives the same sha whatever i18n.commitEncoding the user has set', () => {
  const { tree } = mergeTrees(dir, refs.rename, refs.report);
  const plain = mergeCommit(dir, tree, refs.rename, refs.report);
  const keys = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];
  const saved = keys.map((k) => process.env[k]);
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'i18n.commitEncoding', GIT_CONFIG_VALUE_0: 'ISO-8859-1' });
  try {
    assert.equal(mergeCommit(dir, tree, refs.rename, refs.report), plain);
  } finally {
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  }
});

// ---- [6.82] the lanes analysis, a pure function over scanned sides --------
// Inputs are built the way lanesForRepository will build them: the base, each
// lane and each clean pairwise merge scanned once, from real commits.

const scans = new Map();
const scanOnce = (sha) => {
  if (!scans.has(sha)) scans.set(sha, readRevisionSide(dir, sha));
  return scans.get(sha);
};
const history = () => {
  const log = execFileSync('git', ['log', '--format=%x00%H', '--name-only', refs.main], { cwd: dir, encoding: 'utf8' });
  const commits = log.split('\0').filter((entry) => entry.trim());
  const touches = new Map();
  for (const entry of commits) {
    for (const file of entry.split('\n').slice(1).map((line) => line.trim()).filter(Boolean)) touches.set(file, (touches.get(file) ?? 0) + 1);
  }
  return { commits: commits.length, touches };
};
const withoutAcknowledgements = (ruleFile) => (ruleFile ? { ...ruleFile, acknowledgedGaps: [] } : ruleFile);

/** The analyseLanes input for these lanes, every pair merged where git merges it cleanly. */
async function lanesInput(names, { acknowledge = true } = {}) {
  const rules = acknowledge ? (ruleFile) => ruleFile : withoutAcknowledgements;
  const base = await scanOnce(refs.main);
  const lanes = [];
  for (const name of names) {
    const scanned = await scanOnce(refs[name]);
    lanes.push({ name, ref: name, sha: refs[name], changes: diffChanges(dir, { from: refs.main, to: refs[name] }),
      side: scanned.side, ruleFile: rules(scanned.ruleFile) });
  }
  const merges = [];
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const [a, b] = [names[i], names[j]];
      const { tree, clean, conflicts } = mergeTrees(dir, refs[a], refs[b]);
      if (!clean) { merges.push({ a, b, clean, conflicts, sha: null, side: null }); continue; }
      const sha = mergeCommit(dir, tree, refs[a], refs[b]);
      const scanned = await scanOnce(sha);
      merges.push({ a, b, clean, conflicts, sha, side: scanned.side, ruleFile: rules(scanned.ruleFile) });
    }
  }
  return { base: { sha: refs.main, side: base.side, ruleFile: rules(base.ruleFile) }, lanes, merges, history: history() };
}
const onlyPair = (report) => { assert.equal(report.pairs.length, 1); return report.pairs[0]; };

/** A hand-built scanned side, for cases the fixture does not have. */
const handSide = (label, files, dependencies, scanGaps = []) => /** @type {import('../../explain/src/impact.mjs').ImpactSide} */ ({
  state: { kind: /** @type {const} */ ('revision'), revision: label, label }, files, analysed: files, dependencies, scanGaps, unresolved: [],
  componentOf: () => 'src', model: null,
});
/** Hand-built lanes over one shared graph, every pair merged cleanly. */
function handLanes(lanes, files, dependencies) {
  const merges = [];
  for (let i = 0; i < lanes.length; i += 1) {
    for (let j = i + 1; j < lanes.length; j += 1) {
      const [a, b] = [lanes[i][0], lanes[j][0]];
      merges.push({ a, b, clean: true, conflicts: [], sha: a + b, side: handSide(a + b, files, dependencies), ruleFile: null });
    }
  }
  return analyseLanes({
    base: { sha: 'base', side: handSide('base', files, []), ruleFile: null },
    lanes: lanes.map(([name, changed]) => ({ name, ref: name, sha: name, ruleFile: null, side: handSide(name, files, dependencies),
      changes: changed.map((file) => ({ status: 'modified', path: file })) })),
    merges,
  });
}
const edge = (from, to) => ({ from, to, line: 1 });

test('[6.82] lanes limits and defaults are fixed numbers', () => {
  assert.equal(HUB_SHARE, 0.2);
  assert.equal(MAX_LANES, 8);
  assert.equal(NOTE_MAX_WORDS, 130);
});

test('[6.82] rename and report break together: an import resolves to no file only in the merge', async () => {
  const input = await lanesInput(['rename', 'report']);
  const report = analyseLanes(input);
  const pair = onlyPair(report);
  const merge = input.merges[0].sha;
  assert.equal(pair.verdict, 'breaks-together');
  assert.deepEqual(pair.together.unresolved, [{ path: 'src/report.js', line: 1, specifier: './lib/math.js', cite: `src/report.js:1@${merge}` }]);
  assert.deepEqual(pair.together.cycles, []);
  assert.deepEqual(pair.conflicts, []);
  assert.equal(pair.proof, null);
  assert.equal(report.schemaVersion, 1);
  assert.deepEqual(report.lanes.map((lane) => [lane.name, lane.sha]), [['rename', refs.rename], ['report', refs.report]]);
  assert.deepEqual(report.lanes[0].changed, ['src/app.js', 'src/lib/arith.js', 'src/lib/math.js']);
});

test('[6.82] rename and conflict: a text conflict in src/app.js', async () => {
  const report = analyseLanes(await lanesInput(['rename', 'conflict']));
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'conflict');
  assert.deepEqual(pair.conflicts, ['src/app.js']);
  assert.deepEqual(pair.overlap, ['src/app.js']);
});

test('[6.82] report and docs are independent: nothing shared, nothing unread', async () => {
  const input = await lanesInput(['report', 'docs']);
  const report = analyseLanes(input);
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'independent');
  assert.deepEqual(pair.overlap, []);
  assert.deepEqual(pair.coupling, []);
  assert.deepEqual(pair.unproven, []);
  // README.md is read by no adapter: it holds no imports, so it is listed, not blocking.
  assert.deepEqual(pair.notRead, ['README.md']);
  // The computed import in test/run.js is acknowledged by the rule file: listed, with its reason.
  const acknowledged = report.gaps.filter((gap) => gap.kind === 'acknowledged');
  assert.deepEqual([...new Set(acknowledged.map((gap) => gap.path))], ['test/run.js']);
  assert.match(acknowledged[0].reason, /computed import specifier/);
  assert.match(acknowledged[0].because, /not part of the import graph/);
  // One entry per state it was met in, each cited there: each lane alone, and the merge.
  const merge = input.merges[0].sha;
  assert.deepEqual(acknowledged.map((gap) => gap.cite).sort(),
    [`test/run.js:13@${refs.docs}`, `test/run.js:13@${refs.report}`, `test/run.js:13@${merge}`].sort());
  assert.match(report.claim, /notRead/);
  assert.match(report.claim, /acknowledg/);
});

test('[6.82] report and docs are unproven when the computed import is not acknowledged', async () => {
  const input = await lanesInput(['report', 'docs'], { acknowledge: false });
  const report = analyseLanes(input);
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'unproven');
  // Each gap keeps the state it was met in.
  assert.deepEqual(pair.unproven.filter((entry) => entry.path === 'test/run.js').map((entry) => entry.cite).sort(),
    [`test/run.js:13@${refs.docs}`, `test/run.js:13@${refs.report}`, `test/run.js:13@${input.merges[0].sha}`].sort());
  assert.ok(pair.unproven.some((entry) => entry.path === 'test/run.js' && /computed import specifier/.test(entry.reason)), JSON.stringify(pair.unproven));
  assert.deepEqual(report.gaps.filter((gap) => gap.kind === 'acknowledged'), []);
});

test('[6.82] body and report are coupled: report imports what body changes, so body merges first', async () => {
  const input = await lanesInput(['report', 'body']);
  const report = analyseLanes(input);
  const pair = onlyPair(report);
  const merge = input.merges[0].sha;
  assert.equal(pair.verdict, 'coupled');
  assert.deepEqual(pair.coupling, [{
    from: 'report', to: 'body', importer: 'src/report.js', imported: 'src/lib/math.js',
    chain: [{ from: 'src/report.js', to: 'src/lib/math.js', line: 1, cite: `src/report.js:1@${merge}` }],
    cite: `src/report.js:1@${merge}`,
  }]);
  assert.deepEqual(report.order, ['body', 'report']);
  assert.match(report.notes.report, /src\/report\.js:1/);
  assert.match(report.notes.report, /body/);
  assert.match(report.notes.body, /src\/report\.js:1/);
});

test('[6.82] rename and body are coupled: body edits a file rename moves, and rename imports it at its new path', async () => {
  const input = await lanesInput(['rename', 'body']);
  const report = analyseLanes(input);
  const pair = onlyPair(report);
  const merge = input.merges[0].sha;
  assert.ok(merge, 'git merges the edit into the renamed file');
  assert.equal(pair.verdict, 'coupled');
  assert.deepEqual(pair.overlap, ['src/lib/math.js']);
  // body's change to src/lib/math.js is src/lib/arith.js in the merge; rename's src/app.js imports it there.
  assert.deepEqual(pair.coupling, [{
    from: 'rename', to: 'body', importer: 'src/app.js', imported: 'src/lib/arith.js',
    chain: [{ from: 'src/app.js', to: 'src/lib/arith.js', line: 1, cite: `src/app.js:1@${merge}` }],
    cite: `src/app.js:1@${merge}`,
  }]);
  assert.deepEqual(report.order, ['body', 'rename']);
});

test('[6.82] a gap the coupling walk meets in the merge makes the pair unproven unless the merge\'s rule file acknowledges it', async () => {
  const input = await lanesInput(['report', 'docs']);
  input.merges = input.merges.map((merge) => ({ ...merge, ruleFile: withoutAcknowledgements(merge.ruleFile) }));
  const pair = onlyPair(analyseLanes(input));
  assert.equal(pair.verdict, 'unproven');
  assert.ok(pair.unproven.some((entry) => entry.path === 'test/run.js' && /computed import specifier/.test(entry.reason)), JSON.stringify(pair.unproven));
});

test('[6.82] cyc-a and cyc-b break together: a cycle between src/lib and src/fmt exists only in the merge', async () => {
  const input = await lanesInput(['cyc-a', 'cyc-b']);
  const report = analyseLanes(input);
  const pair = onlyPair(report);
  const merge = input.merges[0].sha;
  assert.equal(pair.verdict, 'breaks-together');
  assert.deepEqual(pair.together.cycles.map((cycle) => cycle.files), [['src/fmt/pad.js', 'src/lib/util.js']]);
  assert.ok(pair.together.cycles[0].cite.endsWith(`@${merge}`));
  assert.deepEqual(pair.together.rules, [{ id: 'no-cycles', outcomes: { a: 'pass', b: 'pass', merge: 'fail' } }]);
  // Each imports the other's change: a cycle in the order, broken at the
  // smaller lane (a tie, so by name), and noted.
  assert.deepEqual(report.order, ['cyc-a', 'cyc-b']);
  const cycle = report.gaps.filter((gap) => gap.kind === 'order-cycle');
  assert.deepEqual(cycle.map((gap) => gap.lanes), [['cyc-a', 'cyc-b']]);
  assert.match(cycle[0].reason, /each import what the other changes/);
  assert.match(cycle[0].reason, /by name/);
  assert.doesNotMatch(cycle[0].reason, /fewest/);
});

test('[6.82] hub-a and hub-b are coupled by the file they share, and CHANGELOG.md is a hub', async () => {
  const report = analyseLanes(await lanesInput(['hub-a', 'hub-b']));
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'coupled');
  assert.deepEqual(pair.coupling, []);
  assert.deepEqual(pair.overlap, ['CHANGELOG.md']);
  assert.deepEqual(pair.notRead, ['CHANGELOG.md']);
  assert.deepEqual(report.hubs, [{ path: 'CHANGELOG.md', share: 0.6, commits: 6, lanes: ['hub-a', 'hub-b'] }]);
  // A higher threshold names no hub.
  const input = await lanesInput(['hub-a', 'hub-b']);
  assert.deepEqual(analyseLanes({ ...input, options: { hubShare: 0.7 } }).hubs, []);
});

test('[6.82] a pair that conflicts is still checked for coupling and its merge checks are unproven', async () => {
  // The real conflict: no merge state, so nothing structural is claimed about it.
  const real = onlyPair(analyseLanes(await lanesInput(['rename', 'conflict'])));
  assert.equal(real.together, null);
  assert.ok(real.unproven.some((entry) => entry.path === null && entry.reason === 'the two sides do not merge cleanly, so the merged state was not scanned'));
  // A coupled pair whose merge did not go through: coupling is read at each
  // side's own state, so report still imports what body changes.
  const input = await lanesInput(['report', 'body']);
  input.merges = [{ a: 'report', b: 'body', clean: false, conflicts: ['src/lib/math.js'], sha: null, side: null }];
  const report = analyseLanes(input);
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'conflict');
  assert.equal(pair.together, null);
  assert.deepEqual(pair.coupling.map((link) => [link.from, link.to, link.importer, link.imported, link.cite]),
    [['report', 'body', 'src/report.js', 'src/lib/math.js', `src/report.js:1@${refs.report}`]]);
  assert.deepEqual(report.order, ['body', 'report']);
});

test('[6.82] the analysis is deterministic: the same input gives the same report', async () => {
  const input = await lanesInput(['body', 'report', 'docs']);
  const first = JSON.stringify(analyseLanes(input));
  const reversed = { ...input, merges: [...input.merges].reverse() };
  assert.equal(JSON.stringify(analyseLanes(reversed)), first);
  assert.deepEqual(analyseLanes(input).pairs.map((pair) => [pair.a, pair.b]), [['body', 'report'], ['body', 'docs'], ['report', 'docs']]);
});

test('[6.82] a heads-up note stays within NOTE_MAX_WORDS and says how many more', () => {
  // Hand-built sides: lane `many` adds 60 files, each importing the file lane `lib` changes.
  const importers = Array.from({ length: 60 }, (_, i) => `src/use${String(i).padStart(2, '0')}.js`);
  const side = (label, files, dependencies) => handSide(label, files, dependencies);
  const baseSide = side('base', ['src/lib.js'], []);
  const allFiles = ['src/lib.js', ...importers];
  const edges = importers.map((file) => ({ from: file, to: 'src/lib.js', line: 1 }));
  const report = analyseLanes({
    base: { sha: 'base', side: baseSide, ruleFile: null },
    lanes: [
      { name: 'lib', ref: 'lib', sha: 'l', changes: [{ status: 'modified', path: 'src/lib.js' }], side: side('l', ['src/lib.js'], []), ruleFile: null },
      { name: 'many', ref: 'many', sha: 'm', changes: importers.map((path) => ({ status: 'added', path })), side: side('m', allFiles, edges), ruleFile: null },
    ],
    merges: [{ a: 'lib', b: 'many', clean: true, conflicts: [], sha: 'x', side: side('x', allFiles, edges), ruleFile: null }],
    history: { commits: 0, touches: new Map() },
  });
  assert.equal(onlyPair(report).coupling.length, 60);
  for (const name of ['lib', 'many']) {
    const words = report.notes[name].split(/\s+/).filter(Boolean).length;
    assert.ok(words <= NOTE_MAX_WORDS, `${name}: ${words} words`);
    assert.match(report.notes[name], /and \d+ more\.$/);
  }
  assert.deepEqual(report.order, ['lib', 'many']);
});

test('[6.82] a cycle in the merge order is broken inside the cycle, never at a lane that only consumes it', () => {
  // a and b import each other's changes (two files each); z, one file and
  // the smallest lane, imports a's change, and through it b's. z waits on
  // both, so it goes last, and the cycle is broken inside {a, b}.
  const files = ['src/a.js', 'src/a2.js', 'src/b.js', 'src/b2.js', 'src/z.js'];
  const report = handLanes([['a', ['src/a.js', 'src/a2.js']], ['b', ['src/b.js', 'src/b2.js']], ['z', ['src/z.js']]],
    files, [edge('src/a.js', 'src/b.js'), edge('src/b.js', 'src/a.js'), edge('src/z.js', 'src/a.js')]);
  assert.deepEqual(report.order, ['a', 'b', 'z']);
  const cycle = report.gaps.filter((gap) => gap.kind === 'order-cycle');
  assert.deepEqual(cycle.map((gap) => gap.lanes), [['a', 'b']]);
  assert.match(cycle[0].reason, /a and b each import what the other changes/);
  assert.match(cycle[0].reason, /by name/);
  assert.doesNotMatch(cycle[0].reason, /\bz\b/);

  // A ring of three with no pair inside it: w imports x's change, x imports
  // y's, y imports w's, each through a different file, so no chain runs on.
  const ring = handLanes([['x', ['src/fx.js', 'src/hx.js']], ['y', ['src/fy.js', 'src/gy.js']], ['w', ['src/fw.js', 'src/gw.js']]],
    ['src/fw.js', 'src/fx.js', 'src/fy.js', 'src/gw.js', 'src/gy.js', 'src/hx.js'],
    [edge('src/fx.js', 'src/fy.js'), edge('src/gy.js', 'src/fw.js'), edge('src/gw.js', 'src/hx.js')]);
  assert.deepEqual(ring.order, ['w', 'y', 'x']);
  const rung = ring.gaps.filter((gap) => gap.kind === 'order-cycle');
  assert.deepEqual(rung.map((gap) => gap.lanes), [['x', 'y', 'w']]);
  assert.match(rung[0].reason, /w → x → y → w/);
  assert.match(rung[0].reason, /by name/);
});

test('[6.82] a scan gap on a changed file is unproven with its citation at the lane that holds it', () => {
  const reason = 'computed import specifier at line 4; the target cannot be known statically';
  const files = ['src/p.js', 'src/q.js'];
  const report = analyseLanes({
    base: { sha: 'base', side: handSide('base', files, []), ruleFile: null },
    lanes: [
      { name: 'p', ref: 'p', sha: 'p', changes: [{ status: 'modified', path: 'src/p.js' }], ruleFile: null,
        side: handSide('p', files, [], [{ path: 'src/p.js', reason }]) },
      { name: 'q', ref: 'q', sha: 'q', changes: [{ status: 'modified', path: 'src/q.js' }], ruleFile: null, side: handSide('q', files, []) },
    ],
  });
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'unproven');
  assert.deepEqual(pair.unproven, [{ path: 'src/p.js', reason, cite: 'src/p.js:4@p' }]);
});

test('[6.88] a computed route path on a changed file does not leave a pair unproven; a computed import specifier does', () => {
  const route = 'computed route path at line 7; the route cannot be known statically';
  const specifier = 'computed import specifier at line 4; the target cannot be known statically';
  const files = ['src/p.js', 'src/q.js'];
  const pairWith = (gaps, dependencies = []) => onlyPair(analyseLanes({
    base: { sha: 'base', side: handSide('base', files, []), ruleFile: null },
    lanes: [
      { name: 'p', ref: 'p', sha: 'p', changes: [{ status: 'modified', path: 'src/p.js' }], ruleFile: null,
        side: handSide('p', files, dependencies, gaps) },
      { name: 'q', ref: 'q', sha: 'q', changes: [{ status: 'modified', path: 'src/q.js' }], ruleFile: null, side: handSide('q', files, dependencies) },
    ],
    merges: [{ a: 'p', b: 'q', clean: true, conflicts: [], sha: 'pq', side: handSide('pq', files, dependencies), ruleFile: null }],
  }));
  const routeOnly = pairWith([{ path: 'src/p.js', reason: route }]);
  assert.equal(routeOnly.verdict, 'independent');
  assert.deepEqual(routeOnly.unproven, []);
  assert.equal(pairWith([{ path: 'src/p.js', reason: route }], [edge('src/q.js', 'src/p.js')]).verdict, 'coupled');
  const hidden = pairWith([{ path: 'src/p.js', reason: specifier }]);
  assert.equal(hidden.verdict, 'unproven');
  assert.deepEqual(hidden.unproven, [{ path: 'src/p.js', reason: specifier, cite: 'src/p.js:4@p' }]);
});

test('[6.88] hidesImports is false only for route reasons; every import, parse and unclosed-literal reason counts', () => {
  const never = [
    'computed route path at line 12; the exposed path cannot be known statically',
    'route registration at line 9 spreads beyond one line; not followed rather than guessed',
  ];
  const hides = [
    'computed import specifier at line 4; the target cannot be known statically',
    'unreadable: EACCES',
    'could not be read: EACCES',
    'could not parse as JSON: Unexpected token',
    'template literal opened at line 3 never closes; imports after it cannot be read',
    'import of "./x" at line 5 resolves to no file',
    'computed import at line 8; the target cannot be known statically',
    'relative import at line 2 resolves to no file in this repository',
    'import at line 6 matches 3 files in this repository',
    'import at line 6 names a.b.C, which is inside a package the scan could not index',
    'literal opened at line 7 never closes; requires after it cannot be read',
    'require at line 3 is a computed require; the target cannot be known statically',
    '#include at line 5 names "x.h", which resolves to no file',
    'using at line 4 names Foo.Bar, which resolves to no file',
    'use at line 9 names crate::x, which is inside a crate the scan did not index',
    'a reason added by some future adapter',
    '',
  ];
  for (const reason of never) assert.equal(hidesImports(reason), false, reason);
  for (const reason of hides) assert.equal(hidesImports(reason), true, reason);
});

test('[6.88] a changed file that is not analysed and has only a route gap is still listed as notRead', () => {
  const route = 'computed route path at line 7; the exposed path cannot be known statically';
  const files = ['src/p.js', 'src/q.js'];
  const unread = (label, gaps) => /** @type {import('../../explain/src/impact.mjs').ImpactSide} */ ({
    ...handSide(label, files, [], gaps), analysed: ['src/q.js'] });
  const report = analyseLanes({
    base: { sha: 'base', side: handSide('base', files, []), ruleFile: null },
    lanes: [
      { name: 'p', ref: 'p', sha: 'p', changes: [{ status: 'modified', path: 'src/p.js' }], ruleFile: null,
        side: unread('p', [{ path: 'src/p.js', reason: route }]) },
      { name: 'q', ref: 'q', sha: 'q', changes: [{ status: 'modified', path: 'src/q.js' }], ruleFile: null, side: handSide('q', files, []) },
    ],
    merges: [{ a: 'p', b: 'q', clean: true, conflicts: [], sha: 'pq', side: handSide('pq', files, []), ruleFile: null }],
  });
  const pair = onlyPair(report);
  // Not analysed means listed as notRead, as before; the route gap must not hide that.
  assert.deepEqual(pair.notRead, ['src/p.js']);
  assert.deepEqual(pair.unproven, []);
});

// ---- [6.83] lanes over a repository, and over planned scopes ---------------
import { lanesForRepository } from '../../explain/src/lanes-repo.mjs';
import { ChangeSetError } from '../../explain/src/git-history.mjs';

const gitOut = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });

test('[6.83] lanesForRepository compares refs against their merge base and leaves no worktree or ref behind', async () => {
  const names = ['rename', 'report', 'conflict', 'docs', 'body'];
  const worktrees = gitOut('worktree', 'list', '--porcelain');
  const { report, warnings } = await lanesForRepository(dir, { refs: names, base: 'main' });
  assert.deepEqual(warnings, []);
  assert.equal(report.mode, 'refs');
  assert.equal(report.base.sha, refs.main);
  assert.deepEqual(report.lanes.map((lane) => lane.name), [...names].sort());
  assert.equal(report.pairs.length, 10);
  const pair = (x, y) => report.pairs.find((p) => (p.a === x && p.b === y) || (p.a === y && p.b === x));
  assert.equal(pair('rename', 'report').verdict, 'breaks-together');
  assert.equal(pair('rename', 'conflict').verdict, 'conflict');
  assert.equal(pair('report', 'docs').verdict, 'independent');
  assert.equal(pair('body', 'report').verdict, 'coupled');
  assert.ok(report.pairs.every((p) => p.merged === (p.verdict !== 'conflict')));
  assert.equal(pair('rename', 'conflict').merged, false);
  assert.equal(pair('report', 'docs').merged, true);

  const second = await lanesForRepository(dir, { refs: ['hub-b', 'cyc-b', 'hub-a', 'cyc-a'], base: 'main' });
  const spair = (x, y) => second.report.pairs.find((p) => p.a === x && p.b === y);
  assert.equal(spair('cyc-a', 'cyc-b').verdict, 'breaks-together');
  assert.equal(spair('hub-a', 'hub-b').verdict, 'coupled');
  assert.deepEqual(second.report.hubs.map((hub) => hub.path), ['CHANGELOG.md']);
  assert.equal(second.report.hubs[0].commits, 6);

  // The same report whatever order the refs are given in.
  const reversed = await lanesForRepository(dir, { refs: [...names].reverse(), base: 'main' });
  assert.deepEqual(reversed.report, report);

  // No trace: one worktree, nothing under refs/mirofy.
  assert.equal(gitOut('worktree', 'list', '--porcelain'), worktrees);
  assert.equal(gitOut('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
  assert.equal(gitOut('for-each-ref', 'refs/mirofy'), '');
});

test('[6.83] lanesForRepository refuses a missing base, too few or duplicate refs, and unrelated histories', async () => {
  await assert.rejects(lanesForRepository(dir, { refs: ['rename', 'report'] }), (e) => e instanceof ChangeSetError && /--base/.test(e.message) && /origin\/HEAD/.test(e.message));
  await assert.rejects(lanesForRepository(dir, { refs: ['rename'], base: 'main' }), ChangeSetError);
  await assert.rejects(lanesForRepository(dir, { refs: Array.from({ length: MAX_LANES + 1 }, (_, i) => `r${i}`), base: 'main' }), (e) => e instanceof ChangeSetError && /8/.test(e.message));
  await assert.rejects(lanesForRepository(dir, { refs: ['rename', refs.rename], base: 'main' }), (e) => e instanceof ChangeSetError && /same commit/.test(e.message));
  await assert.rejects(lanesForRepository(dir, { refs: ['rename', 'no-such-ref'], base: 'main' }), (e) => e instanceof ChangeSetError && /no-such-ref/.test(e.message));
  assert.equal(gitOut('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
});

test('[6.83] planned scopes report overlap and coupling at the base, and say no merge was checked', async () => {
  const scopes = [{ name: 'lib', globs: ['src/lib/**'] }, { name: 'app', globs: ['src/app.js'] }];
  const { report } = await lanesForRepository(dir, { scopes, base: 'main' });
  assert.equal(report.mode, 'scopes');
  assert.match(report.mergeChecks, /do not run for planned scopes/);
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'coupled');
  assert.equal(pair.merged, false);
  assert.equal(pair.together, null);
  assert.equal(pair.coupling[0].importer, 'src/app.js');
  assert.deepEqual(report.order, ['lib', 'app']);
  assert.deepEqual(report.lanes.find((l) => l.name === 'lib').changed, ['src/lib/math.js', 'src/lib/util.js']);

  const overlapping = await lanesForRepository(dir, { scopes: [{ name: 'a', globs: ['src/**'] }, { name: 'b', globs: ['src/app.js'] }], base: 'main' });
  const clash = onlyPair(overlapping.report);
  assert.equal(clash.verdict, 'conflict');
  assert.deepEqual(clash.overlap, ['src/app.js']);
  assert.match(clash.reason, /both scopes own this file/);

  const apart = await lanesForRepository(dir, { scopes: [{ name: 'fmt', globs: ['src/fmt/**'] }, { name: 'docs', globs: ['CHANGELOG.md'] }], base: 'main' });
  assert.equal(onlyPair(apart.report).verdict, 'independent');
  assert.equal(onlyPair(apart.report).merged, false);

  await assert.rejects(lanesForRepository(dir, { scopes: [{ name: 'x', globs: ['src/**'] }], base: 'main' }), ChangeSetError);
  await assert.rejects(lanesForRepository(dir, { scopes: [{ name: 'x', globs: ['nothing/**'] }, { name: 'y', globs: ['src/**'] }], base: 'main' }), (e) => e instanceof ChangeSetError && /matches no file/.test(e.message));
});

// ---- carried fixes ------------------------------------------------------------
test('[6.83] a lane that is the base itself is warned about, not silently independent', async () => {
  const { report, warnings } = await lanesForRepository(dir, { refs: ['main', 'report'], base: 'main' });
  assert.deepEqual(warnings, ['lane main has no changes relative to main']);
  assert.match(report.notes.main, /has no changes relative to main/);
  assert.deepEqual(report.lanes.find((lane) => lane.name === 'main').changed, []);
});

test('[6.83] no refs and no scopes says to name them, and scope globs take backslashes', async () => {
  await assert.rejects(lanesForRepository(dir, { base: 'main' }), (e) => e instanceof ChangeSetError && /name the refs/.test(e.message) && !/between 2 and/.test(e.message));
  const { report } = await lanesForRepository(dir, { scopes: [{ name: 'lib', globs: ['src\\lib\\**'] }, { name: 'app', globs: ['src\\app.js'] }], base: 'main' });
  assert.deepEqual(report.lanes.find((l) => l.name === 'lib').changed, ['src/lib/math.js', 'src/lib/util.js']);
});

// ---- [6.84] mirofy lanes on the command line ------------------------------------
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../../core/bin/mirofy.mjs', import.meta.url));
const runLanes = (args) => spawnSync(process.execPath, [CLI, 'lanes', '--repo', dir, ...args], { encoding: 'utf8' });

test('[6.84] mirofy lanes prints the pairs in text, JSON and Markdown, deterministically, and exits 0', () => {
  const args = ['report', 'docs', 'rename', '--base', 'main'];
  const text = runLanes(args);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /3 lane\(s\), 3 pair\(s\)/);
  assert.match(text.stdout, /rename \+ report: breaks together/);
  assert.match(text.stdout, /Merge order:/);
  assert.deepEqual(runLanes(args).stdout, text.stdout);

  const json = runLanes([...args, '--json']);
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.mode, 'refs');
  assert.equal(parsed.pairs.find((p) => p.a === 'rename' && p.b === 'report').verdict, 'breaks-together');
  assert.equal(runLanes([...args, '--format', 'json']).stdout, json.stdout);

  const md = runLanes([...args, '--format', 'markdown']);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /\| Pair \| Verdict \| Findings \|/);
  assert.equal((md.stdout.match(/<details>/g) ?? []).length, 3);
  assert.equal(runLanes([...args, '--format', 'markdown']).stdout, md.stdout);

  const scoped = runLanes(['--base', 'main', '--scope', 'lib=src/lib/**', '--scope', 'app=src/app.js']);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.match(scoped.stdout, /over planned scopes/);
  assert.match(scoped.stdout, /app \+ lib: coupled/);
});

test('[6.84] mirofy lanes --ci exits 1 when a pair conflicts or breaks together', () => {
  assert.equal(runLanes(['rename', 'report', '--base', 'main', '--ci']).status, 1);
  assert.equal(runLanes(['rename', 'conflict', '--base', 'main', '--ci']).status, 1);
  assert.equal(runLanes(['report', 'docs', '--base', 'main', '--ci']).status, 0);
  assert.equal(runLanes(['rename', 'conflict', '--base', 'main']).status, 0);
});

test('[6.84] mirofy lanes refuses bad input with exit 2 and leaves nothing behind', () => {
  const orphan = 'orphan-lane';
  gitOut('checkout', '-q', '--orphan', orphan);
  gitOut('-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'unrelated');
  gitOut('checkout', '-q', 'main');
  const before = snapshot();
  /** @type {Array<[string[], RegExp]>} */
  const cases = [
    [['rename', 'nope', '--base', 'main'], /nope/],
    [['rename', orphan, '--base', 'main'], new RegExp(orphan)],
    [['rename', '--base', 'main'], /between 2 and 8/],
    [['--base', 'main'], /name the refs/],
    [['rename', 'report', '--base', 'main', '--scope', 'a=src/**'], /not both/],
    [['rename', 'report', '--base', 'main', '--bogus'], /unknown flag --bogus/],
    [['rename', 'report', '--base', 'main', '--format', 'pdf'], /--format/],
    [['rename', 'report'], /--base/],
    [['--base', 'main', '--scope', 'broken'], /--scope wants name=glob/],
  ];
  for (const [args, pattern] of cases) {
    const result = runLanes(args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, pattern);
  }
  assert.equal(snapshot(), before);
  assert.equal(gitOut('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
  gitOut('branch', '-q', '-D', orphan);
});

// ---- [6.90] each lane is judged as it would land on the base -------------------
// helpers/lanes-fixture.mjs makeDriftFixture: lanes fork from different points
// of main, and main changes files in between.
import { makeDriftFixture } from './helpers/lanes-fixture.mjs';
import { renderLanesText, renderLanesMarkdown, codeSpan } from '../../explain/src/lanes-view.mjs';

const drift = makeDriftFixture(tmp);
const driftPair = (report, x, y) => report.pairs.find((p) => (p.a === x && p.b === y) || (p.a === y && p.b === x));
const driftLane = (report, name) => report.lanes.find((lane) => lane.name === name);

test('[6.90] lanes that fork from different points of the base are judged on their own changes, not the base\'s drift', async () => {
  const { report, warnings } = await lanesForRepository(drift.dir, { refs: ['early', 'late'], base: 'main' });
  assert.deepEqual(warnings, []);
  assert.equal(report.base.sha, drift.refs.main, 'the base is the --base tip, not the common merge base');
  // late's changes are its own file only; main's edits to math.js, NOTES.md and README.md are not counted.
  assert.deepEqual(driftLane(report, 'late').changed, ['src/other.js']);
  assert.deepEqual(driftLane(report, 'early').changed, ['NOTES.md', 'src/feature.js']);
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'independent', JSON.stringify(pair));
  assert.deepEqual(pair.overlap, []);
  assert.deepEqual(pair.coupling, []);
  assert.deepEqual(pair.unproven, []);
  assert.equal(pair.merged, true);
  // early is judged merged onto main (a dangling commit); late already contains main, so it is its own landed state.
  const early = driftLane(report, 'early');
  assert.equal(early.fork, drift.refs.first);
  assert.match(early.landed, /^[0-9a-f]{40,64}$/);
  assert.notEqual(early.landed, drift.refs.early);
  assert.deepEqual(early.landingConflicts, []);
  assert.equal(driftLane(report, 'late').fork, drift.refs.main);
  assert.equal(driftLane(report, 'late').landed, drift.refs.late);
  assert.match(renderLanesText(report), /early .*forks at @[0-9a-f]{12}.*merged onto main/);
  assert.equal(gitOut('for-each-ref', 'refs/mirofy'), '');
});

test('[6.90] a lane that does not land cleanly on the base makes its pairs unproven, naming it, and is never a conflict with the other lane', async () => {
  const { report, warnings } = await lanesForRepository(drift.dir, { refs: ['stale', 'late', 'early'], base: 'main' });
  assert.deepEqual(warnings, ['lane stale does not land cleanly on main: text conflict in README.md']);
  const stale = driftLane(report, 'stale');
  assert.equal(stale.landed, null);
  assert.deepEqual(stale.landingConflicts, ['README.md']);
  assert.deepEqual(stale.changed, ['README.md']);
  for (const other of ['late', 'early']) {
    const pair = driftPair(report, 'stale', other);
    assert.equal(pair.verdict, 'unproven', `${other}: ${JSON.stringify(pair)}`);
    assert.deepEqual(pair.conflicts, []);
    assert.equal(pair.together, null);
    assert.equal(pair.merged, false);
    assert.ok(pair.unproven.some((gap) => /lane stale does not land cleanly on main/.test(gap.reason)), JSON.stringify(pair.unproven));
  }
  assert.equal(driftPair(report, 'early', 'late').verdict, 'independent');
  assert.match(renderLanesText(report), /stale .*does not land cleanly on main \(text conflict in README\.md\)/);
  assert.match(renderLanesMarkdown(report), /stale.*does not land cleanly on `main` \(text conflict in `README\.md`\)/);
});

test('[6.90] a text conflict between two lanes\' own edits is still a conflict when they fork from different points', async () => {
  const { report } = await lanesForRepository(drift.dir, { refs: ['early', 'clash'], base: 'main' });
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'conflict');
  assert.deepEqual(pair.conflicts, ['NOTES.md']);
  assert.deepEqual(pair.overlap, ['NOTES.md']);
  assert.deepEqual(driftLane(report, 'clash').changed, ['NOTES.md']);
  assert.notEqual(driftLane(report, 'early').landed, drift.refs.early);
});

test('[6.90] proof runs each lane as it lands on the base, and the merge of the landed states', async () => {
  const { report } = await lanesForRepository(drift.dir, { refs: ['early', 'late', 'stale'], base: 'main', prove: { command: 'node test/run.js' } });
  const early = driftLane(report, 'early');
  const onEarly = report.proof.runs.find((run) => run.states.includes('lane early'));
  assert.equal(onEarly.sha, early.landed, 'early is run merged onto main, not at its own commit');
  assert.equal(report.proof.runs.find((run) => run.states.includes('lane late')).sha, drift.refs.late);
  const pair = driftPair(report, 'early', 'late');
  assert.equal(pair.proof.a.outcome, 'pass');
  assert.equal(pair.proof.b.outcome, 'pass');
  assert.equal(pair.proof.merge.outcome, 'pass');
  // stale has no landed state: nothing runs for it, and its pairs have no merge to run.
  assert.ok(report.proof.runs.every((run) => !run.states.includes('lane stale')));
  const staled = driftPair(report, 'early', 'stale');
  assert.equal(staled.proof.merge, null);
  assert.equal([staled.proof.a, staled.proof.b].filter((side) => side === null).length, 1);
  assert.match(renderLanesText(report), /does not land on main/);
});

test('[6.90] a lane the base already contains lands as the base, is warned about, and its pair merge is the other lane itself', async () => {
  const { report, warnings } = await lanesForRepository(drift.dir, { refs: ['behind', 'late'], base: 'main', prove: { command: 'node test/run.js' } });
  assert.deepEqual(warnings, ['lane behind has no changes relative to main']);
  const behind = driftLane(report, 'behind');
  assert.equal(behind.landed, drift.refs.main);
  assert.equal(behind.fork, drift.refs.first);
  assert.deepEqual(behind.changed, []);
  // Nothing was merged onto main in memory, so the report does not say so.
  assert.doesNotMatch(report.mergeChecks, /first merged onto it/);
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'independent');
  assert.equal(pair.merged, true);
  // main is an ancestor of late, so the pair's merge is late itself: no dangling merge commit is cited.
  const states = new Set([drift.refs.main, drift.refs.late]);
  const cited = report.gaps.map((gap) => gap.cite).filter(Boolean);
  assert.ok(cited.length, 'the acknowledged runner gap is cited');
  for (const cite of cited) assert.ok(states.has(cite.slice(cite.lastIndexOf('@') + 1)), cite);
  const onMerge = report.proof.runs.find((run) => run.states.includes('merge of behind + late'));
  assert.equal(onMerge.sha, drift.refs.late);
  assert.ok(onMerge.states.includes('lane late'), 'the merge run is the lane run, cached once');
});

test('[6.90] a pair with a lane that does not land is unproven even when it is coupled, and the coupling is still listed', async () => {
  const { report, warnings } = await lanesForRepository(drift.dir, { refs: ['stale-math', 'early'], base: 'main' });
  assert.deepEqual(warnings, ['lane stale-math does not land cleanly on main: text conflict in src/lib/math.js']);
  const pair = onlyPair(report);
  // The coupling was read at stale-math's own commit, not at a merge Lanes could build: no verdict rests on it.
  assert.equal(pair.verdict, 'unproven', JSON.stringify(pair));
  assert.deepEqual(pair.coupling.map((link) => [link.from, link.to, link.importer]), [['early', 'stale-math', 'src/feature.js']]);
  assert.ok(pair.coupling[0].cite, 'the import is still cited');
  assert.ok(pair.unproven.some((gap) => /lane stale-math does not land cleanly on main/.test(gap.reason)), JSON.stringify(pair.unproven));
  assert.deepEqual(pair.conflicts, []);
  assert.equal(pair.merged, false);
  // The merge order may still use the link: early imports what stale-math changes.
  assert.deepEqual(report.order, ['stale-math', 'early']);
});

test('[6.91] a file both lanes change makes the pair coupled, with no import link, and the views name the file', async () => {
  const report = analyseLanes(await lanesInput(['hub-a', 'hub-b']));
  const pair = onlyPair(report);
  assert.equal(pair.verdict, 'coupled');
  assert.deepEqual(pair.coupling, []);
  assert.deepEqual(pair.overlap, ['CHANGELOG.md']);
  assert.match(renderLanesText(report), /hub-a \+ hub-b: coupled\n\s+both change CHANGELOG\.md \(no import links them\)/);
  assert.match(renderLanesMarkdown(report), /`?hub-a`? \+ `?hub-b`? \| coupled \| both change `?CHANGELOG\.md`? \(no import links them\)/);
  // The hub advice is kept.
  assert.deepEqual(report.hubs.map((hub) => hub.path), ['CHANGELOG.md']);
  // A pair with no shared file and no import is still independent.
  assert.equal(onlyPair(analyseLanes(await lanesInput(['report', 'docs']))).verdict, 'independent');
});

test('[6.92] the merge-check sentence about lanes first merged onto the base is written only when a lane really landed through a merge', async () => {
  // stale does not land and late is the base's tip: nothing was merged onto main in memory.
  const none = await lanesForRepository(drift.dir, { refs: ['stale', 'late'], base: 'main' });
  assert.doesNotMatch(none.report.mergeChecks, /first merged onto it/);
  // early forks before main's tip and lands cleanly: it was merged.
  const merged = await lanesForRepository(drift.dir, { refs: ['early', 'late'], base: 'main' });
  assert.match(merged.report.mergeChecks, /first merged onto it/);
});

test('[6.92] a lane note names the files another lane also changes, within the word limit', async () => {
  const report = analyseLanes(await lanesInput(['hub-a', 'hub-b']));
  assert.match(report.notes['hub-a'], /hub-b also changes CHANGELOG\.md\./);
  assert.match(report.notes['hub-b'], /hub-a also changes CHANGELOG\.md\./);
  for (const note of Object.values(report.notes)) assert.ok(note.split(/\s+/).filter(Boolean).length <= NOTE_MAX_WORDS);
  // A pair that shares nothing says nothing about shared files.
  const apart = analyseLanes(await lanesInput(['report', 'docs']));
  for (const note of Object.values(apart.notes)) assert.doesNotMatch(note, /also changes/);
});

test('[6.92] the Markdown view renders every path as a code span that no path can break out of, and no path becomes a mention', () => {
  const evil = 'src/@org/team`x.js';
  const report = {
    mode: 'refs', baseRef: 'main', base: { sha: 'a'.repeat(40) }, mergeChecks: 'checked.',
    lanes: [
      { name: 'one', sha: 'b'.repeat(40), changed: [evil] },
      { name: 'two', sha: 'c'.repeat(40), changed: [evil] },
    ],
    pairs: [{ a: 'one', b: 'two', verdict: 'coupled', overlap: [evil], conflicts: [], together: null, coupling: [], unproven: [], notRead: [evil], proof: null }],
    hubs: [{ path: evil, commits: 4, share: 0.4, lanes: ['one', 'two'] }],
    order: ['one', 'two'],
    notes: { one: `two also changes ${evil}.`, two: `one also changes ${evil}.` },
    gaps: [{ kind: 'unproven', path: evil, reason: 'computed import specifier', cite: null }],
    claim: 'claim.',
  };
  const md = renderLanesMarkdown(report);
  const fenced = '``src/@org/team`x.js``';
  assert.ok(md.includes(fenced), md);
  // Every appearance of the path sits inside that span: removing the spans leaves no path text and no mention.
  const rest = md.split(fenced).join('');
  assert.ok(!rest.includes('@org'), rest);
  assert.ok(!rest.includes('x.js'), rest);
});

/** A hand-built report, for Markdown cases the fixture does not have. */
const handReport = (over = {}) => ({
  mode: 'refs', baseRef: 'main', base: { sha: 'a'.repeat(40) }, mergeChecks: 'checked.',
  lanes: [{ name: 'one', sha: 'b'.repeat(40), changed: [] }, { name: 'two', sha: 'c'.repeat(40), changed: [] }],
  pairs: [{ a: 'one', b: 'two', verdict: 'independent', overlap: [], conflicts: [], together: null, coupling: [], unproven: [], notRead: [], proof: null }],
  hubs: [], order: ['one', 'two'], notes: { one: 'n', two: 'n' }, gaps: [], claim: 'claim.', ...over,
});

test('[6.93] a proof line puts each command in one code span even when it names a changed file', () => {
  const run = { sha: 'd'.repeat(40), states: ['lane one', 'merge of one + two'], outcome: 'pass', ran: true, command: 'node test/run.js', exitCode: 0, tail: [], checkout: 'temporary checkout of dddddddddddd' };
  const report = handReport({
    lanes: [{ name: 'one', sha: 'b'.repeat(40), changed: ['test/run.js'] }, { name: 'two', sha: 'c'.repeat(40), changed: [] }],
    proof: { command: 'node test/run.js', setup: null, share: [], timeoutSeconds: 60, runs: [run] },
  });
  report.pairs[0].proof = { a: run, b: run, merge: run };
  const md = renderLanesMarkdown(report);
  assert.ok(md.includes('- ran `node test/run.js` in the temporary checkout of dddddddddddd for lane `one`, merge of `one` + `two`: pass (exit 0)'), md);
  assert.ok(!md.includes('`node `test'), md);
  // The text view is the same as before: plain, with the command in single backticks.
  assert.match(renderLanesText(report), /\n {2}ran `node test\/run\.js` in the temporary checkout of dddddddddddd for lane one, merge of one \+ two: pass \(exit 0\)/);
});

test('[6.93] a lane named like a common word is code-spanned only where it is a lane, never inside other prose', () => {
  const report = handReport({
    lanes: [{ name: 'fix', sha: 'b'.repeat(40), changed: ['x.js'] }, { name: 'merge', sha: 'c'.repeat(40), changed: ['x.js'] }],
    pairs: [{ a: 'fix', b: 'merge', verdict: 'coupled', overlap: ['x.js'], conflicts: [], together: null, coupling: [], unproven: [], notRead: [], proof: null }],
    order: ['fix', 'merge'], notes: { fix: 'n', merge: 'n' },
    gaps: [{ kind: 'unproven', path: 'x.js', reason: 'fix the merge of the lockfile', cite: null }],
  });
  const md = renderLanesMarkdown(report);
  assert.ok(md.includes('`merge` also changes `x.js`.'), md);
  assert.ok(md.includes('`fix` also changes `x.js`.'), md);
  assert.ok(md.includes('`fix the merge of the lockfile`'), md);
  assert.ok(!md.includes('`fix` the `merge`'), md);
  assert.equal(codeSpan(''), '`""`');
});

test('[6.93] a path is never matched inside a longer path that starts with it', () => {
  const report = handReport({
    lanes: [{ name: 'one', sha: 'b'.repeat(40), changed: ['src/a', 'src/a.min'] }, { name: 'two', sha: 'c'.repeat(40), changed: ['src/a', 'src/a.min'] }],
    pairs: [{ a: 'one', b: 'two', verdict: 'coupled', overlap: ['src/a', 'src/a.min'], conflicts: [], together: null, coupling: [], unproven: [], notRead: [], proof: null }],
  });
  const md = renderLanesMarkdown(report);
  assert.ok(md.includes('`two` also changes `src/a`, `src/a.min`.'), md);
  assert.ok(!md.includes('`src/a`.min'), md);
});

// ---- [6.118] lanes for comparing pull requests: names, one rule file, a shared scan cache -------

test('[6.118] lanes names each lane as given, and the pair, the notes and the merge order use the names', async () => {
  const { report } = await lanesForRepository(dir, { refs: [refs.rename, refs.report], names: ['this pull request', '#11'], base: 'main' });
  assert.deepEqual(report.lanes.map((l) => [l.name, l.sha]), [['#11', refs.report], ['this pull request', refs.rename]]);
  assert.equal(report.pairs.length, 1);
  const [pair] = report.pairs;
  assert.deepEqual({ a: pair.a, b: pair.b, verdict: pair.verdict }, { a: '#11', b: 'this pull request', verdict: 'breaks-together' });
  // The rename and report pair imports nothing across lanes, so its notes name no one; a coupled pair does.
  const coupled = await lanesForRepository(dir, { refs: [refs.report, refs.body], names: ['this pull request', '#11'], base: 'main' });
  assert.match(coupled.report.notes['this pull request'], /#11/);
  assert.deepEqual(coupled.report.order, ['#11', 'this pull request']);
  await assert.rejects(lanesForRepository(dir, { refs: [refs.rename, refs.report], names: ['x'], base: 'main' }), ChangeSetError);
  await assert.rejects(lanesForRepository(dir, { refs: [refs.rename, refs.report], names: ['x', 'x'], base: 'main' }), ChangeSetError);
  await assert.rejects(lanesForRepository(dir, { refs: [refs.rename, refs.report], names: ['x', ''], base: 'main' }), ChangeSetError);
  await assert.rejects(lanesForRepository(dir, { scopes: [{ name: 'a', globs: ['src/**'] }, { name: 'b', globs: ['test/**'] }], names: ['x', 'y'], base: 'main' }),
    (e) => e instanceof ChangeSetError && /names apply to refs/.test(e.message));
});

test('[6.118] with rulesPath every lane and merge is judged by that one rule file, so a lane that deletes a rule cannot hide what breaks only together', async () => {
  const stamp = { GIT_AUTHOR_DATE: '2026-03-20T12:00:00Z', GIT_COMMITTER_DATE: '2026-03-20T12:00:00Z' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8', env: { ...process.env, ...stamp } });
  const rulesCopy = fs.mkdtempSync(path.join(tmp, 'rules-'));
  try {
    git('checkout', '-q', '-b', 'cyc-b-loose', 'cyc-b');
    git('rm', '-q', 'architecture-rules.json');
    git('commit', '-q', '-m', 'delete the rules');
    git('checkout', '-q', 'main');
    const rulesPath = path.join(rulesCopy, 'architecture-rules.json');
    fs.writeFileSync(rulesPath, git('show', 'main:architecture-rules.json'));
    const pairOf = (result) => result.report.pairs.find((p) => [p.a, p.b].sort().join() === ['cyc-a', 'cyc-b-loose'].join());

    const loose = await lanesForRepository(dir, { refs: ['cyc-a', 'cyc-b-loose'], base: 'main' });
    assert.deepEqual(pairOf(loose).together.rules, []);

    const judged = await lanesForRepository(dir, { refs: ['cyc-a', 'cyc-b-loose'], base: 'main', rulesPath });
    const pair = pairOf(judged);
    assert.equal(pair.verdict, 'breaks-together');
    assert.ok(pair.together.rules.some((r) => r.id === 'no-cycles' && r.outcomes.merge === 'fail'), JSON.stringify(pair.together.rules));
  } finally {
    git('checkout', '-q', 'main');
    git('branch', '-q', '-D', 'cyc-b-loose');
    fs.rmSync(rulesCopy, { recursive: true, force: true });
  }
});

test('[6.118] a shared scans cache scans the base and a repeated lane once across calls', async () => {
  const scans = new Map();
  await lanesForRepository(dir, { refs: [refs.rename, refs.report], names: ['this pull request', '#11'], base: 'main', scans });
  assert.equal(scans.size, 4);
  const second = await lanesForRepository(dir, { refs: [refs.rename, refs.docs], names: ['this pull request', '#12'], base: 'main', scans });
  assert.equal(scans.size, 6);
  assert.equal(second.report.pairs[0].verdict, 'independent');
  const conflict = await lanesForRepository(dir, { refs: ['rename', 'conflict'], base: 'main' });
  const pair = conflict.report.pairs[0];
  assert.ok(pairFindings(pair, (v) => `<${v}>`).some((f) => f.includes('<src/app.js>')));
});

test('[6.118] a shared scans cache never mixes rule files, replays a scan\'s warnings to each caller and drops a failed scan', async () => {
  const rulesDir = fs.mkdtempSync(path.join(tmp, 'rules-'));
  try {
    const none = path.join(rulesDir, 'none.json');
    fs.writeFileSync(none, '{"rules": []}\n');
    const given = { refs: ['cyc-a', 'cyc-b'], base: 'main' };
    const pairOf = (result) => result.report.pairs[0];
    const scans = new Map();
    const judged = await lanesForRepository(dir, { ...given, scans });
    const size = scans.size;
    const emptied = await lanesForRepository(dir, { ...given, scans, rulesPath: none });
    assert.equal(scans.size, size * 2, 'a scan under another rule file is a separate entry');
    assert.equal(pairOf(judged).together.rules.length, 1);
    assert.deepEqual(pairOf(emptied).together.rules, []);

    // Warnings travel with a cached scan.
    for (const held of scans.values()) held.warnings = ['stuck checkout'];
    const again = await lanesForRepository(dir, { ...given, scans });
    assert.equal(again.warnings.filter((w) => w === 'stuck checkout').length, size);

    // A rejected scan is not kept.
    const failing = new Map();
    const broken = path.join(rulesDir, 'broken.json');
    fs.writeFileSync(broken, '{nope');
    await assert.rejects(lanesForRepository(dir, { ...given, scans: failing, rulesPath: broken }), /rule file/);
    assert.equal(failing.size, 0);
  } finally {
    fs.rmSync(rulesDir, { recursive: true, force: true });
  }
});

test('[6.118] names that is not a list is refused with ChangeSetError', async () => {
  await assert.rejects(lanesForRepository(dir, { refs: [refs.rename, refs.report], names: /** @type {any} */ ('ab'), base: 'main' }), ChangeSetError);
});
