// Rows 6.60-6.62. Known-violation baselines, SARIF output, and both in the
// GitHub Action.
//
// A rule gate that fails on every violation a legacy repository already has
// is a gate nobody turns on. A baseline records today's violations so only a
// NEW one fails -- and the tests here are mostly about what it must NOT do:
// drift when an unrelated line moves, silence an unproven rule, call a
// violation fixed when the scan could not read where it went, or let a
// recorded fan-out grow unnoticed.
//
// SARIF is checked against the 2.1.0 essentials with a structural validator
// written here, so no schema library joins the zero-dependency tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { indexModel, incompletenessFor } from '../../explain/src/query.mjs';
import { assertRules, derivedRuleId, ruleIds } from '../../explain/src/assert.mjs';
import {
  applyBaseline, buildBaseline, readBaseline, serializeBaseline, fingerprintViolation, fingerprintHash,
  BASELINE_STATES,
} from '../../explain/src/baseline.mjs';
import { toSarif, revisionOfGraph, FINGERPRINT_KEY } from '../../explain/src/sarif.mjs';
import { callTool } from '../../mcp/src/server.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const assertBin = path.join(repoRoot, 'packages/explain/bin/assert.mjs');
const mirofyBin = path.join(repoRoot, 'packages/core/bin/mirofy.mjs');
const prReportBin = path.join(repoRoot, 'packages/explain/bin/pr-report.mjs');
const REV = '0123456789abcdef0123456789abcdef01234567';

/**
 * web, api, db, worker; web -> db is the legacy violation. `shift` moves every
 * import line, `extra` adds an unrelated component and edge, `worker` adds a
 * second, new violation.
 */
function model({ shift = 0, extra = false, worker = false, workerFanOut = 1 } = {}) {
  const rel = (id, from, to, file, line) => ({
    id, from, to, kind: 'relationship', labels: ['imports'],
    sources: [{ path: file, line: line + shift, diagramType: 'architecture' }],
    evidenceRefs: [{ path: file, lines: [line + shift, line + shift] }],
  });
  const components = [
    { id: 'web', kind: 'package', labels: ['web'], evidenceRefs: [{ path: 'web/package.json' }] },
    { id: 'api', kind: 'package', labels: ['api'], evidenceRefs: [{ path: 'api/package.json' }] },
    { id: 'db', kind: 'database', labels: ['db'], evidenceRefs: [{ path: 'db/package.json' }] },
    { id: 'worker', kind: 'package', labels: ['worker'], evidenceRefs: [{ path: 'worker/package.json' }] },
  ];
  const relationships = [
    rel('r1', 'web', 'api', 'web/src/client.js', 3),
    rel('r2', 'api', 'db', 'api/src/store.js', 7),
    rel('r3', 'web', 'db', 'web/src/legacy.js', 12),
  ];
  if (extra) {
    components.push({ id: 'docs', kind: 'package', labels: ['docs'], evidenceRefs: [{ path: 'docs/package.json' }] });
    relationships.push(rel('r4', 'docs', 'api', 'docs/build.js', 1));
  }
  if (worker) relationships.push(rel('r5', 'worker', 'db', 'worker/src/jobs.js', 40));
  for (let i = 1; i < workerFanOut; i += 1) relationships.push(rel(`w${i}`, 'worker', i % 2 ? 'api' : 'web', 'worker/src/jobs.js', 50 + i));
  return { schemaVersion: 1, components, relationships };
}

const RULES = [
  { id: 'only-api-talks-to-the-database', kind: 'forbid-dependency', from: '*', to: 'kind:database', except: ['api'],
    $why: 'The database is reached through the API.' },
  { id: 'worker-fan-out', kind: 'max-fan-out', select: 'worker', limit: 0 },
];

const complete = incompletenessFor({ gaps: [] });
const gappy = incompletenessFor({ gaps: [{ path: 'web/src/dynamic.js', reason: 'computed import specifier at line 4' }] });

/** @param {object} m @param {{incompleteness?: object, rules?: Array<Record<string, any>>, allowUnproven?: boolean}} [options] */
const run = (m, { incompleteness = complete, rules = RULES, allowUnproven = false } = {}) =>
  assertRules({ index: indexModel(m), incompleteness, rules, allowUnproven });

const baselineOf = (report, options) => readBaseline(JSON.parse(serializeBaseline(buildBaseline(report, options))));

test('[6.60] a baseline round-trips: written, read back, and byte-identical when rewritten', () => {
  const report = run(model({ worker: true, workerFanOut: 3 }));
  const written = buildBaseline(report);
  const bytes = serializeBaseline(written);
  const read = readBaseline(JSON.parse(bytes));
  assert.deepEqual(read.warnings, []);
  assert.deepEqual(read.entries.map((e) => e.fingerprint), written.violations.map((e) => e.fingerprint));
  assert.deepEqual(written.violations.map((e) => e.fingerprint), [
    'only-api-talks-to-the-database | forbid-dependency | web -> db',
    'only-api-talks-to-the-database | forbid-dependency | worker -> db',
    'worker-fan-out | max-fan-out | worker',
  ]);
  assert.equal(written.violations[2].degree, 3);
  // No date, no revision: an unchanged repository rewrites the same bytes.
  assert.equal(serializeBaseline(buildBaseline(run(model({ worker: true, workerFanOut: 3 })), { previous: written })), bytes);
  assert.doesNotMatch(bytes, /"(start|end)?[lL]ines?"\s*:|"revision"|\d{4}-\d{2}-\d{2}/);
  assert.ok(bytes.endsWith('}\n'));
});

test('[6.60] fingerprints survive an unrelated edit and a line shift, and name no line', () => {
  const before = run(model()).results[0].violations.map((v) => v.fingerprint);
  const after = run(model({ shift: 25, extra: true })).results[0].violations.map((v) => v.fingerprint);
  assert.deepEqual(after, before);
  assert.deepEqual(before, ['only-api-talks-to-the-database | forbid-dependency | web -> db']);
  // The sites moved; the identity did not.
  assert.equal(run(model({ shift: 25 })).results[0].violations[0].sites[0].startLine, 37);
  // One cycle component, whichever node or loop a scan starts it from.
  assert.equal(fingerprintViolation('c', 'no-cycles', { cycle: ['b', 'c', 'a', 'b'] }),
    fingerprintViolation('c', 'no-cycles', { cycle: ['a', 'b', 'c', 'a'] }));
  assert.equal(fingerprintViolation('c', 'no-cycles', { cycle: ['a', 'c', 'a'], members: ['c', 'b', 'a'] }),
    'c | no-cycles | cycle among {a, b, c}');
});

