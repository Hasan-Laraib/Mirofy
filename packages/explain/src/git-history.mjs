// Change history for `hotspots`, read from a real repository and pinned to one
// revision.
//
// `hotspots.mjs` is a pure function of what this returns, so the tests can
// drive the ranking with a fixed history and the reading can be tested
// separately against a scripted repository. Kept beside git-log.mjs rather
// than inside it: `timeline` asks git one path at a time, and this asks once
// for the whole window, with line counts and renames.
//
// Every git call here names the revision. A hotspot report computed from the
// working tree would change between two runs with nothing committed, and
// could not cite what it measured.

import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Separators built from char codes, never written as escapes, for the reason
// git-log.mjs gives: a tool that rewrites this file is one bad escape away
// from turning a control byte into two ordinary characters that split nothing.
const NUL = String.fromCharCode(0);
const RECORD = String.fromCharCode(30);
const FIELD = String.fromCharCode(31);
const NEWLINE = String.fromCharCode(10);
const TAB = String.fromCharCode(9);

/** The git attributes that mark a file as not written by hand in this repository. */
export const GENERATED_ATTRIBUTES = Object.freeze(['linguist-generated', 'linguist-vendored']);

const UNITS = { day: 1, week: 7 };

/** A `--since` the reader refuses: the caller's input, not a fault in git or the analysis. */
export class SinceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SinceError';
  }
}

/**
 * Turn a `--since` value into an absolute cutoff, anchored to the revision.
 *
 * Anchored to the REVISION's commit date, not to today. `git log --since=12.months`
 * means twelve months before the moment the command runs, so the same command on
 * the same commit would rank differently next week -- a report that cannot be
 * reproduced cannot be cited. Measured back from the revision, it is a fact
 * about that commit.
 *
 * Accepts `all`, `<n>.days`, `<n>.weeks`, `<n>.months`, `<n>.years` (singular
 * too), and an ISO date or date-time. A date-time with no offset is read as UTC:
 * read as local time, the same command on the same commit gave a different
 * window on a machine in another time zone. A calendar date that does not exist
 * (2026-02-30) is refused rather than rolled into March. A month step that lands
 * past the end of a shorter month clamps to its last day, so one month before
 * 31 March is 28 or 29 February, not 3 March. Anything else is refused rather
 * than handed to git, whose date parser accepts nearly any string and quietly
 * reads a typo as "now".
 *
 * @param {string} spec
 * @param {string} anchorIso the revision's committer date
 * @returns {{spec: string, cutoff: string|null}}
 */
