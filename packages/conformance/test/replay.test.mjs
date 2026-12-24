// Rows 7.9 to 7.14. Replay measures, on real pull-request history, what
// `mirofy lanes` flags beyond a same-file check. The pure parts: which pull
// requests pair up, and what counts as rework afterwards (7.9, 7.10). Then the
// runner over one cloned repository (7.11, 7.12).
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { overlappingPairs, sameFile, reworkSignal, isLanesFlag } from '../../benchmark/src/replay-pairs.mjs';
import { summarise, renderMarkdown, renderHtml, reviewSheet } from '../../benchmark/src/replay-report.mjs';
import { replayRepository, listMergedPulls } from '../../benchmark/src/replay-run.mjs';
import { FIXTURE_NOW, makeReplayFixture } from './helpers/replay-fixture.mjs';

const pull = (number, createdAt, mergedAt) => ({
  number, title: `pr ${number}`, url: `https://example.test/pull/${number}`, createdAt, mergedAt, baseRef: 'main',
});

test('[7.9] overlapping merged pull requests pair only when their open intervals overlap, newest first, uncapped', () => {
  const one = pull(1, '2026-01-01T00:00:00Z', '2026-01-05T00:00:00Z');
  const two = pull(2, '2026-01-03T00:00:00Z', '2026-01-08T00:00:00Z');
  const three = pull(3, '2026-01-09T00:00:00Z', '2026-01-10T00:00:00Z');
  const pairs = overlappingPairs([three, two, one]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].key, '1+2');
  assert.equal(pairs[0].earlier.number, 1);
  assert.equal(pairs[0].later.number, 2);

  // Equal merge time: the lower number is the earlier one.
  const tieA = pull(7, '2026-02-01T00:00:00Z', '2026-02-05T00:00:00Z');
  const tieB = pull(5, '2026-02-02T00:00:00Z', '2026-02-05T00:00:00Z');
  assert.equal(overlappingPairs([tieA, tieB])[0].key, '5+7');

  // Touching is not overlapping: opened exactly when the other merged.
  const first = pull(20, '2026-04-01T00:00:00Z', '2026-04-05T00:00:00Z');
  const touching = pull(21, '2026-04-05T00:00:00Z', '2026-04-09T00:00:00Z');
  assert.equal(overlappingPairs([first, touching]).length, 0);

  // No cap: every overlapping pair comes back, newest first.
  const a = pull(10, '2026-03-01T00:00:00Z', '2026-03-10T00:00:00Z');
  const b = pull(11, '2026-03-02T00:00:00Z', '2026-03-11T00:00:00Z');
  const c = pull(12, '2026-03-03T00:00:00Z', '2026-03-12T00:00:00Z');
  assert.deepEqual(overlappingPairs([a, b, c]).map((p) => p.key), ['10+12', '11+12', '10+11']);

  assert.deepEqual(sameFile(['b.js', 'a.js', 'c.js'], ['c.js', 'a.js', 'z.js']), ['a.js', 'c.js']);
  assert.deepEqual(sameFile(['a.js'], ['b.js']), []);
  assert.equal(isLanesFlag('conflict'), true);
  assert.equal(isLanesFlag('breaks-together'), true);
  assert.equal(isLanesFlag('coupled'), true);
  assert.equal(isLanesFlag('unproven'), false);
  assert.equal(isLanesFlag('independent'), false);
});

