// `lanes` against a real repository: resolve the refs and the base, land each
// lane on the base, scan the base, each landed lane and each clean pairwise
// merge of landed lanes once, and hand the scanned sides to the pure analysis
// (lanes.mjs). Also the planned-scope mode, where lanes are globs read at the
// base and no merge exists to check.
//
// Each lane is judged as it would land on the base. Its changes run from its
// own fork point (the merge base of the base and the lane), so commits the base
// gained after the lane forked are never counted as the lane's. Its landed
// state is the lane itself when it already contains the base, else the merge
// of the base and the lane; when that merge conflicts, the lane does not land
// cleanly and no pair merge is built for it.
//
// Nothing here touches the user's branches, index or working tree: every scan
// is a temporary checkout and the merges are dangling commits.

import {
  ChangeSetError, defaultBranchRef, diffChanges, mergeBase, mergeCommit, mergeTrees, readChangeHistory, resolveCommit,
} from './git-history.mjs';
import path from 'node:path';
import { readRevisionSide } from './impact-repo.mjs';
import { DEFAULT_TEST_PATTERNS, analyseImpact, compileGlob } from './impact.mjs';
import { analyseLanes, MAX_LANES } from './lanes.mjs';
import { lanesDrawing } from './lanes-map.mjs';
import { assertTestsUnquoted, checkedTimeoutSeconds, resolveShares, runProof, usesTests } from './proof.mjs';

const HISTORY_COMMITS = 200;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const NUL = String.fromCharCode(0);

const MERGE_CHECKS = {
  refs: 'Each pair was merged in memory, as git would merge it, and the merged state was scanned; nothing was written to '
    + 'any branch, the index or the working tree.',
  landed: 'Lanes that fork before the base\'s tip were first merged onto it in memory the same way, so each lane is '
    + 'judged as it would land on the base, by its own changes only.',
  scopes: 'Merge checks do not run for planned scopes: there is no merge to build, so an "independent" pair here means '
    + 'only that the scopes share no file and neither imports what the other owns at the base. Whether the finished '
    + 'changes will merge, or break together, is not established.',
};

/** Touch counts over the base's recent history: commits read, and commits touching each path (once per commit). */
function touchHistory(dir, revision) {
  const log = readChangeHistory(dir, { revision, maxCommits: HISTORY_COMMITS });
  const touches = new Map();
  for (const commit of log.commits) {
    const paths = new Set();
    for (const file of commit.files) {
      paths.add(file.path);
      if (file.from) paths.add(file.from);
    }
    for (const file of paths) touches.set(file, (touches.get(file) ?? 0) + 1);
  }
  return { commits: log.commits.length, touches };
}

/**
 * A lane as it would land on the base: the lane itself when it already
 * contains the base, the base when the base already contains the lane, else
 * the merge of the two as a dangling commit. `landed` is null when that merge
 * conflicts, with the conflicted paths.
 */
function landOn(dir, baseSha, sha, fork) {
  if (fork === baseSha) return { landed: sha, conflicts: [] };
  if (fork === sha) return { landed: baseSha, conflicts: [] };
  const { tree, clean, conflicts } = mergeTrees(dir, baseSha, sha);
  if (!clean) return { landed: null, conflicts: [...conflicts].sort(byText) };
  return { landed: mergeCommit(dir, tree, baseSha, sha), conflicts: [] };
}

/**
 * One scan per distinct (directory, rule file, sha), whoever asks. `cache` is the caller's, so a later call
 * reuses these scans; its keys are `<absolute dir>\0<absolute rulesPath or ''>\0<sha>`, because a scan
 * depends on all three. The warnings a scan produced are kept with it and replayed, once, into the warnings of
 * every scanner that uses it; a scan that fails is dropped from the cache.
 * @param {string} dir @param {string[]} warnings @param {{rulesPath?: string, cache?: Map<string, any>}} [settings]
 */
