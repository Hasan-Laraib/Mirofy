// `pr-report --base <scan> --head <scan>
//            [--gate-rules <file>] [--proposed-rules <file>] [--rules <file>] [--rules-name <name>]
//            [--rules-from base|head] [--fail-on none|rule-violation] [--model <model.json>]
//            [--artifact-url <url>] [--delta <architecture-delta.json>]
//            [--out <report.md>] [--github-output <file>]
//            [--gate-baseline <file>] [--proposed-baseline <file>] [--baseline <file>]
//            [--baseline-name <name>] [--sarif <report.sarif>] [--repo-url <url>]
//            [--facts <pr-facts.json>] [--gate <gate.json>] [--gate-failure <file>]`
//
// The report the GitHub Action posts on a pull request (row 6.27): drift
// between two scans, plus the architecture rules evaluated against the head.
//
// `--base` and `--head` are scan output directories (holding
// evidence-graph.json, and for the head model.json), or evidence-graph.json
// files directly. The head model defaults to model.json beside the head graph.
//
// Two rule files, because which one gates is a security question:
//   --gate-rules      the file whose result counts (`violations`). The action
//                     passes the BASE's copy, so a pull request cannot loosen
//                     or delete the rules that judge it.
//   --proposed-rules  the head's copy. When it differs from the gating file
//                     (changed, added or deleted) it is evaluated too and
//                     shown as proposed, never counted.
// `--rules` alone is shorthand for `--gate-rules`, for running this by hand.
//
// Baselines (row 6.60) follow the same split. `--gate-baseline` is the base's
// copy and decides what is new; a head copy that differs is said to have
// changed and is applied only to the proposed rules. A gating baseline that is
// named but absent is said out loud and every violation counts as new; one
// that cannot be read is a rules error, because a gate that cannot tell old
// violations from new ones must not pass.
//
// `--sarif` (row 6.61) also writes the gating result as SARIF 2.1.0 for code
// scanning, located against the head checkout.
//
// `--gate` (the gate, Task 6) is `mirofy gate --format json`'s verdict, shown
// as the comment's first section. A verdict that is missing or unreadable is
// said in that section, with the reason in `--gate-failure` when the Action
// wrote one; the rest of the report is the same either way.
//
// Exit code is 0 whenever a report was produced, violations or not. This
// command reports; whether a violation fails the build is the caller's
// decision (`fail-on` in action.yml), and putting it here as well would make
// two places that can disagree. It exits 2 only when it could not read its
// inputs, because an empty report built from a missing scan would claim
// "nothing changed" about a comparison that never happened.

import fs from 'node:fs';
import path from 'node:path';
import { evidenceDrift } from '../src/drift.mjs';
import { assertRules } from '../src/assert.mjs';
import { indexModel, incompletenessFor } from '../src/query.mjs';
import { prReport, code } from '../src/pr-report.mjs';
import { applyBaseline, readBaseline } from '../src/baseline.mjs';
import { toSarif, revisionOfGraph } from '../src/sarif.mjs';
import { autorunFromGraph } from '../src/autorun.mjs';
import { prFactsSections, factsUnreadable } from '../src/pr-facts-view.mjs';
import { gateNotRun, gateSection } from '../src/gate-view.mjs';

const flags = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
}

function usage(message) {
  console.error(`pr-report: ${message}`);
  process.exit(2);
}

if ('facts' in flags && (!flags.facts || flags.facts.startsWith('--'))) usage('--facts needs a pr-facts.json file.');
if ('gate' in flags && (!flags.gate || flags.gate.startsWith('--'))) usage('--gate needs a gate.json file.');

