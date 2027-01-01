// Scent against a real repository: the shared store, and alarms read from
// reverts.
//
// The store is one append-only file under the repository's common git
// directory, so every linked worktree sees the same marks and nothing is ever
// committed. The pure rules (what a record is, how it fades) live in scent.mjs;
// this file only asks git and moves bytes.

import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ChangeSetError, canonicalPath, gitRunner, repositoryTop, resolveCommit, resolveSince,
} from './git-history.mjs';
import os from 'node:os';
import { readWorkingSide } from './impact-repo.mjs';
import {
  HALF_LIVES, REMOVE_BELOW, STORE_LABEL, parseStore, recordKey, serialise, strengthOf, tidyText, validRecord, ScentError,
} from './scent.mjs';

const NUL = String.fromCharCode(0);
const FIELD = String.fromCharCode(31);
// git ends the line with a period, or with ", reversing" when it reverts a merge.
const REVERT_LINE = /^This reverts commit ([0-9a-f]{40})(?:\.|, reversing)?$/gm;

/**
 * @typedef {import('./scent.mjs').ScentRecord} ScentRecord
 * @typedef {{commit: string, reason: string}} RevertGap
 */

/**
 * Run git in `dir`, or refuse with a ChangeSetError when `dir` is in no repository.
 *
 * @param {string} dir
 * @returns {(args: string[]) => string}
 */
function repoGit(dir) {
  // A replace ref must not change which commits or files an alarm cites.
  const git = gitRunner(dir, { GIT_NO_REPLACE_OBJECTS: '1' });
  try {
    git(['rev-parse', '--git-dir']);
  } catch {
    throw new ChangeSetError(`${dir} is not inside a git repository. Scent is read from git, so the directory `
      + 'must be a git repository.');
  }
  return git;
}

/**
 * Where the marks live: `<git-common-dir>/mirofy/scent.jsonl`, absolute and
 * canonical, so a linked worktree names the same file as the main one.
 *
 * @param {string} dir
 * @returns {string}
 */
export function scentStorePath(dir) {
  const common = repoGit(dir)(['rev-parse', '--git-common-dir']).trim();
  return path.join(canonicalPath(path.resolve(dir, common)), 'mirofy', 'scent.jsonl');
}

/**
 * @param {string} dir
 * @returns {{records: ScentRecord[], gaps: {line:number, reason:string}[], path: string}}
 */
export function readStore(dir) {
  const file = scentStorePath(dir);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { records: [], gaps: [], path: file };
    throw error;
  }
  return { ...parseStore(text), path: file };
}

/**
 * The files a commit changed against its first parent. A rename gives both
 * names (reverting it restores the old one), a copy only the new one, and a
 * deletion still counts.
 *
 * @param {(args: string[]) => string} git
 * @param {string} sha
 * @param {boolean} root
 * @returns {string[]}
 */
function filesOf(git, sha, root) {
  const base = ['diff-tree', '--no-commit-id', '-r', '-M', '--no-ext-diff', '--no-textconv', '--name-status', '-z'];
  const out = git(root ? [...base, '--root', sha] : [...base, `${sha}^`, sha]);
  const tokens = out.split(NUL);
  const files = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];
    if (status === '') continue;
    if (status[0] === 'R' || status[0] === 'C') {
      if (status[0] === 'R') files.push(tokens[i + 1]);
      files.push(tokens[i + 2]);
      i += 2;
    } else {
      files.push(tokens[i + 1]);
      i += 1;
    }
  }
  return files.filter((file) => typeof file === 'string' && file !== '');
}

/**
 * The shas a shallow clone cuts history at: empty in a full clone, null when
 * the clone is shallow and the list cannot be read. Git keeps them in the
 * `shallow` file of the common git directory.
 *
 * @param {(args: string[]) => string} git run at `top`
 * @param {string} top
 * @returns {Set<string>|null}
 */
export function shallowBoundary(git, top) {
  if (git(['rev-parse', '--is-shallow-repository']).trim() !== 'true') return new Set();
  // Git older than 2.31 echoes --path-format back instead of failing, so that
  // answer is not a readable file either and the plain form is tried.
  for (const format of [['--path-format=absolute'], []]) {
    try {
      const file = path.resolve(top, git(['rev-parse', ...format, '--git-path', 'shallow']).trim());
      return new Set(fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean));
    } catch { /* try the next form */ }
  }
  return null;
}

