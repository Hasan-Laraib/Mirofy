// Commits touching a path, read from a real repository.
//
// `timeline.mjs` takes `commitsFor` as an argument so that it stays a pure
// function the tests can drive with a fixed history. This is the
// implementation that reads an actual repository, kept BESIDE it rather than
// inside it -- both the `timeline` command and the MCP server need the same
// one, and two copies of a git invocation drift the moment either is touched.

import { execFileSync } from 'node:child_process';

// git's --format field separator, built from a char code rather than written
// as an escape.
//
// This is not fussiness. The separator here was a literal control byte in the
// source, and every tool that rewrites this file -- including the one that
// generates the published pipeline -- is one bad escape away from turning it
// into the two ordinary characters that would split nothing, hand every field
// back as a single string, and report a commit whose sha was the entire log
// line. A char code cannot be collapsed into something else.
const FIELD = String.fromCharCode(31);
const NEWLINE = String.fromCharCode(10);

/**
 * A `commitsFor(path)` function bound to one repository.
 *
 * Results are memoised per path: a model cites the same file from several
 * components, and `git log --follow` is the expensive part of a timeline.
 *
 * @param {string} repoRoot
 * @param {{since?: string}} [options]
 * @returns {(filePath: string) => Array<{sha: string, date: string, author: string, subject: string}>}
 */
export function commitsForRepo(repoRoot, options = {}) {
  const cache = new Map();
  return function commitsFor(filePath) {
    if (cache.has(filePath)) return cache.get(filePath);
    let commits = [];
    try {
      const format = ['%H', '%ad', '%an', '%s'].join(FIELD);
      const args = ['log', '--follow', '--date=iso-strict', `--format=${format}`];
      if (options.since) args.push(`--since=${options.since}`);
      args.push('--', filePath);
      const out = execFileSync('git', args, {
        cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
      commits = out.split(NEWLINE).filter(Boolean).map((line) => {
        const [sha, date, author, subject] = line.split(FIELD);
        return { sha: String(sha).slice(0, 7), date, author, subject };
      });
    } catch {
      // A path git does not know is not an error: the model can cite a file
      // that was deleted, or that lives in another repository entirely. It
      // simply has no history here, and an empty list says exactly that.
      commits = [];
    }
    cache.set(filePath, commits);
    return commits;
  };
}

/**
 * Tags and commit subjects, for a history timeline (history-timeline.mjs).
 *
 * A tag's commit is the PEELED object (`*objectname`) for an annotated tag and
 * the object itself for a lightweight one, so the sha cited is always a
 * commit, never a tag object. Its date is git's creatordate: the tagger date,
 * or the commit date for a lightweight tag.
 *
 * @param {string} repoRoot
 * @returns {{tags: Array<{name: string, sha: string, date: string, missing?: boolean}>, commits: Array<{sha: string, date: string, subject: string}>, shallow: boolean}}
 */
export function readHistory(repoRoot) {
  // No pager, and no signature verification output mixed into the log lines a
  // user's `log.showSignature = true` would otherwise add.
  const run = (args, input) => execFileSync('git', ['--no-pager', '-c', 'log.showSignature=false', ...args], {
    cwd: repoRoot, encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024, ...(input === undefined ? {} : { input }),
  });
  const shallow = run(['rev-parse', '--is-shallow-repository']).trim() === 'true';
  // A tag can point at an object this clone does not hold (a shallow clone, a
  // partial fetch). for-each-ref dies on such a ref the moment it is asked for
  // a date, so list names first, ask git which objects exist, and read dates
  // only for those. The others are reported as missing commits -- the real
  // reason -- instead of failing the read or blaming a "missing date".
  const exists = (shas) => {
    if (!shas.length) return [];
    const lines = run(['cat-file', '--batch-check=%(objecttype)'], `${shas.join(NEWLINE)}${NEWLINE}`).split(NEWLINE);
    return shas.map((_, index) => (lines[index] ?? '').trim());
  };
  const listed = run(['for-each-ref', 'refs/tags', `--format=%(refname)${FIELD}%(objectname)`]).split(NEWLINE).filter(Boolean)
    .map((line) => line.split(FIELD));
  const objectTypes = exists(listed.map(([, sha]) => sha));
  /** @type {Array<{name: string, sha: string, date: string, missing?: boolean}>} */
  const tags = [];
  const readable = [];
  listed.forEach(([ref, sha], index) => {
    const name = ref.replace(/^refs\/tags\//, '');
    if (!objectTypes[index] || objectTypes[index].endsWith('missing')) tags.push({ name, sha, date: '', missing: true });
    else readable.push(ref);
  });
  const tagFormat = ['%(refname:short)', '%(objectname)', '%(*objectname)', '%(creatordate:iso-strict)'].join(FIELD);
  for (let start = 0; start < readable.length; start += 200) {
    const chunk = readable.slice(start, start + 200);
    for (const line of run(['for-each-ref', `--format=${tagFormat}`, ...chunk]).split(NEWLINE).filter(Boolean)) {
      const [name, object, peeled, date] = line.split(FIELD);
      tags.push({ name, sha: peeled || object, date });
    }
  }
  // An annotated tag held without the commit it names: the same gap.
  const held = tags.filter((tag) => !tag.missing);
  const targetTypes = exists(held.map((tag) => tag.sha));
  held.forEach((tag, index) => {
    if (targetTypes[index] !== 'commit') tag.missing = true;
  });
  tags.sort((x, y) => x.name.localeCompare(y.name));
  let commits = [];
  try {
    commits = run(['log', '--date=iso-strict', `--format=${['%H', '%cd', '%s'].join(FIELD)}`]).split(NEWLINE).filter(Boolean).map((line) => {
      const [sha, date, subject] = line.split(FIELD);
      return { sha, date, subject };
    });
  } catch {
    // A repository with no commits yet has no log; that is an empty history.
    commits = [];
  }
  return { tags, commits, shallow };
}