function scanner(dir, warnings, { rulesPath, cache } = {}) {
  const held = cache ?? new Map();
  const prefix = `${path.resolve(dir)}${NUL}${rulesPath ? path.resolve(rulesPath) : ''}${NUL}`;
  const replayed = new Set();
  return async (sha) => {
    const key = `${prefix}${sha}`;
    if (!held.has(key)) {
      const own = [];
      // The warnings the scan produced stay on its promise, so a cached scan can replay them.
      const promise = Object.assign(readRevisionSide(dir, sha, { warnings: own, rulesPath }), { warnings: own });
      held.set(key, promise);
      promise.catch(() => { if (held.get(key) === promise) held.delete(key); });
    }
    const promise = held.get(key);
    const scanned = await promise;
    if (!replayed.has(key)) {
      replayed.add(key);
      warnings.push(...(promise.warnings ?? []));
    }
    return scanned;
  };
}

function baseRefOf(dir, base) {
  if (base) return base;
  const found = defaultBranchRef(dir);
  if (!found) {
    throw new ChangeSetError('no --base given, and the default branch is not known here (origin/HEAD is not set). '
      + 'Name the base with --base <ref>.');
  }
  return found;
}

async function refsMode(dir, { refs, base, prove, testPatterns, names, rulesPath, cache }, warnings) {
  if (refs.length < 2 || refs.length > MAX_LANES) {
    throw new ChangeSetError(`lanes compares between 2 and ${MAX_LANES} refs; got ${refs.length}`);
  }
  if (names) {
    if (names.length !== refs.length) throw new ChangeSetError(`names must give one name per ref: ${names.length} names for ${refs.length} refs`);
    if (names.some((name) => !name)) throw new ChangeSetError('names must not hold an empty name');
    const dup = names.find((name, index) => names.indexOf(name) !== index);
    if (dup !== undefined) throw new ChangeSetError(`names must be unique; ${JSON.stringify(dup)} is given twice`);
  }
  const baseRef = baseRefOf(dir, base);
  const shas = refs.map((ref) => resolveCommit(dir, ref));
  const baseSha = resolveCommit(dir, baseRef);
  const seen = new Map();
  refs.forEach((ref, index) => {
    if (seen.has(shas[index])) throw new ChangeSetError(`${JSON.stringify(seen.get(shas[index]))} and ${JSON.stringify(ref)} name the same commit, so there is nothing to compare`);
    seen.set(shas[index], ref);
  });
  const forks = refs.map((ref, index) => {
    const fork = mergeBase(dir, baseSha, shas[index]);
    if (!fork) throw new ChangeSetError(`${JSON.stringify(ref)} shares no history with ${JSON.stringify(baseRef)}, so there is no base to compare it from`);
    return fork;
  });

  const scan = scanner(dir, warnings, { rulesPath, cache });
  const baseScan = await scan(baseSha);
  const lanes = [];
  for (const [index, ref] of refs.entries()) {
    const sha = shas[index];
    const { landed, conflicts } = landOn(dir, baseSha, sha, forks[index]);
    // A lane that does not land is read at its own commit: coupling still runs there.
    const scanned = await scan(landed ?? sha);
    lanes.push({ name: names?.[index] ?? ref, ref, sha, fork: forks[index], landed, landingConflicts: conflicts,
      changes: diffChanges(dir, { from: forks[index], to: sha }), side: scanned.side, ruleFile: scanned.ruleFile });
  }
  lanes.sort((x, y) => byText(x.name, y.name));

  const merges = [];
  for (let i = 0; i < lanes.length; i += 1) {
    for (let j = i + 1; j < lanes.length; j += 1) {
      const [x, y] = [lanes[i], lanes[j]];
      const notLanded = [x, y].filter((lane) => !lane.landed).map((lane) => lane.name);
      if (notLanded.length) {
        merges.push({ a: x.name, b: y.name, clean: false, conflicts: [], sha: null, side: null, notLanded });
        continue;
      }
      // When one landed state already contains the other, the merge is the later one
      // itself: no merge commit is built, and the merge is cited at that state's sha.
      const contained = mergeBase(dir, x.landed, y.landed);
      if (contained === x.landed || contained === y.landed) {
        const sha = contained === x.landed ? y.landed : x.landed;
        const scanned = await scan(sha);
        merges.push({ a: x.name, b: y.name, clean: true, conflicts: [], sha, side: scanned.side, ruleFile: scanned.ruleFile });
        continue;
      }
      const { tree, clean, conflicts } = mergeTrees(dir, x.landed, y.landed);
      if (!clean) { merges.push({ a: x.name, b: y.name, clean, conflicts, sha: null, side: null }); continue; }
      const sha = mergeCommit(dir, tree, x.landed, y.landed);
      const scanned = await scan(sha);
      merges.push({ a: x.name, b: y.name, clean, conflicts, sha, side: scanned.side, ruleFile: scanned.ruleFile });
    }
  }
  const report = analyseLanes({
    base: { sha: baseSha, ref: baseRef, side: baseScan.side, ruleFile: baseScan.ruleFile },
    lanes, merges, history: touchHistory(dir, baseSha),
  });
  // A lane that is the base itself changes nothing, so every pair it is in reads "independent" for want of
  // anything to compare. Say so, in the warnings and in that lane's note.
  const notes = { ...report.notes };
  for (const lane of lanes) {
    if (!lane.landed) {
      warnings.push(`lane ${lane.name} does not land cleanly on ${baseRef}: text conflict in ${lane.landingConflicts.join(', ')}`);
    }
    if (lane.changes.length) continue;
    const message = `lane ${lane.name} has no changes relative to ${baseRef}`;
    warnings.push(message);
    notes[lane.name] = `${message}, so it cannot collide with anything.`;
  }
  const pairs = report.pairs.map((pair) => ({ ...pair, merged: pair.together !== null }));
  const proof = prove ? await proveAll(dir, { prove, pairs, lanes, merges, baseSide: baseScan.side, testPatterns }, warnings) : null;
  // Only a lane that forked before the base's tip and is not already in it was merged onto the base.
  const mergedOnto = lanes.some((lane) => lane.landed && lane.landed !== lane.sha && lane.fork !== lane.sha);
  const mergeChecks = mergedOnto ? `${MERGE_CHECKS.refs} ${MERGE_CHECKS.landed}` : MERGE_CHECKS.refs;
  const full = { ...report, mode: 'refs', baseRef, mergeChecks, notes, pairs,
    ...(testPatterns.length ? { testPatterns } : {}), ...(proof ? { proof } : {}) };
  const drawing = lanesDrawing({ base: { sha: baseSha, ref: baseRef }, given: refs.map((ref, index) => names?.[index] ?? ref), baseSide: baseScan.side,
    laneSides: new Map(lanes.map((lane) => [lane.name, lane.side])), report: full });
  return { report: full, drawing };
}