test('[7.10] the rework signal counts later commits on shared files by author date, and follow-up fixes touching both within 7 days', () => {
  const commit = (sha, authorDate, files, merge = false) => ({ sha, authorDate, files, merge });
  const base = {
    earlierFiles: ['a.js'],
    laterFiles: ['b.js'],
    earlierMergedAt: '2026-01-05T00:00:00Z',
    laterMergedAt: '2026-01-10T00:00:00Z',
    laterCommits: [],
    mainCommits: [],
  };

  // A1: a commit dated exactly at the earlier merge does not count.
  assert.equal(reworkSignal({ ...base, laterCommits: [commit('s0', '2026-01-05T00:00:00Z', ['a.js'])] }).reworked, false);
  // A1: after the earlier merge and touching an earlier file.
  const hit = reworkSignal({ ...base, laterCommits: [commit('s2', '2026-01-06T00:00:00Z', ['a.js'])] });
  assert.deepEqual(hit, { reworked: true, a1: ['s2'], a2: [] });
  // Dated before the earlier merge: no. Merge commits: ignored. Other file: no.
  assert.equal(reworkSignal({ ...base, laterCommits: [commit('s1', '2026-01-04T00:00:00Z', ['a.js'])] }).reworked, false);
  assert.equal(reworkSignal({ ...base, laterCommits: [commit('s3', '2026-01-06T00:00:00Z', ['a.js'], true)] }).reworked, false);
  assert.equal(reworkSignal({ ...base, laterCommits: [commit('s4', '2026-01-06T00:00:00Z', ['x.js'])] }).reworked, false);

  // A2: day 7 counts; a commit at or before the later merge does not.
  assert.deepEqual(reworkSignal({ ...base, mainCommits: [commit('f7', '2026-01-17T00:00:00Z', ['a.js', 'b.js'])] }).a2, ['f7']);
  assert.equal(reworkSignal({ ...base, mainCommits: [commit('f0', '2026-01-10T00:00:00Z', ['a.js', 'b.js'])] }).reworked, false);
  assert.equal(reworkSignal({ ...base, mainCommits: [commit('fb', '2026-01-09T00:00:00Z', ['a.js', 'b.js'])] }).reworked, false);
  // A2: day 6 yes, day 8 no, needs a file from each side.
  const day6 = reworkSignal({ ...base, mainCommits: [commit('f6', '2026-01-16T00:00:00Z', ['a.js', 'b.js'])] });
  assert.deepEqual(day6, { reworked: true, a1: [], a2: ['f6'] });
  assert.equal(reworkSignal({ ...base, mainCommits: [commit('f8', '2026-01-18T00:00:00Z', ['a.js', 'b.js'])] }).reworked, false);
  assert.equal(reworkSignal({ ...base, mainCommits: [commit('oa', '2026-01-12T00:00:00Z', ['a.js'])] }).reworked, false);
  assert.equal(reworkSignal({ ...base, mainCommits: [commit('ob', '2026-01-12T00:00:00Z', ['b.js'])] }).reworked, false);
  assert.equal(reworkSignal({ ...base, mainCommits: [commit('mg', '2026-01-12T00:00:00Z', ['a.js', 'b.js'], true)] }).reworked, false);

  // Shas come back sorted.
  const many = reworkSignal({
    ...base,
    laterCommits: [commit('zz', '2026-01-06T00:00:00Z', ['a.js']), commit('aa', '2026-01-07T00:00:00Z', ['a.js'])],
  });
  assert.deepEqual(many.a1, ['aa', 'zz']);

  // A repeated sha is one commit.
  const repeated = reworkSignal({
    ...base,
    laterCommits: [commit('dup', '2026-01-06T00:00:00Z', ['a.js']), commit('dup', '2026-01-06T00:00:00Z', ['a.js'])],
    mainCommits: [commit('fx', '2026-01-12T00:00:00Z', ['a.js', 'b.js']), commit('fx', '2026-01-12T00:00:00Z', ['a.js', 'b.js'])],
  });
  assert.deepEqual(repeated, { reworked: true, a1: ['dup'], a2: ['fx'] });
});

/** Run with every directory the runner creates recorded, so removal can be checked. */
async function withRecordedTempDirs(fn) {
  const made = [];
  const original = fs.mkdtempSync;
  fs.mkdtempSync = /** @type {typeof fs.mkdtempSync} */ (/** @type {unknown} */ ((prefix, options) => {
    const dir = original(prefix, options);
    made.push(String(dir));
    return dir;
  }));
  try {
    return { value: await fn(), made };
  } finally {
    fs.mkdtempSync = original;
  }
}