test('[6.60] only a new violation fails; known ones are shown and fixed ones are listed for pruning', () => {
  const baseline = baselineOf(run(model()));

  const same = applyBaseline(run(model({ shift: 4, extra: true })), baseline);
  assert.equal(same.ok, true, 'only baselined violations: the gate passes');
  assert.equal(same.failed, 1, 'the rule is still violated, and says so');
  assert.equal(same.results[0].violations[0].baselineState, BASELINE_STATES.UNCHANGED);
  assert.equal(same.baseline.unchanged, 1);

  const worse = applyBaseline(run(model({ worker: true })), baseline);
  assert.equal(worse.ok, false, 'a new violation fails');
  const states = Object.fromEntries(worse.results[0].violations.map((v) => [v.from, v.baselineState]));
  assert.deepEqual(states, { web: BASELINE_STATES.UNCHANGED, worker: BASELINE_STATES.NEW });
  assert.equal(worse.baseline.new, 2, 'worker -> db, and worker over its fan-out limit');
  assert.equal(worse.baseline.failedRules, 2);

  const cleaned = model();
  cleaned.relationships = cleaned.relationships.filter((r) => r.id !== 'r3');
  const better = applyBaseline(run(cleaned), baseline);
  assert.equal(better.ok, true);
  assert.deepEqual(better.baseline.fixed, [{
    rule: 'only-api-talks-to-the-database', kind: 'forbid-dependency',
    fingerprint: 'only-api-talks-to-the-database | forbid-dependency | web -> db', confirmed: true,
  }]);
});

test('[6.60] a recorded fan-out that grows gates like a new violation', () => {
  const baseline = baselineOf(run(model({ workerFanOut: 2 })));
  assert.equal(applyBaseline(run(model({ workerFanOut: 2 })), baseline).ok, true);
  const grown = applyBaseline(run(model({ workerFanOut: 4 })), baseline);
  assert.equal(grown.ok, false);
  const violation = grown.results[1].violations[0];
  assert.equal(violation.baselineState, BASELINE_STATES.UPDATED);
  assert.equal(violation.baselineDegree, 1);
  assert.equal(grown.baseline.updated, 1);
});

test('[6.60] an unproven rule is never baselined and never silenced by one', () => {
  const cleaned = model();
  cleaned.relationships = cleaned.relationships.filter((r) => r.id !== 'r3');
  const unproven = run(cleaned, { incompleteness: gappy, rules: [RULES[0]] });
  assert.equal(unproven.unproven, 1);
  assert.deepEqual(buildBaseline(unproven).violations, [], 'nothing to accept');

  // Over the same gaps, with a baseline listing the old violation: still
  // unproven, still failing, and the gone violation is NOT confirmed fixed.
  const baseline = baselineOf(run(model(), { rules: [RULES[0]] }));
  const checked = applyBaseline(unproven, baseline);
  assert.equal(checked.ok, false, 'a baseline accepts violations, not missing evidence');
  assert.equal(checked.results[0].outcome, 'unproven');
  assert.equal(checked.baseline.fixed[0].confirmed, false);
  assert.match(checked.baseline.warnings.join('\n'), /is unproven: the scan could not read every file, so it is not known to be fixed/);
  // Opting out of unproven is the same explicit switch it always was.
  assert.equal(applyBaseline(run(cleaned, { incompleteness: gappy, rules: [RULES[0]], allowUnproven: true }), baseline).ok, true);
});

test('[6.60] stale entries, removed rules and malformed files are warned about, never ignored', () => {
  const report = run(model(), { rules: [RULES[0]] });
  const baseline = readBaseline({
    schemaVersion: 1,
    violations: [
      { rule: 'only-api-talks-to-the-database', kind: 'forbid-dependency', fingerprint: 'only-api-talks-to-the-database | forbid-dependency | web -> db' },
      { rule: 'only-api-talks-to-the-database', kind: 'forbid-dependency', fingerprint: 'only-api-talks-to-the-database | forbid-dependency | web -> db' },
      { rule: 'deleted-rule', kind: 'no-cycles', fingerprint: 'deleted-rule | no-cycles | cycle a -> b -> a' },
      { rule: 'only-api-talks-to-the-database', kind: 'no-cycles', fingerprint: 'only-api-talks-to-the-database | no-cycles | cycle x -> x' },
      { fingerprint: 'no rule' },
    ],
  });
  const checked = applyBaseline(report, baseline);
  const warnings = checked.baseline.warnings.join('\n');
  assert.match(warnings, /entry 1 repeats/);
  assert.match(warnings, /entry 4 has no rule or fingerprint/);
  assert.match(warnings, /"deleted-rule", which is not in the rule file/);
  assert.match(warnings, /is now forbid-dependency/);
  assert.equal(checked.baseline.stale.length, 2);
  assert.deepEqual(checked.baseline.fixed, [], 'a stale entry is not a fix');
  assert.equal(checked.ok, true);

  assert.throws(() => readBaseline({ schemaVersion: 2, violations: [] }), /schemaVersion 2 is not supported/);
  assert.throws(() => readBaseline({ schemaVersion: 1 }), /"violations" must be an array/);
  assert.throws(() => readBaseline([]), /expected a JSON object/);
});

test('[6.60] --update-baseline keeps existing reasons and fills new ones', () => {
  const first = buildBaseline(run(model()), { reason: 'legacy, tracked in #12' });
  first.violations[0].reason = 'edited by hand';
  const second = buildBaseline(run(model({ worker: true })), { previous: first, reason: 'second wave' });
  const reasons = Object.fromEntries(second.violations.map((e) => [e.fingerprint.split(' | ')[2], e.reason]));
  assert.deepEqual(reasons, { 'web -> db': 'edited by hand', 'worker -> db': 'second wave', worker: 'second wave' });
});

// ---------------------------------------------------------------- SARIF ----

const LEVELS = new Set(['none', 'note', 'warning', 'error']);
const KINDS = new Set(['notApplicable', 'pass', 'fail', 'review', 'open', 'informational']);
const STATES = new Set(['new', 'unchanged', 'updated', 'absent']);
const SUPPRESSION_KINDS = new Set(['inSource', 'external']);

/**
 * The SARIF 2.1.0 essentials that consumers (GitHub code scanning among them)
 * depend on, checked by hand. Returns a list of problems; empty is valid.
 */
