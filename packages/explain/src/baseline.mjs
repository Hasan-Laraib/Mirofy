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
// Granularity is stated, not implied. A baseline accepts:
//   * forbid-dependency: the dependency between two COMPONENTS, with the number
//     of imports behind it recorded. More imports along an accepted pair fail
//     (`updated`); the same number moved between files does not.
//   * max-fan-in / max-fan-out: one component, with its degree. Growth fails.
//   * no-cycles: one strongly connected component, by its sorted member set.
//     A recorded component that gains members fails (`updated`); one that
//     shrinks or splits is still the accepted tangle and passes. Elementary
//     cycles are not the identity, because which ones a search reports depends
//     on edge order.
//   * require-dependency: one missing dependency.
//   * no-new-autorun: one trigger or grant, by its file, kind, event, name,
//     detail and command (autorunSubject: whitespace and line endings
//     normalised, no line), with the number of entries that share it. A
//     moved or reflowed line passes; one more copy fails (`updated`).
// Legacy debt is allowed to stay, not to grow.

import { createHash } from 'node:crypto';
// An import cycle: assert -> baseline -> autorun -> impact -> assert. It is
// safe only because no imported binding is used at module top level here or
// in any module of the cycle; keep it that way (use imports inside functions).
import { autorunSubject } from './autorun.mjs';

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

/** The member set of a cycle violation, sorted: its component, or its loop's nodes. */
function cycleMembers(violation) {
  if (Array.isArray(violation.members) && violation.members.length) return [...new Set(violation.members.map(String))].sort(byText);
  return [...new Set(asArray(violation.cycle).map(String))].sort(byText);
}

/**
 * The members a recorded cycle entry names: its `members`, or, for an entry
 * written without them, the ids its fingerprint spells out (`cycle among
 * {a, b}` or an older `cycle a -> b -> a`). Never empty for a cycle entry
 * that names anything, so an overlap is never missed.
 */
function entryMembers(entry) {
  if (Array.isArray(entry.members)) return entry.members.map(String);
  const subject = String(entry.fingerprint ?? '').split(' | ').slice(2).join(' | ');
  const among = subject.match(/^cycle among \{(.*)\}$/);
  if (among) return among[1].split(', ').filter(Boolean);
  const loop = subject.match(/^cycle (.*)$/);
  return loop ? [...new Set(loop[1].split(' -> ').filter(Boolean))] : [];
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
  if (kind === 'no-cycles') subject = `cycle among {${cycleMembers(violation).join(', ')}}`;
  else if (kind === 'require-dependency') subject = `${violation.from} -/-> ${violation.to}`;
  else if (FAN_KINDS.has(kind)) subject = String(violation.component);
  else if (kind === 'no-new-autorun') subject = autorunSubject(violation);
  else subject = `${violation.from} -> ${violation.to}`;
  return `${ruleId} | ${kind} | ${subject}`;
}

/** The fingerprint as SARIF's partialFingerprints wants it: opaque and fixed-length. */
export function fingerprintHash(fingerprint) {
  return createHash('sha256').update(String(fingerprint)).digest('hex');
}

/** The size a baseline records for a violation, so growth can be told apart. */
function measure(kind, violation) {
  if (FAN_KINDS.has(kind) && Number.isFinite(Number(violation.degree))) return { degree: Number(violation.degree) };
  if (kind === 'forbid-dependency' && Number.isFinite(Number(violation.imports))) return { imports: Number(violation.imports) };
  if (kind === 'no-cycles') return { members: cycleMembers(violation) };
  if (kind === 'no-new-autorun' && Number.isFinite(Number(violation.count))) return { count: Number(violation.count) };
  return {};
}

