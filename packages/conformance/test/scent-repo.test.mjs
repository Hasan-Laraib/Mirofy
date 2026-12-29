// Scent store and backfill from reverts, against real fixture repositories.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ChangeSetError } from '../../explain/src/git-history.mjs';
import { ScentError } from '../../explain/src/scent.mjs';
import { backfill, readStore, revertsSince, scentStorePath, tidyStore } from '../../explain/src/scent-repo.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-scent-repo-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const emptyConfig = path.join(tmp, 'empty.gitconfig');
fs.writeFileSync(emptyConfig, '');
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const git = (cwd, args, date) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], {
  cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...GIT_ENV, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
});
let counter = 0;
const newRepo = () => {
  const dir = path.join(tmp, `repo-${counter += 1}`);
  fs.mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  return dir;
};
const write = (dir, name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const commit = (dir, message, date) => {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message], date);
  return git(dir, ['rev-parse', 'HEAD']).trim();
};
const D1 = '2026-11-01T10:00:00Z';
const D2 = '2026-11-02T10:00:00Z';
const D3 = '2026-11-03T10:00:00Z';

/** base, then a change of a.js and b.js, then its revert. */
const revertedRepo = () => {
  const dir = newRepo();
  write(dir, 'a.js', 'a0\n');
  write(dir, 'b.js', 'b0\n');
  commit(dir, 'base', D1);
  write(dir, 'a.js', 'a1\n');
  write(dir, 'b.js', 'b1\n');
  const reverted = commit(dir, 'change both', D2);
  git(dir, ['revert', '--no-edit', reverted], D3);
  const revert = git(dir, ['rev-parse', 'HEAD']).trim();
  return { dir, reverted, revert };
};

test('revertsSince makes one alarm per file, citing both shas and the revert time', () => {
  const { dir, reverted, revert } = revertedRepo();
  const { alarms, gaps } = revertsSince(dir);
  assert.deepEqual(gaps, []);
  assert.deepEqual(alarms.map((a) => a.path), ['a.js', 'b.js']);
  for (const alarm of alarms) {
    assert.equal(alarm.t, '2026-11-03T10:00:00.000Z');
    assert.equal(alarm.deposit, 1);
    assert.deepEqual(alarm.evidence, { reverted, revert });
  }
});

test('backfill appends once and is idempotent', () => {
  const { dir } = revertedRepo();
  const first = backfill(dir);
  assert.equal(first.added, 2);
  assert.equal(first.already, 0);
  const second = backfill(dir);
  assert.equal(second.added, 0);
  assert.equal(second.already, 2);
  const store = readStore(dir);
  assert.equal(store.records.length, 2);
  assert.deepEqual(store.gaps, []);
  assert.equal(store.path, first.path);
  assert.equal(fs.readFileSync(store.path, 'utf8').split('\n').length, 3);
});

test('a revert of a rename names the path as it is after the rename', () => {
  const dir = newRepo();
  write(dir, 'old.js', 'one\ntwo\nthree\nfour\nfive\n');
  commit(dir, 'base', D1);
  git(dir, ['mv', 'old.js', 'new.js']);
  const reverted = commit(dir, 'rename', D2);
  git(dir, ['revert', '--no-edit', reverted], D3);
  const { alarms } = revertsSince(dir);
  assert.deepEqual(alarms.map((a) => a.path), ['new.js']);
});

test('a revert of a merge is a gap', () => {
  const dir = newRepo();
  write(dir, 'a.js', 'a\n');
  commit(dir, 'base', D1);
  git(dir, ['checkout', '-q', '-b', 'side']);
  write(dir, 's.js', 's\n');
  commit(dir, 'side', D2);
  git(dir, ['checkout', '-q', 'main']);
  write(dir, 'm.js', 'm\n');
  commit(dir, 'main', D2);
  git(dir, ['merge', '-q', '--no-ff', '-m', 'merge side', 'side'], D2);
  const merge = git(dir, ['rev-parse', 'HEAD']).trim();
  git(dir, ['revert', '--no-edit', '-m', '1', merge], D3);
  const { alarms, gaps } = revertsSince(dir);
  assert.deepEqual(alarms, []);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].commit, merge);
  assert.match(gaps[0].reason, /reverts a merge/);
});

test('a message naming a sha not in the repository is a gap naming it', () => {
  const dir = newRepo();
  write(dir, 'a.js', 'a\n');
  const ghost = 'a'.repeat(40);
  commit(dir, `Revert "x"\n\nThis reverts commit ${ghost}.`, D1);
  const { alarms, gaps } = revertsSince(dir);
  assert.deepEqual(alarms, []);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].commit, ghost);
  assert.match(gaps[0].reason, /aaaaaaa is not in this repository's history/);
});

test('reverts older than the window are left out', () => {
  const { dir } = revertedRepo();
  assert.equal(revertsSince(dir, { since: '1.days' }).alarms.length, 2);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'later'], '2027-06-01T00:00:00Z');
  assert.equal(revertsSince(dir, { since: '30.days' }).alarms.length, 0);
  assert.equal(revertsSince(dir, { since: 'all' }).alarms.length, 2);
});

