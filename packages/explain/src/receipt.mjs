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
const counts = (report) => ({ passed: report.passed, failed: report.failed, unproven: report.unproven });

/**
 * Which rules the change crossed, and which it improved.
 *
 * Crossed: the outcome got worse (pass to fail, pass to unproven, unproven to
 * fail), or the head has a violation whose fingerprint the base lacks -- those
 * violations listed, as the head reports them (with `baselineState` when a
 * baseline was applied). Improved: the outcome got better. A rule that cannot
 * be evaluated on one side (`not-evaluable`: its selector names a component
 * that side does not have) is crossed when the head is the side that cannot,
 * and otherwise judged by the head's outcome alone. Rules keep the rule
 * file's order.
 *
 * @param {object} input
 * @param {{results: object[], passed: number, failed: number, unproven: number, total: number}} input.base an assertRules report
 * @param {{results: object[], passed: number, failed: number, unproven: number, total: number}} input.head the same, baseline applied
 * @param {string|null} [input.path] the rule file
 * @param {{path: string, source: 'default'|'given'}|null} [input.baseline] the baseline applied to the head
 */
export function rulesCrossed({ base, head, path = null, baseline = null }) {
  const before = new Map(base.results.map((result) => [result.id, result]));
  const crossed = [];
  const improved = [];
  const unchanged = [];
  for (const now of head.results) {
    const was = before.get(now.id) ?? { id: now.id, kind: now.kind, outcome: 'not-evaluable', violations: [] };
    const known = new Set((was.violations ?? []).map((violation) => violation.fingerprint));
    const fresh = (now.violations ?? []).filter((violation) => !known.has(violation.fingerprint));
    const from = RANK[was.outcome];
    const to = RANK[now.outcome];
    let direction = 'same';
    if (from === undefined && to === undefined) direction = 'same';
    else if (to === undefined) direction = 'worse';
    else if (from === undefined) direction = to === 0 ? 'better' : 'worse';
    else if (to > from) direction = 'worse';
    else if (to < from) direction = 'better';
    if (direction === 'worse' || (direction === 'same' && fresh.length)) {
      const reason = was.outcome === now.outcome
        ? `${fresh.length} violation(s) the base does not have. ${now.reason}`
        : `${was.outcome} at the base, ${now.outcome} at the head. ${now.reason}`;
      crossed.push({ id: now.id, kind: now.kind, base: was.outcome, head: now.outcome, reason, violations: fresh });
    } else if (direction === 'better') {
      improved.push({ id: now.id, kind: now.kind, base: was.outcome, head: now.outcome });
    } else {
      unchanged.push(now.id);
    }
  }
  return {
    path,
    baseline,
    total: head.total,
    base: counts(base),
    head: counts(head),
    crossed,
    improved,
    unchanged,
  };
}

const BAD = new Set(['fail', 'timeout', 'setup-failed']);
const ran = (run) => Boolean(run) && (run.outcome === 'pass' || BAD.has(run.outcome));

/**
 * One word for two runs of the user's command.
 *
 *   pass                      the head passes, and the base did not fail
 *   fixed                     the head passes, and the base failed
 *   broken-by-change          the head fails, and the base passed (or had nothing to run)
 *   failing-before-and-after  both fail
 *   not-run                   the head did not run: skipped, or no snapshot could be made
 *
 * A timeout and a setup that failed count as failing: the command did not show the state works.
 *
 * @param {{outcome: string}|null} baseRun
 * @param {{outcome: string}|null} headRun
 * @returns {string}
 */
export function proofVerdict(baseRun, headRun) {
  if (!ran(headRun)) return 'not-run';
  const baseBad = ran(baseRun) && BAD.has(baseRun.outcome);
  if (headRun.outcome === 'pass') return baseBad ? 'fixed' : 'pass';
  return baseBad ? 'failing-before-and-after' : 'broken-by-change';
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
 * @param {string[]} [input.warnings]
 */
export function assembleReceipt({ change, delta, reach, rules = null, claims = null, proof = null, warnings = [] }) {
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
    warnings: [...warnings],
    claim: RECEIPT_CLAIM,
  };
}