test('[7.11] replay rebuilds each overlapping pair from a cloned repository and reports Lanes beside the same-file check', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fixture = makeReplayFixture(tmp);
  const { value: result, made } = await withRecordedTempDirs(() => replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => fixture.pulls,
    fetchHead: fixture.fetchHead, now: FIXTURE_NOW,
  }));
  assert.equal(result.defaultBranch, 'main');
  assert.equal(result.pulls, 6);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.pairs.map((p) => p.key).sort(), ['1+2', '3+4', '5+6']);

  const same = result.pairs.find((p) => p.key === '1+2');
  assert.deepEqual(same.sameFile, ['shared.js']);
  assert.deepEqual(same.earlier, { number: 1, url: 'https://example.test/pull/1' });
  assert.equal(same.rework.reworked, true);
  assert.equal(same.rework.a1.length, 1);
  assert.equal(same.rework.a2.length, 1);

  const coupled = result.pairs.find((p) => p.key === '3+4');
  assert.deepEqual(coupled.sameFile, []);
  assert.equal(coupled.lanes.verdict, 'coupled');
  assert.ok(coupled.lanes.coupling >= 1);
  assert.deepEqual(coupled.lanes.conflicts, []);
  assert.equal(coupled.rework.reworked, false);

  // Merged by merge commit, the later one having merged main into itself: both sides still show their own
  // changes, and the later side is replayed at the commit it had before the earlier one merged.
  const merged = result.pairs.find((p) => p.key === '5+6');
  assert.deepEqual(merged.sameFile, ['x.js']);
  assert.equal(merged.rework.reworked, false);
  const preMerge = fixture.shas.pr6Before;
  assert.equal(merged.replayedAt.later, preMerge);
  assert.notEqual(merged.replayedAt.later, fixture.shas.pr6Head);
  assert.equal(merged.replayedAt.earlier, fixture.shas.pr5Head);
  assert.ok(['independent', 'coupled', 'conflict', 'breaks-together', 'unproven'].includes(merged.lanes.verdict));

  assert.ok(made.length >= 1);
  for (const dir of made) assert.equal(fs.existsSync(dir), false, `${dir} should have been removed`);
});

test('[7.12] a pull request whose head cannot be fetched is skipped with its reason and the run goes on', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fixture = makeReplayFixture(tmp);
  const { value: result, made } = await withRecordedTempDirs(() => replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => fixture.pulls, now: FIXTURE_NOW,
    fetchHead: (dir, number) => (number === 2 ? null : fixture.fetchHead(dir, number)),
  }));
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].key, '1+2');
  assert.match(result.skipped[0].reason, /#2/);
  assert.deepEqual(result.pairs.map((p) => p.key).sort(), ['3+4', '5+6']);
  assert.deepEqual(result.errors, []);
  for (const dir of made) assert.equal(fs.existsSync(dir), false);

  // A fetch that throws is also a skip, and a repository with no pulls has zero pairs.
  const thrown = await replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => fixture.pulls, now: FIXTURE_NOW,
    fetchHead: () => { throw new Error('boom'); },
  });
  assert.equal(thrown.pairs.length, 0);
  assert.equal(thrown.skipped.length, 3);
  const empty = await replayRepository({ slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => [], now: FIXTURE_NOW });
  assert.deepEqual({ ...empty, defaultBranch: '' }, { slug: 'fixture/repo', defaultBranch: '', pulls: 0, otherBase: 0, attempted: 0, pairs: [], skipped: [], errors: [], warnings: [] });

  // A Lanes failure for one pair is an error entry; the other pair still runs.
  const broken = await replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => fixture.pulls, now: FIXTURE_NOW,
    fetchHead: (dir, number) => (number === 1 ? 'refs/mirofy/tmp/no-such-ref' : fixture.fetchHead(dir, number)),
  });
  assert.deepEqual(broken.errors.map((e) => e.key), ['1+2']);
  assert.deepEqual(broken.pairs.map((p) => p.key).sort(), ['3+4', '5+6']);

  // The later pull request had no commit yet when the earlier one merged: skipped, with that reason.
  const early = fixture.pulls.map((p) => (p.number === 3 ? { ...p, mergedAt: '2026-03-11T06:00:00Z' }
    : p.number === 4 ? { ...p, createdAt: '2026-03-10T12:00:00Z' } : p));
  const none = await replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => early, now: FIXTURE_NOW, fetchHead: fixture.fetchHead,
  });
  assert.deepEqual(none.skipped, [{ key: '3+4', reason: 'later pull request had no commits before the earlier one merged' }]);

  // A head already in the default branch has no base to diff from: skipped, not an empty result.
  const inMain = await replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => fixture.pulls, now: FIXTURE_NOW,
    fetchHead: (dir, number) => (number === 3 ? 'refs/remotes/origin/main' : fixture.fetchHead(dir, number)),
  });
  assert.deepEqual(inMain.skipped, [{ key: '3+4', reason: 'no base: head 3 is already in the default branch' }]);
});

