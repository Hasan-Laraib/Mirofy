// `assert` as SARIF 2.1.0 (row 6.61), for GitHub code scanning and any other
// SARIF consumer.
//
// The three outcomes survive the translation; that is the point of doing it
// by hand rather than flattening everything into "alerts".
//
//   fail      one result per violation, `level: error`, located at the import
//             (or the component manifest) its evidence cites.
//   unproven  one result per rule, `level: note`, located at the rule's own
//             line in the rule file, with the unread files as related
//             locations. It is not a violation, so it is never an error; it is
//             not a pass, so it is never left out. SARIF's own word for it is
//             `kind: open` ("unable to prove that there is none"), but that
//             requires `level: none`, which code scanning does not show; a
//             note is shown, and `properties.outcome` says `unproven`.
//   pass      no result. The rule is still listed in tool.driver.rules, so a
//             consumer can tell "checked and clean" from "not checked".
//
// With a baseline, EVERY result carries `baselineState` (§3.27.24: on all
// results or on none) -- an unproven note is `new`, since no baseline can
// record one -- and EVERY result carries `suppressions` (§3.27.23: all
// present or all absent): an `external` suppression whose justification is
// the baseline entry for an unchanged violation, `[]` (evaluated, not
// suppressed) for everything else. A recorded violation that is no longer
// found is an `absent` result of `kind: pass`, located at its entry in the
// baseline file, or at its rule when the baseline file is not in the checkout.
//
// `partialFingerprints` carries the same fingerprint the baseline uses,
// hashed, so a consumer tracking alerts across runs and the baseline agree on
// what "the same violation" means.
//
// Output is deterministic: rules in rule-file order, violations sorted by
// fingerprint, no timestamps.

import { BASELINE_STATES, fingerprintHash } from './baseline.mjs';
import { ruleIds } from './assert.mjs';
import { describeAutorunViolation, inert } from './autorun.mjs';

export const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
export const FINGERPRINT_KEY = 'mirofyViolation/v1';
const INFORMATION_URI = 'https://github.com/Hasan-Laraib/Mirofy';
const MAX_RELATED = 20;

