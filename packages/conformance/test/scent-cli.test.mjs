// `mirofy scent`: backfill, tidy and --why, run as the installed command runs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MIROFY = path.join(ROOT, 'packages', 'core', 'bin', 'mirofy.mjs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-scent-cli-'));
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
const run = (cwd, args) => {
  const r = spawnSync(process.execPath, [MIROFY, 'scent', ...args], { cwd, encoding: 'utf8', env: GIT_ENV });
  return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
};
const write = (dir, name, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), text);
};
const commit = (dir, message, date) => {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message], date);
};
let counter = 0;
/** base, a change of a.js and b.js, then its revert; c.js imports a.js. */
const revertedRepo = () => {
  const dir = path.join(tmp, `repo-${counter += 1}`);
  fs.mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, 'a.js', 'export const a = 0;\n');
  write(dir, 'b.js', 'export const b = 0;\n');
  write(dir, 'c.js', "import { a } from './a.js';\nexport const c = a;\n");
  commit(dir, 'base', '2026-11-01T10:00:00Z');
  write(dir, 'a.js', 'export const a = 1;\n');
  write(dir, 'b.js', 'export const b = 1;\n');
  commit(dir, 'change both', '2026-11-02T10:00:00Z');
  git(dir, ['revert', '--no-edit', 'HEAD'], '2026-11-03T10:00:00Z');
  return dir;
};
const NOW = '2026-11-10T00:00:00Z';
const storeOf = (dir) => path.join(fs.realpathSync(dir), '.git', 'mirofy', 'scent.jsonl');
/** Every absolute spelling of the store that must never be printed. */
const leaks = (dir, text) => [storeOf(dir), storeOf(dir).replace(/\\/g, '/'), fs.realpathSync(tmp), tmp].some((p) => text.includes(p));

test('backfill adds the alarms, then finds them already stored', () => {
  const dir = revertedRepo();
  const first = run(dir, ['backfill']);
  assert.equal(first.status, 0, first.all);
  assert.match(first.out, /^scent backfill: added 2, already 0, gaps 0 \(<git-common-dir>\/mirofy\/scent\.jsonl\)$/m);
  const second = run(dir, ['backfill']);
  assert.match(second.out, /added 0, already 2, gaps 0/);
  assert.ok(!leaks(dir, first.all + second.all));
});

test('backfill --json carries counts, gaps and the store label', () => {
  const dir = revertedRepo();
  const r = run(dir, ['backfill', '--json']);
  assert.equal(r.status, 0, r.all);
  assert.deepEqual(JSON.parse(r.out), { added: 2, already: 0, gaps: [], store: '<git-common-dir>/mirofy/scent.jsonl' });
});

test('--why after backfill names the mark in text and in JSON', () => {
  const dir = revertedRepo();
  run(dir, ['backfill']);
  const text = run(dir, ['--why', 'a.js', '--now', NOW]);
  assert.equal(text.status, 0, text.all);
  const revert7 = git(dir, ['rev-parse', '--short=7', 'HEAD']).trim();
  const reverted7 = git(dir, ['rev-parse', '--short=7', 'HEAD~1']).trim();
  assert.ok(text.out.includes(`reverted in ${revert7} (reverts ${reverted7})`), text.out);
  assert.ok(text.out.split('\n').some((line) => /\balarm\b/.test(line) && line.includes('a.js')), text.out);
  const json = run(dir, ['--why', 'a.js', '--why', 'b.js', '--now', NOW, '--json']);
  assert.equal(json.status, 0, json.all);
  const parsed = JSON.parse(json.out);
  assert.deepEqual(parsed.marks.map((m) => m.path).sort(), ['a.js', 'b.js']);
  assert.equal(parsed.now, '2026-11-10T00:00:00.000Z');
  assert.ok(!leaks(dir, text.all + json.all));
});

test('--why with no marks is exit 0', () => {
  const dir = revertedRepo();
  const r = run(dir, ['--why', 'a.js', '--now', NOW]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /no marks on a\.js/);
});

test('the same --now gives the same bytes twice', () => {
  const dir = revertedRepo();
  run(dir, ['backfill']);
  const args = ['--why', 'a.js', '--why', 'c.js', '--now', NOW];
  assert.equal(run(dir, args).out, run(dir, args).out);
  assert.equal(run(dir, [...args, '--json']).out, run(dir, [...args, '--json']).out);
});

test('a mark reaches an importing file, and --no-spread turns that off', () => {
  const dir = revertedRepo();
  run(dir, ['backfill']);
  const spread = run(dir, ['--why', 'c.js', '--now', NOW, '--json']);
  assert.equal(spread.status, 0, spread.all);
  const marks = JSON.parse(spread.out).marks;
  assert.ok(marks.length > 0 && marks.every((m) => m.via && m.via.file === 'a.js'), spread.out);
  const flat = run(dir, ['--why', 'c.js', '--now', NOW, '--no-spread', '--json']);
  assert.deepEqual(JSON.parse(flat.out).marks, []);
});

