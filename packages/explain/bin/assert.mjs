// `mirofy assert [--rules architecture-rules.json] [--json | --format text|json|sarif]
//                [--allow-unproven] [--baseline <file>] [--update-baseline [--reason <text>]]
//                [--repo-url <url>]`
// (in a checkout: `npm run assert -- ...`)
//
// Architecture rules as CI checks (row 3.15).
//
// Exits non-zero on a violation, and also on an UNPROVEN rule: a rule that
// found nothing in a scan with unread files has not been shown to hold, and
// letting that pass turns a gap into a green check. `--allow-unproven` is the
// explicit opt-out, and it is explicit precisely so it shows up in a diff.
//
// `--baseline <file>` (row 6.60) checks against known violations: only a
// violation the file does not list fails, recorded ones that are gone are
// listed for pruning, and unproven is unchanged -- a baseline accepts
// violations, not missing evidence. `--update-baseline` writes the file
// (default architecture-baseline.json beside the rules) and exits 0.
//
// `--format sarif` (row 6.61) prints a SARIF 2.1.0 log for code scanning. The
// exit code is the same as for text: the format changes what is printed, never
// what passes.
//
// Exit codes: 0 the gate passed (or a baseline was written), 1 it failed, 2
// the input could not be read.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { indexModel, incompletenessFor } from '../src/query.mjs';
import { assertRules, OUTCOMES } from '../src/assert.mjs';
import {
  applyBaseline, updateBaseline as rewriteBaseline, readBaseline, serializeBaseline, BASELINE_STATES,
} from '../src/baseline.mjs';
import { toSarif, revisionOfGraph, artifactUri } from '../src/sarif.mjs';
import { autorunFromGraph, describeAutorunViolation, inert, inertJson } from '../src/autorun.mjs';

// Defaults are resolved AFTER parsing, against `--root` when it is given, so
// `mirofy assert` reads the rules and scan of the repository the user is in
// rather than the ones inside its own installation.
const here = path.dirname(fileURLToPath(import.meta.url));
const selfRoot = path.resolve(here, '../../..');

const FORMATS = ['text', 'json', 'sarif'];
/** `1 import`, `2 imports`. */
const importsWord = (n) => `${n} ${Number(n) === 1 ? 'import' : 'imports'}`;
const argv = process.argv.slice(2);
const flags = {};
let format = 'text';
let allowUnproven = false;
let updateBaseline = false;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === '--json') { format = 'json'; continue; }
  if (argv[i] === '--allow-unproven') { allowUnproven = true; continue; }
  if (argv[i] === '--update-baseline') { updateBaseline = true; continue; }
  if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
}
if (flags.format !== undefined) {
  if (!FORMATS.includes(flags.format)) {
    console.error(`assert: --format must be one of ${FORMATS.join(', ')}, not ${JSON.stringify(flags.format ?? '')}.`);
    process.exit(2);
  }
  format = flags.format;
}

const repoRoot = flags.root ? path.resolve(flags.root) : selfRoot;
if (!flags.rules) flags.rules = path.join(repoRoot, 'architecture-rules.json');
if (!flags.model) flags.model = path.join(repoRoot, 'scan', 'model.json');
if (!flags.graph) flags.graph = path.join(repoRoot, 'scan', 'evidence-graph.json');

function read(file, what, hint) {
  if (!fs.existsSync(file)) {
    console.error(`assert: no ${what} at ${file}.${hint ? ` ${hint}` : ''}`);
    process.exit(2);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`assert: could not read the ${what} at ${file}: ${error.message}`);
    process.exit(2);
  }
}

/** A file as the repository knows it: relative to the root, forward slashes. */
function repoRelative(file) {
  const relative = path.relative(repoRoot, file);
  // Outside the repository a path is not a relative reference; say so as an
  // absolute file URI rather than a Windows path no URI parser accepts.
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return pathToFileURL(file).href;
  return artifactUri(relative);
}

/** The CLI's own version, from whichever layout this file was installed in. */
function toolVersion() {
  for (const candidate of [path.resolve(here, '../../../package.json'), path.resolve(here, '../../core/package.json')]) {
    try {
      const manifest = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (manifest.name === 'mirofy-cli') return manifest.version ?? null;
    } catch { /* not this layout */ }
  }
  return null;
}

// The hint names a command the reader can actually run. It used to name
// `npm run scan`, which works only inside a clone of this monorepo -- the same
// mistake that kept this command unreachable in the first place.
const model = read(path.resolve(flags.model), 'system model',
  'Run `mirofy map .` to produce one (in a checkout: `npm run scan && npm run model`).');
const graph = fs.existsSync(path.resolve(flags.graph))
  ? JSON.parse(fs.readFileSync(path.resolve(flags.graph), 'utf8'))
  : null;
