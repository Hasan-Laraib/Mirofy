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
import { execFileSync, spawnSync } from 'node:child_process';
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
export function gitRunner(repoRoot, env = undefined) {
  return (args, input) => execFileSync('git', [...GIT_FLAGS, ...args], {
    cwd: repoRoot,
    ...(env ? { env: { ...process.env, ...env } } : {}),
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
 * What in the checkout under `dir` differs from HEAD: modified, staged,
 * deleted and untracked (not ignored) files, as paths relative to `dir`.
 *
 * Not a yes/no: most of what differs cannot change the analysis (the
 * command's own output, notes, build artefacts), and the caller decides which
 * paths could.
 *
 * @param {string} dir
 * @returns {{changed: string[], deleted: string[]}}
 */
export function workingTreeChanges(dir) {
  const git = gitRunner(dir);
  const prefix = git(['rev-parse', '--show-prefix']).trim();
  const fields = git(['status', '--porcelain', '-z', '--untracked-files=all', '--', '.']).split(NUL);
  const changed = [];
  const deleted = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (field.length < 4) continue;
    const status = field.slice(0, 2);
    // Porcelain paths are relative to the repository root.
    const file = field.slice(3);
    const relative = prefix && file.startsWith(prefix) ? file.slice(prefix.length) : file;
    // A rename or copy is followed by its source path.
    if (status.includes('R') || status.includes('C')) {
      const source = fields[index + 1] ?? '';
      deleted.push(prefix && source.startsWith(prefix) ? source.slice(prefix.length) : source);
      index += 1;
    }
    if (status.includes('D')) deleted.push(relative);
    else changed.push(relative);
  }
  return { changed, deleted };
}

const SCRATCH_PREFIX = 'mirofy-hotspots-';

/**
 * A directory's canonical path, for comparing two names of one place.
 *
 * The temp directory has more than one name on the platforms CI runs:
 * macOS's /var is a symlink to /private/var, and Windows runners hand out an
 * 8.3 short name (RUNNER~1) for a profile git reports by its long name.
 * Compared as strings, git's name and os.tmpdir() never matched, so a
 * leftover checkout was never recognised as ours. Case is folded where the
 * file system usually ignores it.
 *
 * @param {string} dir
 * @returns {string}
 */
function canonicalDir(dir) {
  let resolved = path.resolve(dir);
  try { resolved = fs.realpathSync.native(resolved); } catch { /* gone: compare the name as given */ }
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
}

/** The temp directory, by its canonical name, so git and Node agree on it. */
function scratchRoot() {
  try { return fs.realpathSync.native(os.tmpdir()); } catch { return os.tmpdir(); }
}

/** Whether a process with this id is running. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {any} */ (error).code === 'EPERM';
  }
}

/**
 * Remove temporary checkouts an earlier run left registered, because it was
 * killed before it could clean up. Only ours (the scratch prefix, in the temp
 * directory) and only those whose process is gone: a run in progress keeps its own.
 *
 * @param {(args: string[]) => string} git
 * @param {string[]} warnings
 */
function pruneStaleCheckouts(git, warnings) {
  let list = '';
  try { list = git(['worktree', 'list', '--porcelain']); } catch { return; }
  const temp = canonicalDir(os.tmpdir());
  for (const line of list.split(NEWLINE)) {
    if (!line.startsWith('worktree ')) continue;
    const tree = path.resolve(line.slice('worktree '.length));
    const scratch = path.dirname(tree);
    const match = new RegExp(`^${SCRATCH_PREFIX}(\\d+)-`).exec(path.basename(scratch));
    if (!match || canonicalDir(path.dirname(scratch)) !== temp || alive(Number(match[1]))) continue;
    removeCheckout(git, scratch, tree, warnings);
  }
}

/**
 * Remove every symbolic link and junction under `dir`, as links, without
 * following any. Links that refuse removal are listed in `stuck`.
 *
 * @param {string} dir
 * @param {string[]} stuck
 */
function unlinkLinks(dir, stuck) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { stuck.push(dir); return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    let isLink = entry.isSymbolicLink();
    if (!isLink) {
      try { isLink = fs.lstatSync(full).isSymbolicLink(); } catch { continue; }
    }
    if (isLink) {
      try { fs.unlinkSync(full); } catch {
        try { fs.rmdirSync(full); } catch { stuck.push(full); }
      }
    } else if (entry.isDirectory()) unlinkLinks(full, stuck);
  }
}

const interruptHooks = new Set();

/**
 * Register something to run, synchronously and before any checkout is removed,
 * when Ctrl-C or SIGTERM reaches a checkout in progress (the proof runner stops
 * its command there). Returns the function that withdraws it.
 *
 * @param {() => void} hook
 */
