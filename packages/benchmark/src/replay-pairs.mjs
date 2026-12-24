// Pairing of overlapping merged pull requests and the rework signal.
// Pure: no I/O, no clock. Every list that leaves here is sorted.

/**
 * @typedef {{ number: number, title: string, url: string, createdAt: string, mergedAt: string, baseRef: string, mergeCommitSha?: string | null }} PullRecord
 * @typedef {{ sha: string, authorDate: string, files: string[], merge: boolean }} CommitRecord
 * @typedef {{ earlier: PullRecord, later: PullRecord, key: string }} PullPair
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const FOLLOW_UP_DAYS = 7;

/** @param {string} iso */
const ms = (iso) => Date.parse(iso);

/** @param {string} a @param {string} b */
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Two merged pull requests overlap when each was opened before the other merged.
 * `earlier` is the one merged first (ties by lower number). Result is newest
 * first by the later merge time (ties by key) and capped to the most recent.
 * @param {PullRecord[]} pulls
 * @param {{ maxPairs?: number }} [options]
 * @returns {PullPair[]}
 */
export function overlappingPairs(pulls, { maxPairs = 40 } = {}) {
  /** @type {PullPair[]} */
  const pairs = [];
  for (let i = 0; i < pulls.length; i += 1) {
    for (let j = i + 1; j < pulls.length; j += 1) {
      const p = pulls[i];
      const q = pulls[j];
      if (!(ms(p.createdAt) < ms(q.mergedAt) && ms(q.createdAt) < ms(p.mergedAt))) continue;
      const pFirst = ms(p.mergedAt) < ms(q.mergedAt)
        || (ms(p.mergedAt) === ms(q.mergedAt) && p.number < q.number);
      const [earlier, later] = pFirst ? [p, q] : [q, p];
      pairs.push({ earlier, later, key: `${earlier.number}+${later.number}` });
    }
  }
  pairs.sort((a, b) => ms(b.later.mergedAt) - ms(a.later.mergedAt) || compareText(a.key, b.key));
  return pairs.slice(0, Math.max(0, maxPairs));
}

/**
 * @param {string[]} aFiles
 * @param {string[]} bFiles
 * @returns {string[]} sorted intersection
 */
export function sameFile(aFiles, bFiles) {
  const b = new Set(bFiles);
  return [...new Set(aFiles)].filter((f) => b.has(f)).sort(compareText);
}

/**
 * Ground truth A, neutral to both detectors.
 * A1: a non-merge commit on the later pull request, authored after the earlier
 *     one merged, touching a file the earlier one changed.
 * A2: a non-merge commit on the default branch within 7 days after the later
 *     one merged, touching a file from each side.
 * @param {{ earlierFiles: string[], laterFiles: string[], earlierMergedAt: string, laterMergedAt: string, laterCommits: CommitRecord[], mainCommits: CommitRecord[] }} input
 * @returns {{ reworked: boolean, a1: string[], a2: string[] }}
 */
export function reworkSignal({ earlierFiles, laterFiles, earlierMergedAt, laterMergedAt, laterCommits, mainCommits }) {
  const earlier = new Set(earlierFiles);
  const later = new Set(laterFiles);
  const earlierAt = ms(earlierMergedAt);
  const laterAt = ms(laterMergedAt);

  const once = (commits) => [...new Map(commits.map((c) => [c.sha, c])).values()];
  const a1 = once(laterCommits)
    .filter((c) => !c.merge && ms(c.authorDate) > earlierAt && c.files.some((f) => earlier.has(f)))
    .map((c) => c.sha);
  const a2 = once(mainCommits)
    .filter((c) => !c.merge
      && ms(c.authorDate) > laterAt
      && ms(c.authorDate) <= laterAt + FOLLOW_UP_DAYS * DAY_MS
      && c.files.some((f) => earlier.has(f))
      && c.files.some((f) => later.has(f)))
    .map((c) => c.sha);
  a1.sort(compareText);
  a2.sort(compareText);
  return { reworked: a1.length > 0 || a2.length > 0, a1, a2 };
}

/**
 * `unproven` is counted separately and is never a flag.
 * @param {string} verdict
 */
export function isLanesFlag(verdict) {
  return verdict === 'conflict' || verdict === 'breaks-together' || verdict === 'coupled';
}