const rulesPath = path.resolve(flags.rules);
const ruleFile = read(rulesPath, 'rule file',
  'Write one, or pass --rules <path>. See references/architecture-rules.md.');
const rules = ruleFile.rules ?? ruleFile;

let report;
try {
  report = assertRules({
    index: indexModel(model),
    incompleteness: incompletenessFor(graph),
    rules,
    acknowledgements: ruleFile.acknowledgedGaps ?? [],
    allowUnproven,
    // What runs automatically, when the scan read it (--autorun, or a
    // no-new-autorun rule in the root rule file); null otherwise.
    autorun: autorunFromGraph(graph),
  });
} catch (error) {
  // The library's messages already say `assert:`; one prefix is enough.
  console.error(`assert: ${String(error.message).replace(/^assert: /, '')}`);
  process.exit(2);
}

const baselinePath = flags.baseline
  ? path.resolve(flags.baseline)
  : path.join(path.dirname(rulesPath), 'architecture-baseline.json');

if (updateBaseline) {
  // Reasons already written survive a rewrite; --reason fills the new ones.
  let previous = null;
  if (fs.existsSync(baselinePath)) {
    try {
      previous = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    } catch (error) {
      console.error(`assert: the existing baseline at ${baselinePath} is not JSON (${error.message}); `
        + 'move it aside or fix it, so its reasons are not lost.');
      process.exit(2);
    }
  }
  let update;
  try {
    update = rewriteBaseline(report, { previous, reason: flags.reason ?? null });
  } catch (error) {
    console.error(`assert: could not read the existing baseline at ${baselinePath}: ${error.message.replace(/^baseline: /, '')}`);
    process.exit(2);
  }
  const { baseline: next, added, removed, kept } = update;
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, serializeBaseline(next));
  console.log(`Wrote ${next.violations.length} known violation(s) to ${baselinePath} `
    + `(${added} added, ${removed} removed, ${kept} kept unconfirmed).`);
  if (kept > 0) {
    console.log(`${kept} entr${kept === 1 ? 'y was' : 'ies were'} not found but kept: the scan has unread files, `
      + 'so they are not confirmed fixed. They are pruned once a complete scan no longer finds them.');
  }
  if (report.unproven > 0) {
    // Said every time: the one thing a baseline must not be mistaken for.
    console.log(`${report.unproven} unproven rule(s) are not in the baseline and cannot be: they have no `
      + 'violation to accept. They still fail `assert` unless the gaps are fixed or acknowledged, '
      + 'or --allow-unproven is passed.');
  }
  process.exit(0);
}

let baselineText = null;
if (flags.baseline) {
  if (!fs.existsSync(baselinePath)) {
    console.error(`assert: no baseline at ${baselinePath}. Write one with --update-baseline.`);
    process.exit(2);
  }
  baselineText = fs.readFileSync(baselinePath, 'utf8');
  try {
    report = applyBaseline(report, readBaseline(JSON.parse(baselineText)), { path: repoRelative(baselinePath) });
  } catch (error) {
    console.error(`assert: could not read the baseline at ${baselinePath}: ${error.message.replace(/^baseline: /, '')}`);
    process.exit(2);
  }
}

if (format === 'json') {
  // An autorun violation carries its command: invisible characters and C1 controls as \uXXXX escapes.
  console.log(inertJson(report));
  process.exit(report.ok ? 0 : 1);
}

if (format === 'sarif') {
  const sarif = toSarif(report, {
    rules,
    rulesUri: repoRelative(rulesPath),
    rulesText: fs.readFileSync(rulesPath, 'utf8'),
    baselineUri: flags.baseline ? repoRelative(baselinePath) : null,
    baselineText,
    revision: revisionOfGraph(graph),
    repositoryUri: flags['repo-url'] ?? null,
    toolVersion: toolVersion(),
  });
  console.log(JSON.stringify(sarif, null, 2));
  process.exit(report.ok ? 0 : 1);
}

/** One evidence citation as text. A ref object printed as-is read `[object Object]`. */
const cite = (ref) => {
  if (typeof ref === 'string') return ref;
  if (Number.isInteger(ref?.startLine)) {
    return `${ref.path}:${ref.startLine}${ref.endLine && ref.endLine !== ref.startLine ? `-${ref.endLine}` : ''}`;
  }
  const lines = Array.isArray(ref?.lines) ? `:${ref.lines[0]}${ref.lines[1] && ref.lines[1] !== ref.lines[0] ? `-${ref.lines[1]}` : ''}` : '';
  return `${ref?.path ?? ref?.document ?? '?'}${lines}`;
};
const STATE_MARK = {
  [BASELINE_STATES.NEW]: 'new  ',
  [BASELINE_STATES.UPDATED]: 'grown',
  [BASELINE_STATES.UNCHANGED]: 'known',
};

