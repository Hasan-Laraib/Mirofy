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

const DAY_MS = 24 * 60 * 60 * 1000;
const FOLLOW_UP_DAYS = 7;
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
  const result = { slug, defaultBranch: '', pulls: 0, pairs: [], skipped: [], errors: [] };
  const since = new Date(now.getTime());
  since.setUTCMonth(since.getUTCMonth() - months);
  const sinceIso = since.toISOString();

  const pulls = await listPulls(slug, sinceIso);
  result.pulls = pulls.length;
  const pairs = overlappingPairs(pulls, { maxPairs });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-replay-'));
  const remove = () => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ } };
  const unhook = onInterrupt(remove);
  try {
    git(dir, ['clone', '--quiet', '--no-tags', cloneUrl, '.']);
    const defaultBranch = git(dir, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).trim().replace(/^origin\//, '');
    result.defaultBranch = defaultBranch;
    const base = `origin/${defaultBranch}`;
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
    const filesCache = new Map();
    const filesOf = (number, ref) => {
      if (!filesCache.has(number)) {
        const mb = git(dir, ['merge-base', base, ref]).trim();
        const names = git(dir, ['diff', '--name-only', '--no-renames', mb, ref]).split('\n').map((f) => f.trim()).filter(Boolean);
        filesCache.set(number, { mergeBase: mb, files: [...new Set(names)].sort(compareText) });
      }
      return filesCache.get(number);
    };

    // The default branch over the window, once. A2 asks when a fix *landed*, so
    // it uses the commit date there (author dates on rebased or cherry-picked
    // commits can predate the merge they follow); A1 asks when work was *done*
    // on the pull request, so it uses author dates.
    const mainCommits = parseLog(git(dir, ['log', base, `--since=${sinceIso}`, '--no-renames',
      `--format=${REC}%H${FLD}%cI${FLD}%P`, '--name-only']));

    for (const pair of pairs) {
      const { earlier, later, key } = pair;
      const eRef = headOf(earlier.number);
      const lRef = headOf(later.number);
      if (!eRef || !lRef) {
        const missing = [!eRef ? earlier.number : null, !lRef ? later.number : null].filter((n) => n !== null).map((n) => `#${n}`);
        result.skipped.push({ key, reason: `head of ${missing.join(' and ')} could not be fetched` });
        continue;
      }
      try {
        const e = filesOf(earlier.number, eRef);
        const l = filesOf(later.number, lRef);
        const laterCommits = parseLog(git(dir, ['log', '--no-renames', `--format=${REC}%H${FLD}%aI${FLD}%P`, '--name-only',
          `${l.mergeBase}..${lRef}`]));
        const { report } = await lanesForRepository(dir, { refs: [eRef, lRef], base });
        const lanes = report.pairs[0];
        if (!lanes) throw new Error('Lanes returned no pair');
        const laterAt = Date.parse(later.mergedAt);
        const windowEnd = laterAt + FOLLOW_UP_DAYS * DAY_MS;
        const followUps = mainCommits.filter((c) => Date.parse(c.authorDate) >= laterAt && Date.parse(c.authorDate) <= windowEnd);
        result.pairs.push({
          key,
          earlier: { number: earlier.number, url: earlier.url },
          later: { number: later.number, url: later.url },
          sameFile: sameFile(e.files, l.files),
          lanes: {
            verdict: lanes.verdict,
            coupling: Array.isArray(lanes.coupling) ? lanes.coupling.length : Number(lanes.coupling) || 0,
            conflicts: [...(lanes.conflicts ?? [])].sort(compareText),
            unproven: Array.isArray(lanes.unproven) ? lanes.unproven.length : Number(lanes.unproven) || 0,
          },
          rework: reworkSignal({
            earlierFiles: e.files, laterFiles: l.files,
            earlierMergedAt: earlier.mergedAt, laterMergedAt: later.mergedAt,
            laterCommits, mainCommits: followUps,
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
