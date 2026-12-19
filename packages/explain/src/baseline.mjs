// Known-violation baselines for `assert` (row 6.60).
//
// A rule gate is easy to adopt on a repository that already obeys the rules,
// and nearly impossible on one that does not: the first run fails on every
// violation that has been there for years, and the usual way out is to delete
// the rule. A baseline is the other way out. It records the violations that
// exist today, so the gate fails only on a NEW one, and lists the recorded
// ones that have disappeared so the file can shrink.
//
// Three decisions carry the design.
//
//   * A fingerprint names WHAT is violated, never WHERE in a file. It is the
//     rule id, the rule kind and the components involved -- no line numbers,
//     no file paths, no counts -- so an unrelated edit, a moved import or a
//     reformatted file leaves it alone. It is a readable string, because a
//     baseline is reviewed in a diff and a hash in a diff says nothing.
//
//   * A baseline accepts a violation, not an outcome. An UNPROVEN rule has no
//     violation to accept: it found nothing over a scan that could not read
//     every file. So it is never written to the baseline and never silenced by
//     one; it is reported exactly as it is without a baseline.
//
//   * Disappearance is not proof of a fix. A recorded violation that is no
//     longer found over a scan with unread files may simply have moved into
//     one of them, so it is listed as no longer found but NOT confirmed fixed,
//     and only confirmed entries are suggested for pruning.
//
// A fan-in or fan-out violation is one fingerprint per component, with the
// degree recorded beside it. A baselined component whose degree grows is
// reported as worsened and gates like a new violation: legacy debt is allowed
// to stay, not to grow.

import { createHash } from 'node:crypto';

/** Baseline file schema version this module reads and writes. */
export const BASELINE_SCHEMA_VERSION = 1;

/** What a violation is, relative to a baseline. Mirrors SARIF's baselineState. */
export const BASELINE_STATES = Object.freeze({
  NEW: 'new', UNCHANGED: 'unchanged', UPDATED: 'updated', ABSENT: 'absent',
});

const asArray = (value) => (Array.isArray(value) ? value : []);
const FAN_KINDS = new Set(['max-fan-in', 'max-fan-out']);

/** Plain code-unit order, so the order never depends on the machine's locale. */
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A cycle as one canonical string, whichever node the scan happened to start
 * it from: rotated so the smallest id comes first. `a -> b -> c -> a` and
 * `b -> c -> a -> b` are one cycle and one fingerprint.
 */
function canonicalCycle(cycle) {
  const nodes = asArray(cycle).map(String);
  const loop = nodes.length > 1 && nodes[0] === nodes[nodes.length - 1] ? nodes.slice(0, -1) : nodes;
  if (loop.length === 0) return '';
  let start = 0;
  for (let i = 1; i < loop.length; i += 1) if (loop[i] < loop[start]) start = i;
  const rotated = [...loop.slice(start), ...loop.slice(0, start)];
  return [...rotated, rotated[0]].join(' -> ');
}

/**
 * The stable identity of one violation.
 *
 * @param {string} ruleId
 * @param {string} kind
 * @param {object} violation as evaluateRule() reports it
 * @returns {string}
 */
export function fingerprintViolation(ruleId, kind, violation) {
  let subject;
  if (kind === 'no-cycles') subject = `cycle ${canonicalCycle(violation.cycle)}`;
  else if (kind === 'require-dependency') subject = `${violation.from} -/-> ${violation.to}`;
  else if (FAN_KINDS.has(kind)) subject = String(violation.component);
  else subject = `${violation.from} -> ${violation.to}`;
  return `${ruleId} | ${kind} | ${subject}`;
}

/** The fingerprint as SARIF's partialFingerprints wants it: opaque and fixed-length. */
export function fingerprintHash(fingerprint) {
  return createHash('sha256').update(String(fingerprint)).digest('hex');
}

/**
 * The baseline for an `assert` report: every current violation, sorted.
 *
 * No date, no revision, no counts of anything else: rewriting the baseline
 * over an unchanged repository must produce the same bytes, or every update
 * is a diff nobody can review.
 *
 * @param {object} report what assertRules() returns
 * @param {{previous?: object|null, reason?: string|null}} [options]
 *        previous: the baseline being replaced, whose reasons are kept;
 *        reason: written on entries that had none
 * @returns {object}
 */