/** Test files a state reaches from the given changes (import reachability, never coverage). */
const testsReached = (changes, head, base, testPatterns) => analyseImpact({ changes, head, base, ...(testPatterns.length ? { testPatterns } : {}) })
  .tests.map((entry) => entry.path);

/**
 * Run the user's command on each lane as it lands on the base and on each
 * clean merge of landed lanes, once per (sha, tests) however many pairs share
 * it; fills `pair.proof`, and turns a pair whose sides pass and whose merge
 * fails into breaks-together. A lane that does not land has no state to run:
 * its side is null.
 */
async function proveAll(dir, { prove, pairs, lanes, merges, baseSide, testPatterns }, warnings) {
  const options = { command: prove.command, setup: prove.setup ?? null, share: prove.share ?? [],
    timeoutSeconds: checkedTimeoutSeconds(prove.timeoutSeconds) };
  const wantsTests = usesTests(options.command);
  const laneOf = new Map(lanes.map((lane) => [lane.name, lane]));
  const mergeOf = new Map(merges.map((merge) => [[merge.a, merge.b].join(NUL), merge]));
  const cache = new Map();
  const runs = [];
  const run = async (sha, tests, label) => {
    const key = [sha, wantsTests ? tests.join(NUL) : ''].join(NUL);
    if (!cache.has(key)) {
      const result = await runProof(dir, sha, options, { tests: wantsTests ? tests : null }, warnings);
      const record = { sha, states: [], outcome: result.outcome, ran: result.ran, command: result.command,
        ...(result.setup ? { setup: result.setup } : {}), exitCode: result.exitCode, durationMs: result.durationMs, tail: result.tail,
        checkout: `temporary checkout of ${sha.slice(0, 12)}` };
      runs.push(record);
      cache.set(key, { result, record });
    }
    const { result, record } = cache.get(key);
    if (!record.states.includes(label)) record.states.push(label);
    return result;
  };
  const laneTests = new Map(lanes.map((lane) => [lane.name, testsReached(lane.changes, lane.side, baseSide, testPatterns)]));

  for (const pair of pairs) {
    const a = laneOf.get(pair.a);
    const b = laneOf.get(pair.b);
    const merge = mergeOf.get([pair.a, pair.b].join(NUL));
    const ta = laneTests.get(pair.a);
    const tb = laneTests.get(pair.b);
    const proof = {
      a: a.landed ? await run(a.landed, ta, `lane ${a.name}`) : null,
      b: b.landed ? await run(b.landed, tb, `lane ${b.name}`) : null,
      merge: merge?.clean ? await run(merge.sha, [...new Set([...ta, ...tb])].sort(byText), `merge of ${a.name} + ${b.name}`) : null,
    };
    pair.proof = proof;
    if (pair.together) {
      const brokenByMerge = proof.a?.outcome === 'pass' && proof.b?.outcome === 'pass' && proof.merge?.outcome === 'fail';
      pair.together = { ...pair.together, proof: brokenByMerge };
      if (brokenByMerge) pair.verdict = 'breaks-together';
    }
  }
  return { command: options.command, setup: options.setup, share: options.share, timeoutSeconds: options.timeoutSeconds,
    testPatterns: testPatterns.length ? testPatterns : [...DEFAULT_TEST_PATTERNS], runs };
}

