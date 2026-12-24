// Rows 7.9 to 7.12. Replay measures, on real pull-request history, what
// `mirofy lanes` flags beyond a same-file check. The pure parts: which pull
// requests pair up, and what counts as rework afterwards (7.9, 7.10). Then the
// runner over one cloned repository (7.11, 7.12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { overlappingPairs, sameFile, reworkSignal, isLanesFlag } from '../../benchmark/src/replay-pairs.mjs';
import { replayRepository } from '../../benchmark/src/replay-run.mjs';
import { FIXTURE_NOW, makeReplayFixture } from './helpers/replay-fixture.mjs';

const pull = (number, createdAt, mergedAt) => ({
  number, title: `pr ${number}`, url: `https://example.test/pull/${number}`, createdAt, mergedAt, baseRef: 'main',
});

test('[7.9] overlapping merged pull requests pair only when their open intervals overlap, newest first, capped', () => {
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

  // Cap keeps the most recent pairs.
  const a = pull(10, '2026-03-01T00:00:00Z', '2026-03-10T00:00:00Z');
  const b = pull(11, '2026-03-02T00:00:00Z', '2026-03-11T00:00:00Z');
  const c = pull(12, '2026-03-03T00:00:00Z', '2026-03-12T00:00:00Z');
  assert.equal(overlappingPairs([a, b, c]).length, 3);
  const capped = overlappingPairs([a, b, c], { maxPairs: 1 });
  assert.equal(capped.length, 1);
  assert.equal(capped[0].later.number, 12);
  assert.equal(capped[0].key, '10+12');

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
  assert.deepEqual({ ...empty, defaultBranch: '' }, { slug: 'fixture/repo', defaultBranch: '', pulls: 0, pairs: [], skipped: [], errors: [], warnings: [] });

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