export function buildBaseline(report, { previous = null, reason = null } = {}) {
  const reasons = new Map();
  for (const entry of asArray(previous?.violations)) {
    if (entry && typeof entry.reason === 'string' && entry.reason.trim()) reasons.set(entry.fingerprint, entry.reason);
  }
  const entries = new Map();
  for (const result of asArray(report?.results)) {
    for (const violation of asArray(result.violations)) {
      const fingerprint = violation.fingerprint ?? fingerprintViolation(result.id, result.kind, violation);
      const entry = { rule: result.id, kind: result.kind, fingerprint };
      if (FAN_KINDS.has(result.kind) && Number.isFinite(Number(violation.degree))) {
        // Keep the larger degree if one component is reported twice.
        entry.degree = Math.max(Number(violation.degree), entries.get(fingerprint)?.degree ?? 0);
      }
      const kept = reasons.get(fingerprint) ?? (reason ? String(reason) : null);
      if (kept) entry.reason = kept;
      entries.set(fingerprint, entry);
    }
  }
  const violations = [...entries.values()]
    .sort((a, b) => byText(a.rule, b.rule) || byText(a.fingerprint, b.fingerprint));
  return {
    $comment: 'Known architecture-rule violations, written by `mirofy assert --update-baseline`. '
      + 'A violation listed here does not fail `assert`; a new one does, and so does a listed '
      + 'fan-in or fan-out that grows. Unproven rules are never listed: they have no violation to '
      + 'accept. Fix a violation, then rerun --update-baseline to prune its entry.',
    schemaVersion: BASELINE_SCHEMA_VERSION,
    violations,
  };
}

/** The baseline as the bytes written to disk: two-space JSON, one trailing newline. */
export function serializeBaseline(baseline) {
  return `${JSON.stringify(baseline, null, 2)}\n`;
}

/**
 * Read a baseline document, refusing a shape this version does not know.
 *
 * Malformed ENTRIES are warnings, not errors: one bad line in a long file
 * should not take the gate down. A malformed FILE is an error, because a gate
 * that cannot read its baseline cannot tell old violations from new ones.
 *
 * @param {unknown} document parsed JSON
 * @returns {{entries: Array<object>, warnings: string[]}}
 */
export function readBaseline(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new TypeError('baseline: expected a JSON object with schemaVersion and violations.');
  }
  const doc = /** @type {Record<string, any>} */ (document);
  if (doc.schemaVersion !== BASELINE_SCHEMA_VERSION) {
    throw new TypeError(`baseline: schemaVersion ${JSON.stringify(doc.schemaVersion)} is not supported; `
      + `this version reads ${BASELINE_SCHEMA_VERSION}.`);
  }
  if (!Array.isArray(doc.violations)) {
    throw new TypeError('baseline: "violations" must be an array.');
  }
  const warnings = [];
  const entries = [];
  const seen = new Set();
  doc.violations.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || typeof entry.rule !== 'string' || typeof entry.fingerprint !== 'string') {
      warnings.push(`baseline entry ${index} has no rule or fingerprint and is ignored.`);
      return;
    }
    if (seen.has(entry.fingerprint)) {
      warnings.push(`baseline entry ${index} repeats ${JSON.stringify(entry.fingerprint)} and is ignored.`);
      return;
    }
    seen.add(entry.fingerprint);
    entries.push(entry);
  });
  return { entries, warnings };
}

/**
 * Classify an `assert` report against a baseline.
 *
 * Every violation gets a `baselineState`: `unchanged` when recorded, `new`
 * when not, `updated` when a recorded fan-in or fan-out has grown. Recorded
 * entries that are no longer found are returned as `fixed`, each saying
 * whether the scan was complete enough to CONFIRM it (no outstanding gaps).
 *
 * Warnings, never silence, for entries that cannot be matched: a rule that no
 * longer exists, a rule whose kind changed, and an entry for a rule that is
 * now unproven (its violation was not found, but the scan cannot say it is
 * gone).
 *
 * `ok` is recomputed: only `new` and `updated` violations fail. Unproven is
 * untouched -- a baseline accepts violations, not missing evidence -- so it
 * fails exactly as it would without one, unless allowUnproven.
 *
 * @param {object} report what assertRules() returns
 * @param {{entries: Array<object>, warnings?: string[]}} baseline what readBaseline() returns
 * @param {{path?: string|null}} [options]
 * @returns {object} the report, with `baseline` and per-violation states
 */