export function resolveSince(spec, anchorIso) {
  const text = String(spec ?? '').trim();
  if (text === 'all') return { spec: text, cutoff: null };
  const iso = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(?::\d{2}(?:[.]\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (iso) {
    const [, year, month, dayOfMonth, time, offset] = iso;
    const calendar = new Date(Date.UTC(Number(year), Number(month) - 1, Number(dayOfMonth)));
    if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() !== Number(month) - 1
      || calendar.getUTCDate() !== Number(dayOfMonth)) {
      throw new SinceError(`--since: ${JSON.stringify(text)} is not a calendar date`);
    }
    const date = new Date(`${year}-${month}-${dayOfMonth}${time ?? 'T00:00:00'}${offset ?? 'Z'}`);
    if (Number.isNaN(date.getTime())) throw new SinceError(`--since: ${JSON.stringify(text)} is not a date`);
    return { spec: text, cutoff: date.toISOString() };
  }
  const match = /^(\d+)[.](day|week|month|year)s?$/.exec(text);
  if (!match) {
    throw new SinceError(`--since: expected all, <n>.days, <n>.weeks, <n>.months, <n>.years or an ISO date, `
      + `not ${JSON.stringify(text)}`);
  }
  const amount = Number(match[1]);
  const date = new Date(anchorIso);
  if (Number.isNaN(date.getTime())) throw new TypeError(`resolveSince: anchor ${JSON.stringify(anchorIso)} is not a date`);
  if (match[2] === 'month' || match[2] === 'year') {
    const months = match[2] === 'month' ? amount : amount * 12;
    const target = date.getUTCFullYear() * 12 + date.getUTCMonth() - months;
    const year = Math.floor(target / 12);
    const month = target - year * 12;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    date.setUTCFullYear(year, month, Math.min(date.getUTCDate(), lastDay));
  } else {
    date.setUTCDate(date.getUTCDate() - amount * UNITS[match[2]]);
  }
  return { spec: text, cutoff: date.toISOString() };
}

/**
 * Parse `git log -z --numstat -M --format=<RECORD>%H<FIELD>%cI` output.
 *
 * With -z, a plain entry is `added TAB deleted TAB path NUL`, and a rename is
 * `added TAB deleted TAB NUL old NUL new NUL` -- the path field empty and the
 * two names following. A binary file reports `-` for both counts.
 *
 * @param {string} text
 * @returns {Array<{sha: string, date: string, files: Array<{path: string, from?: string, added: number, deleted: number, binary: boolean}>}>}
 */
export function parseNumstatLog(text) {
  const tokens = String(text).split(NUL);
  const commits = [];
  let current = null;
  for (let index = 0; index < tokens.length; index += 1) {
    // git puts a newline between the header and the first numstat line, and
    // between one commit's last entry and the next header.
    let token = tokens[index];
    while (token.startsWith(NEWLINE)) token = token.slice(1);
    if (token === '') continue;
    if (token.startsWith(RECORD)) {
      const [sha, date] = token.slice(1).split(FIELD);
      current = { sha, date: String(date).trim(), files: [] };
      commits.push(current);
      continue;
    }
    if (!current) continue;
    const parts = token.split(TAB);
    if (parts.length < 3) continue;
    const binary = parts[0] === '-' || parts[1] === '-';
    const added = binary ? 0 : Number(parts[0]);
    const deleted = binary ? 0 : Number(parts[1]);
    if (parts[2] === '') {
      const from = tokens[index + 1];
      const to = tokens[index + 2];
      index += 2;
      current.files.push({ path: to, from, added, deleted, binary });
    } else {
      current.files.push({ path: parts.slice(2).join(TAB), added, deleted, binary });
    }
  }
  return commits;
}

/**
 * Split `git cat-file --batch` output into blob texts, in request order.
 *
 * @param {Buffer} buffer
 * @param {string[]} requested `<rev>:<path>` lines, in the order sent
 * @returns {Map<string, string|null>} request -> text, or null when git did not have it
 */
export function parseCatFileBatch(buffer, requested) {
  const out = new Map();
  let offset = 0;
  for (const request of requested) {
    const headerEnd = buffer.indexOf(10, offset);
    if (headerEnd < 0) break;
    const header = buffer.subarray(offset, headerEnd).toString('utf8');
    offset = headerEnd + 1;
    const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!match) { out.set(request, null); continue; }
    const size = Number(match[2]);
    out.set(request, match[1] === 'blob' ? buffer.subarray(offset, offset + size).toString('utf8') : null);
    offset += size + 1;
  }
  return out;
}

const GIT_FLAGS = ['--no-pager', '-c', 'log.showSignature=false', '-c', 'core.quotepath=false',
  '-c', 'diff.renameLimit=4000'];

/**
 * A git runner bound to one repository, answering text.
 *
 * No pager, no signature lines mixed into log output, and paths never
 * quoted. Rename detection is asked for explicitly with -M and a fixed limit,
 * so a user's `diff.renames` or `diff.renameLimit` cannot change the answer.
 *
 * @param {string} repoRoot
 * @returns {(args: string[], input?: string) => string}
 */
