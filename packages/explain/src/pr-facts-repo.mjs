// What the red flags read from a repository: the change set from the merge
// base, `package.json` on each side, and the autorun reader on each side.
// Nothing in the repository is run; scans read files.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readAutorun } from '../../scanner/src/adapters/autorun.mjs';
import {
  ChangeSetError, diffChanges, mergeBase, onInterrupt, repositoryTop, resolveCommit, storedText, withRevisionCheckout, workingTreeChanges,
} from './git-history.mjs';
import { impactForRepository } from './impact-repo.mjs';
import { hotspotsForRepository } from './hotspots-repo.mjs';
import { scrubScratchPaths } from './scratch-paths.mjs';
import { assemblePrFacts, hotspotsTouched, reachOf, redFlags } from './pr-facts.mjs';
import { COLLISIONS_LIMIT, COLLISIONS_SECONDS, collisionsForRepository } from './pr-collisions.mjs';
import { lanesForRepository } from './lanes-repo.mjs';

const isPackageJson = (file) => file === 'package.json' || file.endsWith('/package.json');

/**
 * @param {string} dir
 * @param {{mergeBase: string, head: string, headInPlace: boolean, baseAutorun?: any}} sides full shas; `headInPlace` says the
 *   checkout at `dir` is exactly `head` (so no temporary checkout is needed); `baseAutorun` is the base's read when a
 *   caller already holds a checkout of the merge base
 */
export async function readRedFlagInputs(dir, { mergeBase, head, headInPlace, baseAutorun = null }) {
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
    const base = baseAutorun ?? await withRevisionCheckout(dir, mergeBase, async (_dir, root) => readAutorun(root));
    const headRead = headInPlace
      ? readAutorun(repositoryTop(dir) ?? dir)
      : await withRevisionCheckout(dir, head, async (_dir, root) => readAutorun(root));
    autorun = { base, head: headRead };
  } catch (error) {
    autorun = { reason: `the automatic-trigger reader could not run: ${scrubScratchPaths(error.message)}` };
  }
  return { changes, manifests, autorun };
}

const slashed = (text) => text.split('\\').join('/');
/** The first line of an error, with the scratch copy of the rule file named as the rule file and no scratch path left. */
export function reasonOf(error, { rulesPath, scratch, rulesName }) {
  const variants = (target) => {
    const out = new Set([target, slashed(target)]);
    try { const real = fs.realpathSync.native(target); out.add(real); out.add(slashed(real)); } catch { /* not there */ }
    return [...out].sort((a, b) => b.length - a.length);
  };
  let text = String(error?.message ?? error).split('\n')[0];
  for (const form of variants(rulesPath)) text = text.split(form).join(rulesName);
  for (const form of variants(scratch)) text = text.split(form).join('<scratch>');
  return scrubScratchPaths(text);
}

const COLLISIONS = Object.freeze({ enabled: 'true', pulls: null, gap: null, self: null, limit: COLLISIONS_LIMIT, seconds: COLLISIONS_SECONDS });

/**
 * Reach, hotspots touched, red flags and collisions with other open pull
 * requests, judged under the base's rules. A part that fails is a stated reason
 * for that part only; a base or head that names no commit is the caller's error
 * and propagates.
 *
 * @param {string} dir
 * @param {{base: string, head: string, baseRef?: string|null, rulesName?: string,
 *   collisions?: {enabled?: unknown, pulls?: unknown, gap?: string|null, self?: number|null, limit?: unknown, seconds?: unknown},
 *   lanesOf?: import('./pr-collisions.mjs').LanesOf, now?: () => number}} options `collisions.pulls` is the REST API's list of open
 *   pull requests into the base; `lanesOf` and `now` replace Lanes and the clock (tests)
 * @returns {Promise<{facts: object, warnings: string[]}>}
 */
export async function prFactsForRepository(dir, {
  base, head, baseRef = null, rulesName = 'architecture-rules.json', collisions: collisionOptions = COLLISIONS,
  lanesOf = lanesForRepository, now = () => Date.now(),
}) {
  const baseSha = resolveCommit(dir, base);
  const headSha = resolveCommit(dir, head);
  const common = mergeBase(dir, baseSha, headSha);
  if (!common) throw new ChangeSetError(`${base} and ${head} share no history, so there is no change between them to measure`);
  /** @type {string[]} */
  const warnings = [];

  // The base's rule file judges every section, never the pull request's own.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-prfacts-'));
  const removeScratch = () => fs.rmSync(scratch, { recursive: true, force: true });
  const forget = onInterrupt(removeScratch);
  try {
    const rulesPath = path.join(scratch, 'rules.json');
    const why = (error) => reasonOf(error, { rulesPath, scratch, rulesName });
    const stored = storedText(dir, `${baseSha}:./${rulesName}`);
    if (stored !== null) fs.writeFileSync(rulesPath, stored);

    let reach;
    try {
      const { report } = await impactForRepository(dir, { base: baseSha, head: headSha, rulesPath });
      warnings.push(...(report.warnings ?? []));
      reach = reachOf(report);
    } catch (error) {
      reach = { checked: false, reason: `reach could not be read: ${why(error)}` };
    }

    // When the merge base is the base, one checkout serves the ranking and the base's autorun read.
    let baseAutorun = null;
    let hotspots;
    try {
      const changes = diffChanges(dir, { from: common, to: headSha });
      const report = await withRevisionCheckout(dir, baseSha, async (checkout, root) => {
        if (common === baseSha) {
          try { baseAutorun = readAutorun(root); } catch { baseAutorun = null; }
        }
        return (await hotspotsForRepository(checkout)).report;
      }, warnings);
      hotspots = hotspotsTouched(report, changes);
    } catch (error) {
      hotspots = { checked: false, reason: `hotspots could not be read: ${why(error)}` };
    }

    let flags;
    try {
      const headInPlace = resolveCommit(dir, 'HEAD') === headSha
        && (({ changed, deleted }) => changed.length === 0 && deleted.length === 0)(workingTreeChanges(dir));
      const inputs = await readRedFlagInputs(dir, { mergeBase: common, head: headSha, headInPlace, baseAutorun });
      flags = redFlags({ ...inputs, baseSha: common, headSha });
    } catch (error) {
      flags = { checked: false, reason: `red flags could not be read: ${why(error)}` };
    }

    // One scan cache for every pair: the base and this head are scanned once, each other head and its merge once.
    let collisions;
    try {
      collisions = await collisionsForRepository(dir, {
        ...COLLISIONS, ...collisionOptions, base: { sha: baseSha, ref: baseRef ?? base }, head: headSha,
        // Entries are held to the base branch only when its name is given; a base given as a sha names no branch.
        target: baseRef, rulesPath, scans: new Map(), lanesOf, now,
      });
      if (collisions.checked) {
        collisions.notCompared = collisions.notCompared.map((entry) => ({ ...entry, reason: why(entry.reason) }));
      } else {
        collisions = { checked: false, reason: why(collisions.reason) };
      }
    } catch (error) {
      collisions = { checked: false, reason: `collisions could not be read: ${why(error)}` };
    }

    const facts = assemblePrFacts({
      base: { sha: baseSha, ref: baseRef ?? base }, head: { sha: headSha }, mergeBase: common,
      reach, hotspots, redFlags: flags, collisions,
    });
    return { facts, warnings };
  } finally {
    forget();
    removeScratch();
  }
}