async function scopesMode(dir, { scopes, base, testPatterns }, warnings) {
  if (scopes.length < 2 || scopes.length > MAX_LANES) {
    throw new ChangeSetError(`lanes compares between 2 and ${MAX_LANES} scopes; got ${scopes.length}`);
  }
  const names = scopes.map((scope) => String(scope.name));
  if (new Set(names).size !== names.length) throw new ChangeSetError('every scope needs its own name');
  const baseRef = base || defaultBranchRef(dir) || 'HEAD';
  if (!base && baseRef === 'HEAD') warnings.push('no --base given and no default branch known (origin/HEAD is not set); scopes are read at HEAD');
  const baseSha = resolveCommit(dir, baseRef);
  const baseScan = await scanner(dir, warnings)(baseSha);
  const files = [...baseScan.side.files].sort(byText);

  const lanes = scopes.map((scope) => {
    const globs = (Array.isArray(scope.globs) ? scope.globs : []).map((glob) => String(glob).replaceAll('\\', '/'));
    if (!globs.length) throw new ChangeSetError(`scope ${JSON.stringify(String(scope.name))} has no globs`);
    const patterns = globs.map(compileGlob);
    const owned = files.filter((file) => patterns.some((pattern) => pattern.test(file)));
    if (!owned.length) throw new ChangeSetError(`scope ${JSON.stringify(String(scope.name))} matches no file at ${baseRef} (globs: ${globs.join(', ')})`);
    return { name: String(scope.name), sha: baseSha, changes: owned.map((file) => ({ status: 'given', path: file })),
      side: baseScan.side, ruleFile: baseScan.ruleFile };
  }).sort((x, y) => byText(x.name, y.name));

  const report = analyseLanes({
    base: { sha: baseSha, side: baseScan.side, ruleFile: baseScan.ruleFile },
    lanes, merges: [], history: touchHistory(dir, baseSha),
  });
  const pairs = report.pairs.map((pair) => {
    const owned = { ...pair, merged: false };
    if (!pair.overlap.length) return owned;
    return { ...owned, verdict: 'conflict', conflicts: pair.overlap, reason: 'both scopes own this file' };
  });
  const full = { ...report, mode: 'scopes', baseRef, mergeChecks: MERGE_CHECKS.scopes, pairs, ...(testPatterns.length ? { testPatterns } : {}) };
  const drawing = lanesDrawing({ base: { sha: baseSha, ref: baseRef }, given: names, baseSide: baseScan.side,
    laneSides: new Map(lanes.map((lane) => [lane.name, lane.side])), report: full });
  return { report: full, drawing };
}

