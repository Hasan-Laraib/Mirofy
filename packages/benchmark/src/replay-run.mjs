// Replay over one repository: clone it, fetch each merged pull request's head,
// run `mirofy lanes` on every overlapping pair, and read the rework signal from
// the real history. Every scratch clone is removed on success, failure and
// interruption. No shell is involved: git is always called with argument arrays.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { lanesForRepository } from '../../explain/src/lanes-repo.mjs';
import { onInterrupt } from '../../explain/src/git-history.mjs';
import { overlappingPairs, sameFile, reworkSignal } from './replay-pairs.mjs';

const REC = '\u001e';
const FLD = '\u001f';

/** @param {string} a @param {string} b */
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.quotepath=off', ...args], {
    cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024 * 1024,
  });
}

/** Default head fetch: GitHub's pull/<n>/head into a private ref; null when it cannot be had. */
export function fetchPullHead(dir, number) {
  const ref = `refs/mirofy/tmp/pr-${number}`;
  try {
    git(dir, ['fetch', '--quiet', 'origin', `+pull/${number}/head:${ref}`]);
    return ref;
  } catch {
    return null;
  }
}

/** @param {string} message */
const firstLine = (message) => String(message).trim().split('\n').find((l) => l.trim()) ?? 'unknown error';

/**
 * Parse `git log --format=<REC>%H<FLD>%<date><FLD>%P --name-only` output.
 * Dedupes by sha; a commit with more than one parent is marked as a merge.
 * @param {string} out
 */
function parseLog(out) {
  const seen = new Map();
  for (const chunk of out.split(REC)) {
    if (!chunk.trim()) continue;
    const nl = chunk.indexOf('\n');
    const header = nl === -1 ? chunk : chunk.slice(0, nl);
    const [sha, authorDate, parents = ''] = header.split(FLD);
    if (seen.has(sha)) continue;
    const files = (nl === -1 ? '' : chunk.slice(nl + 1)).split('\n').map((f) => f.trim()).filter(Boolean).sort(compareText);
    seen.set(sha, { sha, authorDate, files, merge: parents.trim().split(/\s+/).filter(Boolean).length > 1 });
  }
  return [...seen.values()];
}

/**
 * @param {{ slug: string, cloneUrl: string, listPulls: (slug: string, sinceIso: string) => Promise<import('./replay-pairs.mjs').PullRecord[]>,
 *   fetchHead?: (dir: string, number: number) => string | null, months?: number, maxPairs?: number, now?: Date }} options
 */
