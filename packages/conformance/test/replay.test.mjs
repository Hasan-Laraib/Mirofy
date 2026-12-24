// Rows 7.9 and 7.10. Replay measures, on real pull-request history, what
// `mirofy lanes` flags beyond a same-file check. These are the pure parts:
// which pull requests pair up, and what counts as rework afterwards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlappingPairs, sameFile, reworkSignal, isLanesFlag } from '../../benchmark/src/replay-pairs.mjs';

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

  // A1: after the earlier merge and touching an earlier file.
  const hit = reworkSignal({ ...base, laterCommits: [commit('s2', '2026-01-06T00:00:00Z', ['a.js'])] });
  assert.deepEqual(hit, { reworked: true, a1: ['s2'], a2: [] });
  // Dated before the earlier merge: no. Merge commits: ignored. Other file: no.
  assert.equal(reworkSignal({ ...base, laterCommits: [commit('s1', '2026-01-04T00:00:00Z', ['a.js'])] }).reworked, false);
  assert.equal(reworkSignal({ ...base, laterCommits: [commit('s3', '2026-01-06T00:00:00Z', ['a.js'], true)] }).reworked, false);
  assert.equal(reworkSignal({ ...base, laterCommits: [commit('s4', '2026-01-06T00:00:00Z', ['x.js'])] }).reworked, false);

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
});