export function onInterrupt(hook) {
  interruptHooks.add(hook);
  return () => { interruptHooks.delete(hook); };
}

/**
 * Remove a temporary checkout. Never throws: on Windows a virus scanner or an
 * indexer can hold a file open for a moment after the scan, and a report that
 * was computed must not become a failure because a temp directory lingered.
 * What could not be removed is a warning, with the path to remove by hand.
 *
 * @param {(args: string[]) => string} git
 * @param {string} scratch
 * @param {string} tree
 * @param {string[]} warnings
 */
function removeCheckout(git, scratch, tree, warnings) {
  // A link inside the checkout (a --share junction or symlink) points at
  // someone else's files. Removal must never reach them, so every link is
  // taken out as a link first, and if one cannot be, nothing is removed.
  const stuck = [];
  unlinkLinks(scratch, stuck);
  if (stuck.length) {
    warnings.push(`left the temporary checkout ${scratch} in place: ${stuck[0]} could not be checked or removed (a link or an unreadable directory), and removing `
      + 'the checkout could delete what a link in it points at; check it and delete the link by hand first');
    return;
  }
  try {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    warnings.push(`could not remove the temporary checkout ${scratch} (${/** @type {any} */ (error).code ?? error}); `
      + 'it is safe to delete');
  }
  try { git(['worktree', 'prune']); } catch { /* a stale entry is harmless and pruned next run */ }
}

/**
 * Run `fn` against a clean checkout of `revision`, made in a temporary
 * detached worktree and always removed afterwards -- on success, on an
 * error, and on Ctrl-C or SIGTERM while it exists.
 *
 * The scan reads files from disk. Scanning a dirty checkout mixed working-tree
 * imports into a ranking whose history and sizes were read at the revision: an
 * untracked file importing another raised its fan-in with nothing to say so.
 * Scanning the revision itself makes every number in the report a fact about
 * one commit.
 *
 * Hooks are off (a post-checkout hook is the user's to run, not a side effect
 * of asking which files change most) and Git LFS does not download content:
 * the pointer files are what the scan would read in any checkout without LFS.
 *
 * @template T
 * @param {string} dir the directory analysed, possibly inside the repository
 * @param {string} revision a full sha
 * @param {(checkoutDir: string, checkoutRoot: string) => Promise<T>} fn receives the same directory inside the
 *   checkout, and the checkout's root
 * @param {string[]} [warnings] what cleanup could not do is appended here
 * @returns {Promise<T>}
 */
export async function withRevisionCheckout(dir, revision, fn, warnings = []) {
  const git = gitRunner(dir, { GIT_LFS_SKIP_SMUDGE: '1' });
  const prefix = git(['rev-parse', '--show-prefix']).trim();
  pruneStaleCheckouts(git, warnings);
  // Made under the temp directory's canonical name, so the path git records
  // for the worktree is the one cleanup and the next run's pruning compare.
  const scratch = fs.mkdtempSync(path.join(scratchRoot(), `${SCRATCH_PREFIX}${process.pid}-`));
  const tree = path.join(scratch, 'tree');
  let removed = false;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    removeCheckout(git, scratch, tree, warnings);
  };
  /** @param {NodeJS.Signals} signal */
  const onSignal = (signal) => {
    for (const hook of [...interruptHooks]) { try { hook(); } catch { /* keep stopping the rest */ } }
    cleanup();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    // With no other handler, end as the signal would have.
    if (process.listenerCount(signal) === 0) process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    fs.mkdirSync(path.join(scratch, 'no-hooks'));
    git(['-c', `core.hooksPath=${path.join(scratch, 'no-hooks')}`, 'worktree', 'add', '--detach', '--quiet', tree, revision]);
    // The checkout's root goes along: what runs there may print it, and only it is the scratch.
    return await fn(prefix ? path.join(tree, prefix) : tree, tree);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    cleanup();
  }
}

// ---------------------------------------------------------------------------
// Change sets, for `impact`.
//
// Kept here rather than in a second git module so the two commands share one
// runner -- the same pinned flags, the same unquoted paths, the same rename
// limit -- and one set of temporary-checkout rules.
// ---------------------------------------------------------------------------

/** A ref or option `impact` refuses: the caller's input, not a fault in git. */
export class ChangeSetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ChangeSetError';
  }
}

/**
 * The full sha a ref names, or a ChangeSetError naming the ref.
 *
 * Asked with --verify and ^{commit}, so a tag resolves to its commit and a
 * typo is refused instead of read as some other object.
 *
 * @param {string} dir
 * @param {string} ref
 * @returns {string}
 */