export function applyBaseline(report, baseline, { path = null } = {}) {
  const warnings = [...asArray(baseline?.warnings)];
  const byFingerprint = new Map(asArray(baseline?.entries).map((entry) => [entry.fingerprint, entry]));
  const results = asArray(report.results);
  const ruleKinds = new Map(results.map((result) => [result.id, result.kind]));
  const outcomes = new Map(results.map((result) => [result.id, result.outcome]));
  const matched = new Set();
  let newCount = 0;
  let unchangedCount = 0;
  let updatedCount = 0;

  const classified = results.map((result) => {
    let fresh = 0;
    const violations = asArray(result.violations).map((violation) => {
      const fingerprint = violation.fingerprint ?? fingerprintViolation(result.id, result.kind, violation);
      const entry = byFingerprint.get(fingerprint);
      if (!entry) {
        fresh += 1;
        newCount += 1;
        return { ...violation, fingerprint, baselineState: BASELINE_STATES.NEW };
      }
      matched.add(fingerprint);
      const recorded = Number(entry.degree);
      if (FAN_KINDS.has(result.kind) && Number.isFinite(recorded) && Number(violation.degree) > recorded) {
        fresh += 1;
        updatedCount += 1;
        return { ...violation, fingerprint, baselineState: BASELINE_STATES.UPDATED, baselineDegree: recorded };
      }
      unchangedCount += 1;
      return {
        ...violation, fingerprint, baselineState: BASELINE_STATES.UNCHANGED,
        ...(entry.reason ? { baselineReason: entry.reason } : {}),
      };
    });
    return { ...result, violations, newViolations: fresh };
  });

  // Confirmed only over a scan whose every gap is acknowledged: an absent
  // violation could otherwise be inside a file the scan did not read.
  const outstanding = Number.isFinite(report.outstandingGaps)
    ? report.outstandingGaps
    : (report.incompleteness?.complete === false ? 1 : 0);
  const complete = outstanding === 0;
  const fixed = [];
  const stale = [];
  for (const entry of asArray(baseline?.entries)) {
    if (matched.has(entry.fingerprint)) continue;
    if (!ruleKinds.has(entry.rule)) {
      stale.push(entry);
      warnings.push(`baseline lists ${JSON.stringify(entry.fingerprint)} for rule ${JSON.stringify(entry.rule)}, `
        + 'which is not in the rule file. Remove the entry, or restore the rule.');
      continue;
    }
    if (entry.kind && entry.kind !== ruleKinds.get(entry.rule)) {
      stale.push(entry);
      warnings.push(`baseline lists ${JSON.stringify(entry.fingerprint)} as a ${entry.kind} violation, but rule `
        + `${JSON.stringify(entry.rule)} is now ${ruleKinds.get(entry.rule)}. The entry cannot match; rerun --update-baseline.`);
      continue;
    }
    if (outcomes.get(entry.rule) === 'unproven') {
      warnings.push(`baseline lists ${JSON.stringify(entry.fingerprint)}, which was not found, but rule `
        + `${JSON.stringify(entry.rule)} is unproven: the scan could not read every file, so it is not known to be fixed.`);
    }
    fixed.push({
      rule: entry.rule,
      kind: entry.kind ?? ruleKinds.get(entry.rule),
      fingerprint: entry.fingerprint,
      confirmed: complete && outcomes.get(entry.rule) !== 'unproven',
    });
  }

  const failedNew = classified.filter((result) => result.newViolations > 0).length;
  return {
    ...report,
    results: classified,
    ok: failedNew === 0 && (report.allowUnproven || report.unproven === 0),
    baseline: {
      path,
      entries: byFingerprint.size,
      new: newCount,
      updated: updatedCount,
      unchanged: unchangedCount,
      failedRules: failedNew,
      fixed,
      stale,
      warnings,
    },
  };
}
