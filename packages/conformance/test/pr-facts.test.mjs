// Row 6.119. Red flags for a pull request, each cited. The fixture is built by
// helpers/pr-facts-fixture.mjs; see it for the branches.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { makePrFactsFixture, pullsFor } from './helpers/pr-facts-fixture.mjs';
import { makeLanesFixture } from './helpers/lanes-fixture.mjs';
import { isolatedGitEnv } from './helpers/autorun-fixture.mjs';
import { redFlags, RED_FLAGS } from '../../explain/src/pr-facts.mjs';
import { readRedFlagInputs, prFactsForRepository, reasonOf } from '../../explain/src/pr-facts-repo.mjs';
import { assemblePrFacts } from '../../explain/src/pr-facts.mjs';
import { isShallowRepository } from '../../explain/src/git-history.mjs';
import { autorunSubject } from '../../explain/src/autorun.mjs';
import { noteFor } from '../../explain/src/lanes.mjs';
import { lanesForRepository } from '../../explain/src/lanes-repo.mjs';
import {
  COLLISIONS_LIMIT, COLLISIONS_MAX_LIMIT, COLLISIONS_SECONDS, PrFactsError, SELF_NAME, checkedBudget, collisionsForRepository, selectPulls,
} from '../../explain/src/pr-collisions.mjs';
import { prReport, MAX_BODY } from '../../explain/src/pr-report.mjs';
import { prFactsSections, factsUnreadable } from '../../explain/src/pr-facts-view.mjs';
import { evidenceDrift } from '../../explain/src/drift.mjs';
import { repoRoot } from '../src/render.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-prfacts-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { dir, refs } = makePrFactsFixture(tmp);

const flagsFor = async (head, mergeBase = refs.main) => {
  const inputs = await readRedFlagInputs(dir, { mergeBase, head, headInPlace: false });
  return { inputs, flags: redFlags({ ...inputs, baseSha: mergeBase, headSha: head }) };
};
const byId = (flags) => Object.fromEntries(flags.map((flag) => [flag.id, flag]));

test('[6.119] a pull request that deletes a test, edits CI, adds a package, an install script and hidden Unicode raises those five flags, each item cited', async () => {
  const { inputs, flags } = await flagsFor(refs.flags);
  assert.deepEqual(flags.map((flag) => flag.id), RED_FLAGS.map((flag) => flag.id));
  assert.deepEqual(flags.map((flag) => flag.found), [false, true, true, true, true, true]);
  const flag = byId(flags);
  assert.deepEqual(flag['tests-deleted'].items, [{ path: 'test/api.test.js', cite: `test/api.test.js@${refs.main}` }]);
  assert.deepEqual(flag['ci-edited'].items, [{ path: '.github/workflows/ci.yml', status: 'modified', cite: `.github/workflows/ci.yml@${refs.flags}` }]);
  assert.deepEqual(flag['new-packages'].items, [{ name: 'is-even', field: 'dependencies', path: 'package.json', line: 9, cite: `package.json:9@${refs.flags}` }]);
  assert.deepEqual(flag['new-packages'].notRead, ['go.mod']);
  const install = flag['autorun-added'].items.find((item) => item.lane === 'install');
  assert.ok(install);
  assert.equal(install.path, 'package.json');
  assert.equal(install.line, 6);
  assert.equal(install.command, 'node setup.js');
  assert.equal(install.cite, `package.json:6@${refs.flags}`);
  const baseSubjects = new Set(inputs.autorun.base.entries.map(autorunSubject));
  for (const item of flag['autorun-added'].items) {
    assert.equal(baseSubjects.has(autorunSubject({ ...item, object: item.trigger })), false);
  }
  assert.equal(flag['hidden-unicode-added'].items.length, 1);
  const [unicode] = flag['hidden-unicode-added'].items;
  assert.equal(unicode.path, 'AGENTS.md');
  assert.equal(unicode.line, 3);
  assert.deepEqual(unicode.codePoints, ['U+202E']);
  for (const each of flags) assert.deepEqual([each.checked, each.reason], [true, null]);
});

test('[6.119] more than 50 changed files is a flag listing them, and a quiet change raises none', async () => {
  const { flags } = await flagsFor(refs.wide);
  const many = byId(flags)['many-files'];
  assert.equal(many.found, true);
  assert.equal(many.items.length, 51);
  assert.equal(many.items[0].path, 'docs/notes/n01.md');
  assert.deepEqual(many.items[0], { path: 'docs/notes/n01.md', status: 'added', cite: `docs/notes/n01.md@${refs.wide}` });

  const env = { ...process.env, ...isolatedGitEnv(tmp), GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: '2026-04-09T12:00:00Z', GIT_COMMITTER_DATE: '2026-04-09T12:00:00Z' };
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('checkout', '-q', '-b', 'wide50', 'wide');
  git('rm', '-q', 'docs/notes/n51.md');
  git('commit', '-q', '-m', 'test: fifty files');
  const fifty = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', 'main');
  const exact = byId((await flagsFor(fifty)).flags)['many-files'];
  assert.equal(exact.found, false);
  assert.equal(exact.items.length, 50);

  const quiet = (await flagsFor(refs.quiet)).flags;
  for (const flag of quiet) assert.deepEqual([flag.checked, flag.found], [true, false], flag.id);
});

test('[6.119] a renamed test is not a deleted test, and a moved workflow is CI edited', async () => {
  const flag = byId((await flagsFor(refs.moved)).flags);
  assert.equal(flag['tests-deleted'].found, false);
  assert.deepEqual(flag['ci-edited'].items, [{ path: '.github/workflows/test.yml', status: 'renamed', cite: `.github/workflows/test.yml@${refs.moved}` }]);
});

test('[6.119] when the autorun reader cannot run, its two flags say why and the other four still answer', async () => {
  const { inputs } = await flagsFor(refs.flags);
  const flags = redFlags({ changes: inputs.changes, manifests: inputs.manifests, autorun: { reason: 'boom' }, baseSha: refs.main, headSha: refs.flags });
  const flag = byId(flags);
  for (const id of ['autorun-added', 'hidden-unicode-added']) {
    assert.deepEqual(flag[id], { id, title: RED_FLAGS.find((entry) => entry.id === id).title, checked: false, reason: 'boom', found: false, items: [], gaps: [] });
  }
  for (const id of ['many-files', 'tests-deleted', 'ci-edited', 'new-packages']) assert.equal(flag[id].checked, true);
  assert.equal(flag['new-packages'].found, true);
});

// A tiny repository per case: `files` at the base, `after` applied for the head.
const tinyRepo = (name, files, after) => {
  const root = path.join(tmp, name);
  fs.mkdirSync(root, { recursive: true });
  const env = { ...process.env, ...isolatedGitEnv(tmp), GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: '2026-05-01T12:00:00Z', GIT_COMMITTER_DATE: '2026-05-01T12:00:00Z' };
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (set) => {
    for (const [rel, text] of Object.entries(set)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    }
  };
  git('init', '-q', '-b', 'main');
  write(files);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  write(after);
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  return { root, base, head: git('rev-parse', 'HEAD').trim() };
};
const tinyFlags = async (repo, dirIn = repo.root, headInPlace = false) => {
  const inputs = await readRedFlagInputs(dirIn, { mergeBase: repo.base, head: repo.head, headInPlace });
  return byId(redFlags({ ...inputs, baseSha: repo.base, headSha: repo.head }));
};

test('[6.119] a package.json that cannot be read at the head is a gap, never a clean answer', async () => {
  const repo = tinyRepo('bad-manifest', { 'package.json': '{"name": "a"}\n' }, { 'package.json': '{ bad' });
  const flag = (await tinyFlags(repo))['new-packages'];
  assert.deepEqual([flag.checked, flag.found], [false, false]);
  assert.deepEqual(flag.gaps, [{ path: 'package.json', side: 'head', reason: 'not valid JSON' }]);
  assert.equal(flag.reason, 'could not read package.json at head: not valid JSON');
  const array = tinyRepo('array-manifest', { 'package.json': '{"name": "a"}\n' }, { 'package.json': '[1]\n' });
  assert.equal((await tinyFlags(array))['new-packages'].gaps[0].reason, 'not a JSON object');
  // A malformed base only lists a gap: every head name is new, so the items stand.
  const rotten = tinyRepo('bad-base', { 'package.json': '{ bad' }, { 'package.json': '{"dependencies": {"x": "1"}}\n' });
  const kept = (await tinyFlags(rotten))['new-packages'];
  assert.deepEqual([kept.checked, kept.found, kept.items.length, kept.gaps[0].side], [true, true, 1, 'base']);
  // Absent where the status says absent is no gap.
  const added = tinyRepo('added-manifest', { 'a.txt': 'x\n' }, { 'package.json': '{"dependencies": {"x": "1"}}\n' });
  assert.deepEqual((await tinyFlags(added))['new-packages'].gaps, []);
});

test('[6.119] a file the autorun reader could not read at the head leaves its flags unchecked, or listed beside what was found', async () => {
  const big = `# Agents\n${'x'.repeat(1048577)}\n`;
  const repo = tinyRepo('oversized', { 'AGENTS.md': '# Agents\n' }, { 'AGENTS.md': big });
  const flag = await tinyFlags(repo);
  for (const id of ['autorun-added', 'hidden-unicode-added']) {
    assert.deepEqual([flag[id].checked, flag[id].found], [false, false], id);
    assert.equal(flag[id].gaps[0].path, 'AGENTS.md');
    assert.equal(flag[id].gaps[0].side, 'head');
    assert.match(flag[id].reason, /^could not read AGENTS\.md at head: is 1048\d+ bytes/);
  }
  const both = tinyRepo('oversized-found', { 'AGENTS.md': '# Agents\n' }, { 'AGENTS.md': big, 'package.json': '{"scripts": {"postinstall": "node x.js"}}\n' });
  const found = (await tinyFlags(both))['autorun-added'];
  assert.deepEqual([found.checked, found.found, found.gaps.length], [true, true, 1]);
});