function sarifProblems(log) {
  const problems = [];
  const need = (condition, message) => { if (!condition) problems.push(message); };
  need(log && typeof log === 'object', 'log is not an object');
  need(log.version === '2.1.0', 'version must be "2.1.0"');
  need(typeof log.$schema === 'string' && /sarif-2\.1\.0/.test(log.$schema), '$schema should name 2.1.0');
  need(Array.isArray(log.runs) && log.runs.length >= 1, 'runs must be a non-empty array');
  for (const [r, run] of (log.runs ?? []).entries()) {
    const driver = run.tool?.driver;
    need(typeof driver?.name === 'string' && driver.name.length > 0, `runs[${r}].tool.driver.name is required`);
    const rules = driver?.rules ?? [];
    need(Array.isArray(rules), 'driver.rules must be an array');
    const ids = rules.map((rule) => rule.id);
    need(new Set(ids).size === ids.length, 'driver.rules ids must be unique');
    for (const rule of rules) {
      need(typeof rule.id === 'string' && rule.id.length > 0, 'rule.id is required');
      if (rule.shortDescription) need(typeof rule.shortDescription.text === 'string', `rule ${rule.id} shortDescription.text`);
      if (rule.defaultConfiguration?.level) need(LEVELS.has(rule.defaultConfiguration.level), `rule ${rule.id} level`);
    }
    need(Array.isArray(run.results), `runs[${r}].results must be an array (absent means "not run")`);
    for (const [i, result] of (run.results ?? []).entries()) {
      const at = `results[${i}]`;
      need(typeof result.message?.text === 'string' && result.message.text.length > 0, `${at}.message.text is required`);
      need(typeof result.ruleId === 'string', `${at}.ruleId`);
      if (Number.isInteger(result.ruleIndex)) need(rules[result.ruleIndex]?.id === result.ruleId, `${at}.ruleIndex does not point at ruleId`);
      if (result.level !== undefined) need(LEVELS.has(result.level), `${at}.level ${result.level}`);
      if (result.kind !== undefined) need(KINDS.has(result.kind), `${at}.kind ${result.kind}`);
      // §3.27.9: any kind but "fail" requires level "none".
      if (result.kind && result.kind !== 'fail') need(result.level === undefined || result.level === 'none', `${at}: kind ${result.kind} needs level none`);
      if (result.baselineState !== undefined) need(STATES.has(result.baselineState), `${at}.baselineState`);
      for (const location of [...(result.locations ?? []), ...(result.relatedLocations ?? [])]) {
        const physical = location.physicalLocation;
        need(typeof physical?.artifactLocation?.uri === 'string', `${at} location needs artifactLocation.uri`);
        need(!/^[a-z]:|\\/i.test(physical?.artifactLocation?.uri ?? ''), `${at} uri must be relative with forward slashes`);
        if (physical?.region) {
          need(Number.isInteger(physical.region.startLine) && physical.region.startLine >= 1, `${at} region.startLine`);
          if (physical.region.endLine !== undefined) need(physical.region.endLine >= physical.region.startLine, `${at} region.endLine`);
        }
      }
      for (const [key, value] of Object.entries(result.partialFingerprints ?? {})) {
        need(typeof value === 'string' && value.length > 0, `${at}.partialFingerprints.${key}`);
      }
      for (const suppression of result.suppressions ?? []) need(SUPPRESSION_KINDS.has(suppression.kind), `${at} suppression kind`);
    }
  }
  // Cross-result rules within one run.
  for (const [r, run] of (log.runs ?? []).entries()) {
    const results = run.results ?? [];
    // §3.27.24: baselineState on every result, or on none.
    const withState = results.filter((result) => result.baselineState !== undefined).length;
    need(withState === 0 || withState === results.length, `runs[${r}]: baselineState is on ${withState} of ${results.length} results; SARIF requires all or none`);
    // §3.27.23: suppressions all null or all non-null.
    const withSuppressions = results.filter((result) => result.suppressions !== undefined && result.suppressions !== null).length;
    need(withSuppressions === 0 || withSuppressions === results.length,
      `runs[${r}]: suppressions is on ${withSuppressions} of ${results.length} results; SARIF requires all or none`);
    for (const result of results) {
      if (result.suppressions !== undefined) need(Array.isArray(result.suppressions), 'suppressions must be an array');
    }
  }
  // JSON round trip: no undefined, no functions, nothing that serialises away.
  need(JSON.stringify(JSON.parse(JSON.stringify(log))) === JSON.stringify(log), 'log does not survive a JSON round trip');
  return problems;
}

const RULES_TEXT = `${JSON.stringify({ rules: RULES }, null, 2)}\n`;

test('[6.61] SARIF carries each violation with its rule, level, cited region and fingerprint', () => {
  const report = run(model({ worker: true }));
  const sarif = toSarif(report, { rules: RULES, rulesText: RULES_TEXT, revision: REV });
  assert.deepEqual(sarifProblems(sarif), []);
  const [runLog] = sarif.runs;
  assert.deepEqual(runLog.tool.driver.rules.map((r) => r.id), RULES.map((r) => r.id), 'every rule, passing ones too');
  assert.equal(runLog.tool.driver.rules[0].fullDescription.text, 'The database is reached through the API.');

  const web = runLog.results.find((r) => /web -> db/.test(r.message.text));
  assert.equal(web.ruleId, 'only-api-talks-to-the-database');
  assert.equal(web.level, 'error');
  assert.deepEqual(web.locations[0].physicalLocation, {
    artifactLocation: { uri: 'web/src/legacy.js' }, region: { startLine: 12 },
  });
  assert.match(web.message.text, /Evidence: web\/src\/legacy\.js:12@0123456789ab\./, 'cites file:line@revision');
  assert.equal(web.partialFingerprints[FINGERPRINT_KEY],
    fingerprintHash('only-api-talks-to-the-database | forbid-dependency | web -> db'));
  assert.equal(web.baselineState, undefined, 'no baseline, no baselineState');
  assert.equal(runLog.properties.revision, REV);

  // A fan-out violation is located at the component's manifest, with no
  // invented line.
  const fan = runLog.results.find((r) => r.ruleId === 'worker-fan-out');
  assert.deepEqual(fan.locations[0].physicalLocation, { artifactLocation: { uri: 'worker/package.json' } });

  // Deterministic: the same report gives the same bytes.
  assert.equal(JSON.stringify(toSarif(run(model({ worker: true })), { rules: RULES, rulesText: RULES_TEXT, revision: REV })),
    JSON.stringify(sarif));
  // With a repository URL, the revision goes where SARIF keeps it.
  const pinned = toSarif(report, { rules: RULES, revision: REV, repositoryUri: 'https://github.com/o/r' });
  assert.deepEqual(pinned.runs[0].versionControlProvenance, [{ repositoryUri: 'https://github.com/o/r', revisionId: REV }]);
});

