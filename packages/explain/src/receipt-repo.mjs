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
import { ChangeSetError, isIgnoredByGit, snapshotCommit, storedText } from './git-history.mjs';
import { baselineBeside, impactForRepository, rulesLocation } from './impact-repo.mjs';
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
    // The autorun reader's gaps count here, as they do in `assert` over a
    // graph: a baselined trigger no longer found may be in a file it could not read.
    outstandingGaps: partitionGaps([...(input.incompleteness.complete ? [] : asArray(input.incompleteness.gaps)),
      ...asArray(input.autorun?.gaps)], input.acknowledgements).outstanding.length,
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
    // What the autorun reader read on this side, for no-new-autorun; null
    // when the side was scanned without it.
    autorun: side.autorun ?? null,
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
        answers[side] = evaluateRule({ ...rule, id }, input.index, input.incompleteness, input.acknowledgements, input.autorun);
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

/** The rule ids a rule file's bytes give, or null when they cannot be read. */
function ruleIdsOf(file) {
  if (!file || typeof file.text !== 'string') return null;
  try {
    const parsed = JSON.parse(file.text);
    const rules = parsed?.rules ?? parsed;
    return Array.isArray(rules) ? ruleIds(rules) : null;
  } catch {
    return null;
  }
}

const sameFile = (a, b) => (a === null || b === null ? a === b
  : typeof a.text === 'string' && typeof b.text === 'string' && a.text === b.text);
const quoted = (items, cap = 10) => items.slice(0, cap).map((item) => JSON.stringify(String(item))).join(', ')
  + (items.length > cap ? `, and ${items.length - cap} more` : '');

/**
 * What the change does to its own gate: the rule file and the baseline beside
 * it, compared byte for byte between the base and the head, and a --baseline
 * inside the repository that the change touches. Each is a warning; `ci`
 * marks those a gate stops on unless they are allowed (a change must not pass
 * its gate by editing what defines it): the rule file removed, a rule id
 * present at the base gone at the head, and the baseline applied at the head
 * added, edited or removed by the change. A change that brings in a rule file
 * the base did not have had no gate to switch off, so the baseline that comes
 * with it is only named. A --baseline from outside the change, or one in the
 * repository the change leaves alone, is not part of it.
 *
 * @param {{head: {rules: any, baseline: any}, base: {rules: any, baseline: any}|null}|undefined} gate
 * @param {{rulesShown: string, ruleFile: object|null, applied: {source: string, path: string}|null,
 *   mode: 'default'|'given'|'none', given: {shown: string, change: {status: string}|null}|null}} context
 * @returns {Array<{code: string, ci: boolean, message: string}>}
 */