test('a linked worktree shares the store path', () => {
  const { dir } = revertedRepo();
  const linked = path.join(tmp, `linked-${counter}`);
  git(dir, ['worktree', 'add', '-q', linked, '-b', 'wt']);
  assert.equal(scentStorePath(linked), scentStorePath(dir));
  assert.ok(path.isAbsolute(scentStorePath(dir)));
  assert.equal(backfill(linked).added, 2);
  assert.equal(readStore(dir).records.length, 2);
  assert.ok(!fs.existsSync(path.join(dir, '.git', 'mirofy')) || fs.statSync(path.join(dir, '.git', 'mirofy')).isDirectory());
});

test('tidyStore removes faded marks, and keeps fresh ones', () => {
  const { dir } = revertedRepo();
  backfill(dir);
  const soon = tidyStore(dir, { now: '2026-11-10T00:00:00Z' });
  assert.deepEqual(soon, { kept: 2, removed: 0, gaps: 0 });
  const later = tidyStore(dir, { now: new Date(Date.parse(D3) + 200 * 86400e3).toISOString() });
  assert.deepEqual(later, { kept: 0, removed: 2, gaps: 0 });
  assert.equal(readStore(dir).records.length, 0);
});

test('a torn last line is one gap, is not glued to new records, and tidy drops it', () => {
  const { dir } = revertedRepo();
  const { path: file } = backfill(dir);
  fs.appendFileSync(file, '{"v":1,"kind":"al');
  const store = readStore(dir);
  assert.equal(store.records.length, 2);
  assert.equal(store.gaps.length, 1);
  git(dir, ['revert', '--no-edit', 'HEAD'], '2026-11-04T10:00:00Z');
  const more = backfill(dir);
  assert.ok(more.added > 0);
  const after = readStore(dir);
  assert.equal(after.gaps.length, 1, 'the torn line stays one gap; new lines are whole');
  assert.equal(after.records.length, 2 + more.added);
  const result = tidyStore(dir, { now: '2026-11-10T00:00:00Z' });
  assert.equal(result.gaps, 1);
  assert.equal(readStore(dir).gaps.length, 0);
});

test('tidyStore on a missing store creates nothing', () => {
  const dir = newRepo();
  write(dir, 'a.js', 'a\n');
  commit(dir, 'base', D1);
  assert.deepEqual(tidyStore(dir, { now: D2 }), { kept: 0, removed: 0, gaps: 0 });
  assert.ok(!fs.existsSync(scentStorePath(dir)));
  assert.deepEqual(readStore(dir).records, []);
});

test('a directory outside any repository is a ChangeSetError', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-scent-none-'));
  try {
    assert.throws(() => scentStorePath(outside), ChangeSetError);
    assert.throws(() => backfill(outside), ChangeSetError);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('a reverted commit at the shallow boundary is a gap, not a whole-tree alarm', () => {
  const dir = newRepo();
  write(dir, 'a.js', 'a0\n');
  commit(dir, 'base', D1);
  write(dir, 'b.js', 'b\n');
  const reverted = commit(dir, 'second', D2);
  git(dir, ['revert', '--no-edit', reverted], D3);
  const clone = path.join(tmp, `clone-${counter += 1}`);
  git(tmp, ['clone', '-q', '--depth=2', `file://${dir.replace(/\\/g, '/')}`, clone]);
  assert.equal(git(clone, ['rev-parse', '--is-shallow-repository']).trim(), 'true');
  const { alarms, gaps } = revertsSince(clone);
  assert.deepEqual(alarms, []);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].reason, /shallow boundary/);
});

test('a true root commit in a full clone still counts its files', () => {
  const dir = newRepo();
  write(dir, 'a.js', 'a0\n');
  const root = commit(dir, 'root', D1);
  git(dir, ['revert', '--no-edit', root], D2);
  assert.deepEqual(revertsSince(dir).alarms.map((a) => a.path), ['a.js']);
});

test('a held lock stops backfill; a stale lock is taken over', () => {
  const { dir } = revertedRepo();
  const lock = path.join(path.dirname(scentStorePath(dir)), 'scent.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, '');
  try {
    assert.throws(() => backfill(dir), (e) => e instanceof ScentError && /another scent writer holds .*scent\.lock; try again/.test(e.message));
    const old = new Date(Date.now() - 120000);
    fs.utimesSync(lock, old, old);
    assert.equal(backfill(dir).added, 2);
    assert.ok(!fs.existsSync(lock), 'released after the write');
  } finally {
    fs.rmSync(lock, { force: true });
  }
});

test('a message holding the field separator does not truncate the record', () => {
  const dir = newRepo();
  write(dir, 'a.js', 'a\n');
  const base = commit(dir, 'base', D1);
  write(dir, 'a.js', 'b\n');
  const reverted = commit(dir, 'change', D2);
  git(dir, ['revert', '--no-commit', reverted]);
  git(dir, ['commit', '-q', '-m', `odd ${String.fromCharCode(31)} subject\n\nThis reverts commit ${reverted}.`], D3);
  assert.ok(base);
  assert.deepEqual(revertsSince(dir).alarms.map((a) => a.path), ['a.js']);
});