export function resolveCommit(dir, ref) {
  const git = gitRunner(dir);
  if (!ref || String(ref).startsWith('-')) throw new ChangeSetError(`not a revision: ${JSON.stringify(ref)}`);
  try {
    git(['rev-parse', '--git-dir']);
  } catch {
    throw new ChangeSetError(`${dir} is not inside a git repository. A change is read from git, so the directory `
      + 'must be a git repository with at least one commit.');
  }
  try {
    return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim();
  } catch {
    throw new ChangeSetError(`${JSON.stringify(ref)} names no commit in this repository`);
  }
}

/**
 * The repository's default branch, as the remote declares it, or null.
 *
 * Only origin/HEAD is read. Guessing `main` or `master` from which local
 * branch happens to exist would pick a base the user never chose, and a
 * change set against the wrong base is a confident wrong answer.
 *
 * @param {string} dir
 * @returns {string|null} e.g. `refs/remotes/origin/main`
 */
export function defaultBranchRef(dir) {
  const git = gitRunner(dir);
  try {
    const ref = git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']).trim();
    return ref || null;
  } catch {
    return null;
  }
}

/**
 * The best common ancestor of two commits, or null when they share none.
 *
 * @param {string} dir
 * @param {string} a full sha
 * @param {string} b full sha
 * @returns {string|null}
 */
