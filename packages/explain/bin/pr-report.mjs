// `pr-report --base <scan> --head <scan>
//            [--gate-rules <file>] [--proposed-rules <file>] [--rules <file>] [--rules-name <name>]
//            [--rules-from base|head] [--fail-on none|rule-violation] [--model <model.json>]
//            [--artifact-url <url>] [--delta <architecture-delta.json>]
//            [--out <report.md>] [--github-output <file>]`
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
import { prReport } from '../src/pr-report.mjs';

const flags = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
}

function usage(message) {
  console.error(`pr-report: ${message}`);
  process.exit(2);
}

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
function evaluate(source) {
  try {
    if (!fs.existsSync(modelFile)) throw new Error(`no system model at ${modelFile}; rules are checked against the head model.`);
    const ruleFile = JSON.parse(source);
    return {
      assertResult: assertRules({
        index: indexModel(readJson(modelFile)),
        incompleteness: incompletenessFor(headGraph),
        rules: ruleFile.rules ?? ruleFile,
        acknowledgements: ruleFile.acknowledgedGaps ?? [],
        // Shown as unproven either way; whether that is tolerated is not
        // this command's question.
        allowUnproven: true,
      }),
      rulesError: null,
    };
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
const gating = hasRules ? evaluate(gateSource) : { assertResult: null, rulesError: null };

let proposed = null;
if (flags['proposed-rules']) {
  const headSource = readText(path.resolve(flags['proposed-rules']));
  if (headSource !== gateSource) {
    proposed = headSource === null ? { deleted: true } : evaluate(headSource);
  }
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
});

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
    ...(flags.out ? [`report-path=${path.resolve(flags.out)}`] : []),
  ].join('\n') + '\n');
}

// Counts only: the error text comes from the repository under review, and in
// a workflow log a line can be read as a command.
console.error(`pr-report: ${report.violations} rule violation(s), ${report.unproven} unproven, `
  + `drift +${drift.counts.added} -${drift.counts.removed} ~${drift.counts.moved}`
  + `${gating.rulesError ? '; the gating rules could not be evaluated (see the report)' : ''}`
  + `${proposed ? '; this PR changes the rules file (shown as proposed, not gating)' : ''}`);