const BASELINE_COMMENT = 'Known architecture-rule violations, written by `mirofy assert --update-baseline`. '
  + 'A violation listed here does not fail `assert`; a new one does, and so does a listed one that '
  + 'grows. Granularity: a forbid-dependency entry accepts the dependency between two components '
  + 'with the recorded number of imports (more imports fail; moving them does not); a fan-in or '
  + 'fan-out entry accepts one component at its recorded degree; a no-cycles entry accepts one '
  + 'strongly connected component (gaining a member fails). Unproven rules are never listed: they '
  + 'have no violation to accept. Fix a violation, then rerun --update-baseline to prune its entry; '
  + 'entries that could not be confirmed fixed (unread files) are kept.';

/**
 * Rewrite a baseline from an `assert` report.
 *
 * Every current violation is written. A previous entry that is no longer
 * found is dropped ONLY when it is confirmed fixed (no outstanding gap, rule
 * not unproven) or stale (its rule is gone or changed kind). An unconfirmed
 * one is kept, reason and all: disappearance over unread files is not proof
 * of a fix, and dropping it would bring the old debt back as "new" the day
 * the gap closes.
 *
 * No date, no revision: rewriting over an unchanged repository produces the
 * same bytes.
 *
 * @param {object} report what assertRules() returns
 * @param {{previous?: object|null, reason?: string|null}} [options]
 * @returns {{baseline: object, kept: number, added: number, removed: number}}
 */
export function updateBaseline(report, { previous = null, reason = null } = {}) {
  let parsed = { entries: [], warnings: [] };
  if (previous) parsed = readBaseline(previous);
  const reasons = new Map();
  for (const entry of parsed.entries) {
    if (typeof entry.reason === 'string' && entry.reason.trim()) reasons.set(entry.fingerprint, entry.reason);
  }
  // A cycle entry whose component changed shape inherits the reason of the
  // recorded component it overlaps.
  const reasonFor = (fingerprint, kind, members, rule) => {
    if (reasons.has(fingerprint)) return reasons.get(fingerprint);
    if (kind === 'no-cycles') {
      const overlap = parsed.entries.find((entry) => entry.rule === rule && entry.reason
        && entryMembers(entry).some((m) => members.includes(m)));
      if (overlap) return overlap.reason;
    }
    return reason ? String(reason) : null;
  };

  const entries = new Map();
  for (const result of asArray(report?.results)) {
    for (const violation of asArray(result.violations)) {
      const fingerprint = violation.fingerprint ?? fingerprintViolation(result.id, result.kind, violation);
      /** @type {Record<string, any>} */
      const entry = { rule: result.id, kind: result.kind, fingerprint, ...measure(result.kind, violation) };
      const earlier = entries.get(fingerprint);
      if (earlier?.degree !== undefined) entry.degree = Math.max(entry.degree ?? 0, earlier.degree);
      if (earlier?.imports !== undefined) entry.imports = Math.max(entry.imports ?? 0, earlier.imports);
      if (earlier?.count !== undefined) entry.count = Math.max(entry.count ?? 0, earlier.count);
      const kept = reasonFor(fingerprint, result.kind, entry.members ?? [], result.id);
      if (kept) entry.reason = kept;
      entries.set(fingerprint, entry);
    }
  }

  let kept = 0;
  if (parsed.entries.length) {
    const checked = applyBaseline(report, parsed);
    const unconfirmed = new Set(checked.baseline.fixed.filter((f) => !f.confirmed).map((f) => f.fingerprint));
    for (const entry of parsed.entries) {
      if (!unconfirmed.has(entry.fingerprint) || entries.has(entry.fingerprint)) continue;
      entries.set(entry.fingerprint, entry);
      kept += 1;
    }
  }

  const violations = [...entries.values()]
    .sort((a, b) => byText(a.rule, b.rule) || byText(a.fingerprint, b.fingerprint));
  const before = new Set(parsed.entries.map((entry) => entry.fingerprint));
  const after = new Set(violations.map((entry) => entry.fingerprint));
  return {
    baseline: { $comment: BASELINE_COMMENT, schemaVersion: BASELINE_SCHEMA_VERSION, violations },
    kept,
    added: [...after].filter((f) => !before.has(f)).length,
    removed: [...before].filter((f) => !after.has(f)).length,
  };
}

