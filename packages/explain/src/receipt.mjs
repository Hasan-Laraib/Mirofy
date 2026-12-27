// The change receipt, assembled (rows 6.102-6.104).
//
// One artefact for one change: what the architecture looks like differently
// (the delta), what the change reaches (impact's report, verbatim), which
// rules it crossed, what the claims say at its head, and, when the user asked
// for it, what their own command said on both sides. Everything here is pure:
// receipt-repo.mjs reads the repository and hands the pieces in, so the shape
// and every verdict can be tested from fixed input.
//
// Like everything else Mirofy reports, it states and does not judge: no score,
// no risk label, no merge recommendation. A rule crossed is a rule whose
// outcome got worse between the two sides, or that has a violation the base
// did not have; a crossed violation the baseline already knows is still
// listed, marked as known.

import { ChangeSetError } from './git-history.mjs';
import { MAX_GLOB_LENGTH } from './impact.mjs';

export const RECEIPT_CLAIM = 'A receipt of one change, read from the scans of its two sides: what the architecture shows '
  + 'differently, what the change reaches by imports, which rules it crossed and what the claims say at its head, each '
  + 'cited. It is not a risk score, not a merge recommendation, and not a claim that the change is safe; Proof, when it '
  + 'ran, is the outcome of the command named, nothing more.';

export const PROOF_VERDICTS = Object.freeze(['pass', 'fixed', 'broken-by-change', 'failing-before-and-after', 'not-run']);

// Whitespace and control characters: no revision name holds one.
const UNWANTED = /[\u0000-\u0020\u007f]/;

/**
 * Read a range: `base..head`, or `base...head`, which means the same here --
 * the change from the merge base of the two to the head, as `impact --base
 * --head` measures it. Anything else is refused before anything is scanned.
 *
 * @param {unknown} text
 * @returns {{base: string, head: string}}
 */
export function parseRange(text) {
  const value = String(text ?? '');
  const refuse = (why) => {
    throw new ChangeSetError(`--range ${JSON.stringify(value)}: ${why}; write it as base..head (or base...head), e.g. main..feature`);
  };
  if (value.length > MAX_GLOB_LENGTH) refuse(`longer than ${MAX_GLOB_LENGTH} characters`);
  if (UNWANTED.test(value)) refuse('a revision has no space or control character');
  const at = value.indexOf('..');
  if (at < 0) refuse('no .. between two revisions');
  const width = value.startsWith('...', at) ? 3 : 2;
  const base = value.slice(0, at);
  const head = value.slice(at + width);
  if (!base || !head) refuse('both sides must name a revision');
  if (head.includes('..') || head.startsWith('.')) refuse('a range names two revisions, not more');
  if (base.startsWith('-') || head.startsWith('-')) refuse('a revision cannot start with -');
  return { base, head };
}

const RANK = { pass: 0, unproven: 1, fail: 2 };
const NOT_EVALUABLE = 'not-evaluable';
const tally = (report) => {
  const results = report.results ?? [];
  const count = (outcome) => results.filter((result) => result.outcome === outcome).length;
  return { passed: count('pass'), failed: count('fail'), unproven: count('unproven'), notEvaluable: count(NOT_EVALUABLE) };
};

/**
 * The head violations the base did not have, in the head's order: a
 * fingerprint the base lacks, or one the base has at a smaller size (more
 * imports along a forbidden pair, a higher fan-in or fan-out, more copies of
 * an autorun trigger), which carries its size at the base (`baseImports`,
 * `baseDegree`, `baseCount`). A fingerprint names the
 * pair or the component, never its size, so growth is told by the size; a
 * cycle that gained members has a fingerprint of its own already.
 */