test('--format markdown renders Markdown and exits 0', () => {
  const dir = revertedRepo();
  run(dir, ['backfill']);
  const r = run(dir, ['--why', 'a.js', '--now', NOW, '--format', 'markdown']);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, /`a\.js`/);
});

test('--format json equals --json', () => {
  const dir = revertedRepo();
  run(dir, ['backfill']);
  assert.equal(run(dir, ['--why', 'a.js', '--now', NOW, '--format', 'json']).out, run(dir, ['--why', 'a.js', '--now', NOW, '--json']).out);
});

test('--json with --format text conflicts: exit 2', () => {
  const dir = revertedRepo();
  const r = run(dir, ['--why', 'a.js', '--json', '--format', 'text']);
  assert.equal(r.status, 2);
  assert.match(r.err, /scent: --json and --format text ask for two outputs/);
});

test('tidy removes faded marks', () => {
  const dir = revertedRepo();
  run(dir, ['backfill']);
  const kept = run(dir, ['tidy', '--now', NOW]);
  assert.equal(kept.status, 0, kept.all);
  assert.match(kept.out, /^scent tidy: kept 2, removed 0, gaps 0$/m);
  const faded = run(dir, ['tidy', '--now', '2030-01-01T00:00:00Z', '--json']);
  assert.deepEqual(JSON.parse(faded.out), { kept: 0, removed: 2, gaps: 0, store: '<git-common-dir>/mirofy/scent.jsonl' });
  assert.ok(!leaks(dir, kept.all + faded.all));
});

test('usage errors exit 2', () => {
  const dir = revertedRepo();
  for (const args of [
    [], ['--bogus'], ['backfill', '--bogus'], ['tidy', '--why', 'a.js'], ['backfill', '--now', NOW], ['--why'],
    ['--why', 'a.js', '--now', 'tomorrow-ish'], ['tidy', '--now', 'nope'], ['--why', 'a.js', '--format', 'html'],
    ['--why', 'a.js', '--now', '2026-13-45T00:00:00Z'], ['backfill', 'one', 'two'], ['--why', 'a.js', '--since', '1.day'],
  ]) {
    const r = run(dir, args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.all}`);
  }
  const bad = run(dir, ['--why', 'a.js', '--now', 'tomorrow-ish']);
  assert.match(bad.err, /scent: --now must be an ISO time, not "tomorrow-ish"/);
  assert.match(run(dir, []).err, /Usage|mirofy scent/);
});

test('outside a repository every form exits 2 with a clear error', () => {
  const dir = path.join(tmp, 'plain');
  fs.mkdirSync(dir);
  for (const args of [['backfill'], ['tidy'], ['--why', 'a.js']]) {
    const r = run(dir, args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.all}`);
    assert.equal(r.out, '', 'nothing on stdout');
    assert.match(r.err, /not inside a git repository/);
  }
});