test('[6.61] SARIF marks baselined, new, grown and fixed violations as SARIF intends', () => {
  const baseline = buildBaseline(run(model({ workerFanOut: 2 })), { reason: 'legacy' });
  // The second baseline entry is a violation that is about to disappear.
  const baselineText = serializeBaseline(baseline);
  const head = model({ worker: true, workerFanOut: 3 });
  head.relationships = head.relationships.filter((r) => r.id !== 'r3');
  const checked = applyBaseline(run(head), readBaseline(JSON.parse(baselineText)), { path: 'architecture-baseline.json' });
  const sarif = toSarif(checked, {
    rules: RULES, rulesText: RULES_TEXT, baselineUri: 'architecture-baseline.json', baselineText, revision: REV,
  });
  assert.deepEqual(sarifProblems(sarif), []);
  const byState = (state) => sarif.runs[0].results.filter((r) => r.baselineState === state);
  assert.equal(byState('new').length, 1, 'worker -> db');
  assert.equal(byState('updated').length, 1, 'worker fan-out 1 -> 3');
  const [absent] = byState('absent');
  assert.equal(absent.kind, 'pass');
  assert.equal(absent.level, 'none');
  assert.match(absent.message.text, /no longer found\. Remove it from the baseline/);
  assert.equal(absent.locations[0].physicalLocation.artifactLocation.uri, 'architecture-baseline.json');
  assert.equal(absent.locations[0].physicalLocation.region.startLine,
    baselineText.split('\n').findIndex((line) => line.includes('web -> db')) + 1);

  // A known violation: unchanged, and suppressed externally with its reason.
  const known = applyBaseline(run(model({ workerFanOut: 2 })), readBaseline(JSON.parse(baselineText)));
  const unchanged = toSarif(known, { rules: RULES }).runs[0].results.filter((r) => r.baselineState === 'unchanged');
  assert.equal(unchanged.length, 2);
  for (const result of unchanged) {
    assert.deepEqual(result.suppressions, [{ kind: 'external', status: 'accepted', justification: 'Listed in the baseline: legacy' }]);
  }
});

test('[6.61] an unproven rule is a note at its rule line, naming the unread files, never an error', () => {
  const cleaned = model();
  cleaned.relationships = cleaned.relationships.filter((r) => r.id !== 'r3');
  const report = run(cleaned, { incompleteness: gappy, rules: [RULES[0]] });
  const sarif = toSarif(report, { rules: [RULES[0]], rulesText: RULES_TEXT });
  assert.deepEqual(sarifProblems(sarif), []);
  const [result] = sarif.runs[0].results;
  assert.equal(result.level, 'note');
  assert.equal(result.properties.outcome, 'unproven');
  assert.match(result.message.text, /UNPROVEN, not passing/);
  assert.equal(result.locations[0].physicalLocation.artifactLocation.uri, 'architecture-rules.json');
  assert.equal(result.locations[0].physicalLocation.region.startLine,
    RULES_TEXT.split('\n').findIndex((line) => line.includes('"id": "only-api-talks-to-the-database"')) + 1);
  assert.equal(result.relatedLocations[0].physicalLocation.artifactLocation.uri, 'web/src/dynamic.js');
  assert.equal(result.partialFingerprints, undefined, 'not a violation, so no violation fingerprint');
});

test('[6.61] the validator rejects what SARIF consumers reject', () => {
  // The validator is only worth trusting if it can say no.
  const good = toSarif(run(model()), { rules: RULES });
  const broken = JSON.parse(JSON.stringify(good));
  broken.version = '2.0.0';
  broken.runs[0].results[0].level = 'fatal';
  broken.runs[0].results[0].ruleIndex = 1;
  broken.runs[0].results[0].locations[0].physicalLocation.region = { startLine: 0 };
  broken.runs[0].results.push({ ruleId: 'x', kind: 'pass', level: 'error', message: { text: 'x' } });
  const problems = sarifProblems(broken).join('\n');
  for (const expected of [/version/, /level fatal/, /ruleIndex/, /startLine/, /kind pass needs level none/]) {
    assert.match(problems, expected);
  }
  // The cross-result rules: a baseline state or a suppression on only some results.
  const partial = JSON.parse(JSON.stringify(good));
  partial.runs[0].results.push({ ...partial.runs[0].results[0], baselineState: 'new', suppressions: [] });
  const crossProblems = sarifProblems(partial).join('\n');
  assert.match(crossProblems, /baselineState is on 1 of 2 results/);
  assert.match(crossProblems, /suppressions is on 1 of 2 results/);
});

test('[6.61] the scan revision is read from the graph only when it is one revision', () => {
  assert.equal(revisionOfGraph({ facts: [{ revision: REV }], gaps: [{ revision: REV }] }), REV);
  assert.equal(revisionOfGraph({ facts: [{ revision: REV }, { revision: 'other' }] }), null);
  assert.equal(revisionOfGraph(null), null);
});

test('[6.60] assert over MCP takes a baseline and still never covers unproven', () => {
  const context = { model: model({ worker: true }), graph: { facts: [], gaps: [] }, rules: RULES };
  const baseline = buildBaseline(run(model()));
  const answer = /** @type {{isError: boolean, content: Array<{text: string}>}} */ (callTool('assert', { baseline }, context));
  assert.equal(answer.isError, false);
  const text = answer.content[0].text;
  assert.match(text, /Baseline: 2 new, 0 grown, 1 known, 0 no longer found\. Only new and grown violations fail; this check fails\./);
  assert.match(text, /\(new\) worker -> db/);
  assert.match(text, /\(unchanged\) web -> db/);
  const bad = /** @type {{isError: boolean, content: Array<{text: string}>}} */ (callTool('assert', { baseline: { schemaVersion: 1 } }, context));
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /"violations" must be an array/);
});

// ------------------------------------------------------------------ CLI ----

