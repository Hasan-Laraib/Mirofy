// `receipt` against a real repository: choose the change, read both sides
// once (impact's scans), and hand the pieces to the pure assembly in
// receipt.mjs.
//
// Shared by the CLI and the MCP server. The order is fixed: everything the
// caller passed is validated before anything is scanned, so a bad range, a
// staged receipt of a range, an unusable Proof setting, unreadable claims or
// an unreadable baseline file costs no scan and leaves no scratch behind.
//
// Nothing here touches the user's branches, index, working tree or worktree
// list. The scans are impact's (the working tree in place, the index as a
// temporary copy, a revision as a temporary checkout when the checkout is not
// it), and Proof runs in a temporary checkout of a commit: the base, the range
// head, or a dangling snapshot of the index or the working tree made through a
// temporary index (snapshotCommit). Nothing runs that the caller did not pass.

import fs from 'node:fs';
import path from 'node:path';
import { ChangeSetError, snapshotCommit } from './git-history.mjs';
import { impactForRepository } from './impact-repo.mjs';
import { DEFAULT_TEST_PATTERNS, compileGlob } from './impact.mjs';
import { repositoryDelta } from './repo-delta.mjs';
import { evaluateRule, partitionGaps, ruleIds } from './assert.mjs';
import { indexModel, incompletenessFor } from './query.mjs';
import { applyBaseline, readBaseline } from './baseline.mjs';
import { checkClaims, readClaims } from './claims.mjs';
import { assertTestsUnquoted, checkedTimeoutSeconds, resolveShares, runProof, usesTests } from './proof.mjs';
import { assembleReceipt, parseRange, proofNotRunReason, proofVerdict, rulesCrossed } from './receipt.mjs';

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const asArray = (value) => (Array.isArray(value) ? value : []);
const message = (error) => String(/** @type {any} */ (error)?.message ?? error);

// assert's own refusal of a selector that matches nothing; the selector is JSON-quoted in it.
const SELECTOR_MATCHES_NOTHING = /^assert: selector ("(?:[^"\\]|\\.)*") matches no component/;

/** One side's results in the shape assertRules reports, `not-evaluable` counted apart. */
function sideReport(results, input) {
  const counted = (outcome) => results.filter((result) => result.outcome === outcome).length;
  const failed = counted('fail');
  const unproven = counted('unproven');
  const notEvaluable = counted('not-evaluable');
  return {
    schemaVersion: 1,
    total: results.length,
    passed: counted('pass'),
    failed,
    unproven,
    notEvaluable,
    ok: failed === 0 && unproven === 0 && notEvaluable === 0,
    allowUnproven: false,
    outstandingGaps: input.incompleteness.complete ? 0
      : partitionGaps(input.incompleteness.gaps, input.acknowledgements).outstanding.length,
    acknowledged: results.filter((result) => (result.restsOnAcknowledgements ?? 0) > 0).length,
    incompleteness: input.incompleteness,
    results,
  };
}

/**
 * Every rule of the head's rule file on both sides, as `assert` evaluates it
 * (evaluateRule with the ids ruleIds gives, which is what assertRules does).
 *
 * `assert` refuses a rule it cannot evaluate, and so does the receipt, with
 * one exception: a selector that matches nothing on ONE side, while the same
 * rule evaluates on the other. That is a change adding or removing the
 * component the rule names, and the rule is `not-evaluable` on that side only
 * (rulesCrossed says what that means). An unknown kind, a missing limit, an
 * internal error, a selector that matches nothing on either side, and a file
 * with no rules are refused, naming the rule: a rule that evaluates nowhere
 * protects nothing and must not read as unchanged.
 */
function rulesReports(baseSide, headSide, ruleFile) {
  const rules = asArray(ruleFile.rules);
  const where = ruleFile.path ?? 'the rule file';
  if (!rules.length) throw new ChangeSetError(`${where} has no rules; a rule file with no rules asserts nothing`);
  const ids = ruleIds(rules);
  const inputOf = (side) => ({
    index: indexModel(side.model),
    incompleteness: incompletenessFor({ gaps: asArray(side.scanGaps) }),
    acknowledgements: asArray(ruleFile.acknowledgedGaps),
  });
  const inputs = { base: inputOf(baseSide), head: inputOf(headSide) };
  const results = { base: [], head: [] };
  rules.forEach((rule, position) => {
    const id = ids[position];
    /** @type {Record<string, any>} */
    const answers = {};
    for (const side of ['base', 'head']) {
      const input = inputs[side];
      try {
        answers[side] = evaluateRule({ ...rule, id }, input.index, input.incompleteness, input.acknowledgements);
      } catch (error) {
        const missing = error instanceof TypeError ? SELECTOR_MATCHES_NOTHING.exec(message(error)) : null;
        if (!missing) throw new ChangeSetError(`rule ${JSON.stringify(id)} in ${where} cannot be evaluated: ${message(error)}`);
        const selector = JSON.parse(missing[1]);
        answers[side] = { id, kind: rule?.kind ?? null, outcome: 'not-evaluable', selector, violations: [],
          reason: `${selector} matches no component at the ${side}` };
      }
    }
    if (answers.base.outcome === 'not-evaluable' && answers.head.outcome === 'not-evaluable') {
      throw new ChangeSetError(`rule ${JSON.stringify(id)} in ${where}: selector ${JSON.stringify(answers.head.selector)} matches no component `
        + 'at the base or at the head. A rule about something that does not exist passes forever and protects nothing.');
    }
    results.base.push(answers.base);
    results.head.push(answers.head);
  });
  return { base: sideReport(results.base, inputs.base), head: sideReport(results.head, inputs.head) };
}