export async function replayRepository({
  slug, cloneUrl, listPulls, fetchHead = fetchPullHead, months = 6, maxPairs = 40, now = new Date(),
}) {
  const result = { slug, defaultBranch: '', pulls: 0, otherBase: 0, attempted: 0, pairs: [], skipped: [], errors: [], warnings: [] };
  const since = new Date(now.getTime());
  since.setUTCMonth(since.getUTCMonth() - months);
  const sinceIso = since.toISOString();

  const pulls = await listPulls(slug, sinceIso);
  result.pulls = pulls.length;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-'));
  // Never throws: a scanner can hold a file for a moment on Windows. What could not be removed is a warning.
  const remove = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      result.warnings.push(`could not remove scratch clone ${dir}: ${firstLine(error instanceof Error ? error.message : error)}`);
    }
  };
  const unhook = onInterrupt(remove);
  try {
    git(dir, ['clone', '--quiet', '--no-tags', cloneUrl, '.']);
    const defaultBranch = git(dir, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).trim().replace(/^origin\//, '');
    result.defaultBranch = defaultBranch;
    const base = `origin/${defaultBranch}`;
    // Only pull requests that merged into the default branch are paired: the replay measures
    // against that branch, so one that targeted another branch is counted, not replayed.
    const onDefault = pulls.filter((p) => p.baseRef === defaultBranch);
    result.otherBase = pulls.length - onDefault.length;
    const pairs = overlappingPairs(onDefault);
    if (!pairs.length) return result;

    // One head per pull request, fetched at most once.
    const heads = new Map();
    const headOf = (number) => {
      if (!heads.has(number)) {
        let ref = null;
        try { ref = fetchHead(dir, number); } catch { ref = null; }
        heads.set(number, ref);
      }
      return heads.get(number);
    };
    const rev = (ref) => {
      try { return git(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() || null; } catch { return null; }
    };
    /** Where the pull request forked: from the parent of its merge commit when we have it, else from the default branch tip. */
    const forkPoint = (pull, ref) => {
      const head = rev(ref);
      const parent = pull.mergeCommitSha ? rev(`${pull.mergeCommitSha}^1`) : null;
      const mb = git(dir, ['merge-base', parent ?? base, ref]).trim();
      if (!mb || mb === head) return { reason: `no base: head ${pull.number} is already in the default branch` };
      return { mergeBase: mb, head };
    };
    const filesCache = new Map();
    const filesBetween = (from, to) => {
      const k = `${from}..${to}`;
      if (!filesCache.has(k)) {
        const names = git(dir, ['diff', '--name-only', '--no-renames', from, to]).split('\n').map((f) => f.trim()).filter(Boolean);
        filesCache.set(k, [...new Set(names)].sort(compareText));
      }
      return filesCache.get(k);
    };

    // The default branch over the window, once. A2 asks when a fix *landed*, so
    // it uses the commit date there, carried in the `authorDate` field that
    // reworkSignal reads (author dates on rebased or cherry-picked
    // commits can predate the merge they follow); A1 asks when work was *done*
    // on the pull request, so it uses author dates.
    const mainCommits = parseLog(git(dir, ['log', base, `--since=${sinceIso}`, '--no-renames',
      `--format=${REC}%H${FLD}%cI${FLD}%P`, '--name-only']));

    // Walk newest first until maxPairs were replayed; errors and skips count as attempted only.
    const maxAttempts = 4 * maxPairs;
    for (const pair of pairs) {
      if (result.pairs.length >= maxPairs || result.attempted >= maxAttempts) break;
      result.attempted += 1;
      const { earlier, later, key } = pair;
      const eRef = headOf(earlier.number);
      const lRef = headOf(later.number);
      if (!eRef || !lRef) {
        const missing = [!eRef ? earlier.number : null, !lRef ? later.number : null].filter((n) => n !== null).map((n) => `#${n}`);
        result.skipped.push({ key, reason: `head of ${missing.join(' and ')} could not be fetched` });
        continue;
      }
      try {
        const e = forkPoint(earlier, eRef);
        const l = forkPoint(later, lRef);
        const noBase = [e, l].find((x) => x.reason);
        if (noBase) { result.skipped.push({ key, reason: noBase.reason }); continue; }
        // The later pull request is replayed as it stood when the earlier one merged
        // (committer date, first-parent chain of its own commits); the earlier one at its final head.
        const at = git(dir, ['rev-list', '-1', '--first-parent', `--before=${earlier.mergedAt}`, `${l.mergeBase}..${lRef}`]).trim();
        if (!at) {
          result.skipped.push({ key, reason: 'later pull request had no commits before the earlier one merged' });
          continue;
        }
        const atRef = `refs/mirofy/tmp/pr-${later.number}-at-${earlier.number}`;
        git(dir, ['update-ref', atRef, at]);
        const atBase = git(dir, ['merge-base', l.mergeBase, at]).trim();
        const earlierFiles = filesBetween(e.mergeBase, e.head);
        const laterFilesAt = filesBetween(atBase, at);
        const laterFilesFinal = filesBetween(l.mergeBase, l.head);
        const laterCommits = parseLog(git(dir, ['log', '--no-renames', `--format=${REC}%H${FLD}%aI${FLD}%P`, '--name-only',
          `${l.mergeBase}..${lRef}`]));
        const earlierParent = earlier.mergeCommitSha ? rev(`${earlier.mergeCommitSha}^1`) : null;
        const { report } = await lanesForRepository(dir, { refs: [eRef, atRef], base: earlierParent ?? base });
        const lanes = report.pairs[0];
        if (!lanes) throw new Error('Lanes returned no pair');
        result.pairs.push({
          key,
          earlier: { number: earlier.number, url: earlier.url },
          later: { number: later.number, url: later.url },
          replayedAt: { earlier: e.head, later: at },
          sameFile: sameFile(earlierFiles, laterFilesAt),
          lanes: {
            verdict: lanes.verdict,
            coupling: Array.isArray(lanes.coupling) ? lanes.coupling.length : Number(lanes.coupling) || 0,
            conflicts: [...(lanes.conflicts ?? [])].sort(compareText),
            unproven: Array.isArray(lanes.unproven) ? lanes.unproven.length : Number(lanes.unproven) || 0,
          },
          // Ground truth reads what the later pull request finally changed, not just its replayed state.
          rework: reworkSignal({
            earlierFiles, laterFiles: laterFilesFinal,
            earlierMergedAt: earlier.mergedAt, laterMergedAt: later.mergedAt,
            laterCommits,
            // A squash commit of either pull request lands at its merge time and is not follow-up work.
            mainCommits: mainCommits.filter((c) => c.sha !== earlier.mergeCommitSha && c.sha !== later.mergeCommitSha),
          }),
        });
      } catch (error) {
        result.errors.push({ key, message: firstLine(error instanceof Error ? error.message : error) });
      }
    }
    // Pairs were visited in overlappingPairs order (newest first, ties by key), so every list is already ordered.
    return result;
  } finally {
    unhook();
    remove();
  }
}

/**
 * Merged pull requests from `sinceIso` on, read one page at a time (newest update first).
 * Stops after an empty page, or after a page whose last item was updated before the window.
 * @param {string} slug
 * @param {string} sinceIso
 * @param {(slug: string, page: number) => Promise<any[]> | any[]} fetchPage raw API objects for one page
 * @returns {Promise<import('./replay-pairs.mjs').PullRecord[]>}
 */
export async function listMergedPulls(slug, sinceIso, fetchPage) {
  const since = Date.parse(sinceIso);
  const byNumber = new Map();
  for (let page = 1; ; page += 1) {
    const items = await fetchPage(slug, page);
    if (!Array.isArray(items) || items.length === 0) break;
    for (const o of items) {
      if (!o || !o.merged_at || !(Date.parse(o.merged_at) >= since)) continue;
      byNumber.set(o.number, {
        number: o.number, title: String(o.title ?? ''), url: String(o.html_url ?? ''),
        createdAt: o.created_at, mergedAt: o.merged_at, baseRef: String(o.base?.ref ?? ''),
        mergeCommitSha: o.merge_commit_sha ?? null,
      });
    }
    const last = items[items.length - 1];
    if (last && last.updated_at && Date.parse(last.updated_at) < since) break;
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}
