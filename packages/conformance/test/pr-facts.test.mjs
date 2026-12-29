// Row 6.119. Red flags for a pull request, each cited. The fixture is built by
// helpers/pr-facts-fixture.mjs; see it for the branches.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makePrFactsFixture } from './helpers/pr-facts-fixture.mjs';
import { isolatedGitEnv } from './helpers/autorun-fixture.mjs';
import { redFlags, RED_FLAGS } from '../../explain/src/pr-facts.mjs';
import { readRedFlagInputs } from '../../explain/src/pr-facts-repo.mjs';
import { autorunSubject } from '../../explain/src/autorun.mjs';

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