/** A baseline document as readBaseline takes it, or a ChangeSetError naming the file. */
function readBaselineDocument(document, where) {
  try {
    return readBaseline(document);
  } catch (error) {
    throw new ChangeSetError(`could not read the baseline ${where}: ${message(error)}`);
  }
}

/** The caller's Proof settings, checked as `lanes` checks them, before anything is scanned. */
function checkedProve(dir, prove) {
  if (!prove) return null;
  if (typeof prove.command !== 'string' || !prove.command.trim()) throw new ChangeSetError('--prove needs a command to run');
  if (prove.setup !== undefined && prove.setup !== null && typeof prove.setup !== 'string') {
    throw new ChangeSetError('--setup takes one command');
  }
  resolveShares(dir, asArray(prove.share));
  const timeoutSeconds = checkedTimeoutSeconds(prove.timeoutSeconds);
  if (usesTests(prove.command)) assertTestsUnquoted(prove.command);
  return { command: prove.command, setup: prove.setup || null, share: asArray(prove.share).map(String), timeoutSeconds };
}

/**
 * Run the user's command on the base and on the head, each in a temporary
 * checkout. The head of a range is its commit; the index or the working tree
 * is first made a dangling commit. When that cannot be made (an index with
 * unmerged paths), nothing runs and the verdict is not-run, with the reason.
 */
async function proveChange(dir, { prove, baseSha, headSha, staged, report, baseSide, testPatterns, ownOutputs }, warnings) {
  const wantsTests = usesTests(prove.command);
  const headTests = [...new Set(report.tests.filter((entry) => entry.side === 'head').map((entry) => entry.path))].sort(byText);
  const baseFiles = new Set(baseSide.files);
  const baseTests = [...new Set(report.tests.map((entry) => entry.path))].filter((file) => baseFiles.has(file)).sort(byText);
  const section = { command: prove.command, setup: prove.setup, share: prove.share, timeoutSeconds: prove.timeoutSeconds,
    testPatterns: testPatterns.length ? [...testPatterns] : [...DEFAULT_TEST_PATTERNS] };

  let head = headSha;
  let snapshot = false;
  if (!head) {
    try {
      head = snapshotCommit(dir, { staged, exclude: ownOutputs }, warnings).sha;
      snapshot = true;
    } catch (error) {
      if (!(error instanceof ChangeSetError)) throw error;
      warnings.push(`Proof did not run: ${message(error)}`);
      return { ...section, verdict: 'not-run', runs: [] };
    }
  }
  const run = async (state, sha, isSnapshot, tests) => {
    const result = await runProof(dir, sha, prove, { tests: wantsTests ? tests : null }, warnings);
    return { state, sha, snapshot: isSnapshot, outcome: result.outcome, exitCode: result.exitCode, durationMs: result.durationMs,
      ran: result.ran, command: result.command, ...(result.setup ? { setup: result.setup } : {}), tail: result.tail,
      checkout: `temporary checkout of ${isSnapshot ? `a snapshot of the ${staged ? 'index' : 'working tree'}, ` : ''}${sha.slice(0, 12)}` };
  };
  const baseRun = await run('base', baseSha, false, baseTests);
  const headRun = await run('head', head, snapshot, headTests);
  const notRun = proofNotRunReason(baseRun, headRun);
  if (notRun) warnings.push(`${notRun}, so no verdict is given.`);
  return { ...section, verdict: proofVerdict(baseRun, headRun), runs: [baseRun, headRun] };
}

/**
 * The receipt of one change in a real repository.
 *
 * @param {string} dir the repository, or a directory inside it
 * @param {object} [settings]
 * @param {boolean} [settings.staged] the index against HEAD
 * @param {string|null} [settings.range] `base..head` or `base...head`: from their merge base to the head
 * @param {unknown} [settings.claims] a claims document or array, checked at the head
 * @param {string|false} [settings.baseline] undefined: the baseline beside the head's rule file, if any;
 *   a path: that file, read from disk; false: none
 * @param {{command: string, setup?: string|null, share?: string[], timeoutSeconds?: number}|null} [settings.prove]
 * @param {number} [settings.maxFiles]
 * @param {string[]} [settings.testPatterns]
 * @param {string} [settings.rulesPath] relative to the scanned state, or absolute
 * @param {string[]} [settings.ownOutputs] files this command writes; never part of the change
 * @param {string|null} [settings.repository] the repository's address, for the delta
 * @returns {Promise<{receipt: object, warnings: string[]}>}
 */
