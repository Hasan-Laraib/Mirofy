// Row 6.27. The GitHub Action: drift and rule results on a pull request.
//
// Row 6.17 put the drift report in a job summary, which a reviewer has to go
// looking for. This row puts it where the review happens -- one comment on the
// pull request, edited in place on every push rather than appended, so the
// thread carries the current answer and not a history of stale ones -- and
// adds the architecture rules to it.
//
// What it refuses to do is the point, as it was for 6.17:
//
//   * drift never fails a build. Only a VIOLATED rule can, and only when the
//     caller opted in with `fail-on: rule-violation`.
//   * an UNPROVEN rule (no violation found, but the scan could not read every
//     file) is listed as unproven. It is not counted as a violation, so it
//     cannot fail the build, and it is never shown as passing, because it has
//     not been shown to hold.
//   * no rule file is said out loud. A comment that showed nothing about rules
//     would read as "the rules passed".
//
// The workflow-level guarantees are asserted on the files themselves: no
// `pull_request_target` anywhere, the dogfood workflow stays read-only, and the
// action's only failure path is gated on the opt-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { prReport, PR_REPORT_MARKER } from '../../explain/src/pr-report.mjs';
import { evidenceDrift } from '../../explain/src/drift.mjs';
import { assertRules } from '../../explain/src/assert.mjs';
import { indexModel, incompletenessFor } from '../../explain/src/query.mjs';
import { repoRoot } from '../src/render.mjs';

const fact = (subject, predicate, object, filePath) => ({
  id: `f-${subject}-${object}`,
  subject,
  predicate,
  object,
  provenance: 'statically-derived',
  location: { path: filePath },
  revision: 'abc123',
});
const graph = (facts, gaps = []) => ({ schemaVersion: 1, facts, gaps });

const model = {
  components: [
    { id: 'web', kind: 'frontend', labels: ['Web'], sources: [{ path: 'src/web.js' }] },
    { id: 'db', kind: 'database', labels: ['Database'], sources: [{ path: 'src/db.js' }] },
  ],
  relationships: [{ id: 'r1', from: 'web', to: 'db', sources: [{ diagramType: 'architecture' }] }],
};

const forbid = { id: 'web-must-not-touch-db', kind: 'forbid-dependency', from: 'web', to: 'db' };
const fanOut = { id: 'fan-out-limit', kind: 'max-fan-out', select: '*', limit: 5 };

const run = (rules, gaps = []) => assertRules({
  index: indexModel(model),
  incompleteness: incompletenessFor({ gaps }),
  rules,
  allowUnproven: true,
});

const noDrift = evidenceDrift(graph([]), graph([]));

test('[6.27] the report carries the sticky-comment marker on its first line', () => {
  const { markdown } = prReport({ drift: noDrift, hasRules: false });
  assert.equal(PR_REPORT_MARKER, '<!-- mirofy:pr-report -->');
  assert.equal(markdown.split('\n')[0], PR_REPORT_MARKER,
    'the upsert finds its own comment by this marker; anywhere else and it posts a second one');
});

test('[6.27] no rule file is said out loud, and counts nothing', () => {
  const { markdown, violations } = prReport({ drift: noDrift, hasRules: false });
  assert.equal(violations, 0);
  assert.match(markdown, /No `architecture-rules\.json` — rules not checked/);
  // And not the inverse: silence about rules would read as "they passed".
  assert.doesNotMatch(markdown, /\bpass(ed)?\b/i);

  const named = prReport({ drift: noDrift, hasRules: false, rulesPath: 'config/arch.json' });
  assert.match(named.markdown, /No `config\/arch\.json` — rules not checked/);
});

test('[6.27] a violated rule is counted and named, with its evidence', () => {
  const { markdown, violations } = prReport({ drift: noDrift, assertResult: run([forbid]), hasRules: true });
  assert.equal(violations, 1);
  assert.match(markdown, /`web-must-not-touch-db`/);
  assert.match(markdown, /violated/);
  assert.match(markdown, /`web` → `db`/);
  assert.match(markdown, /src\/web\.js/, 'a violation the reader cannot check has to be taken on trust');
});

