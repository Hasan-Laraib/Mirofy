// Row 6.119. Red flags for a pull request, each cited. The fixture is built by
// helpers/pr-facts-fixture.mjs; see it for the branches.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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
    draft: false, verdict: 'conflict', pair: undefined, note: 'this pull request also changes src/app.js.', gaps: 2,
  });
  // The fixture acknowledges test/run.js's computed import; Lanes lists it once per lane, cited at each lane's commit.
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
  assert.equal(result.compared[0].gaps, 2);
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