/**
 * Why a commit with no parent here has no known change set, or null when it is
 * a true root commit.
 *
 * @param {string} sha
 * @param {Set<string>|null} shallow from `shallowBoundary`
 * @returns {string|null}
 */
export function boundaryReason(sha, shallow) {
  const short = sha.slice(0, 7);
  if (shallow === null) return `${short} has no parent here and the shallow list could not be read; its change set is unknown`;
  return shallow.has(sha) ? `${short} is at the shallow boundary; its change set is unknown` : null;
}

const LOCK_WAIT_MS = 2000;
const LOCK_RETRY_MS = 50;
const LOCK_STALE_MS = 60000;

/**
 * Run `fn` holding the store's lock: `scent.lock` beside the store, made with
 * exclusive create and holding this writer's nonce. A lock older than a minute
 * is taken over as stale. Only a lock that still holds the nonce is released.
 *
 * @template T
 * @param {string} storeFile
 * @param {() => T} fn
 * @returns {T}
 */
export function withLock(storeFile, fn) {
  const lock = path.join(path.dirname(storeFile), 'scent.lock');
  const nonce = randomUUID();
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(lock, nonce, { flag: 'wx' });
      break;
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error;
    }
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) {
        // Renamed away first: of several waiters only one gets the stale file.
        const stale = `${lock}.${nonce}.stale`;
        fs.renameSync(lock, stale);
        fs.rmSync(stale, { force: true });
        continue;
      }
    } catch { /* released or taken meanwhile: try again */ }
    if (Date.now() >= deadline) throw new ScentError(`another scent writer holds ${lock}; try again`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_MS);
  }
  try {
    return fn();
  } finally {
    let holder = null;
    try {
      holder = fs.readFileSync(lock, 'utf8');
    } catch { /* already gone */ }
    if (holder === nonce) fs.rmSync(lock, { force: true });
  }
}

/**
 * Alarms for every commit reverted inside the window, one per file the
 * reverted commit changed. Anything git cannot answer is a gap with a reason.
 *
 * @param {string} dir
 * @param {{since?: string}} [options]
 * @returns {{alarms: ScentRecord[], gaps: RevertGap[]}}
 */
export function revertsSince(dir, { since = '12.months' } = {}) {
  const git = repoGit(dir);
  const head = resolveCommit(dir, 'HEAD');
  const anchor = new Date(git(['log', '-1', '--format=%cI', head]).trim()).toISOString();
  const { cutoff } = resolveSince(since, anchor);
  const log = git(['log', '-z', '--format=%H' + FIELD + '%cI' + FIELD + '%B', ...(cutoff ? [`--since=${cutoff}`] : []), head]);
  /** @type {ScentRecord[]} */
  const alarms = [];
  /** @type {RevertGap[]} */
  const gaps = [];
  const seen = new Set();
  const top = repositoryTop(dir) ?? dir;
  const shallow = shallowBoundary(repoGit(top), top);
  for (const entry of log.split(NUL)) {
    const [revert, committed, ...rest] = entry.replace(/^\n+/, '').split(FIELD);
    const body = rest.join(FIELD);
    if (!revert || !body) continue;
    const t = new Date(committed.trim()).toISOString();
    const named = [...new Set([...body.matchAll(REVERT_LINE)].map((m) => m[1]))];
    for (const reverted of named) {
      const short = reverted.slice(0, 7);
      try {
        git(['cat-file', '-e', `${reverted}^{commit}`]);
      } catch {
        gaps.push({ commit: reverted, reason: `the reverted commit ${short} is not in this repository's history` });
        continue;
      }
      const parents = git(['rev-list', '--parents', '-n', '1', reverted]).trim().split(' ').length - 1;
      if (parents > 1) {
        gaps.push({ commit: reverted, reason: `${short} is a merge; reverts a merge, so there is no single change set` });
        continue;
      }
      const unknown = parents === 0 ? boundaryReason(reverted, shallow) : null;
      if (unknown !== null) {
        gaps.push({ commit: reverted, reason: unknown });
        continue;
      }
      let files;
      try {
        files = filesOf(git, reverted, parents === 0);
      } catch {
        gaps.push({ commit: reverted, reason: `git could not list the files of ${short}` });
        continue;
      }
      for (const file of files) {
        const candidate = {
          v: 1, kind: 'alarm', source: 'revert', path: file, t, deposit: 1, halfLife: HALF_LIVES['alarm:revert'],
          evidence: { reverted, revert },
        };
        const checked = validRecord(candidate);
        if (checked.ok !== true) {
          gaps.push({ commit: reverted, reason: `${short} changed a file whose name cannot be stored: ${checked.reason}` });
          continue;
        }
        try {
          serialise(checked.record);
        } catch (error) {
          if (!(error instanceof ScentError)) throw error;
          gaps.push({ commit: reverted, reason: `${short} changed a file whose record is too long to store` });
          continue;
        }
        const key = recordKey(checked.record);
        // The key is per revert commit and path (Decision 4): one revert that undoes
        // two commits touching the same file keeps a single alarm for that file.
        if (seen.has(key)) continue;
        seen.add(key);
        alarms.push(checked.record);
      }
    }
  }
  alarms.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)
    || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    || (a.evidence.reverted < b.evidence.reverted ? -1 : a.evidence.reverted > b.evidence.reverted ? 1 : 0));
  return { alarms, gaps };
}