test('replay fills its sample from the newest pairs it can replay', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fixture = makeReplayFixture(tmp);
  const run = (maxPairs, fetchHead) => replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => fixture.pulls, now: FIXTURE_NOW, maxPairs, fetchHead,
  });
  // The newest pair (5+6) cannot be replayed: the sample of one comes from the next one back.
  const one = await run(1, (dir, number) => (number === 6 ? null : fixture.fetchHead(dir, number)));
  assert.deepEqual(one.pairs.map((p) => p.key), ['3+4']);
  assert.deepEqual(one.skipped.map((s) => s.key), ['5+6']);
  assert.equal(one.attempted, 2);
  // Without trouble, one replayed pair means one attempt.
  const plain = await run(1, fixture.fetchHead);
  assert.deepEqual(plain.pairs.map((p) => p.key), ['5+6']);
  assert.equal(plain.attempted, 1);
  // Attempts stop at 4 * maxPairs: nothing replayable, three pairs exist, maxPairs 1 tries four at most.
  const none = await run(1, () => null);
  assert.equal(none.pairs.length, 0);
  assert.equal(none.attempted, 3);
  assert.equal(none.skipped.length, 3);
});

test('a squash commit of either pull request is not counted as follow-up work', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fixture = makeReplayFixture(tmp);
  const run = (pulls) => replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => pulls, now: FIXTURE_NOW, fetchHead: fixture.fetchHead,
  });
  const before = await run(fixture.pulls);
  assert.equal(before.pairs.find((p) => p.key === '1+2').rework.a2.length, 1);
  const squashed = await run(fixture.pulls.map((p) => (p.number === 2 ? { ...p, mergeCommitSha: fixture.shas.reconcile } : p)));
  assert.deepEqual(squashed.pairs.find((p) => p.key === '1+2').rework.a2, []);
});

test('merged pull requests are listed page by page and paging stops early', async () => {
  const raw = (n, mergedAt, updatedAt) => ({
    number: n, title: `t${n}`, html_url: `https://example.test/pull/${n}`, created_at: '2026-01-01T00:00:00Z',
    merged_at: mergedAt, updated_at: updatedAt, base: { ref: 'main' }, merge_commit_sha: `sha${n}`,
  });
  const pages = [
    [raw(4, '2026-03-04T00:00:00Z', '2026-03-04T00:00:00Z'), raw(3, null, '2026-03-03T00:00:00Z')],
    [raw(2, '2026-03-02T00:00:00Z', '2026-03-02T00:00:00Z'), raw(1, '2025-01-01T00:00:00Z', '2025-12-01T00:00:00Z')],
    [raw(9, '2026-03-09T00:00:00Z', '2026-03-09T00:00:00Z')],
  ];
  const asked = [];
  const fetchPage = (slug, page) => { asked.push(page); return pages[page - 1] ?? []; };
  const got = await listMergedPulls('o/r', '2026-01-01T00:00:00.000Z', fetchPage);
  assert.deepEqual(got.map((p) => p.number), [2, 4]);
  assert.equal(got[0].mergeCommitSha, 'sha2');
  assert.equal(got[0].baseRef, 'main');
  assert.deepEqual(asked, [1, 2], 'stops after the page whose last item predates the window');

  // An empty page also stops it.
  const askedEmpty = [];
  await listMergedPulls('o/r', '2020-01-01T00:00:00.000Z', (slug, page) => { askedEmpty.push(page); return pages[page - 1]?.slice(0, 1) ?? []; });
  assert.deepEqual(askedEmpty, [1, 2, 3, 4]);
});