export async function receiptForRepository(dir, {
  staged = false, range = null, claims = null, baseline, prove = null, maxFiles, testPatterns, rulesPath,
  ownOutputs = [], repository = null,
} = {}) {
  // 1. Validate everything given, before any scan.
  if (staged && range !== null && range !== undefined) {
    throw new ChangeSetError('--staged reads the index against HEAD and --range reads history; pick one');
  }
  const parsed = range === null || range === undefined ? null : parseRange(range);
  const proving = checkedProve(dir, prove);
  if (claims !== null && claims !== undefined) readClaims(claims);
  const patterns = asArray(testPatterns).map(String);
  for (const glob of patterns) {
    try { compileGlob(glob); } catch (error) { throw new ChangeSetError(`--test-pattern: ${message(error)}`); }
  }
  /** @type {{entries: object[], warnings: string[]}|null} */
  let givenBaseline = null;
  let givenBaselinePath = null;
  if (typeof baseline === 'string') {
    const full = path.resolve(baseline);
    let document;
    try {
      document = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch (error) {
      throw new ChangeSetError(`could not read the baseline ${baseline}: ${message(error)}`);
    }
    givenBaseline = readBaselineDocument(document, baseline);
    givenBaselinePath = baseline.split('\\').join('/');
  } else if (baseline !== undefined && baseline !== false && baseline !== null) {
    throw new ChangeSetError('baseline is a file path, or false for none');
  }

  // 2. Both sides, scanned once each: impact's scans.
  const mode = parsed ? 'range' : staged ? 'staged' : 'working-tree';
  const impact = await impactForRepository(dir, {
    ...(parsed ? { base: parsed.base, head: parsed.head } : staged ? { staged: true } : { workingTree: true }),
    ...(maxFiles ? { maxFiles } : {}),
    ...(patterns.length ? { testPatterns: patterns } : {}),
    ...(rulesPath ? { rulesPath } : {}),
    ownOutputs,
  });
  const { report, head, ruleFile } = impact;
  // No changed file, no base scan: the base is the head, and every entry of
  // the delta reads unchanged.
  const base = impact.base ?? head;
  const warnings = [...asArray(report.warnings)];
  const baseSha = parsed ? report.range.mergeBase : report.range.baseSha;

  // 3. The delta, over the two models impact derived.
  const delta = repositoryDelta(
    { model: base.model, revision: baseSha, gaps: base.scanGaps.length },
    { model: head.model, revision: head.state.label, gaps: head.scanGaps.length },
    { repository },
  );

  // 4. Rules, judged by the head's rule file on both sides; the baseline on the head.
  let rules = null;
  if (ruleFile) {
    const reports = rulesReports(base, head, ruleFile);
    const baseReport = reports.base;
    let headReport = reports.head;
    /** @type {{path: string, source: 'default'|'given'}|null} */
    let applied = null;
    let parsedBaseline = null;
    if (givenBaseline) {
      parsedBaseline = givenBaseline;
      applied = { path: givenBaselinePath, source: 'given' };
    } else if (baseline === undefined && ruleFile.baseline) {
      if (ruleFile.baseline.document === null) {
        throw new ChangeSetError(`could not read the baseline ${ruleFile.baseline.path}: ${ruleFile.baseline.error}`);
      }
      parsedBaseline = readBaselineDocument(ruleFile.baseline.document, ruleFile.baseline.path);
      applied = { path: ruleFile.baseline.path, source: 'default' };
    }
    if (parsedBaseline) {
      headReport = applyBaseline(headReport, parsedBaseline, { path: applied.path });
      for (const warning of headReport.baseline.warnings) warnings.push(`baseline ${applied.path}: ${warning}`);
    }
    rules = rulesCrossed({ base: baseReport, head: headReport, path: ruleFile.path ?? null, baseline: applied });
  }

  // 5. Claims, at the head.
  const claimsReport = claims === null || claims === undefined ? null : checkClaims({
    claims,
    model: head.model,
    facts: head.facts,
    gaps: head.scanGaps,
    revision: head.state.label,
    files: head.files,
    acknowledgements: asArray(ruleFile?.acknowledgedGaps),
  });

  // 6. Proof, only when the caller passed a command.
  const proof = proving ? await proveChange(dir, {
    prove: proving, baseSha, headSha: parsed ? report.range.headSha : null, staged, report, baseSide: base, testPatterns: patterns, ownOutputs,
  }, warnings) : null;

  const changed = asArray(report.changed);
  const change = {
    mode,
    range: parsed ? String(range) : null,
    base: { ref: parsed ? parsed.base : 'HEAD', sha: baseSha },
    head: { kind: head.state.kind, label: head.state.label, sha: head.state.kind === 'revision' ? head.state.revision : null },
    files: {
      changed: changed.length,
      untracked: changed.filter((entry) => entry.untracked === true).length,
      deleted: changed.filter((entry) => entry.status === 'deleted').length,
    },
  };
  const receipt = assembleReceipt({ change, delta, reach: report, rules, claims: claimsReport, proof, warnings });
  return { receipt, warnings };
}