/** Whether a non-empty file lacks a final newline (a torn last line). */
function endsTorn(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    throw error;
  }
  try {
    const { size } = fs.fstatSync(fd);
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 10;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Append the alarms the store does not already hold. Existing lines are never
 * rewritten.
 *
 * `now` is accepted for symmetry with `tidyStore` and is not used: a mark's
 * time is its reverting commit's time, never the clock.
 *
 * @param {string} dir
 * @param {{since?: string, now?: string|number|Date}} [options]
 * @returns {{added: number, already: number, gaps: RevertGap[], path: string}}
 */
export function backfill(dir, { since } = {}) {
  const { alarms, gaps } = revertsSince(dir, since === undefined ? {} : { since });
  const file = scentStorePath(dir);
  const fresh = alarms.length === 0 ? [] : withLock(file, () => {
    const have = new Set(readStore(dir).records.map(recordKey));
    const missing = alarms.filter((alarm) => !have.has(recordKey(alarm)));
    if (missing.length > 0) {
      const lead = endsTorn(file) ? '\n' : '';
      fs.appendFileSync(file, lead + missing.map((alarm) => `${serialise(alarm)}\n`).join(''));
    }
    return missing;
  });
  return { added: fresh.length, already: alarms.length - fresh.length, gaps, path: file };
}

/**
 * Drop faded marks, repeated keys and unreadable lines; lines from a newer
 * Mirofy stay as they are. The result goes to a
 * temp file in the store's directory, which is then renamed over the store.
 *
 * @param {string} dir
 * @param {{now?: string|number|Date}} [options]
 * @returns {{kept: number, removed: number, gaps: number}}
 */
export function tidyStore(dir, { now = Date.now() } = {}) {
  const file = scentStorePath(dir);
  if (!fs.existsSync(file)) return { kept: 0, removed: 0, gaps: 0 };
  const nowMs = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new ScentError('--now is not a time');
  return withLock(file, () => {
    const { text, kept, removed, gaps } = tidyText(fs.readFileSync(file, 'utf8'), nowMs);
    if (removed > 0 || gaps > 0) {
      const temp = `${file}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(temp, text);
        fs.renameSync(temp, file);
      } catch (error) {
        fs.rmSync(temp, { force: true });
        throw error;
      }
    }
    return { kept, removed, gaps };
  });
}

/**
 * @typedef {{path: string, record: ScentRecord, strength: number, via: null | {file: string}}} Smell
 * @typedef {{line?: number, path?: string, reason: string}} SmellGap
 */

const OUTSIDE = '<outside the repository>';

/** Whether a path is absolute in any form: root, UNC, or a drive letter. */
const isAbsolute = (given) => /^([\\/]|[A-Za-z]:)/.test(given);

/** A path given on the command line, as a clean repository-relative POSIX path, or null. */
function cleanPath(given) {
  if (typeof given !== 'string') return null;
  const slashed = given.replace(/\\/g, '/');
  if (slashed === '' || isAbsolute(given) || slashed.split('/').includes('..')) return null;
  const normal = path.posix.normalize(slashed);
  return normal === '.' || normal.startsWith('../') ? null : normal;
}

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The marks on each path, and the marks on the files each path imports at half
 * strength (a mark on X reaches every file that imports X). Never writes.
 *
 * The scan runs only when `spread` is true and the store holds a record, since
 * it costs seconds. If it fails, the direct marks still show and the spread is
 * one gap.
 *
 * @param {string} dir
 * @param {string[]} paths relative to the repository top
 * @param {{now?: number, spread?: boolean}} [options]
 * @returns {Promise<{now: number, paths: string[], marks: Smell[], gaps: SmellGap[], store: string, storeShown: string}>}
 */
export async function smell(dir, paths, { now = Date.now(), spread = true } = {}) {
  const store = readStore(dir);
  /** @type {SmellGap[]} */
  const gaps = store.gaps.map((gap) => ({ ...gap }));
  const wanted = [];
  for (const given of paths) {
    const clean = cleanPath(given);
    if (clean === null) gaps.push({ path: typeof given === 'string' && !isAbsolute(given) ? given.replace(/\\/g, '/') : OUTSIDE, reason: 'not a path inside the repository' });
    else if (!wanted.includes(clean)) wanted.push(clean);
  }
  /** @type {Map<string, ScentRecord[]>} */
  const byPath = new Map();
  for (const record of store.records) {
    if (!byPath.has(record.path)) byPath.set(record.path, []);
    byPath.get(record.path).push(record);
  }
  /** @type {Map<string, Map<string, Smell>>} per queried path, by record key */
  const found = new Map(wanted.map((p) => [p, new Map()]));
  for (const p of wanted) {
    for (const record of byPath.get(p) ?? []) {
      const strength = strengthOf(record, now);
      if (strength >= REMOVE_BELOW) found.get(p).set(recordKey(record), { path: p, record, strength, via: null });
    }
  }
  if (spread && store.records.length > 0 && wanted.length > 0) {
    try {
      // From the top, so that edges and queried paths share one root.
      const { side } = await readWorkingSide(repositoryTop(dir) ?? dir);
      for (const edge of side.dependencies ?? []) {
        const mine = found.get(edge.from);
        if (!mine || !edge.to || edge.from === edge.to) continue;
        // A Go import names a package and cites one file of it; one hop over that
        // file is enough in phase 1 (marks on the package's other files do not spread).
        for (const record of byPath.get(edge.to) ?? []) {
          const strength = strengthOf(record, now) / 2;
          if (strength < REMOVE_BELOW) continue;
          const key = recordKey(record);
          const have = mine.get(key);
          if (have && (have.via === null || have.via.file <= edge.to)) continue;
          mine.set(key, { path: edge.from, record, strength, via: { file: edge.to } });
        }
      }
    } catch (error) {
      gaps.push({ reason: `the files a path imports could not be read, so only direct marks are shown: ${scanFailure(dir, error)}` });
    }
  }
  const marks = [...found.values()].flatMap((m) => [...m.values()]);
  marks.sort((a, b) => (b.strength - a.strength) || byText(a.path, b.path) || byText(a.record.evidence.revert, b.record.evidence.revert)
    || byText(a.via?.file ?? '', b.via?.file ?? ''));
  return { now, paths: wanted, marks, gaps, store: store.path, storeShown: shownStore(dir, store.path) };
}

export { STORE_LABEL };

/** The store as printed: relative to the repository top when inside it, else a fixed label. Never an absolute path. */
function shownStore(dir, file) {
  try {
    const top = canonicalPath(gitRunner(dir)(['rev-parse', '--show-toplevel']).trim());
    const rel = path.relative(top, file).split(path.sep).join('/');
    return rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? STORE_LABEL : rel;
  } catch {
    return STORE_LABEL;
  }
}

/** The first line of a scan error, with the repository and temp directories hidden. */
function scanFailure(dir, error) {
  let text = String(error && error.message ? error.message : error).split(/\r?\n/)[0];
  const hide = [dir, os.tmpdir()];
  try {
    hide.push(canonicalPath(gitRunner(dir)(['rev-parse', '--show-toplevel']).trim()));
    hide.push(canonicalPath(os.tmpdir()));
  } catch { /* the plain names still apply */ }
  for (const name of hide.filter(Boolean).sort((a, b) => b.length - a.length)) {
    for (const form of new Set([name, name.replace(/\\/g, '/'), path.resolve(name)])) text = text.split(form).join('<dir>');
  }
  // Any other absolute path the message names: a drive path, or a root-anchored token.
  return text.replace(/[A-Za-z]:[\\/][^\s'"`]*/g, '<path>').replace(/(^|[\s('"`=])\/[^\s'"`)]+/g, '$1<path>');
}