const asArray = (value) => (Array.isArray(value) ? value : []);
/** `1 import`, `2 imports`. */
const importsWord = (n) => `${n} ${Number(n) === 1 ? 'import' : 'imports'}`;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** A path as a SARIF artifact URI: forward slashes, relative to the repository root. */
export function artifactUri(file) {
  const text = String(file);
  if (/^file:\/\//.test(text)) return text;
  // Each segment percent-encoded, so a space, `#` or `%` in a file name is
  // still a valid URI reference. `@` is kept readable.
  return text.replace(/\\/g, '/').replace(/^\.\//, '').split('/')
    .map((segment) => encodeURIComponent(segment).replace(/%40/g, '@')).join('/');
}

/** 1-based line of the `nth` (0-based) match of `pattern` in `text`, or null. */
function lineOf(text, pattern, nth = 0) {
  if (typeof text !== 'string') return null;
  const global = new RegExp(pattern.source, 'g');
  let match;
  for (let i = 0; i <= nth; i += 1) {
    match = global.exec(text);
    if (!match) return null;
  }
  return text.slice(0, match.index).split('\n').length;
}

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Where a rule is written: its `"id"` line, or, for a rule with no id, the
 * `nth` `"kind"` line of its kind, where `nth` is its index among the rules
 * of that kind. So the second id-less forbid rule points at the second
 * `"kind": "forbid-dependency"`, not the first.
 */
function ruleLine(rulesText, rule, nth) {
  if (rule.id !== undefined && rule.id !== null) {
    return lineOf(rulesText, new RegExp(`"id"\\s*:\\s*"${escapeRegExp(rule.id)}"`));
  }
  return lineOf(rulesText, new RegExp(`"kind"\\s*:\\s*"${escapeRegExp(rule.kind)}"`), nth);
}

function physical(uri, startLine, endLine) {
  const location = { artifactLocation: { uri: artifactUri(uri) } };
  if (Number.isInteger(startLine) && startLine >= 1) {
    location.region = { startLine };
    if (Number.isInteger(endLine) && endLine > startLine) location.region.endLine = endLine;
  }
  return { physicalLocation: location };
}

/** `path:line@rev`, the citation every Mirofy fact carries. */
function citation(site, revision) {
  const lines = site.startLine ? `:${site.startLine}${site.endLine && site.endLine !== site.startLine ? `-${site.endLine}` : ''}` : '';
  return `${site.path}${lines}${revision ? `@${String(revision).slice(0, 12)}` : ''}`;
}

/** One sentence for what a rule asks, for tool.driver.rules. */
export function describeRule(rule) {
  switch (rule.kind) {
    case 'forbid-dependency':
      return `Nothing matching ${rule.from} may depend on ${rule.to}`
        + `${asArray(rule.except).length ? ` (except ${asArray(rule.except).join(', ')})` : ''}.`;
    case 'require-dependency': return `Everything matching ${rule.from} must depend on ${rule.to}.`;
    case 'no-cycles': return 'No dependency cycles between components.';
    case 'max-fan-in': return `No component matching ${rule.select ?? '*'} may have more than ${rule.limit} incoming dependencies.`;
    case 'max-fan-out': return `No component matching ${rule.select ?? '*'} may have more than ${rule.limit} outgoing dependencies.`;
    case 'no-new-autorun':
      return 'No new automatic trigger or permission grant: hooks, install scripts, CI events and steps, editor and agent settings.'
        + `${asArray(rule.lanes).length ? ` Lanes: ${asArray(rule.lanes).join(', ')}.` : ''}`;
    default: return `Architecture rule of kind ${rule.kind}.`;
  }
}

function violationText(ruleId, violation) {
  if (violation.trigger) return `${describeAutorunViolation(violation)} is an automatic trigger or grant rule ${ruleId} does not accept.`;
  if (violation.cycle) {
    const among = violation.members ? ` among {${violation.members.join(', ')}}` : '';
    return `Dependency cycle${among} violates rule ${ruleId}: ${asArray(violation.cycle).join(' -> ')}.`;
  }
  if (violation.missing) return `${violation.from} reaches nothing matching ${violation.to}, which rule ${ruleId} requires.`;
  if (violation.component) {
    return `${violation.component} has ${violation.degree} dependencies, over rule ${ruleId}'s limit of ${violation.limit}.`;
  }
  return `${violation.from} -> ${violation.to}${violation.imports ? ` (${importsWord(violation.imports)})` : ''} is forbidden by rule ${ruleId}.`;
}

/**
 * Build the SARIF log for one `assert` report.
 *
 * @param {object} report what assertRules() returns, optionally through applyBaseline()
 * @param {object} options
 * @param {Array<object>} options.rules the rule objects, in file order
 * @param {string} [options.rulesUri] the rule file, relative to the repository root
 * @param {string} [options.rulesText] its text, to locate each rule's line
 * @param {string} [options.baselineUri] the baseline file, relative to the repository root
 * @param {string} [options.baselineText] its text, to locate an absent entry's line
 * @param {string|null} [options.revision] the scanned commit
 * @param {string|null} [options.repositoryUri] for versionControlProvenance
 * @param {string|null} [options.toolVersion]
 * @returns {object} a SARIF 2.1.0 log
 */
export function toSarif(report, {
  rules, rulesUri = 'architecture-rules.json', rulesText = null,
  baselineUri = null, baselineText = null, revision = null, repositoryUri = null, toolVersion = null,
}) {
  const ruleList = asArray(rules);
  // The same ids assertRules() gave the results: written ones as written,
  // id-less ones derived from their content.
  const ids = ruleIds(ruleList);
  const ruleIndex = new Map();
  const driverRules = [];
  for (const [i, rule] of ruleList.entries()) {
    const id = ids[i];
    if (ruleIndex.has(id)) continue;
    ruleIndex.set(id, driverRules.length);
    const short = describeRule(rule);
    driverRules.push({
      id,
      name: id,
      shortDescription: { text: short },
      fullDescription: { text: typeof rule.$why === 'string' && rule.$why.trim() ? rule.$why : short },
      helpUri: `${INFORMATION_URI}#it-checks-architecture-rules--with-three-outcomes-not-two`,
      defaultConfiguration: { level: 'error' },
      properties: { kind: rule.kind, tags: ['architecture'] },
    });
  }

  const ruleById = new Map(ruleList.map((rule, i) => [ids[i], {
    rule, nth: ruleList.slice(0, i).filter((other) => other.kind === rule.kind).length,
  }]));
  const ruleLocation = (id) => {
    const found = ruleById.get(id);
    return physical(rulesUri, found ? ruleLine(rulesText, found.rule, found.nth) : null);
  };
  const withRule = (id, result) => (ruleIndex.has(id) ? { ruleId: id, ruleIndex: ruleIndex.get(id), ...result } : { ruleId: id, ...result });
  const baselined = Boolean(report.baseline);

  const results = [];
  for (const result of asArray(report.results)) {
    if (result.outcome === 'fail') {
      const violations = [...asArray(result.violations)].sort((a, b) => byText(a.fingerprint ?? '', b.fingerprint ?? ''));
      for (const violation of violations) {
        const sites = asArray(violation.sites);
        const [primary, ...rest] = sites;
        // An autorun site is a repository path, written as describeAutorunViolation writes it.
        const cited = (site) => (violation.trigger ? inert(citation(site, revision)).slice(1, -1) : citation(site, revision));
        let text = violationText(result.id, violation);
        if (primary) text += ` Evidence: ${cited(primary)}.`;
        if (violation.baselineState === BASELINE_STATES.UNCHANGED) text += ' Known violation, listed in the baseline.';
        if (violation.baselineState === BASELINE_STATES.UPDATED) {
          const recorded = violation.baselineMembers ? `{${violation.baselineMembers.join(', ')}}`
            : violation.baselineImports !== undefined ? importsWord(violation.baselineImports)
              : violation.baselineCount !== undefined ? `${violation.baselineCount} ${violation.baselineCount === 1 ? 'copy' : 'copies'}`
                : violation.baselineDegree;
          text += ` Listed in the baseline at ${recorded}; it has grown, so it counts as new.`;
        }
        const entry = withRule(result.id, {
          level: 'error',
          message: { text },
          locations: [primary ? physical(primary.path, primary.startLine, primary.endLine) : ruleLocation(result.id)],
        });
        if (rest.length) {
          entry.relatedLocations = rest.slice(0, MAX_RELATED).map((site, i) => ({
            id: i + 1,
            ...physical(site.path, site.startLine, site.endLine),
            message: { text: `evidence: ${cited(site)}` },
          }));
        }
        if (violation.fingerprint) entry.partialFingerprints = { [FINGERPRINT_KEY]: fingerprintHash(violation.fingerprint) };
        if (baselined) {
          entry.baselineState = violation.baselineState ?? BASELINE_STATES.NEW;
          entry.suppressions = violation.baselineState === BASELINE_STATES.UNCHANGED ? [{
            kind: 'external',
            status: 'accepted',
            justification: violation.baselineReason
              ? `Listed in the baseline: ${violation.baselineReason}`
              : 'Listed in the architecture baseline as a known violation.',
          }] : [];
        }
        entry.properties = { outcome: 'fail', fingerprint: violation.fingerprint ?? null };
        results.push(entry);
      }
    } else if (result.outcome === 'unproven') {
      // The gaps that hold this rule back, as it carries them; older reports carry none.
      const gaps = Array.isArray(result.gaps) ? result.gaps : asArray(report.incompleteness?.gaps);
      const entry = withRule(result.id, {
        level: 'note',
        message: {
          text: `Rule ${result.id} is UNPROVEN, not passing: ${result.reason} `
            + 'It is not a violation; it is a rule the evidence could not check.',
        },
        locations: [ruleLocation(result.id)],
        properties: { outcome: 'unproven' },
      });
      const related = gaps.filter((gap) => gap.path).slice(0, MAX_RELATED);
      if (related.length) {
        entry.relatedLocations = related.map((gap, i) => ({
          id: i + 1,
          ...physical(gap.path),
          message: { text: `not analysed: ${gap.reason}` },
        }));
      }
      // No baseline can record an unproven rule, so relative to one it is new.
      if (baselined) {
        entry.baselineState = BASELINE_STATES.NEW;
        entry.suppressions = [];
      }
      results.push(entry);
    }
  }

  // Recorded violations that are gone: absent, so a consumer can close them,
  // and pointed at their own baseline line so they can be pruned.
  for (const fixed of asArray(report.baseline?.fixed)) {
    const line = lineOf(baselineText, new RegExp(`"fingerprint"\\s*:\\s*${escapeRegExp(JSON.stringify(fixed.fingerprint))}`));
    results.push(withRule(fixed.rule, {
      kind: 'pass',
      level: 'none',
      message: {
        text: fixed.confirmed
          ? `Baselined violation ${fixed.fingerprint} is no longer found. Remove it from the baseline (mirofy assert --update-baseline).`
          : `Baselined violation ${fixed.fingerprint} is no longer found, but the scan has unread files, so it is not confirmed fixed.`,
      },
      // At its baseline line; at its rule when the baseline file is not in
      // the analysed checkout (a pull request that deletes it).
      locations: [typeof baselineText === 'string' ? physical(baselineUri ?? 'architecture-baseline.json', line)
        : ruleLocation(fixed.rule)],
      partialFingerprints: { [FINGERPRINT_KEY]: fingerprintHash(fixed.fingerprint) },
      baselineState: BASELINE_STATES.ABSENT,
      suppressions: [],
      properties: { outcome: 'fixed', fingerprint: fixed.fingerprint, confirmed: fixed.confirmed },
    }));
  }

  const notifications = asArray(report.baseline?.warnings).map((warning) => ({
    level: 'warning',
    message: { text: warning },
  }));
  /** @type {Record<string, any>} */
  const run = {
    tool: {
      driver: {
        name: 'Mirofy',
        informationUri: INFORMATION_URI,
        ...(toolVersion ? { semanticVersion: String(toolVersion) } : {}),
        rules: driverRules,
      },
    },
    invocations: [{
      executionSuccessful: true,
      ...(notifications.length ? { toolExecutionNotifications: notifications } : {}),
    }],
    columnKind: 'utf16CodeUnits',
    results,
    /** @type {Record<string, any>} */
    properties: {
      passed: report.passed,
      failed: report.failed,
      unproven: report.unproven,
      complete: report.incompleteness?.complete !== false,
      outstandingGaps: report.outstandingGaps ?? null,
      ...(report.baseline ? {
        baseline: {
          new: report.baseline.new,
          updated: report.baseline.updated,
          unchanged: report.baseline.unchanged,
          fixed: asArray(report.baseline.fixed).length,
        },
      } : {}),
    },
  };
  if (revision && repositoryUri) {
    run.versionControlProvenance = [{ repositoryUri: String(repositoryUri), revisionId: String(revision) }];
  } else if (revision) {
    run.properties.revision = String(revision);
  }
  return { $schema: SARIF_SCHEMA, version: '2.1.0', runs: [run] };
}

/** The single revision a scan was taken at, or null when it has none or several. */
export function revisionOfGraph(graph) {
  const revisions = new Set();
  for (const item of [...asArray(graph?.facts), ...asArray(graph?.gaps)]) {
    if (item && typeof item.revision === 'string' && item.revision) revisions.add(item.revision);
  }
  return revisions.size === 1 ? [...revisions][0] : null;
}