test('[6.27] an unproven rule is listed as unproven, never as passing, and not counted', () => {
  const result = run([fanOut], [{ path: 'src/worker.js', reason: 'computed import specifier' }]);
  assert.equal(result.unproven, 1, 'fixture: the rule should be unproven over a gappy scan');

  const { markdown, violations } = prReport({ drift: noDrift, assertResult: result, hasRules: true });
  assert.equal(violations, 0, 'an unproven rule found no violation; counting it as one would fail builds on a gap');
  assert.match(markdown, /`fan-out-limit` \| \*\*unproven\*\*/);
  assert.doesNotMatch(markdown, /`fan-out-limit` \| pass/);
  assert.match(markdown, /An unproven rule is not a passing rule/);
});

test('[6.27] a pass resting on acknowledged gaps says so', () => {
  const result = assertRules({
    index: indexModel(model),
    incompleteness: incompletenessFor({ gaps: [{ path: 'src/worker.js', reason: 'computed import specifier' }] }),
    rules: [fanOut],
    acknowledgements: [{
      path: 'src/worker.js',
      reasonContains: 'computed import',
      because: 'A literal path joined to a fixed base; read and judged by hand.',
    }],
  });
  const { markdown } = prReport({ drift: noDrift, assertResult: result, hasRules: true });
  assert.match(markdown, /rests on 1 acknowledged gap/);
});

test('[6.27] empty drift says that no architecture facts changed', () => {
  const { markdown } = prReport({ drift: noDrift, hasRules: false });
  assert.match(markdown, /No architecture facts changed/);
});

test('[6.27] drift is reported, never counted toward failure, and never editorialised', () => {
  const drift = evidenceDrift(
    graph([fact('api', 'imports', 'cache', 'src/api.js')]),
    graph([fact('api', 'imports', 'queue', 'src/api.js')], [{ path: 'y.js', reason: 'computed' }]),
  );
  const { markdown, violations } = prReport({ drift, hasRules: false, artifactUrl: 'https://example.test/a/1' });
  assert.equal(violations, 0, 'drift must never fail a build');
  assert.match(markdown, /`api` \*\*imports\*\* `queue`/);
  assert.match(markdown, /`api` \*\*imports\*\* `cache`/);
  assert.match(markdown, /\(https:\/\/example\.test\/a\/1\)/);
  assert.match(markdown, /could not read/, 'gaps qualify a removal here as they do in 6.17');

  const prose = markdown.replace(drift.claim, '').replace(drift.caveat ?? '', '');
  for (const forbidden of [/\brisk\b/i, /\bsafe to merge\b/i, /\bapprove\b/i, /\bscore\b/i, /\bseverity\b/i]) {
    assert.doesNotMatch(prose, forbidden, `the PR report editorialises: ${forbidden}`);
  }
});

test('[6.27] a rule file that cannot be evaluated is reported, not passed', () => {
  const { markdown, violations, rulesError } = prReport({
    drift: noDrift, hasRules: true, rulesError: 'selector "kind:queue" matches no component',
  });
  assert.equal(violations, 0);
  assert.equal(rulesError, true);
  assert.match(markdown, /Rules could not be evaluated/);
  assert.match(markdown, /kind:queue/);
});