function gitRunner(repoRoot) {
  return (args, input) => execFileSync('git', [...GIT_FLAGS, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    maxBuffer: 1024 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
}

/**
 * The same runner answering bytes, for blob contents whose sizes git reports
 * in bytes rather than characters.
 *
 * @param {string} repoRoot
 * @returns {(args: string[], input: string) => Buffer}
 */
function gitBytesRunner(repoRoot) {
  return (args, input) => execFileSync('git', [...GIT_FLAGS, ...args], {
    cwd: repoRoot,
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 1024 * 1024 * 1024,
    input: Buffer.from(input, 'utf8'),
  });
}

/**
 * The commits a shallow clone holds without their parents.
 *
 * git reports such a boundary commit as adding every file in its tree, so
 * counted as an ordinary commit it gives every file one revision it may never
 * have had and +lines equal to its whole size. They are left out, and with them
 * gone every count is what the clone can prove: a lower bound.
 *
 * @param {(args: string[]) => string} git
 * @param {string} cwd
 * @returns {Set<string>}
 */
function shallowBoundary(git, cwd) {
  const file = git(['rev-parse', '--git-path', 'shallow']).trim();
  const full = path.resolve(cwd, file);
  if (!fs.existsSync(full)) return new Set();
  return new Set(fs.readFileSync(full, 'utf8').split(/\s+/).filter((line) => /^[0-9a-f]{40,64}$/.test(line)));
}

/**
 * Read the change history of one revision's ancestry over a window.
 *
 * `dir` may be a subdirectory of the repository: the log is limited to it
 * (`-- .`) and its paths made relative to it (`--relative`), which is how
 * ls-tree and the scanner already name files there. Without that a package
 * directory of a monorepo ranked nothing, because every path disagreed.
 *
 * Merge commits are left out (`--no-merges`), as code-maat and Tornhill's
 * method do: a merge repeats changes already counted on the branch that made
 * them, and counting both doubles them. How many were left out is reported.
 *
 * @param {string} dir
 * @param {{revision?: string, since?: string, maxCommits?: number|null}} [options]
 */
export function readChangeHistory(dir, { revision = 'HEAD', since = '12.months', maxCommits = null } = {}) {
  const git = gitRunner(dir);
  const sha = git(['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]).trim();
  const revisionDate = git(['show', '-s', '--format=%cI', sha]).trim();
  const shallow = git(['rev-parse', '--is-shallow-repository']).trim() === 'true';
  const prefix = git(['rev-parse', '--show-prefix']).trim();
  const window = resolveSince(since, revisionDate);
  const limits = window.cutoff ? [`--since=${window.cutoff}`] : [];

  const logArgs = ['log', sha, '--no-merges', '-z', '--numstat', '-M', '--relative', '--no-ext-diff', '--no-textconv',
    `--format=${RECORD}%H${FIELD}%cI`, ...limits];
  // One more than asked for, so "exactly N in the window" and "more than N,
  // cut at N" are told apart -- only the second is a truncated window.
  if (maxCommits) logArgs.push(`--max-count=${maxCommits + 1}`);
  // A subdirectory limits the log to itself. --full-history, because git's
  // default simplification for a path follows one parent of a merge that left
  // the path unchanged on it, and can skip a side branch's commits entirely.
  const scope = prefix ? ['--full-history', '--', '.'] : [];
  logArgs.push(...scope);
  const boundary = shallow ? shallowBoundary(git, dir) : new Set();
  let commits = parseNumstatLog(git(logArgs));
  const truncated = Boolean(maxCommits) && commits.length > maxCommits;
  if (truncated) commits = commits.slice(0, maxCommits);
  const boundaryCommits = commits.filter((commit) => boundary.has(commit.sha)).map((commit) => commit.sha);
  if (boundaryCommits.length) commits = commits.filter((commit) => !boundary.has(commit.sha));

  // Merges counted over the window actually read: when --max-commits cut it,
  // the --since window is longer than what the ranking saw.
  const mergeLimits = truncated && commits.length ? [`--since=${commits[commits.length - 1].date}`] : limits;
  const merges = Number(git(['rev-list', '--merges', '--count', sha, ...mergeLimits, ...scope]).trim()) || 0;
  const tree = git(['ls-tree', '-r', '-z', '--name-only', sha]).split(NUL).filter(Boolean);
  return { revision: sha, revisionDate, shallow, boundaryCommits, prefix, since: window, commits, merges, truncated, tree };
}

/**
 * Which of these paths carry linguist-generated or linguist-vendored.
 *
 * The repository's own declaration of what it did not write, read through git
 * rather than guessed from a directory name -- the same reason files.mjs asks
 * git what is ignored instead of skipping `dist` by name. Read from the
 * revision's attribute files (`--source`, git 2.40 and later); an older git
 * reads the working tree's, which is the best it can do.
 *
 * @param {string} dir
 * @param {string[]} paths
 * @param {string} [revision]
 * @returns {Map<string, string>} path -> the attribute that marked it
 */
export function generatedPaths(dir, paths, revision) {
  const marked = new Map();
  if (!paths.length) return marked;
  const git = gitRunner(dir);
  const input = paths.join(NUL) + NUL;
  let out;
  try {
    out = git(['check-attr', '-z', '--stdin', ...(revision ? [`--source=${revision}`] : []), ...GENERATED_ATTRIBUTES], input);
  } catch {
    out = git(['check-attr', '-z', '--stdin', ...GENERATED_ATTRIBUTES], input);
  }
  const fields = out.split(NUL);
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const [file, attribute, value] = [fields[index], fields[index + 1], fields[index + 2]];
    if (value === 'set' || value === 'true') {
      if (!marked.has(file)) marked.set(file, attribute);
    }
  }
  return marked;
}

/**
 * Each path's text at the revision, never the working tree's.
 *
 * Requested as `<sha>:./<path>`, which git resolves from the current
 * directory, so a subdirectory's paths need no prefix.
 *
 * @param {string} dir
 * @param {string} revision a full sha
 * @param {string[]} paths
 * @returns {Map<string, string|null>}
 */
export function blobsAt(dir, revision, paths) {
  if (!paths.length) return new Map();
  const gitBytes = gitBytesRunner(dir);
  const requests = paths.map((file) => `${revision}:./${file}`);
  const buffer = gitBytes(['cat-file', '--batch'], requests.join(NEWLINE) + NEWLINE);
  const byRequest = parseCatFileBatch(buffer, requests);
  return new Map(paths.map((file, index) => [file, byRequest.get(requests[index]) ?? null]));
}

/**
 * Whether the checkout under `dir` differs from HEAD in anything the scanner
 * would read: a modified, staged, deleted or untracked (and not ignored) file.
 *
 * @param {string} dir
 * @returns {boolean}
 */
export function workingTreeDiffers(dir) {
  const git = gitRunner(dir);
  return git(['status', '--porcelain', '-z', '--untracked-files=all', '--', '.']).length > 0;
}

/**
 * Run `fn` against a clean checkout of `revision`, made in a temporary
 * detached worktree and always removed afterwards.
 *
 * The scan reads files from disk. Scanning a dirty checkout mixed working-tree
 * imports into a ranking whose history and sizes were read at the revision: an
 * untracked file importing another raised its fan-in with nothing to say so.
 * Scanning the revision itself makes every number in the report a fact about
 * one commit.
 *
 * @template T
 * @param {string} dir the directory analysed, possibly inside the repository
 * @param {string} revision a full sha
 * @param {(checkoutDir: string) => Promise<T>} fn receives the same directory inside the checkout
 * @returns {Promise<T>}
 */
export async function withRevisionCheckout(dir, revision, fn) {
  const git = gitRunner(dir);
  const prefix = git(['rev-parse', '--show-prefix']).trim();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-hotspots-'));
  const tree = path.join(scratch, 'tree');
  try {
    // No hooks: a post-checkout hook in the user's repository is theirs to run,
    // not a side effect of asking which files change most.
    fs.mkdirSync(path.join(scratch, 'no-hooks'));
    git(['-c', `core.hooksPath=${path.join(scratch, 'no-hooks')}`, 'worktree', 'add', '--detach', '--quiet', tree, revision]);
    return await fn(prefix ? path.join(tree, prefix) : tree);
  } finally {
    try { git(['worktree', 'remove', '--force', tree]); } catch { /* removed below either way */ }
    fs.rmSync(scratch, { recursive: true, force: true });
    try { git(['worktree', 'prune']); } catch { /* a stale entry is harmless and pruned next time */ }
  }
}