/**
 * The baseline document alone; see updateBaseline().
 *
 * @param {object} report
 * @param {{previous?: object|null, reason?: string|null}} [options]
 * @returns {object}
 */
export function buildBaseline(report, options = {}) {
  return updateBaseline(report, options).baseline;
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
 * @returns {{entries: Array<Record<string, any>>, warnings: string[]}}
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
    // A size that cannot be read cannot show growth. Said, not assumed.
    if (FAN_KINDS.has(entry.kind) && !Number.isFinite(Number(entry.degree))) {
      warnings.push(`baseline entry ${index} (${JSON.stringify(entry.fingerprint)}) has no numeric "degree", `
        + 'so growth of this component cannot be detected. Rerun --update-baseline.');
    }
    if (entry.kind === 'forbid-dependency' && !Number.isFinite(Number(entry.imports))) {
      warnings.push(`baseline entry ${index} (${JSON.stringify(entry.fingerprint)}) has no numeric "imports", `
        + 'so more imports along this dependency cannot be detected. Rerun --update-baseline.');
    }
    if (entry.kind === 'no-new-autorun' && !Number.isFinite(Number(entry.count))) {
      warnings.push(`baseline entry ${index} (${JSON.stringify(entry.fingerprint)}) has no numeric "count", `
        + 'so another copy of this trigger cannot be detected. Rerun --update-baseline.');
    }
    if (entry.kind === 'no-cycles' && !Array.isArray(entry.members)) {
      warnings.push(`baseline entry ${index} (${JSON.stringify(entry.fingerprint)}) has no "members"; `
        + 'they are read from its fingerprint. Rerun --update-baseline to record them.');
    }
    entries.push(entry);
  });
  return { entries, warnings };
}

/**
 * Classify an `assert` report against a baseline.
 *
 * Every violation gets a `baselineState`:
 *   unchanged  recorded, and no bigger than recorded
 *   updated    recorded, and grown: more imports along a forbidden pair, a
 *              higher fan-in or fan-out, a cycle component that gained
 *              members, or more copies of an autorun trigger. Gates like a
 *              new violation.
 *   new        not recorded
 * Recorded entries that are no longer found are returned as `fixed`, each
 * saying whether the scan was complete enough to CONFIRM it. A cycle entry is
 * never "no longer found" while any reported cycle component shares a node
 * with it.
 *
 * Warnings, never silence, for entries that cannot be matched: a rule that no
 * longer exists, a rule whose kind changed, and an entry for a rule that is
 * now unproven.
 *
 * `ok` is recomputed: only `new` and `updated` violations fail. Unproven is
 * untouched -- a baseline accepts violations, not missing evidence.
 *
 * @param {object} report what assertRules() returns
 * @param {{entries: Array<Record<string, any>>, warnings?: string[]}} baseline what readBaseline() returns
 * @param {{path?: string|null}} [options]
 * @returns {object} the report, with `baseline` and per-violation states
 */