test('[6.119] a file the change did not touch that cannot be read stays a listed gap and leaves the flags checked', async () => {
  const big = `# Agents\n${'x'.repeat(1048577)}\n`;
  const repo = tinyRepo('oversized-unchanged', { 'AGENTS.md': big }, { 'docs/n.md': '# n\n' });
  const flag = await tinyFlags(repo);
  for (const id of ['autorun-added', 'hidden-unicode-added']) {
    assert.deepEqual([flag[id].checked, flag[id].found, flag[id].reason], [true, false, null], id);
    assert.deepEqual(flag[id].gaps.map((gap) => `${gap.side}:${gap.path}`), ['base:AGENTS.md', 'head:AGENTS.md']);
  }
});

test('[6.119] the in-place head is read from the repository root, so a subdirectory run sees no new triggers', async () => {
  const repo = tinyRepo('subdir', {
    'package.json': '{"scripts": {"postinstall": "node root.js"}}\n',
    'packages/a/package.json': '{"scripts": {"postinstall": "node a.js"}}\n',
  }, { 'docs/n.md': '# n\n' });
  const flag = await tinyFlags(repo, path.join(repo.root, 'packages', 'a'), true);
  assert.deepEqual(flag['autorun-added'].items, []);
  assert.equal(flag['autorun-added'].checked, true);
});

test('[6.119] a missing autorun input leaves both autorun flags unchecked', () => {
  const flag = byId(redFlags({ changes: [], manifests: [], baseSha: 'b', headSha: 'h' }));
  for (const id of ['autorun-added', 'hidden-unicode-added']) {
    assert.deepEqual([flag[id].checked, flag[id].reason, flag[id].found], [false, 'autorun reader not run', false]);
  }
});

test('[6.119] a one-line package.json cites the file without a line, and nested CI and a deleted test directory are flagged', () => {
  const manifests = [{ path: 'package.json', before: '{"name":"a"}', after: '{"dependencies":{"x":"1"}}' }];
  const changes = [
    { status: 'modified', path: 'package.json' },
    { status: 'added', path: '.github/workflows/x/y.yaml' },
    { status: 'deleted', path: 'tests/unit/a.js' },
  ];
  const flag = byId(redFlags({ changes, manifests, baseSha: 'b', headSha: 'h', autorun: { reason: 'skipped' } }));
  assert.deepEqual(flag['new-packages'].items, [{ name: 'x', field: 'dependencies', path: 'package.json', line: null, cite: 'package.json@h' }]);
  assert.deepEqual(flag['ci-edited'].items.map((item) => item.path), ['.github/workflows/x/y.yaml']);
  assert.deepEqual(flag['tests-deleted'].items, [{ path: 'tests/unit/a.js', cite: 'tests/unit/a.js@b' }]);
});

// Row 6.120. Reach and hotspots touched, read under the base's rules.
const scratchDirs = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('mirofy-prfacts-'));

test('[6.120] reach counts the files and tests the change reaches by imports, each cited by its first link', async () => {
  const { facts } = await prFactsForRepository(dir, { base: refs.main, head: refs.flags });
  assert.equal(facts.kind, 'pr-facts');
  assert.equal(facts.mergeBase, refs.main);
  const { reach } = facts;
  assert.equal(reach.checked, true);
  assert.deepEqual(reach.files.map((f) => [f.path, f.depth]), [['src/api.js', 1], ['test/core.test.js', 1], ['src/web.js', 2]]);
  assert.equal(reach.files[0].cite, `src/api.js:1@${refs.flags}`);
  assert.deepEqual(reach.tests.map((t) => [t.path, t.depth, t.side]), [['test/api.test.js', 0, 'base'], ['test/core.test.js', 1, 'head']]);
  assert.equal(reach.summary.reached, 3);
  const quiet = (await prFactsForRepository(dir, { base: refs.main, head: refs.quiet })).facts.reach;
  assert.equal(quiet.summary.reached, 0);
  assert.ok(quiet.gaps.some((gap) => gap.reason.includes('README.md') && /no code adapter/.test(gap.reason)));
});

test('[6.120] hotspots touched are the changed files in the base\'s top 20, by rank, with no score', async () => {
  const { facts } = await prFactsForRepository(dir, { base: refs.main, head: refs.flags });
  assert.deepEqual(facts.hotspots.touched, [{ path: 'src/core.js', rank: 1, revisions: 5, cite: `src/core.js@${refs.main}` }]);
  assert.equal(facts.hotspots.revision, refs.main);
  assert.equal(facts.hotspots.checked, true);
  assert.doesNotMatch(JSON.stringify(facts.hotspots), /score|factor/);
  const quiet = (await prFactsForRepository(dir, { base: refs.main, head: refs.quiet })).facts.hotspots;
  assert.deepEqual(quiet.touched, []);
  assert.equal(quiet.checked, true);
});

