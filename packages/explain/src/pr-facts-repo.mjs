// What the red flags read from a repository: the change set from the merge
// base, `package.json` on each side, and the autorun reader on each side.
// Nothing in the repository is run; scans read files.

import { readAutorun } from '../../scanner/src/adapters/autorun.mjs';
import { diffChanges, repositoryTop, storedText, withRevisionCheckout } from './git-history.mjs';

const isPackageJson = (file) => file === 'package.json' || file.endsWith('/package.json');

/**
 * @param {string} dir
 * @param {{mergeBase: string, head: string, headInPlace: boolean}} sides full shas; `headInPlace` says the
 *   checkout at `dir` is exactly `head` (so no temporary checkout is needed)
 */
export async function readRedFlagInputs(dir, { mergeBase, head, headInPlace }) {
  const changes = diffChanges(dir, { from: mergeBase, to: head });
  // `./` makes git read the path relative to `dir`, as the change set is.
  const textAt = (sha, file) => storedText(dir, `${sha}:./${file}`);
  const manifests = changes.filter((change) => isPackageJson(change.path) || (change.from != null && isPackageJson(change.from)))
    .map((change) => ({
      path: change.path,
      before: change.status === 'added' ? null : textAt(mergeBase, change.from ?? change.path),
      after: change.status === 'deleted' ? null : textAt(head, change.path),
    }));
  let autorun;
  try {
    const base = await withRevisionCheckout(dir, mergeBase, async (_dir, root) => readAutorun(root));
    const headRead = headInPlace
      ? readAutorun(repositoryTop(dir) ?? dir)
      : await withRevisionCheckout(dir, head, async (_dir, root) => readAutorun(root));
    autorun = { base, head: headRead };
  } catch (error) {
    autorun = { reason: `the automatic-trigger reader could not run: ${error.message}` };
  }
  return { changes, manifests, autorun };
}