export function mergeBase(dir, a, b) {
  const git = gitRunner(dir);
  try {
    return git(['merge-base', a, b]).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Merge two commits in memory: `git merge-tree --write-tree`, which writes
 * tree objects but changes no ref, index or file.
 *
 * Exit 1 means conflicts, a normal answer here; the conflicted paths come back
 * sorted and deduplicated (git lists a path once per stage).
 *
 * @param {string} dir
 * @param {string} a full sha
 * @param {string} b full sha
 * @returns {{tree: string, clean: boolean, conflicts: string[]}}
 */
export function mergeTrees(dir, a, b) {
  const need = 'mirofy lanes needs git 2.38 or later (git merge-tree --write-tree)';
  const result = spawnSync('git', [...GIT_FLAGS, 'merge-tree', '--write-tree', '--name-only', '--no-messages', a, b], {
    cwd: dir, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.error) throw new ChangeSetError(`${need}: git could not run (${result.error.message})`);
  if (result.status !== 0 && result.status !== 1) {
    throw new ChangeSetError(`${need}. git merge-tree failed with exit ${result.status}: ${String(result.stderr).trim()}`);
  }
  const lines = String(result.stdout).split('\n').map((l) => l.replace(/\r$/, ''));
  const tree = lines[0].trim();
  if (!/^[0-9a-f]{40,64}$/.test(tree)) {
    throw new ChangeSetError(`${need}. git merge-tree answered no tree: ${String(result.stderr).trim() || JSON.stringify(lines[0])}`);
  }
  if (result.status === 0) return { tree, clean: true, conflicts: [] };
  const conflicts = [...new Set(lines.slice(1).filter((l) => l !== ''))].sort();
  return { tree, clean: false, conflicts };
}

/**
 * A commit with two parents over a merged tree, written as a dangling object:
 * no ref names it. Author, committer and both dates are fixed, so the same
 * inputs always give the same sha.
 *
 * @param {string} dir
 * @param {string} tree
 * @param {string} a full sha
 * @param {string} b full sha
 * @returns {string} the new commit's sha
 */
export function mergeCommit(dir, tree, a, b) {
  const git = gitRunner(dir, {
    GIT_AUTHOR_NAME: 'Mirofy Lanes', GIT_AUTHOR_EMAIL: 'lanes@mirofy.invalid', GIT_AUTHOR_DATE: '1970-01-01T00:00:00Z',
    GIT_COMMITTER_NAME: 'Mirofy Lanes', GIT_COMMITTER_EMAIL: 'lanes@mirofy.invalid', GIT_COMMITTER_DATE: '1970-01-01T00:00:00Z',
  });
  try {
    return git(['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', tree, '-p', a, '-p', b, '-m', `mirofy lanes: merge of ${a.slice(0, 12)} and ${b.slice(0, 12)}`]).trim();
  } catch (error) {
    throw new ChangeSetError(`could not write the merge commit: ${String(error.stderr || error.message).trim()}`);
  }
}

const SNAPSHOT_PREFIX = 'mirofy-receipt-';

/**
 * Remove the index copies of snapshots whose process is gone. A snapshot
 * installs no signal handler (its work is synchronous), so an interrupt ends
 * the process before `finally` runs, and its copy is left for the next run.
 */
function pruneStaleSnapshots() {
  const root = scratchRoot();
  let names = [];
  try { names = fs.readdirSync(root); } catch { return; }
  const stale = new RegExp(`^${SNAPSHOT_PREFIX}(\\d+)-`);
  for (const name of names) {
    const match = stale.exec(name);
    if (!match || alive(Number(match[1]))) continue;
    try { fs.rmSync(path.join(root, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* the next run tries again */ }
  }
}

/** A path by its canonical name (8.3 short names and symlinks resolved), even when the file itself is gone. */
export function canonicalPath(file) {
  const full = path.resolve(file);
  try { return fs.realpathSync.native(full); } catch { /* not there: resolve its directory */ }
  try { return path.join(fs.realpathSync.native(path.dirname(full)), path.basename(full)); } catch { return full; }
}

/**
 * The repository's top directory, by its canonical name, or null when `dir`
 * is in no repository.
 *
 * @param {string} dir
 * @returns {string|null}
 */
export function repositoryTop(dir) {
  try {
    return canonicalPath(gitRunner(dir)(['rev-parse', '--show-toplevel']).trim());
  } catch {
    return null;
  }
}

/**
 * Whether git ignores the file at `full`: an untracked file a .gitignore,
 * info/exclude or the global excludes match. A tracked file is never ignored.
 * Such a file is in no commit and no change set.
 *
 * @param {string} dir
 * @param {string} full an absolute path
 */
export function isIgnoredByGit(dir, full) {
  try {
    gitRunner(dir)(['check-ignore', '-q', '--', full]);
    return true;
  } catch {
    return false;
  }
}

/**
 * A file's text as git stores it at `spec` (`<commit>:<path>` or `:<path>` for
 * the index, the path from the repository's top), line endings as \n, or null
 * when there is no such file.
 *
 * @param {string} dir
 * @param {string} spec
 * @returns {string|null}
 */
export function storedText(dir, spec) {
  try {
    return gitRunner(dir)(['cat-file', 'blob', spec]).replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

/**
 * `:(top,literal,exclude)` pathspecs for the files given, relative to the
 * repository's top; a file outside the repository is dropped, since `add`
 * cannot reach it anyway.
 *
 * @param {string} dir
 * @param {string[]} files absolute, or relative to `dir`
 * @returns {string[]}
 */
function excludedPathspecs(dir, files) {
  if (!files.length) return [];
  const top = canonicalPath(gitRunner(dir)(['rev-parse', '--show-toplevel']).trim());
  const specs = new Set();
  for (const file of files) {
    const relative = path.relative(top, canonicalPath(path.resolve(dir, String(file))));
    // Outside the repository is `..` or `../...`; a file named `..x.html` is inside it.
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
    specs.add(`:(top,literal,exclude)${relative.split(path.sep).join('/')}`);
  }
  return [...specs].sort();
}

/**
 * The index, or the working tree, as a dangling commit on top of HEAD: the
 * state `receipt --prove` runs the user's command on, since a command can only
 * run in a checkout and a checkout is made from a commit.
 *
 * Nothing the user owns is touched. The index is COPIED to a temporary file
 * and git is pointed at the copy (GIT_INDEX_FILE), so `git add -A` stages the
 * working tree into the copy, never into the user's index; `write-tree` and
 * `commit-tree` write objects and no ref. The only objects created are the
 * commit, its tree and the blobs of files not already stored. Author,
 * committer and both dates are fixed, as mergeCommit's are, so the same state
 * on the same HEAD is always the same sha. Hooks point at an empty directory.
 * The copy is never split and no file-system monitor or untracked cache is
 * consulted, so nothing (a `sharedindex.*` file, a daemon) appears beside the
 * user's index, and no automatic gc or maintenance runs.
 *
 * `exclude` names files the caller writes itself (the receipt's own output):
 * they are left out of a working-tree snapshot, each as a literal path, so a
 * name with glob characters in it excludes that file and nothing else.
 *
 * An index with unmerged paths (a merge or rebase in progress) has no tree to
 * write: that is a ChangeSetError, which the receipt reports as a Proof that
 * did not run.
 *
 * @param {string} dir the repository, or a directory inside it
 * @param {{staged?: boolean, exclude?: string[]}} [options] staged: the index alone; otherwise the working tree,
 *   untracked files included, minus `exclude` (paths absolute or relative to `dir`)
 * @param {string[]} [warnings] what cleanup could not do is appended here
 * @returns {{sha: string, tree: string, of: 'index'|'working-tree'}}
 */
export function snapshotCommit(dir, { staged = false, exclude = [] } = {}, warnings = []) {
  const head = resolveCommit(dir, 'HEAD');
  const git = gitRunner(dir);
  const indexFile = path.resolve(dir, git(['rev-parse', '--git-path', 'index']).trim());
  pruneStaleSnapshots();
  const scratch = fs.mkdtempSync(path.join(scratchRoot(), `${SNAPSHOT_PREFIX}${process.pid}-`));
  let removed = false;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      // Never the path: no scratch path appears in any output.
      warnings.push(`could not remove the temporary copy of the index made for the Proof snapshot (${/** @type {any} */ (error).code ?? 'unknown error'}); `
        + `it is a ${SNAPSHOT_PREFIX}* directory in the system temp directory, safe to delete`);
    }
  };
  // No signal handler: every step below is synchronous (execFileSync), so a
  // handler could only run after `finally` has removed the copy, and while
  // installed it would swallow Ctrl-C's default exit (git dies, the snapshot
  // fails, and the receipt went on to run the base). With none, an interrupt
  // ends the process as it should, and the next snapshot removes the copy.
  try {
    const hooks = path.join(scratch, 'no-hooks');
    fs.mkdirSync(hooks);
    const copy = path.join(scratch, 'index');
    // No index file is an empty index; git makes one in the copy's place.
    if (fs.existsSync(indexFile)) fs.copyFileSync(indexFile, copy);
    const withCopy = gitRunner(dir, {
      GIT_INDEX_FILE: copy, GIT_LFS_SKIP_SMUDGE: '1',
      GIT_AUTHOR_NAME: 'Mirofy Receipt', GIT_AUTHOR_EMAIL: 'receipt@mirofy.invalid', GIT_AUTHOR_DATE: '1970-01-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Mirofy Receipt', GIT_COMMITTER_EMAIL: 'receipt@mirofy.invalid', GIT_COMMITTER_DATE: '1970-01-01T00:00:00Z',
    });
    const config = ['-c', `core.hooksPath=${hooks}`, '-c', 'i18n.commitEncoding=UTF-8', '-c', 'core.splitIndex=false',
      '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];
    const unmerged = withCopy([...config, 'ls-files', '-z', '--unmerged']).split(NUL).filter(Boolean);
    if (unmerged.length) {
      const paths = [...new Set(unmerged.map((entry) => entry.split(TAB).slice(1).join(TAB)))].sort();
      throw new ChangeSetError(`the index has unmerged paths (${paths.slice(0, 5).join(', ')}${paths.length > 5 ? `, and ${paths.length - 5} more` : ''}): `
        + 'a merge or rebase is in progress, so there is no state to snapshot');
    }
    const of = staged ? 'index' : 'working-tree';
    try {
      // `:/` is the whole working tree, whichever directory inside it was given.
      if (!staged) withCopy([...config, 'add', '-A', '--', ':/', ...excludedPathspecs(dir, exclude)]);
      const tree = withCopy([...config, 'write-tree']).trim();
      const sha = withCopy([...config, 'commit-tree', tree, '-p', head, '-m', `mirofy receipt: the ${of} on ${head.slice(0, 12)}`]).trim();
      return { sha, tree, of };
    } catch (error) {
      throw new ChangeSetError(`could not snapshot the ${of}: ${String(/** @type {any} */ (error).stderr || /** @type {any} */ (error).message).trim()}`);
    }
  } finally {
    cleanup();
  }
}

/**
 * Parse `git diff --name-status -z` output.
 *
 * With -z every field is NUL-terminated: `M NUL path NUL`, and a rename or
 * copy carries a similarity score and two paths, `R087 NUL old NUL new NUL`.
 * An unmerged path (`U`) is reported as such rather than read as a
 * modification: what it will contain is not decided yet.
 *
 * @param {string} text
 * @returns {Array<{status: 'added'|'modified'|'deleted'|'renamed'|'copied'|'type-changed'|'unmerged', path: string, from?: string, similarity?: number, untracked?: boolean}>}
 */
export function parseNameStatus(text) {
  const fields = String(text).split(NUL);
  const out = [];
  const NAMES = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'type-changed', U: 'unmerged' };
  for (let index = 0; index < fields.length; index += 1) {
    const code = fields[index].trim();
    if (!code) continue;
    const letter = code[0];
    const status = NAMES[letter];
    if (!status) continue;
    if (letter === 'R' || letter === 'C') {
      const from = fields[index + 1];
      const to = fields[index + 2];
      index += 2;
      if (!from || !to) continue;
      const similarity = Number(code.slice(1));
      out.push({ status, path: to, from, ...(Number.isFinite(similarity) && code.length > 1 ? { similarity } : {}) });
    } else {
      const file = fields[index + 1];
      index += 1;
      if (!file) continue;
      out.push({ status, path: file });
    }
  }
  return out;
}

/**
 * What changed, as git reports it, with renames detected.
 *
 * Three questions, one parser: two commits (`from`..`to`), the index against
 * HEAD (`cached`), or the working tree against HEAD (`worktree`, which adds
 * untracked files that are not ignored -- a new file nobody has staged yet is
 * still part of the change). Paths are relative to `dir`, and the diff is
 * limited to it, as `hotspots` reads a subdirectory.
 *
 * @param {string} dir
 * @param {{from?: string, to?: string, cached?: boolean, worktree?: boolean}} what
 */
export function diffChanges(dir, { from, to, cached = false, worktree = false }) {
  const git = gitRunner(dir);
  const base = ['diff', '--name-status', '-z', '-M', '--relative', '--no-ext-diff', '--no-textconv'];
  let args;
  if (cached) args = [...base, '--cached', 'HEAD'];
  else if (worktree) args = [...base, 'HEAD'];
  else args = [...base, String(from), String(to)];
  const changes = parseNameStatus(git([...args, '--', '.']));
  if (worktree) {
    const untracked = git(['ls-files', '-z', '--others', '--exclude-standard', '--', '.']).split(NUL).filter(Boolean);
    const known = new Set(changes.map((change) => change.path));
    for (const file of untracked) if (!known.has(file)) changes.push({ status: 'added', path: file, untracked: true });
  }
  return changes;
}

// `-- a/name` and `++ b/name` headers quote a name holding a quote, a
// backslash or a control character, C style.
const ESCAPES = { t: '\t', n: '\n', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' };

function patchPath(header) {
  // git ends a name holding a space with a tab.
  let name = header.endsWith(TAB) ? header.slice(0, -1) : header;
  if (name === '/dev/null') return null;
  if (name.startsWith('"')) {
    name = name.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, code) => (code.length === 3
      ? String.fromCharCode(parseInt(code, 8)) : ESCAPES[code] ?? code));
  }
  return name.slice(2);
}

// A type change or an unmerged path has no name of its own here: it was modified.
const LINE_STATUSES = new Set(['added', 'modified', 'deleted', 'renamed']);

/** One diff line. The hunk it came from rides along unlisted, for pairing a removed line with its replacement. */
function diffLine(line, text, hunk) {
  return Object.defineProperty({ line, text: text.endsWith('\r') ? text.slice(0, -1) : text }, 'hunk', { value: hunk });
}

/** A patch larger than this, for one file, is not read; `diffLines` says so. */
export const MAX_PATCH_BYTES = 5 * 1024 * 1024;
const overCap = (max) => `patch over ${max >= 1024 * 1024 && max % (1024 * 1024) === 0 ? `${max / (1024 * 1024)} MB` : `${max} bytes`}`;

/**
 * The added and removed lines of a `-U0` patch, by path. A file whose changed
 * lines pass `maxFileBytes` (UTF-8) keeps none: it stops gathering lines,
 * says why in `unreadable`, and the rest of its hunks are skipped, so what is
 * held per file stays bounded.
 */
function parsePatch(patch, maxFileBytes = MAX_PATCH_BYTES) {
  const byPath = new Map();
  const rows = patch.split(NEWLINE);
  let before = null;
  let entry = null;
  let hunk = 0;
  for (let at = 0; at < rows.length; at += 1) {
    const row = rows[at];
    if (row.startsWith('diff --git ')) entry = null;
    else if (!entry && row.startsWith('--- ')) before = patchPath(row.slice(4));
    else if (!entry && row.startsWith('+++ ')) {
      const name = patchPath(row.slice(4)) ?? before;
      entry = byPath.get(name) ?? { added: [], removed: [], bytes: 0 };
      byPath.set(name, entry);
    } else if (entry && row.startsWith('@@ ')) {
      const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
      hunk += 1;
      // The counts say how many rows are the hunk's, so a line that itself
      // starts with `--` or `++` is never taken for a header.
      let [oldLine, oldLeft, newLine, newLeft] = [Number(range[1]), Number(range[2] ?? 1), Number(range[3]), Number(range[4] ?? 1)];
      while (oldLeft + newLeft > 0 && at + 1 < rows.length) {
        const body = rows[at += 1];
        const side = body[0] === '-' ? 'removed' : body[0] === '+' ? 'added' : null;
        if (!side) continue;
        if (side === 'removed') oldLeft -= 1; else newLeft -= 1;
        const number = side === 'removed' ? oldLine++ : newLine++;
        if (entry.unreadable) continue;
        entry.bytes += Buffer.byteLength(body, 'utf8');
        if (entry.bytes > maxFileBytes) {
          entry.added = [];
          entry.removed = [];
          entry.unreadable = overCap(maxFileBytes);
          continue;
        }
        entry[side].push(diffLine(number, body.slice(1), hunk));
      }
    }
  }
  return byPath;
}

/** Every line of an untracked file, as added; a link is the one line git would store, its target. */
function untrackedLines(full, maxFileBytes = MAX_PATCH_BYTES) {
  let text;
  try {
    const stat = fs.lstatSync(full);
    if (stat.isFile() && stat.size > maxFileBytes) return { added: [], removed: [], unreadable: overCap(maxFileBytes) };
    if (stat.isSymbolicLink()) text = fs.readlinkSync(full);
    else if (stat.isFile()) text = fs.readFileSync(full, 'utf8');
    else return { added: [], removed: [], unreadable: 'not a file' };
  } catch (error) {
    return { added: [], removed: [], unreadable: error.code ?? error.message };
  }
  const rows = text.split(NEWLINE);
  if (rows[rows.length - 1] === '') rows.pop();
  return { added: rows.map((row, index) => diffLine(index + 1, row, 1)), removed: [] };
}

/**
 * Lines that are not text: binary, or an encoding that puts a NUL beside every
 * letter. A stray NUL or two in source is still source, and is read.
 */
function notText({ added, removed }) {
  let size = 0;
  let nuls = 0;
  for (const rows of [added, removed]) {
    for (const { text } of rows) {
      size += text.length;
      for (let at = text.indexOf(NUL); at >= 0; at = text.indexOf(NUL, at + 1)) nuls += 1;
    }
  }
  return nuls * 10 > size;
}

/**
 * What changed, line by line: `diffChanges`'s files, each with the lines the
 * change added (numbered on the new side) and removed (numbered on the old).
 * The same three questions. Every file is read as text, whatever its
 * attributes say, so that `-diff` cannot hide a line; one whose lines cannot
 * be read has none and says why in `unreadable`.
 *
 * @param {string} dir
 * @param {{from?: string, to?: string, cached?: boolean, worktree?: boolean, maxFileBytes?: number}} what
 *   `maxFileBytes`: a file whose changed lines pass it keeps none and is `unreadable` (default MAX_PATCH_BYTES)
 */
export function diffLines(dir, { from, to, cached = false, worktree = false, maxFileBytes = MAX_PATCH_BYTES }) {
  const changes = diffChanges(dir, { from, to, cached, worktree });
  // Every setting of a user's that changes the shape of a patch is named.
  const base = ['diff', '-U0', '--inter-hunk-context=0', '--diff-algorithm=myers', '--indent-heuristic', '--text',
    '-M', '--relative', '--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/'];
  let args;
  if (cached) args = [...base, '--cached', 'HEAD'];
  else if (worktree) args = [...base, 'HEAD'];
  else args = [...base, String(from), String(to)];
  const byPath = parsePatch(gitRunner(dir)([...args, '--', '.']), maxFileBytes);
  return changes.map((change) => {
    let found = change.untracked
      ? untrackedLines(path.join(dir, change.path), maxFileBytes)
      : byPath.get(change.path) ?? { added: [], removed: [] };
    if (notText(found)) found = { added: [], removed: [], unreadable: 'not text (binary or UTF-16)' };
    // Against the index, git prints no patch for a path still in conflict.
    else if (change.status === 'unmerged' && !byPath.has(change.path)) found = { added: [], removed: [], unreadable: 'in conflict' };
    return {
      path: change.path,
      ...(change.from != null ? { from: change.from } : {}),
      status: LINE_STATUSES.has(change.status) ? change.status : 'modified',
      added: found.added,
      removed: found.removed,
      ...(found.unreadable ? { unreadable: found.unreadable } : {}),
    };
  });
}

/**
 * The files of one state of the repository, relative to `dir`: a revision's
 * tree, the index, or the working tree (tracked and untracked, ignored left
 * out, deleted left out).
 *
 * @param {string} dir
 * @param {{revision?: string, index?: boolean, worktree?: boolean}} state
 * @returns {string[]}
 */
export function filesOfState(dir, { revision, index = false, worktree = false }) {
  const git = gitRunner(dir);
  if (revision) return git(['ls-tree', '-r', '-z', '--name-only', revision]).split(NUL).filter(Boolean);
  if (index) return git(['ls-files', '-z', '--cached', '--', '.']).split(NUL).filter(Boolean);
  if (worktree) {
    return git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.']).split(NUL).filter(Boolean)
      .filter((file) => fs.existsSync(path.join(dir, file)));
  }
  throw new TypeError('filesOfState: name a revision, the index or the working tree');
}

/**
 * Run `fn` against a copy of the INDEX -- what `git commit` would record --
 * written to a temporary directory and always removed afterwards, on Ctrl-C
 * too.
 *
 * Scanning the working tree for a `--staged` question would read unstaged
 * edits into an answer about the staged ones. `git checkout-index` writes the
 * staged content and nothing else; the copy is not a repository, so nothing
 * in it is treated as ignored, which is right: the index holds only what is
 * tracked.
 *
 * @template T
 * @param {string} dir
 * @param {(checkoutDir: string) => Promise<T>} fn receives the same directory inside the copy
 * @param {string[]} [warnings]
 * @returns {Promise<T>}
 */
export async function withIndexCheckout(dir, fn, warnings = []) {
  const git = gitRunner(dir, { GIT_LFS_SKIP_SMUDGE: '1' });
  const prefix = git(['rev-parse', '--show-prefix']).trim();
  const top = git(['rev-parse', '--show-toplevel']).trim();
  const scratch = fs.mkdtempSync(path.join(scratchRoot(), `${SCRATCH_PREFIX}${process.pid}-`));
  const tree = path.join(scratch, 'index');
  let removed = false;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    try {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      warnings.push(`could not remove the temporary copy of the index ${scratch} `
        + `(${/** @type {any} */ (error).code ?? error}); it is safe to delete`);
    }
  };
  /** @param {NodeJS.Signals} signal */
  const onSignal = (signal) => {
    cleanup();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (process.listenerCount(signal) === 0) process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    fs.mkdirSync(tree);
    // The prefix must end in a separator: checkout-index concatenates it.
    // Forward slashes, which git accepts on every platform.
    gitRunner(top, { GIT_LFS_SKIP_SMUDGE: '1' })(['checkout-index', '-a', '-f',
      `--prefix=${tree.split(path.sep).join('/')}/`]);
    const inside = prefix ? path.join(tree, prefix) : tree;
    fs.mkdirSync(inside, { recursive: true });
    return await fn(inside);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    cleanup();
  }
}

const ZERO_SHA = /^0+$/;

/** `YYYY-MM-DD` of an instant on the calendar of a UTC offset such as `-0500`. */
function dateInOffset(seconds, offset) {
  const match = /^([+-])(\d{2})(\d{2})$/.exec(offset);
  const shift = match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) * 60 : 0;
  return new Date((seconds + shift) * 1000).toISOString().slice(0, 10);
}

/**
 * Parse `git blame --porcelain` output into one attribution per final line.
 *
 * A commit's header (author, time, zone, summary) appears once, before the
 * first line it wrote; later lines of the same commit carry only the sha line.
 * The date is the calendar day in the AUTHOR's own time zone (`author-tz`), so
 * a commit written at 23:30 in New York is dated that day, not the next one in
 * UTC. An all-zero sha is a line not committed yet; git fills its author and
 * time with the wall clock, so neither is read. The author's email is never
 * kept.
 *
 * @param {string} text
 * @returns {Map<number, {commit: string, author: string, date: string, summary: string}|{commit: null, notCommitted: true}>}
 */
export function parseBlamePorcelain(text) {
  const out = new Map();
  const commits = new Map();
  let current = null;
  for (const line of String(text).split(NEWLINE)) {
    if (line.startsWith(TAB)) {
      if (current) {
        const info = commits.get(current.sha);
        out.set(current.line, ZERO_SHA.test(current.sha)
          ? { commit: null, notCommitted: true }
          : { commit: current.sha, author: info.author ?? '', date: dateInOffset(info.time ?? 0, info.tz ?? '+0000'),
            summary: info.summary ?? '' });
      }
      current = null;
      continue;
    }
    const header = /^([0-9a-f]{40,64}) \d+ (\d+)(?: \d+)?$/.exec(line);
    if (header) {
      current = { sha: header[1], line: Number(header[2]) };
      if (!commits.has(current.sha)) commits.set(current.sha, {});
      continue;
    }
    if (!current) continue;
    const info = commits.get(current.sha);
    if (line.startsWith('author ')) info.author = line.slice(7);
    else if (line.startsWith('author-time ')) info.time = Number(line.slice(12));
    else if (line.startsWith('author-tz ')) info.tz = line.slice(10).trim();
    else if (line.startsWith('summary ')) info.summary = line.slice(8);
  }
  return out;
}

/**
 * Who wrote each of `lines` of the WORKING-TREE file `relPath` (relative to
 * `dir`): one `git blame --porcelain` call with one `-L n,n` per line. No
 * revision is named, so the line numbers are those of the text that was read.
 *
 * @param {string} dir
 * @param {string} relPath
 * @param {number[]} lines 1-based
 * @returns {Map<number, object>} a line git could not blame is absent
 */
export function blameLines(dir, relPath, lines) {
  const wanted = [...new Set(lines)].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  if (wanted.length === 0) return new Map();
  try {
    const text = gitRunner(dir)(['blame', '--porcelain', ...wanted.flatMap((n) => ['-L', `${n},${n}`]), '--', relPath]);
    return parseBlamePorcelain(text);
  } catch {
    return new Map();
  }
}

/**
 * Whether the repository holds a cut history (a shallow clone).
 *
 * @param {string} dir
 * @returns {boolean}
 */
export function isShallowRepository(dir) {
  try {
    return gitRunner(dir)(['rev-parse', '--is-shallow-repository']).trim() === 'true';
  } catch {
    return false;
  }
}