test('[6.27] markdown from a scanned name cannot break out of its code span', () => {
  const drift = evidenceDrift(graph([]), graph([fact('a`b', 'imports', 'c|d', 'x.js')]));
  const { markdown } = prReport({ drift, hasRules: false });
  assert.doesNotMatch(markdown, /a`b/);
});

test('[6.27] the bin writes the report and the step outputs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-pr-report-'));
  try {
    const base = path.join(dir, 'base');
    const head = path.join(dir, 'head');
    fs.mkdirSync(base);
    fs.mkdirSync(head);
    fs.writeFileSync(path.join(base, 'evidence-graph.json'), JSON.stringify(graph([])));
    fs.writeFileSync(path.join(head, 'evidence-graph.json'),
      JSON.stringify(graph([fact('web', 'imports', 'db', 'src/web.js')])));
    fs.writeFileSync(path.join(head, 'model.json'), JSON.stringify(model));
    fs.writeFileSync(path.join(dir, 'rules.json'), JSON.stringify({ rules: [forbid] }));
    const out = path.join(dir, 'report.md');
    const outputs = path.join(dir, 'github-output');

    const bin = path.join(repoRoot, 'packages/explain/bin/pr-report.mjs');
    const result = spawnSync(process.execPath, [bin, '--base', base, '--head', head,
      '--rules', path.join(dir, 'rules.json'), '--out', out, '--github-output', outputs], { encoding: 'utf8' });
    // Exit 0 with a violation: the bin reports, the action decides.
    assert.equal(result.status, 0, result.stderr);
    assert.match(fs.readFileSync(out, 'utf8'), /`web-must-not-touch-db`/);
    const written = fs.readFileSync(outputs, 'utf8');
    assert.match(written, /^violations=1$/m);
    assert.match(written, /^unproven=0$/m);
    assert.match(written, /^rules-error=false$/m);
    assert.match(written, new RegExp(`^report-path=${out.replace(/[\\.]/g, '\\$&')}$`, 'm'));

    // A missing rule file is reported, not an error.
    const none = spawnSync(process.execPath, [bin, '--base', base, '--head', head,
      '--rules', path.join(dir, 'absent.json')], { encoding: 'utf8' });
    assert.equal(none.status, 0, none.stderr);
    assert.match(none.stdout, /rules not checked/);

    // A missing graph is a usage error, not an empty report.
    const broken = spawnSync(process.execPath, [bin, '--base', path.join(dir, 'nope'), '--head', head],
      { encoding: 'utf8' });
    assert.equal(broken.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.27] the action fails only on an opted-in rule violation, and never uses pull_request_target', () => {
  const action = fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
  assert.match(action, /using: composite/);
  assert.match(action, /fail-on:[\s\S]*?default: none/, 'drift-only by default');
  assert.match(action, /comment:[\s\S]*?default: 'true'/);
  // Mirofy runs from the action's own checkout; npm ci in the caller's tree
  // would install THEIR dependencies, and Mirofy has none of its own.
  assert.match(action, /GITHUB_ACTION_PATH/);
  assert.doesNotMatch(action, /npm (ci|install)/);
  // Exactly one deliberate failure, gated on the opt-in and on a violation.
  const exits = action.match(/exit 1/g) ?? [];
  assert.equal(exits.length, 1, 'the action has a failure path besides the opted-in rule gate');
  assert.match(action, /FAIL_ON" = "rule-violation"[^\n]*VIOLATIONS/);

  const workflows = [
    '.github/workflows/evidence-drift.yml',
    'examples/workflows/mirofy-pr.yml',
    'examples/workflows/mirofy-pr-fork-safe.yml',
    'examples/workflows/mirofy-pr-fork-safe-comment.yml',
  ];
  for (const file of [...workflows, 'action.yml', 'docs/github-action.md']) {
    const text = fs.readFileSync(path.join(repoRoot, file), 'utf8');
    assert.doesNotMatch(text, /^\s*pull_request_target\s*:/m,
      `${file} triggers on pull_request_target, which runs fork code with a write token`);
    // Named in prose only to say it is never used.
    const named = text.split('\n').filter((line) => /pull_request_target/.test(line) && !/never|not use/i.test(line));
    assert.deepEqual(named, [], `${file} mentions pull_request_target without warning against it`);
  }

  // The fork-safe pair: the untrusted half is read-only, and the trusted half
  // never checks out or runs the pull request's code.
  const read = (file) => fs.readFileSync(path.join(repoRoot, file), 'utf8');
  const untrusted = read('examples/workflows/mirofy-pr-fork-safe.yml');
  const trusted = read('examples/workflows/mirofy-pr-fork-safe-comment.yml');
  assert.match(untrusted, /^on:\n\s+pull_request:/m);
  assert.doesNotMatch(untrusted, /:\s*write/, 'the pull_request half must stay read-only');
  assert.match(untrusted, /comment: false/);
  assert.match(trusted, /^on:\n\s+workflow_run:/m);
  assert.match(trusted, new RegExp(`workflows: \\[${untrusted.match(/^name: (.+)$/m)[1]}\\]`),
    'the comment workflow listens for a workflow name the report workflow does not have');
  assert.doesNotMatch(trusted, /actions\/checkout|uses: \.\/|Hasan-Laraib\/Mirofy@|\bnode\b|npm /,
    'the trusted half must never run pull request code');
  assert.match(trusted, /head_sha/, 'the PR number from an artifact must be checked against the run');
});

test('[6.27] the dogfood workflow uses this action, read-only and without a comment', () => {
  const workflow = fs.readFileSync(path.join(repoRoot, '.github/workflows/evidence-drift.yml'), 'utf8');
  assert.match(workflow, /uses: \.\//);
  assert.match(workflow, /comment: false/);
  assert.doesNotMatch(workflow, /fail-on: rule-violation/);
  assert.doesNotMatch(workflow, /permissions:[\s\S]*write/);
});