export function applyBaseline(report, baseline, { path = null } = {}) {
  const warnings = [...asArray(baseline?.warnings)];
  const entries = asArray(baseline?.entries);
  const byFingerprint = new Map(entries.map((entry) => [entry.fingerprint, entry]));
  const results = asArray(report.results);
  const ruleKinds = new Map(results.map((result) => [result.id, result.kind]));
  const outcomes = new Map(results.map((result) => [result.id, result.outcome]));
  // Each rule's own outstanding gaps (evaluateRule), so a gap that cannot
  // hide this rule's violation does not stop its absence being confirmed.
  const ownGaps = new Map(results.filter((result) => Number.isFinite(result.outstandingGaps))
    .map((result) => [result.id, result.outstandingGaps]));
  const matched = new Set();
  let newCount = 0;
  let unchangedCount = 0;
  let updatedCount = 0;

  const classified = results.map((result) => {
    let fresh = 0;
    const grown = (violation, extra) => {
      fresh += 1;
      updatedCount += 1;
      return { ...violation, baselineState: BASELINE_STATES.UPDATED, ...extra };
    };
    const known = (violation, entry) => {
      unchangedCount += 1;
      return { ...violation, baselineState: BASELINE_STATES.UNCHANGED, ...(entry?.reason ? { baselineReason: entry.reason } : {}) };
    };
    const violations = asArray(result.violations).map((raw) => {
      const fingerprint = raw.fingerprint ?? fingerprintViolation(result.id, result.kind, raw);
      const violation = { ...raw, fingerprint };
      const entry = byFingerprint.get(fingerprint);

      if (result.kind === 'no-cycles') {
        // Matched by overlap, not by name: a tangle that shrank is still the
        // accepted tangle, and one that absorbed new nodes has grown.
        const members = cycleMembers(violation);
        const overlapping = entries.filter((e) => e.rule === result.id && (e.kind ?? 'no-cycles') === 'no-cycles'
          && (e.fingerprint === fingerprint || entryMembers(e).some((m) => members.includes(m))));
        for (const e of overlapping) matched.add(e.fingerprint);
        if (overlapping.length === 0) {
          fresh += 1;
          newCount += 1;
          return { ...violation, baselineState: BASELINE_STATES.NEW };
        }
        const covering = overlapping.find((e) => e.fingerprint === fingerprint
          || members.every((m) => entryMembers(e).includes(m)));
        if (covering) return known(violation, covering);
        const recorded = [...new Set(overlapping.flatMap(entryMembers))].sort(byText);
        // The evidence that matters is why it grew: the edges of the members
        // the baseline does not list come first.
        const added = members.filter((m) => !recorded.includes(m));
        const growth = asArray(violation.edges)
          .filter((edge) => added.includes(edge.from) || added.includes(edge.to))
          .flatMap((edge) => asArray(edge.sites));
        const sites = [];
        for (const site of [...growth, ...asArray(violation.sites)]) {
          if (!sites.some((s) => s.path === site.path && s.startLine === site.startLine && s.endLine === site.endLine)) sites.push(site);
        }
        return grown({ ...violation, sites }, { baselineMembers: recorded, addedMembers: added });
      }

      if (!entry) {
        fresh += 1;
        newCount += 1;
        return { ...violation, baselineState: BASELINE_STATES.NEW };
      }
      matched.add(fingerprint);
      if (FAN_KINDS.has(result.kind) && Number.isFinite(Number(entry.degree)) && Number(violation.degree) > Number(entry.degree)) {
        return grown(violation, { baselineDegree: Number(entry.degree) });
      }
      if (result.kind === 'forbid-dependency' && Number.isFinite(Number(entry.imports))
        && Number(violation.imports) > Number(entry.imports)) {
        return grown(violation, { baselineImports: Number(entry.imports) });
      }
      if (result.kind === 'no-new-autorun' && Number.isFinite(Number(entry.count))
        && Number(violation.count) > Number(entry.count)) {
        return grown(violation, { baselineCount: Number(entry.count) });
      }
      return known(violation, entry);
    });
    return { ...result, violations, newViolations: fresh };
  });

  // Confirmed only when no unacknowledged gap could hide it: an absent
  // violation could otherwise be inside a file the scan did not read. The
  // rule's own count when its result carries one, else the report's (a report
  // from before results carried it).
  const outstanding = Number.isFinite(report.outstandingGaps)
    ? report.outstandingGaps
    : (report.incompleteness?.complete === false ? 1 : 0);
  const completeFor = (rule) => (ownGaps.has(rule) ? ownGaps.get(rule) === 0 : outstanding === 0);
  const fixed = [];
  const stale = [];
  for (const entry of entries) {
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
      confirmed: completeFor(entry.rule) && outcomes.get(entry.rule) !== 'unproven',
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