function headOnly(was, now) {
  const before = new Map((was.violations ?? []).map((violation) => [violation.fingerprint, violation]));
  const larger = (key, earlier, later) => Number.isFinite(Number(earlier?.[key])) && Number.isFinite(Number(later?.[key]))
    && earlier[key] !== undefined && later[key] !== undefined && Number(later[key]) > Number(earlier[key]);
  const fresh = [];
  let grown = 0;
  for (const violation of now.violations ?? []) {
    const earlier = before.get(violation.fingerprint);
    if (!earlier) fresh.push(violation);
    else if (larger('imports', earlier, violation)) {
      grown += 1;
      fresh.push({ ...violation, baseImports: Number(earlier.imports) });
    } else if (larger('degree', earlier, violation)) {
      grown += 1;
      fresh.push({ ...violation, baseDegree: Number(earlier.degree) });
    } else if (larger('count', earlier, violation)) {
      // One more copy of an autorun trigger the base already had.
      grown += 1;
      fresh.push({ ...violation, baseCount: Number(earlier.count) });
    }
  }
  return { fresh, grown };
}

/**
 * Which rules the change crossed, and which it improved.
 *
 * Ordered pass < unproven < fail. Crossed: the outcome got worse (pass to
 * unproven, pass to fail, unproven to fail), or the head has a violation the
 * base lacks or has smaller (headOnly) -- those violations listed, as the head
 * reports them (with `baselineState` when a baseline was applied). Improved:
 * the outcome got better.
 *
 * A rule is `not-evaluable` on one side only when its selector matches no
 * component there and does at the other side (receipt-repo refuses anything
 * else, as `assert` does). At the head, after a result at the base, the rule
 * no longer applies: crossed, with that reason, so a gate stops on it unless
 * someone accepts it. At the base only, the rule is about something the change
 * adds: it is judged at the head alone -- crossed when the head does not show
 * it holds (a violation, a fail, or unproven), unchanged with a note only when
 * it passes there -- and never counted as improved.
 * Rules keep the rule file's order.
 *
 * @param {object} input
 * @param {{results: object[], total: number}} input.base an assertRules report
 * @param {{results: object[], total: number}} input.head the same, baseline applied
 * @param {string|null} [input.path] the rule file
 * @param {{path: string, source: 'default'|'given'}|null} [input.baseline] the baseline applied to the head
 */
export function rulesCrossed({ base, head, path = null, baseline = null }) {
  const before = new Map(base.results.map((result) => [result.id, result]));
  const crossed = [];
  const improved = [];
  const unchanged = [];
  const notes = [];
  for (const now of head.results) {
    const was = before.get(now.id) ?? { id: now.id, kind: now.kind, outcome: NOT_EVALUABLE, selector: null, violations: [] };
    const { fresh, grown } = headOnly(was, now);
    const entry = (reason) => ({ id: now.id, kind: now.kind, base: was.outcome, head: now.outcome, reason, violations: fresh });
    if (now.outcome === NOT_EVALUABLE && was.outcome !== NOT_EVALUABLE) {
      crossed.push(entry(`the rule no longer applies at the head: ${now.selector ?? 'its selector'} matches nothing`));
      continue;
    }
    if (was.outcome === NOT_EVALUABLE && now.outcome !== NOT_EVALUABLE) {
      const at = `${was.selector ?? 'its selector'} matches nothing at the base, so this rule is judged at the head only`;
      if (fresh.length) crossed.push(entry(`${at}, where it has ${fresh.length} violation(s). ${now.reason}`));
      else if (now.outcome !== 'pass') crossed.push(entry(`${at}, where it is ${now.outcome}. ${now.reason}`));
      else {
        unchanged.push(now.id);
        notes.push({ id: now.id, note: `${at}: ${now.outcome}. ${now.reason}` });
      }
      continue;
    }
    const from = RANK[was.outcome];
    const to = RANK[now.outcome];
    if (to > from) crossed.push(entry(`${was.outcome} at the base, ${now.outcome} at the head. ${now.reason}`));
    else if (fresh.length) {
      const parts = [fresh.length - grown ? `${fresh.length - grown} violation(s) the base does not have` : null,
        grown ? `${grown} violation(s) grew since the base` : null].filter(Boolean);
      crossed.push(entry(`${parts.join(', and ')}. ${now.reason}`));
    }
    else if (to < from) improved.push({ id: now.id, kind: now.kind, base: was.outcome, head: now.outcome });
    else unchanged.push(now.id);
  }
  return {
    path,
    baseline,
    total: head.total,
    base: tally(base),
    head: tally(head),
    crossed,
    improved,
    unchanged,
    notes,
  };
}

