// Scent store and backfill from reverts, against real fixture repositories.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ChangeSetError } from '../../explain/src/git-history.mjs';
import { ScentError } from '../../explain/src/scent.mjs';
import {
  backfill, boundaryReason, readStore, revertsSince, scentStorePath, shallowBoundary, smell, tidyStore, withLock,
} from '../../explain/src/scent-repo.mjs';
import { serialise } from '../../explain/src/scent.mjs';
import { scentJsonText, scentMarkdown, scentText } from '../../explain/src/scent-view.mjs';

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

test('a revert of a rename marks both the old and the new path', () => {
  const dir = newRepo();
  write(dir, 'old.js', 'one\ntwo\nthree\nfour\nfive\n');
  commit(dir, 'base', D1);
  git(dir, ['mv', 'old.js', 'new.js']);
  const reverted = commit(dir, 'rename', D2);
  git(dir, ['revert', '--no-edit', reverted], D3);
  const { alarms } = revertsSince(dir);
  assert.deepEqual(alarms.map((a) => a.path), ['new.js', 'old.js']);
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

// smell: the marks on a file, and its imports' at half strength.
const NOW = Date.parse('2026-12-03T10:00:00Z'); // 30 days after D3: 0.5 on a revert alarm
const importRepo = () => {
  const dir = newRepo();
  write(dir, 'a.js', 'export const a = 1;\n');
  write(dir, 'b.js', "import { a } from './a.js';\nexport const b = a;\n");
  write(dir, 'c.js', 'export const c = 1;\n');
  commit(dir, 'base', D1);
  write(dir, 'a.js', 'export const a = 2;\n');
  const reverted = commit(dir, 'change a', D2);
  git(dir, ['revert', '--no-edit', reverted], D3);
  backfill(dir);
  return dir;
};

test('smell: a mark shows on its file, and on an importer at half strength through the import', async () => {
  const dir = importRepo();
  const onA = await smell(dir, ['a.js'], { now: NOW });
  assert.equal(onA.marks.length, 1);
  assert.equal(onA.marks[0].via, null);
  assert.ok(Math.abs(onA.marks[0].strength - 0.5) < 1e-9);
  const onB = await smell(dir, ['b.js'], { now: NOW });
  assert.equal(onB.marks.length, 1);
  assert.equal(onB.marks[0].path, 'b.js');
  assert.deepEqual(onB.marks[0].via, { file: 'a.js' });
  assert.ok(Math.abs(onB.marks[0].strength - 0.25) < 1e-9);
  assert.equal(onB.store, scentStorePath(dir));
  assert.deepEqual((await smell(dir, ['c.js'], { now: NOW })).marks, []);
});

/** Break the index so any scan of the working tree fails; returns a restore function. */
const breakScan = (dir) => {
  const index = path.join(dir, '.git', 'index');
  const kept = fs.readFileSync(index);
  fs.writeFileSync(index, 'garbage');
  return () => fs.writeFileSync(index, kept);
};
const scanGap = (result) => result.gaps.filter((g) => /import/.test(g.reason));

test('smell: spread false shows only direct marks; an empty store never scans, a stocked one does', async () => {
  const dir = importRepo();
  assert.deepEqual((await smell(dir, ['b.js'], { now: NOW, spread: false })).marks, []);
  const restore = breakScan(dir);
  try {
    assert.equal(scanGap(await smell(dir, ['b.js'], { now: NOW, spread: false })).length, 0, 'spread false never scans');
    assert.equal(scanGap(await smell(dir, ['b.js'], { now: NOW })).length, 1, 'a stocked store scans, and the scan fails here');
  } finally {
    restore();
  }
  const empty = newRepo();
  write(empty, 'x.js', 'x\n');
  commit(empty, 'base', D1);
  const restoreEmpty = breakScan(empty);
  try {
    const result = await smell(empty, ['x.js'], { now: NOW });
    assert.deepEqual(result.marks, []);
    assert.deepEqual(result.gaps, []);
  } finally {
    restoreEmpty();
  }
});

test('smell: faded marks are hidden, a future mark is clamped, bad paths are gaps', async () => {
  const dir = importRepo();
  assert.deepEqual((await smell(dir, ['a.js'], { now: NOW + 400 * 86400e3 })).marks, []);
  const early = await smell(dir, ['a.js'], { now: Date.parse(D1) });
  assert.equal(early.marks[0].strength, 1);
  const bad = await smell(dir, ['../x.js', path.join(dir, 'a.js'), 'src\\..\\..\\y'], { now: NOW });
  assert.equal(bad.gaps.length, 3);
  assert.deepEqual(bad.gaps.map((g) => g.path), ['../x.js', '<outside the repository>', 'src/../../y']);
  const rendered = [scentText(bad), scentMarkdown(bad), scentJsonText(bad)].join('\n');
  assert.ok(!rendered.includes(path.basename(tmp)) && !rendered.includes(os.tmpdir()), 'no absolute path in any view');
  assert.ok(bad.gaps.every((g) => /not a path inside the repository/.test(g.reason)));
  assert.equal((await smell(dir, ['.\\a.js'], { now: NOW })).marks.length, 1);
});

test('smell: store gaps pass through, direct beats spread, ties sort by path and revert', async () => {
  const dir = importRepo();
  const file = scentStorePath(dir);
  const shas = (n) => String(n).repeat(40);
  /** @returns {import('../../explain/src/scent.mjs').ScentRecord} */
  const rec = (p, n) => ({
    v: 1, kind: 'alarm', source: 'revert', path: p, t: `2026-11-03T10:0${n}:00.000Z`, deposit: 1, halfLife: 30 * 86400e3,
    evidence: { reverted: shas(n), revert: shas(n + 1) },
  });
  fs.appendFileSync(file, `${serialise(rec('b.js', 2))}\nnot json\n`);
  const result = await smell(dir, ['b.js'], { now: NOW });
  assert.equal(result.gaps.length, 1);
  assert.equal(result.marks.length, 2);
  assert.equal(result.marks[0].via, null, 'the direct mark is stronger and first');
  assert.equal(result.marks[1].via.file, 'a.js');
});

test('smell: a failed scan keeps the direct marks and says why in one gap', async () => {
  const dir = importRepo();
  fs.writeFileSync(path.join(dir, 'a.js'), 'x');
  const broken = path.join(dir, '.git', 'index');
  const kept = fs.readFileSync(broken);
  fs.writeFileSync(broken, 'garbage');
  try {
    const result = await smell(dir, ['a.js', 'b.js'], { now: NOW });
    assert.equal(result.marks.filter((m) => m.via === null).length, 1);
    const spreadGaps = result.gaps.filter((g) => /import/.test(g.reason));
    assert.equal(spreadGaps.length, 1);
    assert.ok(!spreadGaps[0].reason.includes(tmp), 'no absolute path');
    assert.ok(!/\n/.test(spreadGaps[0].reason));
  } finally {
    fs.writeFileSync(broken, kept);
  }
});

test('smell: one record reaching a file over repeated imports shows once, with the via that sorts first', async () => {
  const dir = newRepo();
  write(dir, 'a.js', 'export const a = 1;\n');
  write(dir, 'z.js', 'export const z = 1;\n');
  write(dir, 'm.js', "import './z.js';\nimport './a.js';\nimport './a.js';\n");
  commit(dir, 'base', D1);
  const sha = (c) => c.repeat(40);
  const record = (p) => ({
    v: 1, kind: 'alarm', source: 'revert', path: p, t: '2026-11-03T10:00:00.000Z', deposit: 1, halfLife: 30 * 86400e3,
    evidence: { reverted: sha('1'), revert: sha('2') },
  });
  fs.mkdirSync(path.dirname(scentStorePath(dir)), { recursive: true });
  fs.writeFileSync(scentStorePath(dir), `${serialise(/** @type {any} */ (record('z.js')))}\n${serialise(/** @type {any} */ (record('a.js')))}\n`);
  const result = await smell(dir, ['m.js'], { now: NOW });
  assert.deepEqual(result.marks.map((m) => m.via.file), ['a.js', 'z.js'], 'one mark per record; a repeated import adds none');
});

test('smell: bidi characters in a stored path flow inert through all three views', async () => {
  const dir = importRepo();
  const name = `ev${String.fromCharCode(0x202e)}il.js`;
  const sha = (c) => c.repeat(40);
  fs.appendFileSync(scentStorePath(dir), `${serialise(/** @type {any} */ ({
    v: 1, kind: 'alarm', source: 'revert', path: name, t: '2026-11-03T10:00:00.000Z', deposit: 1, halfLife: 30 * 86400e3,
    evidence: { reverted: sha('3'), revert: sha('4') },
  }))}\n`);
  const result = await smell(dir, [name], { now: NOW, spread: false });
  assert.equal(result.marks.length, 1);
  for (const out of [scentText(result), scentMarkdown(result), scentJsonText(result)]) {
    assert.ok(!out.includes(String.fromCharCode(0x202e)), 'no raw bidi');
    assert.match(out, /u\{?202e/i);
  }
});

test('smell: a scan error never carries an absolute path', async () => {
  const dir = importRepo();
  const restore = breakScan(dir);
  try {
    const gap = scanGap(await smell(dir, ['b.js'], { now: NOW }))[0];
    assert.ok(!/[A-Za-z]:[\\/]/.test(gap.reason) && !/(^|\s)\/\w/.test(gap.reason), gap.reason);
  } finally {
    restore();
  }
});

/** A git stub for the shallow-boundary lookup: `answers` maps the joined arguments to output or an Error. */
const stubGit = (answers) => (args) => {
  const answer = answers[args.join(' ')];
  if (answer === undefined || answer instanceof Error) throw answer ?? new Error(`unexpected git ${args.join(' ')}`);
  return answer;
};
const IS_SHALLOW = 'rev-parse --is-shallow-repository';
const ABSOLUTE = 'rev-parse --path-format=absolute --git-path shallow';
const PLAIN = 'rev-parse --git-path shallow';

test('shallow boundary: a failed absolute lookup falls back to the path from the top; no answer is unknown', () => {
  const top = fs.mkdtempSync(path.join(tmp, 'shallow-'));
  const sha = 'c'.repeat(40);
  fs.writeFileSync(path.join(top, 'shallow'), `${sha}\n`);
  const failed = new Error('unknown option');
  // Git older than 2.31 does not fail on --path-format: it echoes the flag back.
  for (const first of [failed, '--path-format=absolute\nshallow\n']) {
    const git = stubGit({ [IS_SHALLOW]: 'true\n', [ABSOLUTE]: first, [PLAIN]: 'shallow\n' });
    assert.deepEqual(shallowBoundary(git, top), new Set([sha]));
  }
  assert.equal(shallowBoundary(stubGit({ [IS_SHALLOW]: 'true\n', [ABSOLUTE]: failed, [PLAIN]: failed }), top), null);
  assert.equal(shallowBoundary(stubGit({ [IS_SHALLOW]: 'true\n', [ABSOLUTE]: failed, [PLAIN]: 'missing\n' }), top), null);
  assert.deepEqual(shallowBoundary(stubGit({ [IS_SHALLOW]: 'false\n' }), top), new Set());
});

test('shallow boundary: an unknown list makes a parentless commit a gap', () => {
  const sha = 'd'.repeat(40);
  assert.equal(boundaryReason(sha, null),
    'ddddddd has no parent here and the shallow list could not be read; its change set is unknown');
  assert.match(boundaryReason(sha, new Set([sha])), /shallow boundary/);
  assert.equal(boundaryReason(sha, new Set()), null, 'a true root commit keeps --root');
});

test('smell: from a subdirectory the marks still spread through imports', async () => {
  const dir = newRepo();
  write(dir, 'src/token.js', 'export const t = 1;\n');
  write(dir, 'src/session.js', "import { t } from './token.js';\nexport const s = t;\n");
  commit(dir, 'base', D1);
  write(dir, 'src/token.js', 'export const t = 2;\n');
  const reverted = commit(dir, 'change token', D2);
  git(dir, ['revert', '--no-edit', reverted], D3);
  backfill(dir);
  const fromTop = await smell(dir, ['src/session.js'], { now: NOW });
  assert.equal(fromTop.marks.length, 1);
  const fromSub = await smell(path.join(dir, 'src'), ['src/session.js'], { now: NOW });
  assert.deepEqual(fromSub.marks, fromTop.marks);
  assert.deepEqual(fromSub.gaps, []);
});

test('tidyStore leaves a newer Mirofy record byte for byte, in place, and does not count it', async () => {
  const { dir } = revertedRepo();
  const { path: file } = backfill(dir);
  const newer = ['{"v":2,"kind":"alarm","extra": [1, 2]}', '{"v":1,"kind":"occupied","path":"a.js",  "until":"x"}\r'];
  const [first, second] = fs.readFileSync(file, 'utf8').split('\n');
  fs.writeFileSync(file, `${first}\n${newer[0]}\n${second}\n${newer[1]}\n`);

  const gaps = (await smell(dir, ['a.js'], { now: NOW, spread: false })).gaps;
  assert.deepEqual(gaps, [{ line: 2, reason: 'a record from a newer Mirofy (kind or version unknown); left as is' }]);

  const untouched = fs.readFileSync(file);
  assert.deepEqual(tidyStore(dir, { now: '2026-11-10T00:00:00Z' }), { kept: 2, removed: 0, gaps: 0 });
  assert.deepEqual(fs.readFileSync(file), untouched);

  fs.appendFileSync(file, 'not json\n{"v":1,"kind":"alarm","source":"revert"}\n');
  assert.deepEqual(tidyStore(dir, { now: '2026-11-10T00:00:00Z' }), { kept: 2, removed: 0, gaps: 2 });
  assert.deepEqual(fs.readFileSync(file), untouched);

  assert.deepEqual(tidyStore(dir, { now: '2030-01-01T00:00:00Z' }), { kept: 0, removed: 2, gaps: 0 });
  assert.equal(fs.readFileSync(file, 'utf8'), `${newer[0]}\n${newer[1]}\n`);
});

test('the lock holds the writer nonce, and release leaves another writer\'s lock in place', () => {
  const { dir } = revertedRepo();
  const store = scentStorePath(dir);
  const lock = path.join(path.dirname(store), 'scent.lock');
  let mine = '';
  withLock(store, () => {
    mine = fs.readFileSync(lock, 'utf8');
    fs.rmSync(lock);
    fs.writeFileSync(lock, 'another writer');
  });
  assert.ok(mine.length >= 16);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'another writer');
  const old = new Date(Date.now() - 120000);
  fs.utimesSync(lock, old, old);
  withLock(store, () => assert.notEqual(fs.readFileSync(lock, 'utf8'), 'another writer'));
  assert.deepEqual(fs.readdirSync(path.dirname(lock)).filter((name) => name.startsWith('scent.lock')), []);
});