test('the replay script refuses a test field and prints its usage', () => {
  const script = fileURLToPath(new URL('../../../scripts/replay.mjs', import.meta.url));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-test-'));
  try {
    const repos = path.join(tmp, 'repos.json');
    fs.writeFileSync(repos, JSON.stringify({ repositories: [{ slug: 'o/r', test: 'npm test' }] }));
    const refused = spawnSync(process.execPath, [script, '--repos', repos, '--out', path.join(tmp, 'out')], { encoding: 'utf8' });
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /running a project's tests in replay is not enabled; remove the test field from o\/r/);
    assert.equal(fs.existsSync(path.join(tmp, 'out')), false);
    const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /usage: node scripts\/replay\.mjs/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const pairResult = (key, { files = [], verdict = 'independent', reworked = false } = {}) => ({
  key,
  earlier: { number: Number(key.split('+')[0]), url: `https://example.test/pull/${key.split('+')[0]}` },
  later: { number: Number(key.split('+')[1]), url: `https://example.test/pull/${key.split('+')[1]}` },
  sameFile: files,
  lanes: { verdict, coupling: verdict === 'coupled' ? 1 : 0, conflicts: [], unproven: 0 },
  rework: { reworked, a1: reworked ? ['aa'] : [], a2: [] },
  replayedAt: { earlier: `e${key}`.padEnd(40, '0'), later: `l${key}`.padEnd(40, '0') },
});
const repo = (slug, pairs, extra = {}) => ({ slug, defaultBranch: 'main', pulls: 9, pairs, skipped: [], errors: [], warnings: [], ...extra });
const handBuilt = () => [
  repo('b/two', [pairResult('1+2'), pairResult('3+4', { verdict: 'unproven' })], { skipped: [{ key: '9+10', reason: 'x' }], errors: [{ key: '11+12', message: 'y' }] }),
  repo('a/one', [
    pairResult('1+2', { files: ['s.js'], reworked: true }),
    pairResult('3+4', { verdict: 'coupled', reworked: true }),
    pairResult('5+6', { verdict: 'conflict' }),
    pairResult('7+8', { files: ['t.js'], verdict: 'coupled' }),
  ]),
  { slug: 'c/broken', error: 'clone failed' },
];

test('[7.13] the replay summary counts what Lanes flags beyond the same-file check and what was reworked, with no score', () => {
  const results = handBuilt();
  const summary = summarise(results);
  assert.equal(summary.proof, 'not run');
  assert.equal(summary.repositoriesFailed, 1);
  assert.deepEqual(summary.repositories.map((r) => r.slug), ['a/one', 'b/two', 'c/broken']);
  assert.deepEqual(summary.repositories[0], {
    slug: 'a/one', pulls: 9, pairs: 4, otherBase: 0, attempted: 4, skipped: 0, errors: 0, sameFileFlags: 2, lanesFlags: 3, lanesOnlyFlags: 2, unproven: 0,
    reworked: 2, reworkedCaughtBySameFile: 1, reworkedCaughtByLanes: 1, reworkedCaughtOnlyByLanes: 1,
    flaggedBySameFileAndReworked: 1, flaggedByLanesAndReworked: 1, reworkedSameFileLanesUnproven: 0,
  });
  assert.equal(/** @type {any} */ (summary.repositories[1]).unproven, 1);
  assert.equal(/** @type {any} */ (summary.repositories[1]).lanesFlags, 0);
  assert.deepEqual(summary.repositories[2], { slug: 'c/broken', error: 'clone failed' });
  assert.deepEqual(summary.total, {
    pairs: 6, otherBase: 0, attempted: 8, skipped: 1, errors: 1, sameFileFlags: 2, lanesFlags: 3, lanesOnlyFlags: 2, unproven: 1, reworked: 2,
    reworkedCaughtBySameFile: 1, reworkedCaughtByLanes: 1, reworkedCaughtOnlyByLanes: 1,
    flaggedBySameFileAndReworked: 1, flaggedByLanesAndReworked: 1, reworkedSameFileLanesUnproven: 0,
  });
  assert.equal(summarise(results).proof, 'not run');
  assert.match(renderMarkdown(summary, results, { ranAt: 'x', months: 6 }), /Ground truth B \(tests\): not run/);

  const meta = { ranAt: '2026-03-20T00:00:00.000Z', months: 6 };
  const md = renderMarkdown(summary, results, meta);
  assert.ok(!md.includes('%'), 'no percentage');
  assert.ok(!/score/i.test(md), 'no score');
  assert.match(md, /Lanes flagged 2 pairs that a same-file check missed; 1 of those 2 were reworked\./);
  assert.equal(md, renderMarkdown(summary, results, meta));
  const html = renderHtml(summary, results, meta);
  assert.ok(!html.includes('%'));
  assert.ok(!/score/i.test(html));

  // The hand-review sheet lists flagged pairs only, in repository then key order, every k-th past 30.
  const sheet = reviewSheet(results);
  assert.deepEqual(sheet.map((s) => `${s.slug} ${s.pair.key}`), ['a/one 1+2', 'a/one 3+4', 'a/one 5+6', 'a/one 7+8']);
  const many = [repo('m/many', Array.from({ length: 70 }, (_, i) => pairResult(`${String(i).padStart(3, '0')}+x`, { files: ['f.js'] })))];
  const picked = reviewSheet(many);
  assert.ok(picked.length <= 30);
  assert.equal(picked[0].pair.key, '000+x');
  assert.equal(picked[1].pair.key, '003+x');
});

test('[7.14] the replay report names its window, its repositories and the bias of its ground truth', () => {
  const results = handBuilt();
  const summary = summarise(results);
  const meta = { ranAt: '2026-03-20T00:00:00.000Z', months: 6 };
  const md = renderMarkdown(summary, results, meta);
  for (const slug of ['a/one', 'b/two', 'c/broken']) assert.ok(md.includes(slug), slug);
  assert.match(md, /last 6 months/);
  assert.match(md, /2026-03-20/);
  assert.match(md, /A1 is built from shared files\. A shared file makes a pair at least `coupled`, so A1 credits both detectors whenever Lanes is not `unproven`; only A2 can separate them\./);
  assert.ok(!md.includes('favours the same-file check'));
  assert.match(md, /A2 dates default-branch commits by commit date, over all commits reachable from the default branch, so "within 7 days" is approximate for commits that arrived through a merge commit\./);
  assert.match(md, /merged the default branch into itself, its changes are counted from that merge-in onward/);
  // Every sheet row cites both pull-request URLs and the replayed shas.
  assert.ok(md.includes('https://example.test/pull/5') && md.includes('https://example.test/pull/6'));
  assert.ok(md.includes('`' + 'e5+6'.padEnd(40, '0') + '`') && md.includes('`' + 'l5+6'.padEnd(40, '0') + '`'));
  const html = renderHtml(summary, results, meta);
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('href="https://example.test/pull/7"'));
  assert.ok(html.includes('a/one') && html.includes('failed: clone failed'));
});

test('the report escapes what it prints and links only https addresses', () => {
  const bad = pairResult('1+2', { files: ['a<b.js'], verdict: 'coupled' });
  bad.earlier.url = 'javascript:alert(1)';
  bad.later.url = 'https://example.test/pull/2\nx|y';
  const results = [repo('o/r', [bad])];
  const meta = { ranAt: 'x', months: 6 };
  const md = renderMarkdown(summarise(results), results, meta);
  const row = md.split('\n').find((l) => l.includes('javascript:'));
  assert.ok(row && row.includes('`a<b.js`') && row.includes('2 x\\|y'));
  const html = renderHtml(summarise(results), results, meta);
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(html.includes('javascript:alert(1)'));
  assert.ok(html.includes('href="https://example.test/pull/2'));
  assert.match(md, /merged by rebase, only its last rebased commit is excluded/);
});

test('[7.15] the report lists each reworked pair with its evidence, counts same-file reworked pairs Lanes left unproven, and groups skips per repository', () => {
  const full = (c) => c.repeat(40);
  const results = [
    repo('z/last', [pairResult('1+2')], { skipped: [{ key: '3+4', reason: 'head of #3 could not be fetched' }, { key: '5+6', reason: 'head of #5 and #6 could not be fetched' }, { key: '7+8', reason: 'later pull request had no commits before the earlier one merged' }] }),
    repo('a/first', [
      { ...pairResult('1+2', { files: ['src/a.js', 'we`ird|[x].js'], verdict: 'unproven', reworked: true }), rework: { reworked: true, a1: [full('a')], a2: [full('b'), full('c')] } },
      pairResult('3+4', { verdict: 'coupled', reworked: true }),
      pairResult('5+6', { verdict: 'coupled' }),
      pairResult('7+8', { verdict: 'conflict' }),
    ]),
  ];
  const summary = summarise(results);
  assert.equal(summary.total.reworked, 2);
  assert.equal(summary.total.reworkedSameFileLanesUnproven, 1);
  assert.equal(summary.total.lanesOnlyFlags, 3);
  assert.equal(summary.total.reworkedCaughtOnlyByLanes, 1);
  const meta = { ranAt: '2026-03-20T00:00:00.000Z', months: 6 };
  const md = renderMarkdown(summary, results, meta);
  assert.match(md, /Lanes flagged 3 pairs that a same-file check missed; 1 of those 3 were reworked\. 2 of those 3 were not reworked\./);
  assert.match(md, /1 reworked pairs were flagged by the same-file check while Lanes left them unproven/);
  assert.ok(md.includes('Reworked, same-file flagged, Lanes unproven'));
  const section = md.slice(md.indexOf('## Reworked pairs'), md.indexOf('## Skipped pairs'));
  const rows = section.split('\n').filter((l) => l.startsWith('| a/first'));
  assert.equal(rows.length, 2);
  assert.ok(rows[0].includes('https://example.test/pull/1') && rows[0].includes('https://example.test/pull/2'));
  assert.ok(rows[0].includes('`src/a.js`') && rows[0].includes('``we`ird\\|[x].js``'), rows[0]);
  assert.ok(rows[0].includes(`\`${full('a')}\``) && rows[0].includes(`\`${full('b')}\`, \`${full('c')}\``));
  assert.ok(rows[0].includes('| unproven |'));
  assert.ok(section.includes('a/first') && !section.includes('| z/last'));
  assert.match(md, /- z\/last\n {2}- 1 x head of #N and #N could not be fetched\n {2}- 1 x head of #N could not be fetched/);
  assert.ok(md.includes('  - 1 x later pull request had no commits before the earlier one merged'));
  assert.ok(md.includes('Pairs that could be replayed are not a random sample, because a project that rebases pull requests contributes only the pairs that were not rebased.'));
  const html = renderHtml(summary, results, meta);
  assert.ok(html.includes('<h2>Reworked pairs</h2>'));
  assert.ok(html.includes(`<code>${full('b')}</code>, <code>${full('c')}</code>`));
  assert.ok(html.includes('href="https://example.test/pull/1"'));
});

test('[7.15] the Markdown report escapes brackets, backticks and ampersands in prose cells', () => {
  const bad = pairResult('1+2', { files: ['a.js'], verdict: 'coupled' });
  bad.later.url = 'https://example.test/[x](y)&`z`';
  const results = [repo('o/r&[s]', [bad])];
  const md = renderMarkdown(summarise(results), results, { ranAt: 'x', months: 6 });
  const row = md.split('\n').find((l) => l.includes('example.test/pull/1'));
  assert.ok(row.includes('\\[x\\](y)&amp;\\`z\\`'), row);
  assert.ok(row.startsWith('| o/r&amp;\\[s\\] |'), row);
});

test('[7.16] only pull requests that merged into the default branch are paired; the others are counted per repository', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fixture = makeReplayFixture(tmp);
  const pulls = fixture.pulls.map((p) => (p.number === 4 ? { ...p, baseRef: 'release' } : p));
  const result = await replayRepository({
    slug: 'fixture/repo', cloneUrl: fixture.url, listPulls: async () => pulls, fetchHead: fixture.fetchHead, now: FIXTURE_NOW,
  });
  assert.equal(result.pulls, 6);
  assert.equal(result.otherBase, 1);
  assert.deepEqual(result.pairs.map((p) => p.key).sort(), ['1+2', '5+6']);
  assert.deepEqual(result.skipped, []);
  const summary = summarise([result]);
  assert.equal(summary.total.otherBase, 1);
  assert.ok(renderMarkdown(summary, [result], { ranAt: 'x', months: 6 }).includes('Not on the default branch'));
});

test('[7.17] --render-only rebuilds the reports from a saved results file offline, and still refuses a test field', () => {
  const script = fileURLToPath(new URL('../../../scripts/replay.mjs', import.meta.url));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-test-'));
  try {
    const repos = [repo('o/r', [pairResult('1+2', { files: ['a.js'], verdict: 'coupled', reworked: true })])];
    const saved = path.join(tmp, 'results.json');
    fs.writeFileSync(saved, JSON.stringify({ ranAt: '2026-03-20T00:00:00.000Z', months: 6, repositories: repos }));
    const docs = path.join(tmp, 'docs', 'replay.md');
    const out = path.join(tmp, 'out');
    // An environment with no gh on the path: nothing may need it.
    const env = { ...process.env, PATH: path.dirname(process.execPath) };
    const run = spawnSync(process.execPath, [script, '--render-only', saved, '--out', out, '--docs', docs], { encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stderr);
    assert.match(fs.readFileSync(docs, 'utf8'), /## Reworked pairs/);
    assert.match(fs.readFileSync(path.join(out, 'report.html'), 'utf8'), /<h2>Reworked pairs<\/h2>/);
    assert.equal(fs.existsSync(path.join(out, 'results.json')), false);

    const withTest = path.join(tmp, 'repos.json');
    fs.writeFileSync(withTest, JSON.stringify({ repositories: [{ slug: 'o/r', test: 'npm test' }] }));
    const refused = spawnSync(process.execPath, [script, '--render-only', saved, '--repos', withTest, '--out', path.join(tmp, 'out2'), '--docs', path.join(tmp, 'x.md')], { encoding: 'utf8', env });
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /remove the test field from o\/r/);
    assert.equal(fs.existsSync(path.join(tmp, 'out2')), false);

    const tainted = path.join(tmp, 'tainted.json');
    fs.writeFileSync(tainted, JSON.stringify({ ranAt: 'x', months: 6, repositories: [{ ...repos[0], test: 'npm test' }] }));
    const refusedSaved = spawnSync(process.execPath, [script, '--render-only', tainted, '--out', path.join(tmp, 'out3'), '--docs', path.join(tmp, 'y.md')], { encoding: 'utf8', env });
    assert.equal(refusedSaved.status, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('[7.18] the Markdown report escapes a backslash before anything else, so it cannot cancel another escape', () => {
  const bad = pairResult('1+2', { files: ['a.js'], verdict: 'coupled' });
  bad.later.url = 'https://example.test/a\\|b';
  const results = [repo('o/r', [bad])];
  const md = renderMarkdown(summarise(results), results, { ranAt: 'x', months: 6 });
  const row = md.split('\n').find((l) => l.includes('example.test/pull/1'));
  assert.ok(row.includes('a\\\\\\|b'), row);
});