for (const result of report.results) {
  const knownOnly = report.baseline && result.outcome === OUTCOMES.FAIL && result.newViolations === 0;
  const mark = result.outcome === OUTCOMES.PASS ? 'ok  '
    : knownOnly ? 'KNOWN'
      : result.outcome === OUTCOMES.FAIL ? 'FAIL' : 'UNPROVEN';
  const reason = knownOnly ? `${result.violations.length} known violation(s), all in the baseline` : result.reason;
  console.log(`[${mark}] ${result.id} — ${reason}`);
  // New ones first: they are the ones that fail.
  const shown = report.baseline
    ? [...result.violations].sort((a, b) => Number(a.baselineState === BASELINE_STATES.UNCHANGED)
      - Number(b.baselineState === BASELINE_STATES.UNCHANGED))
    : result.violations;
  for (const violation of shown.slice(0, 10)) {
    const state = violation.baselineState ? `(${STATE_MARK[violation.baselineState]}) ` : '';
    if (violation.trigger) {
      console.log(`         ${state}${describeAutorunViolation(violation)}`
        + `${violation.baselineCount !== undefined ? ` (baseline: \u00D7${violation.baselineCount})` : ''}`);
    } else if (violation.cycle) {
      const among = violation.members ? `cycle among {${violation.members.join(', ')}}: ` : 'cycle: ';
      console.log(`         ${state}${among}${violation.cycle.join(' -> ')}`
        + `${violation.baselineMembers ? ` (baseline: {${violation.baselineMembers.join(', ')}})` : ''}`);
    }
    else if (violation.missing) console.log(`         ${state}${violation.from} reaches nothing matching ${violation.to}`);
    else if (violation.component) {
      console.log(`         ${state}${violation.component}: ${violation.degree} > ${violation.limit}`
        + `${violation.baselineState === BASELINE_STATES.UPDATED ? ` (baseline: ${violation.baselineDegree})` : ''}`);
    } else {
      const recorded = violation.baselineImports !== undefined ? `; baseline: ${violation.baselineImports}` : '';
      const imports = violation.imports ? ` (${importsWord(violation.imports)}${recorded})` : '';
      console.log(`         ${state}${violation.from} -> ${violation.to}${imports}`);
    }
    const cited = violation.sites?.length ? violation.sites.map(cite) : (violation.evidence ?? []).map(cite);
    // An autorun site is a repository path, printed as describeAutorunViolation prints it.
    const where = violation.trigger ? cited.map((text) => inert(text).slice(1, -1)) : cited;
    if (where.length) console.log(`         evidence: ${where.slice(0, 3).join(', ')}`);
  }
  if (shown.length > 10) console.log(`         …and ${shown.length - 10} more`);
}

const knownRules = report.baseline
  ? report.results.filter((r) => r.outcome === OUTCOMES.FAIL && r.newViolations === 0).length : 0;
console.log(`\n${report.passed} passed, ${report.failed - knownRules} failed, `
  + `${knownRules ? `${knownRules} with known violations only, ` : ''}${report.unproven} unproven of ${report.total}`);
if (report.baseline) {
  const b = report.baseline;
  const confirmed = b.fixed.filter((entry) => entry.confirmed).length;
  console.log(`Baseline ${b.path}: ${b.new} new, ${b.updated} grown, ${b.unchanged} known, `
    + `${b.fixed.length} no longer found${b.fixed.length ? ` (${confirmed} confirmed fixed)` : ''}.`);
  for (const entry of b.fixed) {
    console.log(`  ${entry.confirmed ? 'fixed' : 'not found (unconfirmed)'}: ${entry.fingerprint}`);
  }
  if (confirmed > 0) console.log('Prune fixed entries with --update-baseline.');
  for (const warning of b.warnings) console.log(`warning: ${warning}`);
}
if (!report.baseline && report.failed > 0) {
  const defaultBaseline = path.join(path.dirname(rulesPath), 'architecture-baseline.json');
  if (fs.existsSync(defaultBaseline)) {
    // Not applied silently: which violations are accepted must be visible in
    // the command that gates, not inferred from a file lying beside it.
    console.log(`A baseline exists at ${defaultBaseline} but was not applied. Pass --baseline to use it.`);
  }
}
if (report.acknowledged > 0) {
  // Never silent. A pass resting on a human judgement must not read like a
  // pass resting on a complete scan.
  console.log(`${report.acknowledged} of those rule(s) rest on acknowledged gaps, not on evidence. `
    + 'See acknowledgedGaps in the rule file.');
}
if (report.unproven > 0 && !allowUnproven) {
  console.log('An unproven rule is not a passing rule. Fix the scan gaps, or pass --allow-unproven '
    + 'to accept them deliberately.' + (report.baseline ? ' A baseline does not cover it.' : ''));
}
process.exit(report.ok ? 0 : 1);