test('a held lock is exit 2 with the reason', () => {
  const dir = revertedRepo();
  const lock = path.join(path.dirname(storeOf(dir)), 'scent.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, '');
  const r = run(dir, ['backfill']);
  assert.equal(r.status, 2, r.all);
  assert.equal(r.out, '', 'nothing on stdout');
  assert.match(r.err, /^scent: another scent writer holds .*scent\.lock; try again/m);
  assert.ok(!fs.existsSync(storeOf(dir)), 'the held lock stopped the write');
  fs.rmSync(lock);
  assert.equal(run(dir, ['backfill']).status, 0);
  fs.writeFileSync(lock, '');
  const tidy = run(dir, ['tidy', '--now', NOW]);
  assert.equal(tidy.status, 2, tidy.all);
  assert.equal(tidy.out, '');
  assert.match(tidy.err, /another scent writer holds/);
});

test('--why from a linked worktree reads the shared store', () => {
  const dir = revertedRepo();
  run(dir, ['backfill']);
  const linked = path.join(tmp, 'linked');
  git(dir, ['worktree', 'add', '-q', '-b', 'side', linked]);
  const r = run(path.join(linked), ['--why', 'a.js', '--now', NOW, '--json']);
  assert.equal(r.status, 0, r.all);
  assert.equal(JSON.parse(r.out).marks.length, 1);
  const sub = path.join(linked, 'sub');
  fs.mkdirSync(sub);
  const fromSub = run(sub, ['--why', '../b.js', '--now', NOW, '--json']);
  assert.equal(JSON.parse(fromSub.out).marks.length, 1, fromSub.all);
  assert.ok(!leaks(dir, r.all + fromSub.all) && !r.all.includes(linked));
});

test('a directory argument names the repository, and an absolute --why inside it is converted', () => {
  const dir = revertedRepo();
  run(dir, ['backfill']);
  const r = run(tmp, ['--why', path.join(dir, 'a.js'), dir, '--now', NOW, '--json']);
  assert.equal(r.status, 0, r.all);
  assert.equal(JSON.parse(r.out).marks.length, 1);
});

test('a bad --since is exit 2 with a one-line reason, never a stack', () => {
  const dir = revertedRepo();
  for (const since of ['bad date', '2026-02-31', '']) {
    const r = run(dir, ['backfill', '--since', since]);
    assert.equal(r.status, 2, `${since}: ${r.all}`);
    assert.equal(r.out, '');
    assert.match(r.err, /^scent: --since/m);
    assert.ok(!r.err.includes('file:///') && !/^\s+at /m.test(r.err), r.err);
  }
});

test('--now takes ISO-8601 forms only', () => {
  const dir = revertedRepo();
  for (const now of ['2026-11-10', '2026-11-10T00:00Z', '2026-11-10T00:00:00Z', '2026-11-10T00:00:00.5Z', '2026-11-10T01:00:00+01:00']) {
    const r = run(dir, ['--why', 'a.js', '--now', now, '--json']);
    assert.equal(r.status, 0, `${now}: ${r.all}`);
  }
  for (const now of ['2026', '0', 'Nov 10 2026', '2026-11-10 00:00:00', '2026-11-10T25:00', '1e3', '']) {
    const r = run(dir, ['--why', 'a.js', '--now', now]);
    assert.equal(r.status, 2, `${JSON.stringify(now)}: ${r.all}`);
    assert.match(r.err, /scent: --now must be an ISO time/);
  }
});

test('control and bidi characters never reach stderr raw', () => {
  const dir = revertedRepo();
  const evil = 'x\u202e\u001b[31m\u0007y';
  const checks = [
    run(dir, [`--${evil}`]),
    run(dir, ['--why', 'a.js', '--format', evil]),
    run(dir, ['--why', 'a.js', '--now', evil]),
    run(dir, ['backfill', '--since', evil]),
    run(dir, ['backfill', path.join(tmp, `no-such-${evil}`)]),
  ];
  for (const r of checks) {
    assert.equal(r.status, 2, r.all);
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(r.err), JSON.stringify(r.err));
  }
  const missing = run(dir, ['backfill', 'no-such-dir']);
  assert.match(missing.err, /No such directory: "no-such-dir"/);
  assert.ok(!missing.err.includes(dir));
});

test('a directory named backfill or tidy is reached as ./backfill', () => {
  const parent = path.join(tmp, 'parent');
  const dir = path.join(parent, 'backfill');
  fs.mkdirSync(parent);
  fs.renameSync(revertedRepo(), dir);
  const r = run(parent, ['backfill', './backfill', '--json']);
  assert.equal(r.status, 0, r.all);
  assert.equal(JSON.parse(r.out).added, 2);
  const why = run(parent, ['--why', 'backfill/a.js', './backfill', '--now', NOW, '--json']);
  assert.equal(why.status, 0, why.all);
  assert.equal(JSON.parse(why.out).marks.length, 1);
});

test('--now with a time needs a zone; a date alone is UTC midnight', () => {
  const dir = revertedRepo();
  for (const now of ['2027-07-02T00:00', '2027-07-02T00:00:00', '2027-07-02T00:00:00.5']) {
    const r = run(dir, ['--why', 'a.js', '--now', now]);
    assert.equal(r.status, 2, `${now}: ${r.all}`);
    assert.match(r.err, /scent: --now must be an ISO time, not ".*"; a time needs a zone \(Z or ±HH:MM\)\./);
  }
  assert.equal(JSON.parse(run(dir, ['--why', 'a.js', '--now', '2026-11-10', '--json']).out).now, '2026-11-10T00:00:00.000Z');
});

test('--why from a subdirectory shows the mark through an import, as from the top', () => {
  const dir = path.join(tmp, 'subdir');
  fs.mkdirSync(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  write(dir, 'src/token.js', 'export const t = 1;\n');
  write(dir, 'src/session.js', "import { t } from './token.js';\nexport const s = t;\n");
  commit(dir, 'base', '2026-11-01T10:00:00Z');
  write(dir, 'src/token.js', 'export const t = 2;\n');
  commit(dir, 'change token', '2026-11-02T10:00:00Z');
  git(dir, ['revert', '--no-edit', 'HEAD'], '2026-11-03T10:00:00Z');
  run(dir, ['backfill']);
  const top = run(dir, ['--why', 'src/session.js', '--now', NOW]);
  assert.match(top.out, /through an import of src\/token\.js/);
  assert.equal(run(path.join(dir, 'src'), ['--why', 'session.js', '--now', NOW]).out, top.out);
  assert.equal(run(dir, ['--why', 'src/session.js', 'src', '--now', NOW]).out, top.out);
});
