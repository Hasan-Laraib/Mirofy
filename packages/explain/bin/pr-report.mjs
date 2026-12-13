// `pr-report --base <scan> --head <scan> [--rules <file>] [--model <model.json>]
//            [--artifact-url <url>] [--out <report.md>] [--github-output <file>]`
//
// The report the GitHub Action posts on a pull request (row 6.27): drift
// between two scans, plus the architecture rules evaluated against the head.
//
// `--base` and `--head` are scan output directories (holding
// evidence-graph.json, and for the head model.json), or evidence-graph.json
// files directly. The head model defaults to model.json beside the head graph.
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

const baseGraphFile = graphPath(flags.base, 'base');
const headGraphFile = graphPath(flags.head, 'head');
const headGraph = readJson(headGraphFile);
const drift = evidenceDrift(readJson(baseGraphFile), headGraph);

const rulesPath = flags.rules ?? 'architecture-rules.json';
const rulesFile = path.resolve(rulesPath);
const hasRules = fs.existsSync(rulesFile);
let assertResult = null;
let rulesError = null;

if (hasRules) {
  // A broken rule file is reported in the comment rather than thrown: the
  // drift half is still worth reading, and `rules-error` lets the action fail
  // an opted-in gate on it -- a gate whose rules cannot be read must not pass.
  try {
    const modelFile = path.resolve(flags.model ?? path.join(path.dirname(headGraphFile), 'model.json'));
    if (!fs.existsSync(modelFile)) throw new Error(`no system model at ${modelFile}; rules are checked against the head model.`);
    const ruleFile = readJson(rulesFile);
    assertResult = assertRules({
      index: indexModel(readJson(modelFile)),
      incompleteness: incompletenessFor(headGraph),
      rules: ruleFile.rules ?? ruleFile,
      acknowledgements: ruleFile.acknowledgedGaps ?? [],
      // The report shows unproven rules as unproven; whether they are
      // tolerated is not this command's question.
      allowUnproven: true,
    });
  } catch (error) {
    rulesError = String(error.message ?? error).replace(/^assert: /, '');
  }
}

const report = prReport({
  drift, assertResult, hasRules, rulesError, rulesPath, artifactUrl: flags['artifact-url'] || null,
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
    ...(flags.out ? [`report-path=${path.resolve(flags.out)}`] : []),
  ].join('\n') + '\n');
}

console.error(`pr-report: ${report.violations} rule violation(s), ${report.unproven} unproven, `
  + `drift +${drift.counts.added} -${drift.counts.removed} ~${drift.counts.moved}`
  + `${rulesError ? `; rules could not be evaluated: ${rulesError}` : ''}`);
