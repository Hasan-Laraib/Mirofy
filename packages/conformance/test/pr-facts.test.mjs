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
    assert.deepEqual(flag[id], { id, title: RED_FLAGS.find((entry) => entry.id === id).title, checked: false, reason: 'boom', found: false, items: [] });
  }
  for (const id of ['many-files', 'tests-deleted', 'ci-edited', 'new-packages']) assert.equal(flag[id].checked, true);
  assert.equal(flag['new-packages'].found, true);
});