function gateChangesOf(gate, { rulesShown, ruleFile, applied, mode, given }) {
  if (!gate?.base) return [];
  const changes = [];
  const stops = ' (--ci stops on this unless --allow-gate-changes)';
  const { base, head } = gate;
  const adopting = base.rules === null;
  if (!sameFile(base.rules, head.rules)) {
    if (base.rules !== null && head.rules === null) {
      changes.push({ code: 'rule-file-removed', ci: true,
        message: `the change removes the rule file ${rulesShown}, so no rule is checked at the head${stops}` });
    } else if (base.rules === null) {
      changes.push({ code: 'rule-file-added', ci: false, message: `the change adds the rule file ${rulesShown}; its rules judge both sides` });
    } else {
      changes.push({ code: 'rule-file-changed', ci: false,
        message: `the change edits the rule file ${rulesShown}; both sides are judged by the head's rules` });
      const before = ruleIdsOf(base.rules);
      if (before === null) {
        changes.push({ code: 'rule-file-unreadable-at-base', ci: true,
          message: `the rule file ${rulesShown} could not be read at the base, so whether the change removes a rule cannot be told${stops}` });
      } else {
        const now = new Set(ruleIds(asArray(ruleFile?.rules)));
        const removed = before.filter((id) => !now.has(id));
        if (removed.length) {
          changes.push({ code: 'rules-removed', ci: true,
            message: `the change removes ${removed.length} rule(s) from ${rulesShown}: ${quoted(removed)}; a rule gone at the head is not checked${stops}` });
        }
      }
    }
  }
  // A --baseline in the repository that the change adds, edits or removes: the change judging itself.
  const givenTouched = mode === 'given' && given?.change ? given : null;
  if (givenTouched) {
    const did = { added: 'adds', deleted: 'removes' }[givenTouched.change.status] ?? 'edits';
    if (!ruleFile) {
      // Nothing is applied: the warning that --baseline was not applied says so.
    } else if (adopting) {
      changes.push({ code: 'baseline-adopted', ci: false,
        message: `the change ${did} the baseline ${givenTouched.shown}, given by --baseline, with the rule file ${rulesShown}, which the base did not have` });
    } else {
      changes.push({ code: 'baseline-changed', ci: true,
        message: `the change ${did} the baseline ${givenTouched.shown}, given by --baseline and applied at the head, so a violation it lists `
          + `reads as known; give --baseline from outside the change to judge it by another${stops}` });
    }
  }
  const where = baselineBeside(rulesShown);
  if (!sameFile(base.baseline, head.baseline) && givenTouched?.shown !== where) {
    const did = base.baseline === null ? 'adds' : head.baseline === null ? 'removes' : 'edits';
    if (head.rules === null) {
      changes.push({ code: 'baseline-in-change', ci: false,
        message: `the change ${did} the baseline ${where}; with no rule file at the head, no baseline is applied` });
    } else if (mode !== 'default') {
      const instead = mode === 'given' ? `--baseline ${given?.shown ?? applied?.path} is` : '--no-baseline';
      changes.push({ code: 'baseline-in-change', ci: false,
        message: `the change ${did} the baseline ${where}; it is not applied at the head: ${instead}` });
    } else if (adopting) {
      changes.push({ code: 'baseline-adopted', ci: false,
        message: `the change ${did} the baseline ${where} with the rule file ${rulesShown}, which the base did not have; it is applied at the head` });
    } else if (did === 'removes') {
      changes.push({ code: 'baseline-changed', ci: true,
        message: `the change removes the baseline ${where} that the gate applied before it, so what it accepted is judged anew `
          + `and its acceptances are not reviewed${stops}` });
    } else {
      changes.push({ code: 'baseline-changed', ci: true,
        message: `the change ${did} the baseline ${where} that is applied at the head, so a violation it lists reads as known; `
          + `give --baseline from outside the change to judge it by another${stops}` });
    }
  }
  return changes;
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
    return { state, sha, snapshot: isSnapshot, outcome: result.outcome, ...(result.skip ? { skip: result.skip } : {}),
      exitCode: result.exitCode, durationMs: result.durationMs,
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
  const { report, head, ruleFile, rulesShown } = impact;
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

  // What defines the gate, each file's text at the base and at the head, read
  // from git (and the working tree for a working-tree change) by its path from
  // the repository's top: any file in the repository the change touches is
  // seen, above `dir` too, whether or not the change has a base scan. A file
  // outside the repository is the one file on both sides, so never changed.
  const textOf = (fromTop, full) => {
    const before = storedText(dir, `${baseSha}:${fromTop}`);
    let after;
    if (parsed) after = storedText(dir, `${report.range.headSha}:${fromTop}`);
    else if (staged) after = storedText(dir, `:${fromTop}`);
    else if (isIgnoredByGit(dir, full)) {
      // A file git ignores is in no commit and not in the change set: whatever
      // the working tree holds, the change did not touch it.
      after = before;
    } else {
      try { after = fs.readFileSync(full, 'utf8').replace(/\r\n/g, '\n'); } catch { after = null; }
    }
    return { before, after };
  };
  const filed = (text) => (text === null ? null : { text });
  const rulesAt = rulesLocation(dir, rulesPath ?? 'architecture-rules.json');
  let gate = null;
  if (rulesAt.fromTop !== null) {
    const rulesFull = path.resolve(dir, rulesPath ?? 'architecture-rules.json');
    const baselineFromTop = path.posix.join(path.posix.dirname(rulesAt.fromTop), 'architecture-baseline.json');
    const rulesText = textOf(rulesAt.fromTop, rulesFull);
    const baselineText = textOf(baselineFromTop, path.join(path.dirname(rulesFull), 'architecture-baseline.json'));
    gate = { base: { rules: filed(rulesText.before), baseline: filed(baselineText.before) },
      head: { rules: filed(rulesText.after), baseline: filed(baselineText.after) } };
  }
  // A --baseline inside the repository (canonical: case and links resolved, so
  // any spelling is the same file), named from `dir`, and what the change did to it.
  let given = null;
  if (typeof baseline === 'string') {
    const where = rulesLocation(dir, path.resolve(baseline));
    if (where.fromTop !== null) {
      const { before, after } = textOf(where.fromTop, path.resolve(baseline));
      const status = before === after ? null : before === null ? 'added' : after === null ? 'deleted' : 'modified';
      given = { shown: where.shown, change: status ? { status } : null };
    }
  }

  // 4. Rules, judged by the head's rule file on both sides; the baseline on the head.
  let rules = null;
  /** @type {{path: string, source: 'default'|'given'}|null} */
  let applied = null;
  if (!ruleFile && givenBaseline) {
    warnings.push(`--baseline ${given?.shown ?? givenBaselinePath} was not applied: there is no rule file at the head, so no rule is checked`);
  }
  if (ruleFile) {
    const reports = rulesReports(base, head, ruleFile);
    const baseReport = reports.base;
    let headReport = reports.head;
    let parsedBaseline = null;
    if (givenBaseline) {
      parsedBaseline = givenBaseline;
      applied = { path: given?.shown ?? givenBaselinePath, source: 'given' };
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
  // The change's edits to its own gate, each a warning in every format.
  const baselineMode = baseline === false ? 'none' : givenBaselinePath !== null ? 'given' : 'default';
  const gateChanges = gateChangesOf(gate, { rulesShown: rulesShown ?? 'architecture-rules.json', ruleFile, applied, mode: baselineMode, given });
  for (const change of gateChanges) warnings.push(change.message);

  // 5. Claims, at the head.
  const claimsReport = claims === null || claims === undefined ? null : checkClaims({
    claims,
    model: head.model,
    facts: head.facts,
    gaps: head.scanGaps,
    revision: head.state.label,
    files: head.files,
    // What the head's import readers analysed: a file none read is unread, whatever its name.
    analysed: head.analysed,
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
  const receipt = assembleReceipt({ change, delta, reach: report, rules, claims: claimsReport, proof, gateChanges, warnings });
  return { receipt, warnings };
}