/**
 * Compile every glob a lanes run is given, as the run would ('\' read as '/'),
 * so a glob that cannot be compiled is refused before any scan.
 *
 * @param {string[]} globs scope globs and test patterns
 * @throws {TypeError} for a glob longer than MAX_GLOB_LENGTH characters
 */
export function checkLaneGlobs(globs) {
  for (const glob of globs) compileGlob(String(glob).replaceAll('\\', '/'));
}

/**
 * Which parallel changes collide.
 *
 * @param {string} dir
 * @param {{refs?: string[], base?: string, scopes?: Array<{name: string, globs: string[]}>, prove?: object|null, testPatterns?: string[], names?: string[]|null, rulesPath?: string|null, scans?: Map<string, any>|null}} settings
 *   `testPatterns` are globs for the files that count as tests (default: impact's); they are reported when given.
 *   `names` are display names, one per ref, unique; `rulesPath` is the one rule file every side is judged by;
 *   `scans` is a caller's Map of scans, used instead of a fresh one; it is keyed by absolute directory, absolute
 *   rulesPath and sha together, so calls with another directory or rule file never share an entry.
 *   `prove` is {command, setup?, share?, timeoutSeconds?}: run that command on each lane and each clean merge.
 * @returns {Promise<{report: object, warnings: string[], drawing: object}>}
 *   `drawing` is the base model, the lane letters in the order given and the component of every changed file,
 *   for the map; the report does not hold it.
 */
export async function lanesForRepository(dir, { refs = [], base, scopes = [], prove = null, testPatterns: givenPatterns = [],
  names = null, rulesPath = null, scans = null } = {}) {
  const testPatterns = givenPatterns.map(String);
  /** @type {string[]} */
  const warnings = [];
  if (names != null && !Array.isArray(names)) throw new ChangeSetError('names must be a list of display names, one per ref');
  if (names && scopes.length) throw new ChangeSetError('names apply to refs, not to planned scopes');
  if (refs.length && scopes.length) throw new ChangeSetError('name refs or planned scopes, not both');
  if (!refs.length && !scopes.length) throw new ChangeSetError('name the refs to compare, or planned scopes with --scope name=glob');
  if (prove) {
    if (scopes.length) throw new ChangeSetError('--prove runs a command on real branches; planned scopes have no state to run it on');
    if (!String(prove.command ?? '').trim()) throw new ChangeSetError('--prove needs a command to run');
    resolveShares(dir, prove.share ?? []);
    checkedTimeoutSeconds(prove.timeoutSeconds);
    if (usesTests(prove.command)) assertTestsUnquoted(prove.command);
  }
  const { report, drawing } = refs.length
    ? await refsMode(dir, { refs, base, prove, testPatterns,
      names: names ? names.map(String) : null, rulesPath: rulesPath ?? undefined, cache: scans ?? undefined }, warnings)
    : await scopesMode(dir, { scopes, base, testPatterns }, warnings);
  return { report, warnings, drawing };
}