// A run completed when the command ran to an exit code.
const COMPLETED = new Set(['pass', 'fail']);

/**
 * Why two runs cannot be compared, or null when they can: a side that did not
 * complete (skipped, setup failed, timed out, or never made), named.
 *
 * @param {{outcome: string}|null} baseRun
 * @param {{outcome: string}|null} headRun
 * @returns {string|null}
 */
export function proofNotRunReason(baseRun, headRun) {
  /** @type {Array<{side: string, run: {outcome: string}|null}>} */
  const sides = [{ side: 'head', run: headRun }, { side: 'base', run: baseRun }];
  const missing = sides
    .filter(({ run }) => !run || !COMPLETED.has(run.outcome))
    .map(({ side, run }) => `the ${side} ${run ? `did not complete (${run.outcome})` : 'was not run'}`);
  return missing.length ? `Proof compares two completed runs, and ${missing.join(' and ')}` : null;
}

/**
 * One word for two runs of the user's command, given only when both ran to an
 * exit code:
 *
 *   pass                      both pass
 *   fixed                     the base fails, the head passes
 *   broken-by-change          the base passes, the head fails
 *   failing-before-and-after  both fail
 *   not-run                   either side did not complete: skipped, setup failed, timed out, or
 *                             no snapshot could be made (proofNotRunReason says which)
 *
 * A timeout or a failed setup shows nothing about the code, so it is never
 * read as a failure to compare: "broken-by-change" over a base that never ran
 * would claim what nobody saw.
 *
 * @param {{outcome: string}|null} baseRun
 * @param {{outcome: string}|null} headRun
 * @returns {string}
 */
export function proofVerdict(baseRun, headRun) {
  if (proofNotRunReason(baseRun, headRun)) return 'not-run';
  if (headRun.outcome === 'pass') return baseRun.outcome === 'pass' ? 'pass' : 'fixed';
  return baseRun.outcome === 'pass' ? 'broken-by-change' : 'failing-before-and-after';
}

/**
 * The receipt, in its one shape. Every part is passed in already computed.
 *
 * @param {object} input
 * @param {object} input.change {mode, range, base: {ref, sha}, head: {kind, label, sha}, files: {changed, untracked, deleted}}
 * @param {object} input.delta repositoryDelta()
 * @param {object} input.reach the impact report, verbatim
 * @param {object|null} [input.rules] rulesCrossed(), or null with no rule file
 * @param {object|null} [input.claims] checkClaims(), or null with no claims
 * @param {object|null} [input.proof] the Proof section, or null when no command was given
 * @param {Array<{code: string, ci: boolean, message: string}>} [input.gateChanges] the change's edits to its own gate:
 *   the rule file or the baseline applied at the head; `ci` when `--ci` stops on it unless allowed
 * @param {string[]} [input.warnings]
 */
export function assembleReceipt({ change, delta, reach, rules = null, claims = null, proof = null, gateChanges = [], warnings = [] }) {
  if (!change || !delta || !reach) throw new TypeError('assembleReceipt: a change, a delta and a reach are required');
  if (proof && !PROOF_VERDICTS.includes(proof.verdict)) throw new TypeError(`assembleReceipt: unknown Proof verdict ${JSON.stringify(proof.verdict)}`);
  return {
    schemaVersion: 1,
    kind: 'change-receipt',
    change,
    delta,
    reach,
    rules,
    claims,
    proof,
    gateChanges: gateChanges.map((entry) => ({ ...entry })),
    warnings: [...warnings],
    claim: RECEIPT_CLAIM,
  };
}
