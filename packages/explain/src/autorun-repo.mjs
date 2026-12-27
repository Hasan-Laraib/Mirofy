// Read a repository's autorun map and attribute every cited line by git blame.
//
// The reader opens files; git is asked only `rev-parse`, `ls-files`, `diff`
// and `blame`. Nothing the repository says is run.

import path from 'node:path';
import { readAutorun } from '../../scanner/src/adapters/autorun.mjs';
import { assembleAutorun, inert } from './autorun.mjs';
import { blameLines, diffChanges, filesOfState, repositoryTop, resolveCommit } from './git-history.mjs';

/**
 * @param {string} dir
 * @param {{blame?: boolean, blameOf?: typeof blameLines}} [options] `blameOf` is the reader of one file's lines (for tests)
 * @returns {Promise<{report: object, warnings: string[]}>}
 */
export async function autorunForRepository(dir, { blame = true, blameOf = blameLines } = {}) {
  const root = path.resolve(dir);
  const read = readAutorun(root);
  const warnings = [];
  let revision = null;
  try {
    revision = resolveCommit(root, 'HEAD');
  } catch {
    if (blame) {
      warnings.push(repositoryTop(root) === null
        ? 'not a git repository: lines are cited without a revision and not attributed'
        : 'this repository has no commit yet: lines are cited without a revision and not attributed');
    }
  }
  const dirty = new Set();
  const byPath = new Map();
  const untracked = [];
  let status = 'skipped';
  if (revision) {
    for (const change of diffChanges(root, { worktree: true })) dirty.add(change.path);
  }
  if (blame) {
    if (!revision) {
      status = 'no-history';
    } else {
      status = 'blamed';
      const tracked = new Set(filesOfState(root, { index: true }));
      const cited = new Map();
      for (const item of [...read.entries, ...read.unicode]) {
        if (!cited.has(item.path)) cited.set(item.path, new Set());
        cited.get(item.path).add(item.line);
      }
      for (const file of [...cited.keys()].sort()) {
        if (!tracked.has(file)) {
          untracked.push(file);
          continue;
        }
        const lines = [...cited.get(file)];
        const blamed = blameOf(root, file, lines);
        // blameLines swallows a failure, so nothing back for cited lines is the only sign of one.
        if (lines.length && blamed.size === 0) warnings.push(`could not attribute ${inert(file)}: git blame gave nothing`);
        byPath.set(file, blamed);
      }
    }
  }
  const report = assembleAutorun({ read, revision, dirty, attribution: { status, untracked, byPath } });
  return { report, warnings };
}