/** A repository-shaped scratch directory: rules, scan/model.json, scan/evidence-graph.json. */
function scratch(m, { gaps = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-baseline-'));
  fs.mkdirSync(path.join(dir, 'scan'));
  fs.writeFileSync(path.join(dir, 'architecture-rules.json'), RULES_TEXT);
  const writeScan = (next, nextGaps = gaps) => {
    fs.writeFileSync(path.join(dir, 'scan', 'model.json'), JSON.stringify(next));
    fs.writeFileSync(path.join(dir, 'scan', 'evidence-graph.json'),
      JSON.stringify({ schemaVersion: 1, facts: [{ id: 'f1', revision: REV }], gaps: nextGaps.map((g) => ({ ...g, revision: REV })) }));
  };
  writeScan(m);
  return { dir, writeScan };
}

const mirofy = (cwd, ...args) => spawnSync(process.execPath, [mirofyBin, 'assert', ...args], { cwd, encoding: 'utf8' });

test('[6.62] mirofy assert: a baseline turns a legacy failure into a pass, and a new violation fails', () => {
  const { dir, writeScan } = scratch(model());
  try {
    const plain = mirofy(dir);
    assert.equal(plain.status, 1, 'without a baseline the legacy violation fails');

    const written = mirofy(dir, '--update-baseline', '--reason', 'legacy');
    assert.equal(written.status, 0, written.stderr);
    assert.match(written.stdout, /Wrote 1 known violation\(s\) to .*architecture-baseline\.json \(1 added, 0 removed, 0 kept unconfirmed\)/);
    const baselineFile = path.join(dir, 'architecture-baseline.json');
    assert.ok(fs.existsSync(baselineFile), 'written beside the rules');

    const known = mirofy(dir, '--baseline', 'architecture-baseline.json');
    assert.equal(known.status, 0, known.stdout + known.stderr);
    assert.match(known.stdout, /\[KNOWN\] only-api-talks-to-the-database — 1 known violation\(s\), all in the baseline/);
    assert.match(known.stdout, /evidence: web\/src\/legacy\.js:12/);
    assert.match(known.stdout, /Baseline architecture-baseline\.json: 0 new, 0 grown, 1 known, 0 no longer found\./);

    // An unrelated edit that moves the import still passes.
    writeScan(model({ shift: 30, extra: true }));
    assert.equal(mirofy(dir, '--baseline', 'architecture-baseline.json').status, 0);

    // A new violation fails, and only it is marked new.
    writeScan(model({ worker: true }));
    const fresh = mirofy(dir, '--baseline', 'architecture-baseline.json');
    assert.equal(fresh.status, 1);
    assert.match(fresh.stdout, /\(new {2}\) worker -> db/);
    assert.match(fresh.stdout, /\(known\) web -> db/);

    // SARIF, same exit code, written to stdout.
    const sarif = mirofy(dir, '--baseline', 'architecture-baseline.json', '--format', 'sarif');
    assert.equal(sarif.status, 1);
    const log = JSON.parse(sarif.stdout);
    assert.deepEqual(sarifProblems(log), []);
    assert.deepEqual(log.runs[0].results.map((r) => r.baselineState).sort(), ['new', 'new', 'unchanged']);
    assert.match(log.runs[0].tool.driver.semanticVersion ?? '', /^\d+\.\d+\.\d+/);

    // Fixed: the legacy edge is gone and the baseline suggests pruning.
    const cleaned = model();
    cleaned.relationships = cleaned.relationships.filter((r) => r.id !== 'r3');
    writeScan(cleaned);
    const fixed = mirofy(dir, '--baseline', 'architecture-baseline.json');
    assert.equal(fixed.status, 0);
    assert.match(fixed.stdout, /fixed: only-api-talks-to-the-database \| forbid-dependency \| web -> db/);
    assert.match(fixed.stdout, /Prune fixed entries with --update-baseline/);
    const pruned = mirofy(dir, '--update-baseline');
    assert.match(pruned.stdout, /Wrote 0 known violation\(s\) .*\(0 added, 1 removed, 0 kept unconfirmed\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.62] mirofy assert refuses a missing or unreadable baseline and an unknown format with exit 2', () => {
  const { dir } = scratch(model());
  try {
    const missing = mirofy(dir, '--baseline', 'nope.json');
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /no baseline at .*nope\.json\. Write one with --update-baseline/);

    fs.writeFileSync(path.join(dir, 'bad.json'), JSON.stringify({ schemaVersion: 9, violations: [] }));
    const bad = mirofy(dir, '--baseline', 'bad.json');
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /schemaVersion 9 is not supported/);

    const format = mirofy(dir, '--format', 'xml');
    assert.equal(format.status, 2);
    assert.match(format.stderr, /--format must be one of text, json, sarif/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.62] --update-baseline over unread files says unproven rules are not covered', () => {
  const cleaned = model();
  cleaned.relationships = cleaned.relationships.filter((r) => r.id !== 'r3');
  const { dir } = scratch(cleaned, { gaps: [{ path: 'web/src/dynamic.js', reason: 'computed import specifier' }] });
  try {
    const written = mirofy(dir, '--update-baseline');
    assert.equal(written.status, 0);
    assert.match(written.stdout, /unproven rule\(s\) are not in the baseline and cannot be/);
    const checked = mirofy(dir, '--baseline', 'architecture-baseline.json');
    assert.equal(checked.status, 1, 'unproven still fails, baseline or not');
    assert.match(checked.stdout, /A baseline does not cover it\./);
    assert.equal(spawnSync(process.execPath, [assertBin, '--root', dir, '--baseline',
      path.join(dir, 'architecture-baseline.json'), '--allow-unproven'], { encoding: 'utf8' }).status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------- Action ----

test('[6.62] pr-report gates on the base baseline, shows a changed one, and writes SARIF', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-pr-baseline-'));
  try {
    const scanDir = (name, m) => {
      fs.mkdirSync(path.join(dir, name), { recursive: true });
      fs.writeFileSync(path.join(dir, name, 'model.json'), JSON.stringify(m));
      fs.writeFileSync(path.join(dir, name, 'evidence-graph.json'), JSON.stringify({ schemaVersion: 1, facts: [{ id: 'f', revision: REV }], gaps: [] }));
    };
    scanDir('base', model());
    scanDir('head', model({ worker: true }));
    fs.writeFileSync(path.join(dir, 'rules.json'), RULES_TEXT);
    const legacy = serializeBaseline(buildBaseline(run(model())));
    fs.writeFileSync(path.join(dir, 'base-baseline.json'), legacy);
    // The PR tries to list its own new violations as known.
    fs.writeFileSync(path.join(dir, 'head-baseline.json'), serializeBaseline(buildBaseline(run(model({ worker: true })))));
    const out = path.join(dir, 'gh-output');
    const sarifPath = path.join(dir, 'out', 'mirofy.sarif');
    const pr = spawnSync(process.execPath, [prReportBin, '--base', path.join(dir, 'base'), '--head', path.join(dir, 'head'),
      '--gate-rules', path.join(dir, 'rules.json'), '--gate-baseline', path.join(dir, 'base-baseline.json'),
      '--proposed-baseline', path.join(dir, 'head-baseline.json'), '--baseline-name', 'architecture-baseline.json',
      '--sarif', sarifPath, '--repo-url', 'https://github.com/o/r', '--github-output', out], { encoding: 'utf8' });
    assert.equal(pr.status, 0, pr.stderr);
    const outputs = Object.fromEntries(fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => l.split('=')));
    assert.equal(outputs.violations, '2', 'the base baseline gates: the PR cannot accept its own violations');
    assert.equal(outputs.baselined, '1');
    assert.equal(outputs.fixed, '0');
    assert.equal(outputs['sarif-path'], sarifPath);
    assert.match(pr.stdout, /This PR changes the baseline `architecture-baseline\.json`; the gate used the base version\./);
    assert.match(pr.stdout, /\*\*new\*\* `worker` → `db`/);
    assert.match(pr.stdout, /known `web` → `db`/);
    const log = JSON.parse(fs.readFileSync(sarifPath, 'utf8'));
    assert.deepEqual(sarifProblems(log), []);
    assert.equal(log.runs[0].versionControlProvenance[0].revisionId, REV);

    // A baseline that cannot be read is a rules error, so an opted-in gate fails.
    fs.writeFileSync(path.join(dir, 'broken.json'), '{');
    fs.rmSync(out);
    const broken = spawnSync(process.execPath, [prReportBin, '--base', path.join(dir, 'base'), '--head', path.join(dir, 'head'),
      '--gate-rules', path.join(dir, 'rules.json'), '--gate-baseline', path.join(dir, 'broken.json'), '--github-output', out],
    { encoding: 'utf8' });
    assert.equal(broken.status, 0);
    assert.match(fs.readFileSync(out, 'utf8'), /rules-error=true/);
    assert.match(broken.stdout, /the baseline architecture-baseline\.json could not be read/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.62] the action takes baseline and sarif inputs, reads the baseline from the base, and keeps its old inputs', () => {
  const action = fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
  for (const input of ['rules', 'rules-from', 'fail-on', 'comment', 'comment-author', 'github-token', 'base', 'artifact-name']) {
    assert.match(action, new RegExp(`\\n  ${input}:\\n    description:`), `existing input ${input} is gone`);
  }
  assert.match(action, /\n {2}baseline:\n[\s\S]*?default: ''/);
  assert.match(action, /\n {2}sarif:\n[\s\S]*?default: ''/);
  assert.match(action, /\n {2}sarif-path:\n[\s\S]*?steps\.report\.outputs\.sarif-path/);
  // Under rules-from base, the gating baseline is the base worktree's copy.
  assert.match(action, /--gate-baseline "\$OUT\/base-src\/\$BASELINE" --proposed-baseline "\$PWD\/\$BASELINE"/);
  assert.match(action, /--sarif "\$PWD\/\$SARIF"/);

  const example = fs.readFileSync(path.join(repoRoot, 'examples/workflows/mirofy-code-scanning.yml'), 'utf8');
  assert.match(example, /security-events: write/);
  assert.match(example, /github\/codeql-action\/upload-sarif@[0-9a-f]{40}/, 'third-party actions are pinned by commit');
  assert.match(example, /sarif_file: \$\{\{ steps\.mirofy\.outputs\.sarif-path \}\}/);
  assert.match(example, /baseline: architecture-baseline\.json/);
  // The inputs ship in v0.11.0; an older pin would ignore them with a warning.
  assert.match(example, /uses: Hasan-Laraib\/Mirofy@v0\.11\.0/);
  assert.doesNotMatch(example, /Mirofy@v0\.(?:[0-9]|10)\./);
  assert.match(example, /actions: read/, 'upload-sarif needs it in private repositories');
  assert.match(example, /push:\n\s+branches: \[main\]/, 'code scanning needs a default-branch analysis');
  assert.doesNotMatch(example, /^\s*pull_request_target\s*:/m);
  const docs = fs.readFileSync(path.join(repoRoot, 'docs/github-action.md'), 'utf8');
  assert.match(docs, /mirofy-code-scanning\.yml/);
  assert.match(docs, /\| `baseline` \|/);
  assert.match(docs, /\| `sarif` \| empty \| Requires v0\.11\.0 or later\./);
  assert.match(docs, /\| `baseline` \| empty \| Requires v0\.11\.0 or later\./);
});

const bash = spawnSync('bash', ['--version'], { encoding: 'utf8' }).status === 0;

test('[6.62] the action\'s report step passes the base baseline and writes SARIF when bash runs it', {
  skip: bash ? false : 'bash is not installed on this machine; GitHub-hosted runners have it, so CI runs this',
}, () => {
  const action = fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
  const step = action.slice(action.indexOf('    - name: Build the report'));
  const body = step.slice(step.indexOf('      run: |\n') + '      run: |\n'.length, step.indexOf('\n    - name:', 10));
  const script = body.split('\n').map((line) => line.replace(/^ {8}/, '')).join('\n');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-action-'));
  try {
    const OUT = path.join(dir, 'out');
    const work = path.join(dir, 'work');
    for (const [name, m] of /** @type {Array<[string, object]>} */ ([['base', model()], ['head', model({ worker: true })]])) {
      fs.mkdirSync(path.join(OUT, name), { recursive: true });
      fs.writeFileSync(path.join(OUT, name, 'model.json'), JSON.stringify(m));
      fs.writeFileSync(path.join(OUT, name, 'evidence-graph.json'), JSON.stringify({ schemaVersion: 1, facts: [{ id: 'f', revision: REV }], gaps: [] }));
    }
    for (const root of [path.join(OUT, 'base-src'), work]) {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(path.join(root, 'architecture-rules.json'), RULES_TEXT);
      fs.writeFileSync(path.join(root, 'architecture-baseline.json'), serializeBaseline(buildBaseline(run(model()))));
    }
    const scriptFile = path.join(dir, 'step.sh');
    fs.writeFileSync(scriptFile, script);
    const outputFile = path.join(dir, 'gh-output');
    const posix = (p) => p.replace(/\\/g, '/');
    const ran = spawnSync('bash', ['--noprofile', '--norc', posix(scriptFile)], {
      cwd: work,
      encoding: 'utf8',
      env: {
        ...process.env,
        OUT: posix(OUT), RULES: 'architecture-rules.json', RULES_FROM: 'base', FAIL_ON: 'rule-violation',
        BASELINE: 'architecture-baseline.json', SARIF: 'reports/mirofy.sarif', ARTIFACT_URL: '',
        GITHUB_ACTION_PATH: posix(repoRoot), GITHUB_OUTPUT: posix(outputFile),
        GITHUB_STEP_SUMMARY: posix(path.join(dir, 'summary.md')),
        GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r',
      },
    });
    assert.equal(ran.status, 0, ran.stderr);
    const outputs = fs.readFileSync(outputFile, 'utf8');
    assert.match(outputs, /violations=2/);
    assert.match(outputs, /baselined=1/);
    assert.match(outputs, /ok=true/);
    const sarif = JSON.parse(fs.readFileSync(path.join(work, 'reports', 'mirofy.sarif'), 'utf8'));
    assert.deepEqual(sarifProblems(sarif), []);
    assert.equal(sarif.runs[0].versionControlProvenance[0].repositoryUri, 'https://github.com/o/r');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.61] a violation\'s sites are its cited lines first, each file and line once', () => {
  const m = model();
  m.components[0].sources = [{ path: 'web/package.json' }];
  const [violation] = run(m).results[0].violations;
  assert.deepEqual(violation.sites, [
    { path: 'web/src/legacy.js', startLine: 12, endLine: 12 },
    { path: 'web/package.json' },
  ]);
});

// ------------------------------------------------- review fixes (#86) ----

/** A plain component graph from `a>b` edge strings, every edge an architecture import. */
function graphModel(edges, { importCount = {} } = {}) {
  const ids = [...new Set(edges.flatMap((edge) => edge.split('>')))].sort();
  return {
    schemaVersion: 1,
    components: ids.map((id) => ({ id, kind: 'package', labels: [id], evidenceRefs: [{ path: `${id}/package.json` }] })),
    relationships: edges.map((edge, i) => {
      const [from, to] = edge.split('>');
      return {
        id: `e${i}`, from, to, kind: 'relationship',
        sources: [{ path: `${from}/src/index.js`, line: i + 1, diagramType: 'architecture' }],
        evidenceRefs: [{ path: `${from}/src/index.js`, lines: [i + 1, i + 1] }],
        metadata: { importCount: importCount[edge] ?? 1 },
      };
    }),
  };
}
const CYCLES = [{ id: 'no-cycles', kind: 'no-cycles' }];

test('[6.60] a cycle is one strongly connected component: a hidden loop is never called fixed, and removing an edge never fails', () => {
  // The repro: a <-> c recorded; then a -> b -> c joins it. A depth-first
  // search reports only a -> b -> c -> a, which used to read as "a -> c -> a
  // confirmed fixed" plus a new cycle.
  const recorded = run(graphModel(['a>c', 'c>a']), { rules: CYCLES });
  assert.equal(recorded.results[0].violations[0].fingerprint, 'no-cycles | no-cycles | cycle among {a, c}');
  const baseline = baselineOf(recorded);
  assert.deepEqual(baseline.entries[0].members, ['a', 'c']);

  const grown = applyBaseline(run(graphModel(['a>b', 'b>c', 'a>c', 'c>a']), { rules: CYCLES }), baseline);
  assert.equal(grown.ok, false, 'the tangle gained a member: it grew');
  assert.equal(grown.results[0].violations[0].baselineState, BASELINE_STATES.UPDATED);
  assert.deepEqual(grown.results[0].violations[0].baselineMembers, ['a', 'c']);
  // Its evidence leads with the new member's own edges: why it grew.
  assert.deepEqual(grown.results[0].violations[0].addedMembers, ['b']);
  assert.deepEqual(grown.results[0].violations[0].sites.slice(0, 2).map((site) => site.path), ['a/src/index.js', 'b/src/index.js']);
  assert.equal(grown.results[0].violations[0].sites[0].startLine, 1, 'a -> b is the first edge');
  assert.deepEqual(grown.baseline.fixed, [], 'a -> c -> a is still there; it is not fixed');

  // Accept the grown tangle, then a pull request that only REMOVES b -> c.
  const rebaselined = baselineOf(run(graphModel(['a>b', 'b>c', 'a>c', 'c>a']), { rules: CYCLES }));
  const reduced = applyBaseline(run(graphModel(['a>b', 'a>c', 'c>a']), { rules: CYCLES }), rebaselined);
  assert.equal(reduced.ok, true, 'a pull request that reduced coupling is not blamed for an old cycle');
  assert.equal(reduced.results[0].violations[0].baselineState, BASELINE_STATES.UNCHANGED);
  assert.deepEqual(reduced.baseline.fixed, []);

  // An entry written without members is read from its fingerprint, so an
  // overlapping live cycle still keeps it from being called fixed.
  const legacy = readBaseline({ schemaVersion: 1, violations: [
    { rule: 'no-cycles', kind: 'no-cycles', fingerprint: 'no-cycles | no-cycles | cycle a -> c -> a' },
  ] });
  const fromLegacy = applyBaseline(run(graphModel(['a>b', 'b>c', 'a>c', 'c>a']), { rules: CYCLES }), legacy);
  assert.equal(fromLegacy.results[0].violations[0].baselineState, BASELINE_STATES.UPDATED);
  assert.deepEqual(fromLegacy.baseline.fixed, []);

  // Two separate tangles stay two entries; untangling one confirms only it.
  const two = baselineOf(run(graphModel(['a>b', 'b>a', 'x>y', 'y>x']), { rules: CYCLES }));
  const one = applyBaseline(run(graphModel(['a>b', 'b>a', 'x>y']), { rules: CYCLES }), two);
  assert.equal(one.ok, true);
  assert.deepEqual(one.baseline.fixed.map((f) => [f.fingerprint, f.confirmed]), [['no-cycles | no-cycles | cycle among {x, y}', true]]);
});

test('[6.60] a forbidden dependency records its imports, and more imports along it fail', () => {
  const rules = [{ id: 'web-not-db', kind: 'forbid-dependency', from: 'web', to: 'db' }];
  const baseline = baselineOf(run(graphModel(['web>db'], { importCount: { 'web>db': 2 } }), { rules }));
  assert.equal(baseline.entries[0].imports, 2);
  const same = applyBaseline(run(graphModel(['web>db'], { importCount: { 'web>db': 2 } }), { rules }), baseline);
  assert.equal(same.ok, true, 'the same imports, wherever they moved, are the accepted dependency');
  const more = applyBaseline(run(graphModel(['web>db'], { importCount: { 'web>db': 3 } }), { rules }), baseline);
  assert.equal(more.ok, false, 'a third import along an accepted dependency is new debt');
  assert.equal(more.results[0].violations[0].baselineState, BASELINE_STATES.UPDATED);
  assert.equal(more.results[0].violations[0].baselineImports, 2);
  const sarif = toSarif(more, { rules });
  assert.deepEqual(sarifProblems(sarif), []);
  assert.match(sarif.runs[0].results[0].message.text, /Listed in the baseline at 2 imports; it has grown/);
  // An entry without a size is said to be unable to show growth.
  const legacy = readBaseline({ schemaVersion: 1, violations: [{ rule: 'web-not-db', kind: 'forbid-dependency', fingerprint: 'x' }] });
  assert.match(legacy.warnings[0], /no numeric "imports"/);
});

test('[6.61] with a baseline, every SARIF result carries baselineState and suppressions, unproven and fixed included', () => {
  const baseline = baselineOf(run(model(), { rules: [RULES[0]] }));
  const cleaned = model();
  cleaned.relationships = cleaned.relationships.filter((r) => r.id !== 'r3');
  const report = applyBaseline(run(cleaned, { incompleteness: gappy, rules: [RULES[0]] }), baseline);
  const sarif = toSarif(report, { rules: [RULES[0]], rulesText: RULES_TEXT, baselineText: null });
  assert.deepEqual(sarifProblems(sarif), []);
  const states = sarif.runs[0].results.map((r) => [r.properties.outcome, r.baselineState, r.suppressions]);
  assert.deepEqual(states, [['unproven', 'new', []], ['fixed', 'absent', []]]);
  // With no baseline file in the checkout, the absent result points at its rule.
  assert.equal(sarif.runs[0].results[1].locations[0].physicalLocation.artifactLocation.uri, 'architecture-rules.json');
});

test('[6.61] SARIF URIs are percent-encoded relative references', () => {
  const m = model();
  m.relationships[2].evidenceRefs = [{ path: 'web/src/old #1/legacy 100%.js', lines: [3, 3] }];
  const uri = toSarif(run(m), { rules: RULES }).runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri;
  assert.equal(uri, 'web/src/old%20%231/legacy%20100%25.js');
});

test('[6.60] written rule ids must be unique; id-less rules get an id from their content and evaluate as before', () => {
  assert.throws(() => run(model(), { rules: [{ id: 'same', kind: 'no-cycles' }, { id: 'same', kind: 'max-fan-out', select: '*', limit: 9 }] }),
    /two rules share the id "same"/);

  // The ordinary file the first cut of this refused: two forbid rules, no ids.
  const idless = [
    { kind: 'forbid-dependency', from: 'web', to: 'db' },
    { kind: 'forbid-dependency', from: 'worker', to: 'db' },
  ];
  const report = run(model(), { rules: idless });
  assert.deepEqual(report.results.map((r) => [r.id, r.outcome]), [
    ['forbid-dependency:web->db', 'fail'],
    ['forbid-dependency:worker->db', 'pass'],
  ]);
  // Derived from content, so reordering the file keeps every id.
  assert.deepEqual(run(model(), { rules: [...idless].reverse() }).results.map((r) => r.id),
    ['forbid-dependency:worker->db', 'forbid-dependency:web->db']);
  assert.equal(derivedRuleId({ kind: 'no-cycles', scope: { diagramType: 'architecture' } }), 'no-cycles@architecture');
  assert.equal(derivedRuleId({ kind: 'max-fan-out', select: 'kind:external' }), 'max-fan-out:kind:external');
  // Two id-less rules that say the same thing are told apart, not refused.
  assert.deepEqual(ruleIds([{ kind: 'no-cycles' }, { kind: 'no-cycles' }]), ['no-cycles', 'no-cycles#2']);

  // SARIF agrees on the ids and points each at its own "kind" line.
  const text = `${JSON.stringify({ rules: idless }, null, 2)}\n`;
  const sarif = toSarif(applyBaseline(run(model(), { rules: idless }), { entries: [] }), { rules: idless, rulesText: text });
  assert.deepEqual(sarifProblems(sarif), []);
  assert.deepEqual(sarif.runs[0].tool.driver.rules.map((r) => r.id), ['forbid-dependency:web->db', 'forbid-dependency:worker->db']);
});

test('[6.62] mirofy assert evaluates two id-less rules of one kind, with one "assert:" on an error', () => {
  const { dir } = scratch(model());
  try {
    fs.writeFileSync(path.join(dir, 'architecture-rules.json'), JSON.stringify({ rules: [
      { kind: 'forbid-dependency', from: 'web', to: 'db' },
      { kind: 'forbid-dependency', from: 'worker', to: 'db' },
    ] }));
    const ran = mirofy(dir);
    assert.equal(ran.status, 1, ran.stderr);
    assert.match(ran.stdout, /\[FAIL\] forbid-dependency:web->db/);
    assert.match(ran.stdout, /\[ok {2}\] forbid-dependency:worker->db/);

    fs.writeFileSync(path.join(dir, 'architecture-rules.json'), JSON.stringify({ rules: [
      { id: 'x', kind: 'no-cycles' }, { id: 'x', kind: 'no-cycles' },
    ] }));
    const refused = mirofy(dir);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /^assert: two rules share the id "x"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.62] --update-baseline keeps entries it cannot confirm fixed, and says how many', () => {
  // The repro: two recorded violations; then a file goes unread, both rules
  // turn unproven, and the old update wrote an empty baseline -- the debt
  // would come back as new the day the gap closed.
  const { dir, writeScan } = scratch(model({ worker: true, workerFanOut: 2 }));
  try {
    assert.equal(mirofy(dir, '--update-baseline', '--reason', 'legacy').status, 0);
    const before = JSON.parse(fs.readFileSync(path.join(dir, 'architecture-baseline.json'), 'utf8'));
    assert.equal(before.violations.length, 3);
    const cleaned = model();
    cleaned.relationships = cleaned.relationships.filter((r) => r.id !== 'r3');
    writeScan(cleaned, [{ path: 'web/src/dynamic.js', reason: 'computed import specifier' }]);
    const kept = mirofy(dir, '--update-baseline');
    assert.equal(kept.status, 0);
    assert.match(kept.stdout, /\(0 added, 0 removed, 3 kept unconfirmed\)/);
    assert.match(kept.stdout, /3 entries were not found but kept: the scan has unread files/);
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'architecture-baseline.json'), 'utf8'));
    assert.deepEqual(after.violations, before.violations, 'entries and reasons survive');
    // Once a complete scan no longer finds them, they go.
    writeScan(cleaned, []);
    assert.match(mirofy(dir, '--update-baseline').stdout, /\(0 added, 3 removed, 0 kept unconfirmed\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.62] the text summary counts known-only rules apart, and a baseline beside the rules is pointed out', () => {
  const { dir } = scratch(model());
  try {
    mirofy(dir, '--update-baseline');
    const plain = mirofy(dir);
    assert.equal(plain.status, 1, 'not applied silently');
    assert.match(plain.stdout, /A baseline exists at .*architecture-baseline\.json but was not applied\. Pass --baseline to use it\./);
    const known = mirofy(dir, '--baseline', 'architecture-baseline.json');
    assert.equal(known.status, 0);
    assert.match(known.stdout, /1 passed, 0 failed, 1 with known violations only, 0 unproven of 2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
