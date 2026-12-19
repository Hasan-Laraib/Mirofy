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
 * too), and an ISO date. Anything else is refused rather than handed to git,
 * whose date parser accepts nearly any string and quietly reads a typo as "now".
 *
 * @param {string} spec
 * @param {string} anchorIso the revision's committer date
 * @returns {{spec: string, cutoff: string|null}}
 */
export function resolveSince(spec, anchorIso) {
  const text = String(spec ?? '').trim();
  if (text === 'all') return { spec: text, cutoff: null };
  if (/^\d{4}-\d{2}-\d{2}(T[0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(text)) {
    const date = new Date(text.length === 10 ? `${text}T00:00:00Z` : text);
    if (Number.isNaN(date.getTime())) throw new RangeError(`--since: ${JSON.stringify(text)} is not a date`);
    return { spec: text, cutoff: date.toISOString() };
  }
  const match = /^(\d+)[.](day|week|month|year)s?$/.exec(text);
  if (!match) {
    throw new RangeError(`--since: expected all, <n>.days, <n>.weeks, <n>.months, <n>.years or an ISO date, `
      + `not ${JSON.stringify(text)}`);
  }
  const amount = Number(match[1]);
  const date = new Date(anchorIso);
  if (Number.isNaN(date.getTime())) throw new RangeError(`resolveSince: anchor ${JSON.stringify(anchorIso)} is not a date`);
  if (match[2] === 'month') date.setUTCMonth(date.getUTCMonth() - amount);
  else if (match[2] === 'year') date.setUTCFullYear(date.getUTCFullYear() - amount);
  else date.setUTCDate(date.getUTCDate() - amount * UNITS[match[2]]);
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
 * Read the change history of one revision's ancestry over a window.
 *
 * Merge commits are left out (`--no-merges`), as code-maat and Tornhill's
 * method do: a merge repeats changes already counted on the branch that made
 * them, and counting both doubles them. How many were left out is reported.
 *
 * @param {string} repoRoot
 * @param {{revision?: string, since?: string, maxCommits?: number|null}} [options]
 */
export function readChangeHistory(repoRoot, { revision = 'HEAD', since = '12.months', maxCommits = null } = {}) {
  const git = gitRunner(repoRoot);
  const sha = git(['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]).trim();
  const revisionDate = git(['show', '-s', '--format=%cI', sha]).trim();
  const shallow = git(['rev-parse', '--is-shallow-repository']).trim() === 'true';
  const window = resolveSince(since, revisionDate);
  const limits = window.cutoff ? [`--since=${window.cutoff}`] : [];

  const logArgs = ['log', sha, '--no-merges', '-z', '--numstat', '-M', '--no-ext-diff', '--no-textconv',
    `--format=${RECORD}%H${FIELD}%cI`, ...limits];
  // One more than asked for, so "exactly N in the window" and "more than N,
  // cut at N" are told apart -- only the second is a truncated window.
  if (maxCommits) logArgs.push(`--max-count=${maxCommits + 1}`);
  let commits = parseNumstatLog(git(logArgs));
  const truncated = Boolean(maxCommits) && commits.length > maxCommits;
  if (truncated) commits = commits.slice(0, maxCommits);

  const merges = Number(git(['rev-list', '--merges', '--count', sha, ...limits]).trim()) || 0;
  const tree = git(['ls-tree', '-r', '-z', '--name-only', sha]).split(NUL).filter(Boolean);
  return { revision: sha, revisionDate, shallow, since: window, commits, merges, truncated, tree };
}

/**
 * Which of these paths carry linguist-generated or linguist-vendored.
 *
 * The repository's own declaration of what it did not write, read through git
 * rather than guessed from a directory name -- the same reason files.mjs asks
 * git what is ignored instead of skipping `dist` by name. Read from the
 * working tree's attribute files, which is what `git check-attr` consults.
 *
 * @param {string} repoRoot
 * @param {string[]} paths
 * @returns {Map<string, string>} path -> the attribute that marked it
 */
export function generatedPaths(repoRoot, paths) {
  const marked = new Map();
  if (!paths.length) return marked;
  const git = gitRunner(repoRoot);
  const out = git(['check-attr', '-z', '--stdin', ...GENERATED_ATTRIBUTES], paths.join(NUL) + NUL);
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
 * @param {string} repoRoot
 * @param {string} revision a full sha
 * @param {string[]} paths
 * @returns {Map<string, string|null>}
 */
export function blobsAt(repoRoot, revision, paths) {
  if (!paths.length) return new Map();
  const gitBytes = gitBytesRunner(repoRoot);
  const requests = paths.map((file) => `${revision}:${file}`);
  const buffer = gitBytes(['cat-file', '--batch'], requests.join(NEWLINE) + NEWLINE);
  const byRequest = parseCatFileBatch(buffer, requests);
  return new Map(paths.map((file, index) => [file, byRequest.get(requests[index]) ?? null]));
}

/**
 * Tracked files whose working-tree content differs from the revision.
 *
 * Fan-in is read by scanning the working tree, and sizes and history are read
 * at the revision. When the two differ for a file, its fan-in may describe code
 * that is not committed, and the report has to say so.
 *
 * @param {string} repoRoot
 * @returns {string[]}
 */
export function modifiedFiles(repoRoot) {
  const git = gitRunner(repoRoot);
  try {
    return git(['diff', '--name-only', '-z', 'HEAD']).split(NUL).filter(Boolean).sort();
  } catch {
    return [];
  }
}