test('[6.120] a pull request that breaks its own rule file still gets reach, from the base\'s rules', async () => {
  const env = { ...process.env, ...isolatedGitEnv(tmp), GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('checkout', '-q', '-b', 'broken-rules', refs.flags);
  fs.writeFileSync(path.join(dir, 'architecture-rules.json'), '{not json');
  git('commit', '-q', '-am', 'break rules');
  const broken = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--detach', refs.main);
  const before = new Set(scratchDirs());
  const { facts } = await prFactsForRepository(dir, { base: refs.main, head: broken });
  assert.equal(facts.reach.checked, true);
  const plain = (await prFactsForRepository(dir, { base: refs.main, head: refs.flags })).facts.reach;
  assert.deepEqual(facts.reach.files.map((f) => f.path), plain.files.map((f) => f.path));
  assert.deepEqual(scratchDirs().filter((name) => !before.has(name)), []);
});

test('[6.120] a shallow clone says its hotspots rest on a cut history, and each part fails on its own', async () => {
  const shallow = path.join(tmp, 'shallow');
  const env = { ...process.env, ...isolatedGitEnv(tmp) };
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  run(tmp, 'clone', '--quiet', '--depth', '2', `file://${dir.split(path.sep).join('/')}`, shallow);
  run(shallow, 'fetch', '--quiet', '--depth', '2', 'origin', 'flags');
  assert.equal(isShallowRepository(shallow), true);
  assert.equal(isShallowRepository(dir), false);
  const { facts } = await prFactsForRepository(shallow, { base: refs.main, head: refs.flags });
  assert.equal(facts.hotspots.checked, true);
  assert.ok(facts.hotspots.gaps.some((gap) => gap.kind === 'shallow-history'));
  const given = assemblePrFacts({
    base: { sha: refs.main, ref: 'main' }, head: { sha: refs.flags }, mergeBase: refs.main,
    reach: { checked: false, reason: 'x' }, hotspots: facts.hotspots, redFlags: facts.redFlags.flags, collisions: facts.collisions,
  });
  assert.deepEqual(given.reach, { checked: false, reason: 'x' });
  assert.equal(given.hotspots.checked, true);
  assert.equal(given.redFlags.checked, true);
  assert.equal(given.redFlags.flags.length, RED_FLAGS.length);
});

// Fix round 1: stated reasons carry no scratch path; a part that throws leaves the others; the head's rule edits change nothing.
const gitIn = (cwd) => {
  const env = { ...process.env, ...isolatedGitEnv(tmp), GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  return (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
    { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
};

test('[6.120] a rule file the base cannot be read with is a stated reason for reach alone, naming the rule file and no scratch path', async () => {
  const git = gitIn(dir);
  git('checkout', '-q', '-b', 'base-broken', refs.main);
  fs.writeFileSync(path.join(dir, 'architecture-rules.json'), '{not json');
  git('commit', '-q', '-am', 'break the base rules');
  const brokenBase = git('rev-parse', 'HEAD');
  fs.appendFileSync(path.join(dir, 'src', 'core.js'), 'export const d1 = () => 1;\n');
  git('commit', '-q', '-am', 'change core');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--detach', refs.main);
  const before = new Set(scratchDirs());
  const { facts } = await prFactsForRepository(dir, { base: brokenBase, head });
  assert.equal(facts.reach.checked, false);
  assert.match(facts.reach.reason, /architecture-rules\.json/);
  assert.doesNotMatch(facts.reach.reason, /mirofy-prfacts/);
  assert.equal(facts.reach.reason.includes(os.tmpdir()), false);
  assert.equal(facts.reach.reason.includes(os.tmpdir().split('\\').join('/')), false);
  assert.equal(facts.hotspots.checked, true);
  assert.equal(facts.redFlags.checked, true);
  assert.deepEqual(scratchDirs().filter((name) => !before.has(name)), []);
});

test('[6.120] a base whose rule file is malformed leaves reach unchecked even when the head repairs it', async () => {
  const git = gitIn(dir);
  git('checkout', '-q', '-b', 'base-broken-2', refs.main);
  fs.writeFileSync(path.join(dir, 'architecture-rules.json'), '{not json');
  git('commit', '-q', '-am', 'break the base rules');
  const brokenBase = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(dir, 'architecture-rules.json'), '{"rules": [{"id": "no-cycles", "kind": "no-cycles"}]}\n');
  fs.appendFileSync(path.join(dir, 'src', 'core.js'), 'export const d2 = () => 2;\n');
  git('commit', '-q', '-am', 'repair the rules and change core');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--detach', refs.main);
  const { facts } = await prFactsForRepository(dir, { base: brokenBase, head });
  assert.equal(facts.reach.checked, false);
  assert.match(facts.reach.reason, /architecture-rules\.json/);
});

test('[6.120] the flags read when the base is its own merge base equal an independent read', async () => {
  const { facts } = await prFactsForRepository(dir, { base: refs.main, head: refs.flags });
  const alone = await readRedFlagInputs(dir, { mergeBase: refs.main, head: refs.flags, headInPlace: false });
  assert.deepEqual(facts.redFlags.flags, redFlags({ ...alone, baseSha: refs.main, headSha: refs.flags }));
});

test('[6.120] a reason that carries the scratch copy of the rule file names the rule file instead, in either slash style', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-prfacts-'));
  try {
    const rulesPath = path.join(scratch, 'rules.json');
    fs.writeFileSync(rulesPath, '{}');
    for (const shown of [rulesPath, rulesPath.split('\\').join('/'), fs.realpathSync.native(rulesPath)]) {
      const text = reasonOf(new Error(`bad rules at ${shown}: nope\nsecond line`), { rulesPath, scratch, rulesName: 'architecture-rules.json' });
      assert.equal(text, 'bad rules at architecture-rules.json: nope');
    }
    assert.equal(reasonOf(new Error(`under ${scratch}`), { rulesPath, scratch, rulesName: 'r.json' }), 'under <scratch>');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

// Row 6.121. Collisions with other open pull requests, read through lanes on
// the lanes fixture: this head is `rename`, the base `main`; see pullsFor.
const lanesFixture = makeLanesFixture(tmp);
const pulls = pullsFor(lanesFixture.refs);
const collisionBase = { sha: lanesFixture.refs.main, ref: 'main' };
const missingHead = 'head ffffffffffff is not in this clone (pushed since it was listed, or the fetch failed)';
const lanesRefs = (cwd) => execFileSync('git', ['for-each-ref', 'refs/mirofy'],
  { cwd, env: { ...process.env, ...isolatedGitEnv(tmp) }, encoding: 'utf8' });

test('[6.121] each open pull request into the base is compared with this head, conflicts and breaks-together first, with the lanes pair and its notes', async () => {
  const result = await collisionsForRepository(lanesFixture.dir, {
    base: collisionBase, head: lanesFixture.refs.rename, pulls, self: 10, limit: 20, seconds: 300,
  });
  assert.equal(result.checked, true);
  assert.equal(result.reason, null);
  assert.deepEqual(result.base, collisionBase);
  assert.deepEqual([result.limit, result.seconds, result.truncated], [20, 300, false]);
  assert.deepEqual(result.compared.map((c) => [c.number, c.verdict]), [[12, 'conflict'], [11, 'breaks-together'], [13, 'independent']]);
  const [conflict, together, docs] = result.compared;
  assert.deepEqual(conflict.pair.conflicts, ['src/app.js']);
  assert.deepEqual({ ...conflict, pair: undefined }, {
    number: 12, title: 'Alias add in the app', author: 'dev12', headRef: 'conflict', headSha: lanesFixture.refs.conflict,
    draft: false, verdict: 'conflict', pair: undefined, note: 'this pull request also changes src/app.js.', gaps: 1,
  });
  // The fixture acknowledges test/run.js's computed import: Lanes lists it once per lane, and it counts once.
  assert.equal(together.pair.a, '#11');
  assert.equal(together.pair.b, SELF_NAME);
  assert.ok(together.pair.together.unresolved.length > 0, 'report imports the file this head renames: unresolved only in the merge');
  assert.equal(docs.draft, true);
  // The heads-up for this pull request is built from the pair alone.
  const note = noteFor(SELF_NAME, conflict.pair.coupling, [{ other: '#12', files: conflict.pair.overlap }]);
  assert.match(note, /#12 also changes src\/app\.js\./);
  assert.deepEqual(result.notCompared, [
    { number: 14, title: 'Pushed since listing', reason: missingHead },
    { number: 15, title: 'No head commit', reason: 'the API gave no head commit' },
  ]);
  assert.equal(lanesRefs(lanesFixture.dir), '');
});

test('[6.121] the most recently updated are compared up to the limit, and the cut is said', () => {
  const cut = selectPulls(pulls, { self: 10, limit: 2 });
  assert.deepEqual(cut.selected.map((p) => p.number), [11, 12]);
  assert.equal(cut.truncated, true);
  assert.deepEqual(cut.refspecs, ['refs/pull/11/head', 'refs/pull/12/head']);
  assert.deepEqual(cut.skipped, [{ number: 15, title: 'No head commit', reason: 'the API gave no head commit' }]);
  assert.deepEqual(cut.selected[0], {
    number: 11, title: 'Add a report', author: 'dev11', headRef: 'report', headSha: lanesFixture.refs.report,
    draft: false, updatedAt: '2026-03-20T00:00:00Z',
  });
  // The API's order is not trusted: most recent first, ties by the higher number.
  const tied = selectPulls([...pulls].reverse().concat([{ ...pulls[1], number: 16, title: 'Tied with #11' }]), { self: 10, limit: 20 });
  assert.deepEqual(tied.selected.map((p) => p.number), [16, 11, 12, 13, 14]);
  assert.equal(tied.truncated, false);
  assert.throws(() => selectPulls({}, { self: 10, limit: 20 }), (error) => error instanceof PrFactsError
    && error.name === 'PrFactsError' && /could not be read: not a JSON array/.test(error.message));
  const badNumber = selectPulls([{ ...pulls[1], number: '11' }, null], { self: null, limit: 20 });
  assert.deepEqual(badNumber.selected, []);
  assert.deepEqual(badNumber.skipped, [
    { number: null, title: 'Add a report', reason: 'the API gave no pull request number' },
    { number: null, title: '', reason: 'the API gave no pull request number' },
  ]);
  assert.deepEqual(selectPulls([], { self: 10, limit: 20 }), { selected: [], skipped: [], truncated: false, refspecs: [] });
  assert.deepEqual([COLLISIONS_LIMIT, COLLISIONS_MAX_LIMIT, COLLISIONS_SECONDS], [20, 50, 300]);
});

test('[6.121] a spent time budget leaves the rest not compared with the reason, after the pair already running', async () => {
  const calls = [];
  const lanesOf = async (dir, options) => {
    calls.push({ dir, ...options });
    return { report: { pairs: [{ a: '#11', b: SELF_NAME, verdict: 'coupled', overlap: [], conflicts: [], coupling: [], unproven: [], together: null }] }, warnings: [] };
  };
  const clock = [0, 400000];
  const now = () => (clock.length > 1 ? clock.shift() : clock[0]);
  const result = await collisionsForRepository(lanesFixture.dir, {
    base: collisionBase, head: lanesFixture.refs.rename, pulls, self: 10, limit: 20, seconds: 300, rulesPath: '/rules.json', lanesOf, now,
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].refs, [lanesFixture.refs.rename, lanesFixture.refs.report]);
  assert.deepEqual(calls[0].names, [SELF_NAME, '#11']);
  assert.equal(calls[0].base, lanesFixture.refs.main);
  assert.equal(calls[0].rulesPath, '/rules.json');
  assert.ok(calls[0].scans instanceof Map);
  assert.equal(calls[0].prove ?? null, null);
  assert.deepEqual(result.compared.map((c) => [c.number, c.verdict]), [[11, 'coupled']]);
  const spent = 'not compared: the 300-second budget was spent';
  assert.deepEqual(result.notCompared, [
    { number: 12, title: 'Alias add in the app', reason: spent },
    { number: 13, title: 'Document elsewhere', reason: spent },
    { number: 14, title: 'Pushed since listing', reason: missingHead },
    { number: 15, title: 'No head commit', reason: 'the API gave no head commit' },
  ]);
});

test('[6.121] a pair lanes cannot compare is not compared with its error, and the others still run', async () => {
  const lanesOf = async (dir, options) => {
    if (options.names[1] === '#12') throw new Error('merge-tree failed\nsecond line');
    return { report: { pairs: [{ a: options.names[1], b: SELF_NAME, verdict: 'independent', overlap: [], conflicts: [], coupling: [], unproven: [], together: null }] }, warnings: [] };
  };
  const result = await collisionsForRepository(lanesFixture.dir, {
    base: collisionBase, head: lanesFixture.refs.rename, pulls, self: 10, limit: 20, seconds: 300, lanesOf,
  });
  assert.deepEqual(result.compared.map((c) => c.number), [11, 13]);
  assert.deepEqual(result.notCompared[0], { number: 12, title: 'Alias add in the app', reason: 'not compared: merge-tree failed' });
});

test('[6.121] a pull request listed twice, into another base or with a malformed head is skipped with the reason, and a bad limit is refused', () => {
  const [, report, conflict, docs] = pulls;
  const twice = selectPulls([
    { ...report, title: 'Add a report (older)', updated_at: '2026-03-01T00:00:00Z' },
    { ...report, title: 'Add a report (newer)', updated_at: '2026-03-25T00:00:00Z' },
    report,
  ], { self: 10, limit: 20, base: 'main' });
  assert.deepEqual(twice.selected.map((p) => [p.number, p.title]), [[11, 'Add a report (newer)']]);
  assert.deepEqual(twice.skipped, [
    { number: 11, title: 'Add a report (older)', reason: 'the API listed this pull request more than once' },
    { number: 11, title: 'Add a report', reason: 'the API listed this pull request more than once' },
  ]);
  const elsewhere = [{ ...conflict, base: { ref: 'release `x`' } }, docs];
  assert.deepEqual(selectPulls(elsewhere, { self: 10, limit: 20, base: 'main' }).skipped,
    [{ number: 12, title: 'Alias add in the app', reason: 'it targets release `x`, not main' }]);
  assert.deepEqual(selectPulls(elsewhere, { self: 10, limit: 20, base: null }).selected.map((p) => p.number), [12, 13]);
  const shaCase = selectPulls([
    { ...report, head: { ref: 'report', sha: lanesFixture.refs.report.toUpperCase() } },
    { ...conflict, head: { ref: 'conflict', sha: 'g'.repeat(40) } },
    { ...docs, head: { ref: 'docs', sha: lanesFixture.refs.docs.slice(0, 12) } },
  ], { self: 10, limit: 20 });
  assert.deepEqual(shaCase.selected.map((p) => [p.number, p.headSha]), [[11, lanesFixture.refs.report]]);
  assert.deepEqual(shaCase.skipped.map((entry) => [entry.number, entry.reason]),
    [[12, 'the API gave no head commit'], [13, 'the API gave no head commit']]);
  assert.throws(() => selectPulls(pulls, { self: 10, limit: '0' }), (error) => error instanceof PrFactsError
    && error.message === 'collisions-limit must be a whole number from 1 to 50, not "0"');
  assert.throws(() => selectPulls(pulls, { self: 10, limit: 51 }), PrFactsError);
  assert.equal(selectPulls(pulls, { self: 10 }).selected.length, 4);
});

test('[6.121] a pull request on this head is not compared, and one with no changes carries the lanes note', async () => {
  const [self] = pulls;
  const given = [
    { ...self, number: 20, title: 'Same head as this one' },
    { ...self, number: 21, title: 'Already in main', head: { ref: 'behind', sha: lanesFixture.refs.main } },
    { ...self, number: 22, title: 'Into a release branch', head: { ref: 'report', sha: lanesFixture.refs.report }, base: { ref: 'release' } },
  ];
  const result = await collisionsForRepository(lanesFixture.dir, { base: collisionBase, head: lanesFixture.refs.rename, pulls: given, self: 10 });
  assert.deepEqual(result.compared.map((c) => [c.number, c.verdict, c.note]),
    [[21, 'independent', 'lane #21 has no changes relative to main, so it cannot collide with anything.']]);
  assert.equal(result.compared[0].gaps, 1);
  assert.deepEqual(result.notCompared, [
    { number: 20, title: 'Same head as this one', reason: 'not compared: its head is this pull request\'s head commit' },
    { number: 22, title: 'Into a release branch', reason: 'it targets release, not main' },
  ]);
  // A Lanes stand-in without notes or gaps reads as none.
  const bare = await collisionsForRepository(lanesFixture.dir, {
    base: collisionBase, head: lanesFixture.refs.rename, pulls: [pulls[1]], target: null,
    lanesOf: async () => ({ report: { pairs: [{ a: '#11', b: SELF_NAME, verdict: 'independent' }] } }),
  });
  assert.deepEqual([bare.compared[0].note, bare.compared[0].gaps], [null, 0]);
});

test('[6.121] no list, a stated gap, bad budgets and a shallow clone are reasons, never a throw', async () => {
  const given = { base: collisionBase, head: lanesFixture.refs.rename, self: 10 };
  const reasonFor = async (options) => {
    const result = await collisionsForRepository(lanesFixture.dir, { ...given, pulls, ...options });
    assert.equal(result.checked, false);
    return result.reason;
  };
  assert.equal(await reasonFor({ pulls: null, gap: null }), 'no list of open pull requests was given (--pulls)');
  assert.equal(await reasonFor({ gap: 'collisions: false' }), 'collisions: false');
  assert.equal(await reasonFor({ limit: '0' }), 'collisions-limit must be a whole number from 1 to 50, not "0"');
  assert.equal(await reasonFor({ limit: '51' }), 'collisions-limit must be a whole number from 1 to 50, not "51"');
  assert.equal(await reasonFor({ seconds: 'x' }), 'collisions-seconds must be a whole number from 1 to 3600, not "x"');
  assert.equal(await reasonFor({ seconds: '3601' }), 'collisions-seconds must be a whole number from 1 to 3600, not "3601"');
  assert.equal(await reasonFor({ enabled: 'yes' }), 'collisions must be true or false, not "yes"');
  assert.equal(await reasonFor({ enabled: 'false' }), 'collisions: false');
  // The order of checks: switched off before a stated gap, a stated gap before the budgets.
  assert.equal(await reasonFor({ enabled: 'false', gap: 'this run is not for a pull request' }), 'collisions: false');
  assert.equal(await reasonFor({ gap: 'this run is not for a pull request', limit: '0' }), 'this run is not for a pull request');
  assert.equal(await reasonFor({ pulls: {} }), 'the list of open pull requests could not be read: not a JSON array');
  assert.deepEqual(checkedBudget(undefined, { name: 'collisions-limit', max: 50, fallback: 20 }), { value: 20 });
  assert.deepEqual(checkedBudget('7', { name: 'collisions-limit', max: 50, fallback: 20 }), { value: 7 });
  assert.deepEqual(checkedBudget(7, { name: 'collisions-limit', max: 50, fallback: 20 }), { value: 7 });
  assert.deepEqual(checkedBudget('1.5', { name: 'collisions-limit', max: 50, fallback: 20 }),
    { reason: 'collisions-limit must be a whole number from 1 to 50, not "1.5"' });

  const shallow = path.join(tmp, 'lanes-shallow');
  const env = { ...process.env, ...isolatedGitEnv(tmp) };
  execFileSync('git', ['clone', '--quiet', '--depth', '1', `file://${lanesFixture.dir.split(path.sep).join('/')}`, shallow],
    { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const cut = await collisionsForRepository(shallow, { ...given, pulls });
  assert.deepEqual(cut, { checked: false, reason: 'the clone is shallow; check out with fetch-depth: 0 to compare open pull requests' });

  const seen = [];
  const counted = (dir, options) => { seen.push(options); return lanesForRepository(dir, options); };
  const { facts } = await prFactsForRepository(lanesFixture.dir, {
    base: lanesFixture.refs.main, head: lanesFixture.refs.rename, baseRef: 'main', collisions: { enabled: 'true', pulls, self: 10 }, lanesOf: counted,
  });
  // One scan cache across the run, every side under the base's rule file copied outside the repository.
  assert.equal(seen.length, 3);
  assert.ok(seen.every((options) => options.scans === seen[0].scans && options.rulesPath === seen[0].rulesPath));
  assert.equal(path.isAbsolute(seen[0].rulesPath), true);
  assert.equal(fs.existsSync(seen[0].rulesPath), false, 'the scratch copy is removed afterwards');
  // main and rename once; report, conflict and docs; the merges of rename with report and with docs (the conflict builds none).
  assert.equal(seen[0].scans.size, 7);
  assert.equal(facts.collisions.checked, true);
  assert.deepEqual(facts.collisions.compared.map((c) => [c.number, c.verdict]), [[12, 'conflict'], [11, 'breaks-together'], [13, 'independent']]);
  assert.deepEqual([facts.collisions.limit, facts.collisions.seconds], [20, 300]);
  assert.equal(lanesRefs(lanesFixture.dir), '');
  const unreadable = await prFactsForRepository(lanesFixture.dir, {
    base: lanesFixture.refs.main, head: lanesFixture.refs.rename, collisions: { enabled: 'true', pulls: {}, self: 10 },
  });
  assert.deepEqual(unreadable.facts.collisions, { checked: false, reason: 'the list of open pull requests could not be read: not a JSON array' });
  const thrown = await prFactsForRepository(lanesFixture.dir, {
    base: lanesFixture.refs.main, head: lanesFixture.refs.rename,
    collisions: { enabled: 'true', pulls, self: 10 }, lanesOf: () => { throw new Error('boom'); }, now: () => 0,
  });
  assert.equal(thrown.facts.collisions.checked, true);
  assert.deepEqual(thrown.facts.collisions.notCompared.slice(0, 3).map((entry) => entry.reason), Array(3).fill('not compared: boom'));
  const defaults = await prFactsForRepository(lanesFixture.dir, { base: lanesFixture.refs.main, head: lanesFixture.refs.rename });
  assert.deepEqual(defaults.facts.collisions, { checked: false, reason: 'no list of open pull requests was given (--pulls)' });
});

// Row 6.122. The four parts in the pull-request comment: after the rules,
// every value from a pull request inert, the whole within the size limit.
const graphOf = (facts) => ({ schemaVersion: 1, facts, gaps: [] });
const noDrift = evidenceDrift(graphOf([]), graphOf([]));
const TODAY = '<!-- mirofy:pr-report -->\n## Mirofy architecture report\n\n**Rules:** not checked · **Drift:** no change\n\n'
  + '### Rules\n\nNo `architecture-rules.json` — rules not checked.\n\n### Architecture drift\n\n'
  + 'No architecture facts changed. 0 fact(s) in both scans.\n\n> Changed facts between two scans. This is not a risk score, '
  + 'not a merge recommendation, and not a claim that anything is safe: it reports what the evidence says differently.\n\n---\n'
  + '<sub>Drift never fails a build. Only a violated rule can, and only with `fail-on: rule-violation`.</sub>';
const ALLOWED_TAGS = new Set(['<details>', '</details>', '<summary>', '</summary>', '<sub>', '</sub>']);
const tagsOf = (markdown) => [...markdown.matchAll(/<\/?[A-Za-z][^>]*>/g)].map((match) => match[0]);
const countOf = (markdown, needle) => markdown.split(needle).length - 1;

let flagsFacts = null;
/** The `flags` head's real facts, with the lanes fixture's real collisions in place of its unchecked part. */
const realFacts = () => (flagsFacts ??= (async () => {
  const { facts } = await prFactsForRepository(dir, { base: refs.main, head: refs.flags, baseRef: 'main' });
  const collisions = await collisionsForRepository(lanesFixture.dir, {
    base: collisionBase, head: lanesFixture.refs.rename, pulls, self: 10, limit: 20, seconds: 300,
  });
  return { ...facts, collisions };
})());

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const pairWith = (number, verdict, extra = {}) => ({
  a: SELF_NAME, b: `#${number}`, verdict, overlap: ['src/app.js'], conflicts: verdict === 'conflict' ? ['src/app.js'] : [],
  coupling: [], unproven: [], notRead: [], together: null, ...extra,
});
const collisionOf = (number, verdict, extra = {}) => ({
  number, title: `Pull request ${number}`, author: `dev${number}`, headRef: `branch-${number}`, headSha: B, draft: false,
  verdict, pair: pairWith(number, verdict), note: null, gaps: 0, ...extra,
});
/** Facts built by hand: one change, nothing reached, nothing touched, no collision, unless given. */
/** @param {{reach?: any, hotspots?: any, flags?: any, collisions?: any}} [given] */
const handFacts = ({ reach, hotspots, flags, collisions } = {}) => assemblePrFacts({
  base: { sha: A, ref: 'main' }, head: { sha: B }, mergeBase: A,
  reach: reach ?? { summary: { changed: 1, reached: 0, reachedAtBase: 0, tests: 0, impactedComponents: 0, mayAlsoAffect: 0 }, files: [], tests: [], gaps: [] },
  hotspots: hotspots ?? { revision: A, top: 20, ranked: 3, window: { since: '12.months', commits: 4, range: null }, touched: [], gaps: [] },
  redFlags: flags ?? redFlags({ changes: [{ status: 'modified', path: 'src/a.js' }], baseSha: A, headSha: B, manifests: [], autorun: { base: { entries: [], unicode: [], gaps: [] }, head: { entries: [], unicode: [], gaps: [] } } }),
  collisions: collisions ?? { base: { sha: A, ref: 'main' }, limit: 20, seconds: 300, truncated: false, compared: [], notCompared: [] },
});
const reportOf = (facts) => prReport({ drift: noDrift, hasRules: false, sections: prFactsSections(facts) }).markdown;

test('[6.122] the comment shows red flags, collisions, reach and hotspots after the rules, with the summary line and the footer', async () => {
  const facts = await realFacts();
  const markdown = reportOf(facts);
  const headings = markdown.split('\n').filter((line) => line.startsWith('### '));
  assert.deepEqual(headings, ['### Rules', '### Red flags', '### Collisions with open pull requests', '### Reach', '### Hotspots touched', '### Architecture drift']);
  const summary = markdown.split('\n').find((line) => line.startsWith('**Rules:**'));
  assert.ok(summary.includes('**Red flags:** Test files deleted, CI or workflow files edited, New external packages, Automatic triggers added or changed, Hidden Unicode added'), summary);
  assert.ok(summary.includes('**Collisions:** 1 conflict, 1 breaks together of 3 compared'), summary);
  assert.ok(summary.includes('**Reach:** 3 files, 2 tests'), summary);
  assert.ok(summary.includes('**Hotspots:** 1 of top 20'), summary);
  assert.ok(markdown.includes('`#12`'));
  assert.doesNotMatch(markdown, /(^|[^`])#12\b/m);
  assert.ok(markdown.includes('Red flags, collisions, reach and hotspots never fail a build.'));
  // Each item cited, shortened to 12 hex digits; the heads-up is the lanes note for this pull request.
  assert.ok(markdown.includes(`- \`package.json:9@${refs.flags.slice(0, 12)}\` \`is-even\``), markdown);
  assert.ok(markdown.includes('Changed, not read for packages: `go.mod`.'));
  assert.ok(markdown.includes('Not found: More than 50 files changed.'));
  assert.ok(markdown.includes('- **conflict** with `#12` Alias add in the app — `conflict` by `dev12` (1 acknowledged gap(s))'), markdown);
  assert.ok(markdown.includes('  - Heads-up: `#12` also changes `src/app.js`.'), markdown);
  assert.ok(markdown.includes('  - Note: this pull request also changes src/app.js.'), markdown);
  assert.ok(markdown.includes(`1 of the top 20 hotspots at \`${refs.main.slice(0, 12)}\` change here`), markdown);
  assert.ok(markdown.includes(`- rank 1: \`src/core.js\` — 5 commits — \`src/core.js@${refs.main.slice(0, 12)}\``), markdown);
  assert.doesNotMatch(markdown, /[0-9a-f]{13}/);
  assert.equal(countOf(markdown, '<details>'), countOf(markdown, '</details>'));
  // No sections: the comment is today's, byte for byte.
  assert.equal(prReport({ drift: noDrift, hasRules: false }).markdown, TODAY);
  assert.equal(prReport({ drift: noDrift, hasRules: false, sections: [] }).markdown, TODAY);
});

test('[6.122] text from other pull requests cannot ping, link, inject HTML or hide characters', () => {
  const prefix = 'x` ](http://evil.test) @org/team <img src=x onerror=alert(1)> \u202E\u001b';
  const evil = collisionOf(12, 'conflict', { title: `${prefix}${'y'.repeat(2000)}`, headRef: 'a`b|c', author: '@root' });
  const markdown = reportOf(handFacts({ collisions: {
    base: { sha: A, ref: 'main' }, limit: 20, seconds: 300, truncated: false, compared: [evil],
    notCompared: [{ number: 40, title: 'Revert #34, GH-35 and see www.evil.test', reason: 'not compared: boom #36' }],
  } }));
  assert.doesNotMatch(markdown, /@(?!\u200D)org/);
  assert.doesNotMatch(markdown, /<img/i);
  assert.doesNotMatch(markdown, /(^|[^\\])\]\(http/m);
  assert.doesNotMatch(markdown, /https?:\/\/evil|www\.evil/);
  assert.doesNotMatch(markdown, /[\u202E\u001B]/);
  assert.ok(markdown.includes('\\u{202E}'));
  assert.ok(markdown.includes('`a\'b|c`'));
  assert.ok(markdown.includes('`@root`'));
  // The title is cut at 500 characters, with an ellipsis.
  const kept = 500 - prefix.length;
  assert.ok(markdown.includes(`${'y'.repeat(kept)}…`));
  assert.equal(markdown.includes('y'.repeat(kept + 1)), false);
  // A number named in a title or a reason is not a cross-reference.
  assert.doesNotMatch(markdown, /(^|[^`])#3[456]\b|GH-35/m);
  for (const tag of tagsOf(markdown)) assert.ok(ALLOWED_TAGS.has(tag), tag);
});

test('[6.122] an oversized report fits the comment limit, keeps every count and reason, and closes every details', () => {
  const files = Array.from({ length: 6000 }, (_, i) => ({ path: `src/f${String(i).padStart(4, '0')}.js`, depth: 1, cite: `src/x.js:1@${B}` }));
  const compared = Array.from({ length: 50 }, (_, i) => collisionOf(100 + i, i < 25 ? 'conflict' : 'independent', { title: 't'.repeat(400) }));
  const notCompared = Array.from({ length: 200 }, (_, i) => ({ number: 200 + i, title: 'u'.repeat(400), reason: 'not compared: the 300-second budget was spent' }));
  const facts = handFacts({
    reach: { summary: { changed: 1, reached: 6000, reachedAtBase: 0, tests: 0, impactedComponents: 0, mayAlsoAffect: 0 }, files, tests: [], gaps: [] },
    collisions: { base: { sha: A, ref: 'main' }, limit: 50, seconds: 300, truncated: true, compared, notCompared },
  });
  const { markdown } = prReport({ drift: noDrift, hasRules: false, sections: prFactsSections(facts) });
  assert.ok(markdown.length <= MAX_BODY, String(markdown.length));
  assert.ok(markdown.includes('**Collisions:** 25 conflict of 50 compared'));
  assert.ok(markdown.includes('Compared with 50 open pull request(s) into `main`: 25 conflict, 25 independent.'));
  assert.ok(markdown.includes('Files reached (6000)'));
  assert.ok(markdown.includes('Not compared (200)'));
  assert.ok(markdown.includes('> More than 50 other open pull requests target `main`; only the 50 most recently updated were compared.'));
  assert.ok(markdown.includes('…and'));
  assert.ok(markdown.includes('The full lists are in pr-facts.json in the workflow artifact.'));
  assert.ok(markdown.includes('not compared: the 300-second budget was spent'));
  assert.equal(countOf(markdown, '<details>'), countOf(markdown, '</details>'));
  for (const tag of tagsOf(markdown)) assert.ok(ALLOWED_TAGS.has(tag), tag);
});

test('[6.122] two conflicts sharing thousands of files keep every conflict and every not-compared reason, even in the shortest form', () => {
  const shared = Array.from({ length: 2500 }, (_, i) => `src/shared/f${String(i).padStart(4, '0')}.js`);
  const wide = (number) => collisionOf(number, 'conflict', { pair: pairWith(number, 'conflict', { overlap: shared, conflicts: shared }) });
  const reasons = Array.from({ length: 12 }, (_, i) => `not compared: reason ${String.fromCharCode(65 + i)}`);
  const notCompared = [
    ...Array.from({ length: 180 }, (_, i) => ({ number: 400 + i, title: 'v'.repeat(400), reason: 'not compared: the 300-second budget was spent' })),
    ...reasons.map((reason, i) => ({ number: 600 + i, title: 'w', reason })),
  ];
  const facts = handFacts({
    collisions: { base: { sha: A, ref: 'main' }, limit: 20, seconds: 300, truncated: false, compared: [wide(300), wide(301)], notCompared },
    hotspots: { revision: A, top: 20, ranked: 3, window: { since: '12.months', commits: 4, range: null }, touched: [],
      gaps: Array.from({ length: 40 }, (_, i) => ({ kind: `kind-${i}`, reason: 'x'.repeat(400) })) },
  });
  // One collision's files no longer decide the comment's length: each list is cut and the cut is said.
  const { markdown } = prReport({ drift: noDrift, hasRules: false, sections: prFactsSections(facts) });
  assert.ok(markdown.length <= MAX_BODY, String(markdown.length));
  assert.ok(markdown.includes('`#300`') && markdown.includes('`#301`'));
  assert.ok(markdown.includes('  - …and 2480 more files in conflict'), markdown.slice(0, 4000));
  assert.ok(markdown.includes('not compared: the 300-second budget was spent'));
  assert.equal(countOf(markdown, '<details>'), countOf(markdown, '</details>'));
  // The shortest form: one line per conflict, the reasons grouped with their counts, at most ten.
  const collisions = prFactsSections(facts)[1].render(0);
  const shortest = collisions.lines.join('\n');
  assert.ok(shortest.includes('- **conflict** with `#300` Pull request 300 — `branch-300` by `dev300`'), shortest);
  assert.ok(shortest.includes('- **conflict** with `#301` Pull request 301 — `branch-301` by `dev301`'), shortest);
  assert.equal(shortest.includes('src/shared/'), false);
  assert.ok(shortest.includes('<details><summary>Not compared (192)</summary>'), shortest);
  assert.ok(shortest.includes('- 180: not compared: the 300-second budget was spent'), shortest);
  assert.ok(shortest.includes('- 1: not compared: reason A'), shortest);
  assert.ok(shortest.includes('- …and 3 more reasons'), shortest);
  assert.equal(collisions.summary, '2 conflict of 2 compared');
  assert.equal(countOf(shortest, '<details>'), countOf(shortest, '</details>'));
  // Gaps are cut at the limit too, with the count kept.
  const hotspots = prFactsSections(facts)[3].render(0).lines.join('\n');
  assert.ok(hotspots.includes('> …and 39 more gap(s)'), hotspots);
  assert.ok(hotspots.length < 2000, String(hotspots.length));
});

test('[6.122] a part not checked says why in its section and in the summary', () => {
  const reason = 'the token may not list pull requests (HTTP 403); grant pull-requests: read';
  assert.ok(reportOf(handFacts()).includes('**Collisions:** none compared'));
  const markdown = reportOf(handFacts({ collisions: { checked: false, reason } }));
  assert.ok(markdown.includes(`### Collisions with open pull requests\n\nNot checked: ${reason}.`), markdown);
  assert.ok(markdown.includes('**Collisions:** not checked'));
  const none = prReport({ drift: noDrift, hasRules: false, sections: [factsUnreadable('no facts file was written')] }).markdown;
  assert.ok(none.includes('### PR facts'));
  assert.ok(none.includes('PR facts were not gathered: no facts file was written. The step log says why.'));
  assert.ok(none.includes('**PR facts:** not gathered'));
  assert.ok(none.includes('Red flags, collisions, reach and hotspots never fail a build.'));
  const parts = reportOf(assemblePrFacts({ base: { sha: A, ref: 'main' }, head: { sha: B }, mergeBase: A,
    reach: { checked: false, reason: 'scan failed' }, hotspots: { checked: false, reason: 'no history' },
    redFlags: { checked: false, reason: 'diff failed' }, collisions: null }));
  assert.ok(parts.includes('### Reach\n\nNot checked: scan failed.'));
  assert.ok(parts.includes('### Hotspots touched\n\nNot checked: no history.'));
  assert.ok(parts.includes('### Red flags\n\nNot checked: diff failed.'));
  assert.ok(parts.includes('**Red flags:** not checked · **Collisions:** not checked · **Reach:** not checked · **Hotspots:** not checked'), parts);
});

test('[6.122] a flag lists what it could not read, and a collision shows its note, its gaps and a pull request listed twice', () => {
  const flags = redFlags({
    changes: [{ status: 'modified', path: 'AGENTS.md' }, { status: 'modified', path: 'package.json' }],
    baseSha: A, headSha: B, manifests: [{ path: 'package.json', before: '{', after: '{"dependencies": {"x": "1"}}' }],
    autorun: { base: { entries: [], unicode: [], gaps: [] }, head: { entries: [], unicode: [], gaps: [{ path: 'AGENTS.md', reason: 'too large' }] } },
  });
  const compared = [
    collisionOf(11, 'independent', { note: 'lane #11 has no changes relative to main, so it cannot collide with anything.', gaps: 2, draft: true }),
  ];
  const notCompared = [{ number: 11, title: 'Older listing', reason: 'the API listed this pull request more than once' },
    { number: 14, title: 'Gone', reason: 'head ffffffffffff is not in this clone (pushed since it was listed, or the fetch failed)' }];
  const markdown = reportOf(handFacts({
    flags,
    reach: { summary: { changed: 2, reached: 1, reachedAtBase: 1, tests: 1, impactedComponents: 0, mayAlsoAffect: 0 },
      files: [{ path: 'src/b.js', depth: 1, cite: `src/b.js:2@${B}` }], tests: [{ path: 'test/b.test.js', depth: 2, side: 'head', cite: `test/b.test.js:1@${B}` }],
      gaps: [{ kind: 'not-analysed', reason: 'files no code adapter reads.' }] },
    collisions: { base: { sha: A, ref: 'main' }, limit: 20, seconds: 300, truncated: false, compared, notCompared },
  }));
  assert.ok(markdown.includes('- **New external packages** (1)'), markdown);
  assert.ok(markdown.includes('- Could not read: `package.json` at base: not valid JSON'), markdown);
  assert.ok(markdown.includes('- Automatic triggers added or changed: not checked — could not read AGENTS.md at head: too large'), markdown);
  assert.ok(markdown.includes('**Red flags:** New external packages, 2 not checked'), markdown);
  assert.ok(markdown.includes('- independent with `#11` Pull request 11 — `branch-11` by `dev11` (draft) (2 acknowledged gap(s))'), markdown);
  assert.ok(markdown.includes('  - Note: lane `#11` has no changes relative to `main`, so it cannot collide with anything.'), markdown);
  assert.ok(markdown.includes('<details><summary>Not compared (1)</summary>'), markdown);
  assert.ok(markdown.includes('<details><summary>Listed more than once (1)</summary>'), markdown);
  assert.ok(markdown.includes('<details><summary>Cited (1, 1 not read)</summary>'), markdown);
  assert.ok(markdown.includes('- `#11` Older listing: the API listed this pull request more than once'), markdown);
  assert.ok(markdown.includes('**Collisions:** none of 1 compared collide'), markdown);
  assert.ok(markdown.includes('2 changed file(s) reach 1 file(s) by imports, 1 of them test(s). 1 more imported deleted files at the base.'), markdown);
  assert.ok(markdown.includes(`- \`src/b.js\` depth 1 — \`src/b.js:2@${B.slice(0, 12)}\``), markdown);
  assert.ok(markdown.includes(`- \`test/b.test.js\` depth 2 — \`test/b.test.js:1@${B.slice(0, 12)}\``), markdown);
  assert.ok(markdown.includes('> `not-analysed` files no code adapter reads.'), markdown);
  assert.ok(markdown.includes('> Import reachability, not coverage: a reached test may never run the changed lines.'));
  assert.ok(markdown.includes('0 of the top 20 hotspots at `aaaaaaaaaaaa` change here (ranked over 4 commits since 12.months).'), markdown);
  assert.doesNotMatch(markdown, /(^|[^`])#1[14]\b/m);
});

// Row 6.123. The two command-line entry points the Action calls.
const factsBin = path.join(repoRoot, 'packages/explain/bin/pr-facts.mjs');
const reportBin = path.join(repoRoot, 'packages/explain/bin/pr-report.mjs');
const runFacts = (...args) => spawnSync(process.execPath, [factsBin, ...args], { encoding: 'utf8' });

test('[6.123] pr-facts writes the facts and the step outputs from a repository and a pulls file, offline', () => {
  const work = fs.mkdtempSync(path.join(tmp, 'bin-'));
  fs.writeFileSync(path.join(work, 'pulls.json'), '[]');
  const out = path.join(work, 'facts.json');
  const outputs = path.join(work, 'out');
  const args = ['--repo', dir, '--base', 'main', '--head', 'flags', '--pulls', path.join(work, 'pulls.json'),
    '--self', '1', '--out', out, '--github-output', outputs];
  const first = runFacts(...args);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).kind, 'pr-facts');
  const written = fs.readFileSync(outputs, 'utf8');
  assert.match(written, /^red-flags=5$/m);
  assert.match(written, /^collisions=0$/m);
  assert.match(written, /^facts-path=/m);
  assert.equal(written.split('\n').filter(Boolean).length, 3);
  assert.doesNotMatch(first.stderr, /is-even|AGENTS\.md/);
  const bytes = fs.readFileSync(out);
  assert.equal(runFacts(...args).status, 0);
  assert.deepEqual(fs.readFileSync(out), bytes);
  assert.deepEqual(fs.readdirSync(work).filter((name) => name.endsWith('.tmp')), []);
});

test('[6.123] pr-report --facts puts the sections in the report, and a missing facts file is said', () => {
  const work = fs.mkdtempSync(path.join(tmp, 'rep-'));
  const facts = path.join(work, 'facts.json');
  fs.writeFileSync(path.join(work, 'pulls.json'), '[]');
  assert.equal(runFacts('--repo', dir, '--base', 'main', '--head', 'flags', '--pulls', path.join(work, 'pulls.json'), '--out', facts).status, 0);
  const scan = (name, facts27) => {
    const side = path.join(work, name);
    fs.mkdirSync(side);
    fs.writeFileSync(path.join(side, 'evidence-graph.json'), JSON.stringify({ schemaVersion: 1, facts: facts27, gaps: [] }));
    return side;
  };
  const base = scan('base', []);
  const head = scan('head', []);
  const report = (file) => spawnSync(process.execPath, [reportBin, '--base', base, '--head', head, '--facts', file], { encoding: 'utf8' });
  const present = report(facts);
  assert.equal(present.status, 0, present.stderr);
  assert.match(present.stdout, /### Red flags/);
  assert.match(present.stdout, /\*\*Red flags:\*\* Test files deleted/);
  const absent = report(path.join(work, 'absent.json'));
  assert.equal(absent.status, 0, absent.stderr);
  assert.ok(absent.stdout.includes('PR facts were not gathered: no facts file was written.'), absent.stdout);
  const wrong = path.join(work, 'wrong.json');
  fs.writeFileSync(wrong, '{"kind": "x"}');
  assert.match(report(wrong).stdout, /is not a pr-facts file/);
  fs.writeFileSync(wrong, 'not json');
  assert.match(report(wrong).stdout, /wrong\.json is not a pr-facts file/);
  const without = spawnSync(process.execPath, [reportBin, '--base', base, '--head', head], { encoding: 'utf8' });
  assert.doesNotMatch(without.stdout, /PR facts|### Red flags/);
});

test('[6.123] --refspecs lists the heads to fetch, and bad input exits 2 or is a stated reason', () => {
  const work = fs.mkdtempSync(path.join(tmp, 'spec-'));
  const pulls = path.join(work, 'pulls.json');
  fs.writeFileSync(pulls, JSON.stringify(pullsFor(lanesFixture.refs)));
  const listed = runFacts('--refspecs', pulls, '--self', '10', '--collisions-limit', '2');
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.stdout, 'refs/pull/11/head\nrefs/pull/12/head\n');
  const none = runFacts('--refspecs', pulls, '--self', '10', '--collisions-limit', '0');
  assert.deepEqual([none.status, none.stdout], [0, '']);
  const missing = runFacts('--refspecs', path.join(work, 'absent.json'));
  assert.deepEqual([missing.status, missing.stdout], [0, '']);

  const out = path.join(work, 'facts.json');
  const zero = runFacts('--repo', dir, '--base', 'main', '--head', 'quiet', '--pulls', pulls, '--collisions-limit', '0', '--out', out);
  assert.equal(zero.status, 0, zero.stderr);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).collisions.reason, 'collisions-limit must be a whole number from 1 to 50, not "0"');
  fs.rmSync(out);
  const badList = runFacts('--repo', dir, '--base', 'main', '--head', 'quiet', '--pulls', path.join(work, 'absent.json'), '--out', out);
  assert.equal(badList.status, 0, badList.stderr);
  assert.match(JSON.parse(fs.readFileSync(out, 'utf8')).collisions.reason, /^the list of open pull requests could not be read: /);
  fs.rmSync(out);

  const refused = (args, cause) => {
    const result = runFacts(...args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, cause);
    assert.equal(fs.existsSync(out), false);
  };
  refused(['--repo', dir, '--head', 'quiet', '--out', out], /--base is required/);
  refused(['--repo', dir, '--base', 'main', '--head', 'nope', '--out', out], /not a revision|nope/);
  refused(['--repo', dir, '--base', 'main', '--head', 'quiet', '--frobnicate', 'x', '--out', out], /unknown argument "--frobnicate"/);
  refused(['--repo', dir, '--base', 'main', '--head', 'quiet'], /--out is required/);
  refused(['--repo', dir, '--base', 'main', '--head', 'quiet', '--out', `${out}\nforged=1`], /line break/);
  const asDirectory = path.join(work, 'a-directory');
  fs.mkdirSync(asDirectory);
  const unwritable = runFacts('--repo', dir, '--base', 'main', '--head', 'quiet', '--out', asDirectory);
  assert.equal(unwritable.status, 2, unwritable.stderr);
  assert.match(unwritable.stderr, /^pr-facts: cannot write --out: [A-Z]+\n$/);
  assert.doesNotMatch(unwritable.stderr, /at |a-directory/);
  const noOutput = runFacts('--repo', dir, '--base', 'main', '--head', 'quiet', '--out', out, '--github-output', work);
  assert.equal(noOutput.status, 2, noOutput.stderr);
  assert.match(noOutput.stderr, /^pr-facts: cannot write --github-output: [A-Z]+ \(the facts were written to --out; the step outputs were not set\)\n$/);
  assert.doesNotMatch(noOutput.stderr, /no facts|not gathered/i);
  assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).kind, 'pr-facts', 'the facts file was not written');
  const noFacts = spawnSync(process.execPath, [reportBin, '--base', work, '--head', work, '--facts'], { encoding: 'utf8' });
  assert.equal(noFacts.status, 2);
  assert.match(noFacts.stderr, /--facts needs a pr-facts\.json file/);
  const flagFacts = spawnSync(process.execPath, [reportBin, '--base', work, '--head', work, '--facts', '--out', out], { encoding: 'utf8' });
  assert.equal(flagFacts.status, 2);
});

// Row 6.124. The Action lists the open pull requests into the same base,
// fetches their heads without writing a ref, and runs pr-facts. Asserted on
// action.yml's text, and the gather step's own script run under bash.
const action = () => fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
/** action.yml's steps, each as its raw text, split as the [6.27] test splits them. */
const actionSteps = (text) => text.slice(text.indexOf('  steps:\n')).split(/\n {4}- /).slice(1);
const stepNamed = (text, name) => actionSteps(text).find((step) => (step.match(/name: (.+)/) ?? [])[1] === name);
/** A step's `run: |` block, dedented. */
const runOf = (step) => {
  const lines = step.split('\n');
  const start = lines.findIndex((line) => /^ {6}run: \|$/.test(line));
  assert.ok(start >= 0, 'the step has no run block');
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !line.startsWith(' '.repeat(8))) break;
    body.push(line.slice(8));
  }
  return `${body.join('\n').trimEnd()}\n`;
};

test('[6.124] the action gathers PR facts in a step that cannot fail the job, with the token only in its environment and no ref written', () => {
  const text = action();
  assert.match(text, /\n {2}collisions:\n[^\n]*description:[^\n]*\n[^\n]*required: false\n {4}default: 'true'\n/);
  assert.match(text, /\n {2}collisions-limit:\n[^\n]*description:[^\n]*\n[^\n]*required: false\n {4}default: '20'\n/);
  assert.match(text, /\n {2}collisions-seconds:\n[^\n]*description:[^\n]*\n[^\n]*required: false\n {4}default: '300'\n/);
  assert.match(text, /\n {2}red-flags:\n[^\n]*description:[^\n]*\n {4}value: \$\{\{ steps\.facts\.outputs\.red-flags \}\}\n/);
  assert.match(text, /\n {2}collisions:\n[^\n]*description:[^\n]*\n {4}value: \$\{\{ steps\.facts\.outputs\.collisions \}\}\n/);

  const names = actionSteps(text).map((step) => (step.match(/name: (.+)/) ?? ['', ''])[1]);
  const at = names.indexOf('Gather PR facts');
  assert.ok(at > names.indexOf('Draw the architecture delta') && names.indexOf('Draw the architecture delta') >= 0, 'the step is not after the delta');
  assert.ok(at < names.indexOf('Upload the head diagram'), 'the step is not before the upload');
  const step = stepNamed(text, 'Gather PR facts');
  assert.match(step, /\n {6}id: facts\n/);
  assert.match(step, /\n {6}shell: bash --noprofile --norc \{0\}\n/);
  // A dead bash or a cancelled step must not skip the report after it.
  assert.match(step, /\n {6}continue-on-error: true\n/);
  assert.match(step, /\n {8}GH_TOKEN: \$\{\{ inputs\.github-token \}\}\n/);
  assert.match(step, /\n {8}BASE_SHA: \$\{\{ steps\.prepare\.outputs\.base-sha \}\}\n/);
  assert.match(step, /\n {8}BASE_REF: \$\{\{ github\.event\.pull_request\.base\.ref \}\}\n/);
  const run = runOf(step);
  for (const needle of ['gh api --method GET', '-f base="$BASE_REF"', '-f sort=updated', '-f direction=desc',
    'git fetch --no-tags --no-write-fetch-head', 'pr-facts.mjs" --refspecs', '::stop-commands::', '--base-ref "$BASE_REF"',
    'GIT_TERMINAL_PROMPT=0 git fetch', '--no-recurse-submodules', 'unset GH_TOKEN']) {
    assert.ok(run.includes(needle), `the gather step does not hold ${needle}`);
  }
  assert.doesNotMatch(run, /inputs\.github-token/, 'the token is interpolated into the script');
  assert.doesNotMatch(run, /\$\{\{/, 'a workflow value is interpolated into the script, not passed through env');
  assert.doesNotMatch(run, /refs\/pull\/[^\s]*:/, 'a fetched head is written to a ref');
  // The [6.27] per-step rule: no exit but exit 0, so the step cannot fail the job.
  assert.deepEqual(step.split('\n').filter((line) => /\bexit [1-9]/.test(line)), []);
  assert.match(run, /exit 0\n$/);
  // The token is gone before anything but gh runs: the fetch and pr-facts never see it.
  const unset = run.indexOf('unset GH_TOKEN');
  assert.ok(unset > run.lastIndexOf('gh api') && unset < run.indexOf('pr-facts.mjs" --refspecs'), 'GH_TOKEN outlives the listing');

  assert.ok(stepNamed(text, 'Build the report').includes('--facts "$OUT/pr-facts.json"'), 'the report is not given the facts');
  assert.match(stepNamed(text, 'Upload the head diagram'), /\/pr-facts\.json\n/);

  const read = (file) => fs.readFileSync(path.join(repoRoot, file), 'utf8');
  const forkSafe = read('examples/workflows/mirofy-pr-fork-safe.yml');
  assert.match(forkSafe, /^ {2}pull-requests: read/m);
  assert.doesNotMatch(forkSafe, /:\s*write/);
  assert.match(read('.github/workflows/evidence-drift.yml'), /^ {2}pull-requests: read/m);
  const example = read('examples/workflows/mirofy-pr.yml');
  for (const input of ['collisions: true', 'collisions-limit: 20', 'collisions-seconds: 300']) {
    assert.match(example, new RegExp(`\\n {10}${input} +#`), `the example does not spell out ${input}`);
  }
});

const bashMissing = spawnSync('bash', ['--version'], { encoding: 'utf8' }).status !== 0;

test('[6.124] the gather step turns a refused listing into a stated reason and compares fetched heads, exit 0 both times', {
  skip: bashMissing ? 'bash is not installed on this machine; GitHub-hosted runners have it, so CI runs this' : false,
}, () => {
  const script = runOf(stepNamed(action(), 'Gather PR facts'));
  const work = fs.mkdtempSync(path.join(tmp, 'action-'));
  const slash = (file) => file.split(path.sep).join('/');
  const gitEnv = { ...process.env, ...isolatedGitEnv(work) };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const { refs: shas } = lanesFixture;

  // The origin holds `report` and `conflict` only as pull-request heads, so
  // their commits reach the working clone through the step's fetch alone.
  const origin = path.join(work, 'origin.git');
  git(work, 'clone', '--quiet', '--bare', `file://${slash(lanesFixture.dir)}`, origin);
  git(origin, 'update-ref', 'refs/pull/11/head', shas.report);
  git(origin, 'update-ref', 'refs/pull/12/head', shas.conflict);
  git(origin, 'branch', '-D', 'report', 'conflict');
  const clone = path.join(work, 'clone');
  git(work, 'clone', '--quiet', `file://${slash(origin)}`, clone);
  assert.throws(() => git(clone, 'cat-file', '-e', `${shas.report}^{commit}`), 'the clone already holds a pull request head');

  const given = path.join(work, 'pulls-given.json');
  fs.writeFileSync(given, JSON.stringify(pullsFor(shas).slice(1, 3)));
  const stubs = path.join(work, 'bin');
  fs.mkdirSync(stubs);
  const marker = path.join(work, 'gh-ran');
  const args = path.join(work, 'gh-args');
  const stub = (body) => {
    const file = path.join(stubs, 'gh');
    fs.writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' "$@" > '${slash(args)}'\n: > '${slash(marker)}'\n${body}\n`, { mode: 0o755 });
    fs.chmodSync(file, 0o755);
  };
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';

  const secretToken = 'ghs_TokenValueNeverShown0123';
  const runStep = (extra = {}) => {
    const out = fs.mkdtempSync(path.join(tmp, 'out-'));
    const outputs = path.join(out, 'github-output');
    fs.writeFileSync(outputs, '');
    fs.rmSync(marker, { force: true });
    const ran = spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
      cwd: clone,
      encoding: 'utf8',
      env: {
        ...gitEnv,
        [pathKey]: [stubs, process.env[pathKey]].join(path.delimiter),
        GITHUB_ACTION_PATH: slash(repoRoot),
        GITHUB_REPOSITORY: 'octo/shop',
        GITHUB_OUTPUT: slash(outputs),
        OUT: slash(out),
        BASE_SHA: shas.main,
        HEAD_SHA: shas.rename,
        RULES: 'architecture-rules.json',
        PR_NUMBER: '10',
        BASE_REF: 'main',
        COLLISIONS: 'true',
        COLLISIONS_LIMIT: '20',
        COLLISIONS_SECONDS: '300',
        GH_TOKEN: secretToken,
        ...extra,
      },
    });
    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    assert.ok(!`${ran.stdout}${ran.stderr}`.includes(secretToken), 'the token was printed');
    if (fs.existsSync(args)) assert.ok(!fs.readFileSync(args, 'utf8').includes(secretToken), 'the token was passed to gh as an argument');
    const factsFile = path.join(out, 'pr-facts.json');
    assert.ok(fs.existsSync(factsFile), `no facts were written:\n${ran.stdout}\n${ran.stderr}`);
    return { ran, out, facts: JSON.parse(fs.readFileSync(factsFile, 'utf8')), outputs: fs.readFileSync(outputs, 'utf8') };
  };

  // (a) The token may not list pull requests: a stated reason, gh's own words never shown.
  stub("echo 'gh: Resource not accessible by integration (HTTP 403)' >&2\nexit 1");
  const refused = runStep();
  assert.deepEqual(refused.facts.collisions,
    { checked: false, reason: 'the token may not list pull requests (HTTP 403); grant pull-requests: read' });
  assert.doesNotMatch(`${refused.ran.stdout}${refused.ran.stderr}`, /Resource not accessible/);
  assert.deepEqual(fs.readdirSync(refused.out).sort(), ['github-output', 'pr-facts.json'], 'a scratch file of the step was left');
  assert.match(refused.outputs, /^collisions=0$/m);

  // (b) Listed: the heads are fetched with no ref written, and compared.
  stub(`cat '${slash(given)}'`);
  const listed = runStep();
  const sent = fs.readFileSync(args, 'utf8').split('\n');
  for (const arg of ['--method', 'GET', 'repos/octo/shop/pulls', 'state=open', 'base=main', 'sort=updated', 'direction=desc', 'per_page=22']) {
    assert.ok(sent.includes(arg), `gh was not given ${arg}: ${sent.join(' ')}`);
  }
  assert.equal(listed.facts.collisions.checked, true, JSON.stringify(listed.facts.collisions));
  assert.deepEqual(listed.facts.collisions.compared.map((c) => [c.number, c.verdict]), [[12, 'conflict'], [11, 'breaks-together']]);
  assert.match(listed.outputs, /^collisions=2$/m);
  assert.match(listed.outputs, /^red-flags=\d+$/m);
  assert.equal(git(clone, 'for-each-ref', 'refs/pull', 'refs/mirofy'), '');
  assert.doesNotMatch(git(clone, 'for-each-ref'), /refs\/pull|FETCH_HEAD/);
  assert.equal(fs.existsSync(path.join(clone, '.git', 'FETCH_HEAD')), false);

  // A limit of 50 asks for one page of 52.
  const widest = runStep({ COLLISIONS_LIMIT: '50' });
  assert.ok(fs.readFileSync(args, 'utf8').split('\n').includes('per_page=52'), 'gh was not asked for 52 per page');
  assert.equal(widest.facts.collisions.limit, 50);

  // A leading zero is no whole number to bash either: the default page, and node says why.
  const zeroed = runStep({ COLLISIONS_LIMIT: '08' });
  assert.ok(fs.readFileSync(args, 'utf8').split('\n').includes('per_page=22'), 'gh was not asked for the default page');
  assert.equal(zeroed.facts.collisions.checked, false);

  // (d) Any other refusal: gh's exit code, never its words.
  stub("echo 'gh: something secret (HTTP 500)' >&2\nexit 4");
  const failed = runStep();
  assert.deepEqual(failed.facts.collisions, { checked: false, reason: 'listing open pull requests failed (gh exited 4)' });
  assert.doesNotMatch(`${failed.ran.stdout}${failed.ran.stderr}`, /secret/);
  assert.deepEqual(fs.readdirSync(failed.out).sort(), ['github-output', 'pr-facts.json'], 'a scratch file of the step was left');

  // (c) No token: said, and gh never runs.
  const tokenless = runStep({ GH_TOKEN: '' });
  assert.deepEqual(tokenless.facts.collisions,
    { checked: false, reason: 'github-token is empty (secrets are not passed to pull requests from forks)' });
  assert.equal(fs.existsSync(marker), false, 'gh ran without a token');
});

// Fix wave: the size loop keeps the shortest render, and the shortest form caps the loud lines.
test('[6.122] fifty hostile conflicts stay within MAX_BODY, and the shortest render is kept when nothing fits', () => {
  const hostile = (i) => collisionOf(700 + i, i % 2 ? 'conflict' : 'breaks-together', {
    title: `${'t'.repeat(3000)} @org/team ${i}`, headRef: `b${i}-${'r'.repeat(300)}`,
    pair: pairWith(700 + i, i % 2 ? 'conflict' : 'breaks-together', {
      overlap: Array.from({ length: 60 }, (_, n) => `src/${'d'.repeat(120)}/file-${i}-${n}.js`),
      conflicts: Array.from({ length: 60 }, (_, n) => `src/${'d'.repeat(120)}/file-${i}-${n}.js`),
    }),
  });
  const facts = handFacts({ collisions: {
    base: { sha: A, ref: 'main' }, limit: 50, seconds: 300, truncated: false, compared: Array.from({ length: 50 }, (_, i) => hostile(i)), notCompared: [],
  } });
  const collisions = prFactsSections(facts)[1];
  const shortest = collisions.render(0).lines;
  const loud = shortest.filter((line) => line.startsWith('- **'));
  assert.ok(loud.length <= 10, `${loud.length} loud lines at limit 0`);
  assert.ok(shortest.includes('- …and 40 more'), shortest.join('\n').slice(0, 3000));
  assert.ok(shortest.join('\n').length <= collisions.render(1).lines.join('\n').length, 'limit 0 is longer than limit 1');
  const { markdown } = prReport({ drift: noDrift, hasRules: false, sections: prFactsSections(facts) });
  assert.ok(markdown.length <= MAX_BODY, String(markdown.length));

  // When another section alone is over the limit, the shortest render of the rest is the one kept.
  const ballast = { label: 'Ballast', render: () => ({ lines: ['x'.repeat(MAX_BODY + 10)], summary: 'big' }) };
  const over = prReport({ drift: noDrift, hasRules: false, sections: [...prFactsSections(facts), ballast] }).markdown;
  assert.ok(over.length > MAX_BODY);
  const lengths = [];
  for (const limit of [20, 10, 5, 2, 1, 0]) {
    lengths.push(shortest.length && prReport({ drift: noDrift, hasRules: false, sections: [{ label: 'Collisions', render: () => collisions.render(limit) }, ballast] }).markdown.length);
  }
  assert.ok(over.length <= Math.min(...lengths) + 4000, `${over.length} vs ${Math.min(...lengths)}`);
  assert.ok(over.includes('- …and 40 more'), 'the kept render is not the shortest');
});

test('[6.122] hotspots name the window by its cutoff date, as the hotspots command does', () => {
  const facts = handFacts({ hotspots: { revision: A, top: 20, ranked: 3,
    window: { since: '12.months', cutoff: '2025-12-28T10:00:00+00:00', commits: 4, range: null }, touched: [], gaps: [] } });
  const markdown = reportOf(facts);
  assert.ok(markdown.includes('(ranked over 4 commits since 2025-12-28).'), markdown);
  assert.doesNotMatch(markdown, /since 12\.months/);
});

test('[6.120] reasons never carry the path of a scratch checkout, in any slash or letter case', () => {
  const root = os.tmpdir();
  const real = fs.realpathSync.native(root);
  const forms = [
    `${root}${path.sep}mirofy-hotspots-123-abc${path.sep}tree`,
    `${real}/mirofy-hotspots-123-abc/tree`,
    `${real.split(path.sep).join('\\')}\\mirofy-lanes-9-x\\tree`,
    `${real.toUpperCase()}/MIROFY-SCRATCH-1/tree`,
    `${real.toLowerCase().split('/').join('\\')}\\Mirofy-Snap-2`,
  ];
  for (const form of forms) {
    const error = new Error(`Command failed: git worktree add --detach ${form} abc\nstderr`);
    const reason = reasonOf(error, { rulesPath: path.join(real, 'x', 'rules.json'), scratch: path.join(real, 'x'), rulesName: 'architecture-rules.json' });
    assert.equal(reason, 'Command failed: git worktree add --detach <scratch> abc', form);
  }
  assert.equal(reasonOf(new Error(`kept ${real}${path.sep}other-dir${path.sep}x`), { rulesPath: '/nope/r', scratch: '/nope', rulesName: 'r' }),
    `kept ${real}${path.sep}other-dir${path.sep}x`);
});