/** A scan directory or a graph file, as the graph file. */
function graphPath(value, side) {
  if (!value) usage(`--${side} <scan directory or evidence-graph.json> is required.`);
  const resolved = path.resolve(value);
  const file = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()
    ? path.join(resolved, 'evidence-graph.json')
    : resolved;
  if (!fs.existsSync(file)) usage(`no evidence graph at ${file}.`);
  return file;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readText = (file) => (file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

const baseGraphFile = graphPath(flags.base, 'base');
const headGraphFile = graphPath(flags.head, 'head');
const headGraph = readJson(headGraphFile);
const drift = evidenceDrift(readJson(baseGraphFile), headGraph);
const modelFile = path.resolve(flags.model ?? path.join(path.dirname(headGraphFile), 'model.json'));

/**
 * Evaluate one rule file against the HEAD model and graph. Its own
 * acknowledgedGaps travel with it: the base's acknowledgements gate, the
 * head's only ever apply to the head's proposed rules.
 *
 * A broken file is reported rather than thrown: the drift half is still worth
 * reading, and `rules-error` lets the action fail an opted-in gate on it -- a
 * gate whose rules cannot be read must not pass.
 */
function evaluate(source, baselineSource = null) {
  let ruleFile;
  try {
    if (!fs.existsSync(modelFile)) throw new Error(`no system model at ${modelFile}; rules are checked against the head model.`);
    ruleFile = JSON.parse(source);
    let assertResult = assertRules({
        index: indexModel(readJson(modelFile)),
        incompleteness: incompletenessFor(headGraph),
        rules: ruleFile.rules ?? ruleFile,
        acknowledgements: ruleFile.acknowledgedGaps ?? [],
        // Shown as unproven either way; whether that is tolerated is not
        // this command's question.
        allowUnproven: true,
        // What runs automatically, when the head was scanned with --autorun.
        autorun: autorunFromGraph(headGraph),
      });
    if (baselineSource !== null) {
      let parsed;
      try {
        parsed = readBaseline(JSON.parse(baselineSource));
      } catch (error) {
        throw new Error(`the baseline ${baselineName} could not be read: ${String(error?.message ?? error).replace(/^baseline: /, '')}`);
      }
      assertResult = applyBaseline(assertResult, parsed, { path: baselineName });
    }
    return { assertResult, rulesError: null, rules: ruleFile.rules ?? ruleFile };
  } catch (error) {
    return { assertResult: null, rulesError: String(error?.message ?? error).replace(/^assert: /, '') };
  }
}

/**
 * The drawn delta, when `mirofy delta` produced one. Optional: a delta that
 * could not be drawn leaves the drift and the rules to stand on their own, so
 * an unreadable file is said in the log and left out rather than failing.
 */
function readDelta(file) {
  if (!file) return null;
  try {
    const delta = readJson(path.resolve(file));
    return delta?.kind === 'architecture-delta' ? delta : null;
  } catch (error) {
    console.error(`pr-report: the architecture delta at ${file} could not be read (${error.message}); it is left out.`);
    return null;
  }
}

const gateFile = flags['gate-rules'] || flags.rules || 'architecture-rules.json';
const rulesName = flags['rules-name'] || flags.rules || 'architecture-rules.json';
const gateSource = readText(path.resolve(gateFile));
const hasRules = gateSource !== null;

const gateBaselineFile = flags['gate-baseline'] || flags.baseline || null;
const baselineName = flags['baseline-name'] || flags.baseline || 'architecture-baseline.json';
const gateBaseline = gateBaselineFile ? readText(path.resolve(gateBaselineFile)) : null;
const headBaseline = flags['proposed-baseline'] ? readText(path.resolve(flags['proposed-baseline'])) : gateBaseline;
let baselineNote = null;
if (gateBaselineFile && hasRules) {
  if (gateBaseline === null) {
    baselineNote = headBaseline !== null
      ? `This PR adds the baseline ${code(baselineName)}; the base has none, so every violation counts as new.`
      : `No baseline at ${code(baselineName)}; every violation counts as new.`;
  } else if (headBaseline !== gateBaseline) {
    baselineNote = headBaseline === null
      ? `This PR deletes the baseline ${code(baselineName)}; the gate used the base version.`
      : `This PR changes the baseline ${code(baselineName)}; the gate used the base version.`;
  }
}

const gating = hasRules ? evaluate(gateSource, gateBaseline) : { assertResult: null, rulesError: null };

let proposed = null;
if (flags['proposed-rules']) {
  const headSource = readText(path.resolve(flags['proposed-rules']));
  if (headSource !== gateSource) {
    proposed = headSource === null ? { deleted: true } : evaluate(headSource, headBaseline);
  }
}

/**
 * The sections of `pr-facts.mjs`'s file. Given and unreadable is a stated
 * section, never silence; not given renders nothing new.
 */
function factsSections(file) {
  if (!file) return [];
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) return [factsUnreadable('no facts file was written')];
  let facts = null;
  try { facts = readJson(resolved); } catch { facts = null; }
  if (facts?.kind !== 'pr-facts') return [factsUnreadable(`${path.basename(resolved)} is not a pr-facts file`)];
  return prFactsSections(facts);
}

/**
 * The gate's section: the verdict, or why there is none. The reason is the
 * first line of the failure file the Action wrote, cut to 300 characters;
 * the section renders it as text, never as Markdown.
 */
function gateLead(file, failureFile) {
  if (!file) return null;
  let gate = null;
  try { gate = readJson(path.resolve(file)); } catch { gate = null; }
  if (gate?.kind === 'gate' && ['pass', 'block', 'unproven'].includes(gate.verdict)) return gateSection(gate);
  let reason = null;
  try { reason = fs.readFileSync(path.resolve(failureFile), 'utf8').split('\n').find((line) => line.trim()) ?? null; } catch { reason = null; }
  if (!reason) reason = fs.existsSync(path.resolve(file)) ? `${path.basename(file)} is not a gate verdict` : 'the gate step wrote no verdict';
  return gateNotRun(reason.trim().slice(0, 300));
}

const report = prReport({
  drift,
  assertResult: gating.assertResult,
  hasRules,
  rulesError: gating.rulesError,
  rulesPath: rulesName,
  rulesFrom: flags['rules-from'] === 'head' ? 'head' : 'base',
  failOn: flags['fail-on'] === 'rule-violation' ? 'rule-violation' : 'none',
  proposed,
  artifactUrl: flags['artifact-url'] || null,
  delta: readDelta(flags.delta),
  baselineNote,
  sections: factsSections(flags.facts),
  lead: gateLead(flags.gate, flags['gate-failure']),
});

// SARIF from the gating result. Locations are read against the head, which is
// the commit code scanning attaches them to: a rule's line comes from the
// head's copy of the rule file when it has one.
let sarifWritten = false;
if (flags.sarif && gating.assertResult) {
  const headRulesText = flags['proposed-rules'] ? readText(path.resolve(flags['proposed-rules'])) : null;
  const sarif = toSarif(gating.assertResult, {
    rules: gating.rules,
    rulesUri: rulesName,
    rulesText: headRulesText ?? gateSource,
    baselineUri: gateBaselineFile ? baselineName : null,
    baselineText: headBaseline,
    revision: revisionOfGraph(headGraph),
    repositoryUri: flags['repo-url'] || null,
  });
  fs.mkdirSync(path.dirname(path.resolve(flags.sarif)), { recursive: true });
  fs.writeFileSync(path.resolve(flags.sarif), `${JSON.stringify(sarif, null, 2)}\n`);
  sarifWritten = true;
}

if (flags.out) {
  fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
  fs.writeFileSync(path.resolve(flags.out), `${report.markdown}\n`);
} else {
  console.log(report.markdown);
}

if (flags['github-output']) {
  fs.appendFileSync(flags['github-output'], [
    `violations=${report.violations}`,
    `unproven=${report.unproven}`,
    `rules-error=${report.rulesError}`,
    `rules-changed=${proposed !== null}`,
    `baselined=${report.baselined}`,
    `fixed=${report.fixed}`,
    ...(sarifWritten ? [`sarif-path=${path.resolve(flags.sarif)}`] : []),
    ...(flags.out ? [`report-path=${path.resolve(flags.out)}`] : []),
  ].join('\n') + '\n');
}

// Counts only: the error text comes from the repository under review, and in
// a workflow log a line can be read as a command.
console.error(`pr-report: ${report.violations} rule violation(s), ${report.unproven} unproven, `
  + `drift +${drift.counts.added} -${drift.counts.removed} ~${drift.counts.moved}`
  + `${gating.rulesError ? '; the gating rules could not be evaluated (see the report)' : ''}`
  + `${proposed ? '; this PR changes the rules file (shown as proposed, not gating)' : ''}`
  + `${report.baselined ? `; ${report.baselined} known violation(s) in the baseline` : ''}`
  + `${flags.sarif && !sarifWritten ? '; no SARIF written, because the rules could not be evaluated' : ''}`);
