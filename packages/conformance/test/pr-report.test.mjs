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
import { execFileSync, spawnSync } from 'node:child_process';
import { prReport, PR_REPORT_MARKER, MAX_BODY } from '../../explain/src/pr-report.mjs';
import { evidenceDrift } from '../../explain/src/drift.mjs';
import { assertRules } from '../../explain/src/assert.mjs';
import { indexModel, incompletenessFor } from '../../explain/src/query.mjs';
import { repoRoot } from '../src/render.mjs';
import { fixtureEnv } from './helpers/receipt-fixture.mjs';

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
  // Outside a table a pipe in a code span is just a character.
  assert.match(markdown, /`c\|d`/);

  // Inside a table it still splits the cell, so there it is escaped.
  const piped = run([{ ...fanOut, id: 'c|d' }]);
  const table = prReport({ drift: noDrift, assertResult: piped, hasRules: true }).markdown;
  assert.match(table, /^\| `c\\\|d` \| pass \|/m);
});

test('[6.27] pull-request-controlled prose cannot ping, link or inject HTML', () => {
  const hostile = '@octocat see [here](https://evil.test) <img src=x onerror=alert(1)> *bold* _it_ a\\b `x` & |';
  const drift = evidenceDrift(graph([]), graph([fact('a', hostile, 'b', 'x.js')]));
  const results = run([fanOut]);
  results.results[0].reason = hostile;
  const reports = [
    prReport({ drift, hasRules: false }).markdown,
    prReport({ drift: noDrift, assertResult: results, hasRules: true }).markdown,
    prReport({ drift: noDrift, hasRules: true, rulesError: hostile }).markdown,
  ];
  for (const markdown of reports) {
    assert.doesNotMatch(markdown, /@octocat/, 'a mention would ping from the bot account');
    assert.match(markdown, /@\u200Doctocat/);
    assert.doesNotMatch(markdown, /<img/);
    assert.match(markdown, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(markdown, /\\\[here\\\]\(https:\/\/evil\.test\)/, 'a link survived');
    assert.match(markdown, /\\\*bold\\\* \\_it\\_ a\\\\b \\`x\\` &amp; \\\|/);
  }
});

test('[6.27] an oversized report is cut at list granularity, never mid-span or mid-details', () => {
  const long = (i) => `packages/${'x'.repeat(250)}/${i}`;
  const facts = Array.from({ length: 4000 }, (_, i) => fact(long(i), 'imports', long(i + 1), long(i)));
  const many = Array.from({ length: 400 }, (_, i) => ({ ...fanOut, id: `rule-${i}-${'y'.repeat(200)}` }));
  const { markdown } = prReport({
    drift: evidenceDrift(graph([]), graph(facts)),
    assertResult: run(many),
    hasRules: true,
  });
  assert.ok(markdown.length <= MAX_BODY, `${markdown.length} characters is over the comment limit`);
  assert.equal((markdown.match(/<details>/g) ?? []).length, (markdown.match(/<\/details>/g) ?? []).length,
    'a <details> was left open');
  for (const line of markdown.split('\n')) {
    const ticks = (line.replace(/\\`/g, '').match(/`/g) ?? []).length;
    assert.equal(ticks % 2, 0, `a code span was cut: ${line.slice(0, 80)}`);
  }
  assert.match(markdown, /…and \d+ more/, 'the cut is not said');
  assert.match(markdown, /<\/sub>$/, 'the report lost its ending');
});

test('[6.27] the base rules gate; a PR that changes them is shown, never counted', () => {
  const changed = run([fanOut]);
  const report = prReport({
    drift: noDrift, assertResult: run([forbid]), hasRules: true, proposed: { assertResult: changed },
  });
  assert.equal(report.violations, 1, 'the gate must count the base rules');
  assert.match(report.markdown, /#### Proposed rules \(not gating\)/);
  assert.match(report.markdown, /This PR changes `architecture-rules\.json`; the gate used the base version\./);

  // Proposed violations never count.
  const loosened = prReport({ drift: noDrift, assertResult: changed, hasRules: true, proposed: { assertResult: run([forbid]) } });
  assert.equal(loosened.violations, 0);

  const deleted = prReport({ drift: noDrift, assertResult: run([forbid]), hasRules: true, proposed: { deleted: true } });
  assert.equal(deleted.violations, 1, 'deleting the file must not disarm the gate');
  assert.match(deleted.markdown, /This PR deletes `architecture-rules\.json`; the gate used the base version\./);

  const added = prReport({ drift: noDrift, hasRules: false, proposed: { assertResult: run([forbid]) } });
  assert.equal(added.violations, 0);
  assert.match(added.markdown, /rules not checked/);
  assert.match(added.markdown, /This PR adds `architecture-rules\.json`/);

  const fromHead = prReport({ drift: noDrift, assertResult: changed, hasRules: true, rulesFrom: 'head', failOn: 'rule-violation' });
  assert.match(fromHead.markdown, /\*\*Warning:\*\* the gate reads its rules from this pull request's head/);
  const fromHeadNoGate = prReport({ drift: noDrift, assertResult: changed, hasRules: true, rulesFrom: 'head' });
  assert.doesNotMatch(fromHeadNoGate.markdown, /Warning/);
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
    fs.writeFileSync(path.join(dir, 'loose.json'), JSON.stringify({ rules: [fanOut] }));
    const out = path.join(dir, 'report.md');
    const outputs = path.join(dir, 'github-output');

    const bin = path.join(repoRoot, 'packages/explain/bin/pr-report.mjs');
    const pr = (...args) => spawnSync(process.execPath, [bin, '--base', base, '--head', head, ...args], { encoding: 'utf8' });
    const result = pr('--rules', path.join(dir, 'rules.json'), '--out', out, '--github-output', outputs);
    // Exit 0 with a violation: the bin reports, the action decides.
    assert.equal(result.status, 0, result.stderr);
    assert.match(fs.readFileSync(out, 'utf8'), /`web-must-not-touch-db`/);
    const written = fs.readFileSync(outputs, 'utf8');
    assert.match(written, /^violations=1$/m);
    assert.match(written, /^unproven=0$/m);
    assert.match(written, /^rules-error=false$/m);
    assert.match(written, new RegExp(`^report-path=${out.replace(/[\\.]/g, '\\$&')}$`, 'm'));

    // The base gates. A head that loosens the rules is evaluated as proposed.
    const gated = path.join(dir, 'gated-output');
    const loosened = pr('--gate-rules', path.join(dir, 'rules.json'), '--proposed-rules', path.join(dir, 'loose.json'),
      '--rules-name', 'architecture-rules.json', '--github-output', gated);
    assert.equal(loosened.status, 0, loosened.stderr);
    assert.match(fs.readFileSync(gated, 'utf8'), /^violations=1$/m);
    assert.match(fs.readFileSync(gated, 'utf8'), /^rules-changed=true$/m);
    assert.match(loosened.stdout, /Proposed rules \(not gating\)/);
    assert.match(loosened.stdout, /`fan-out-limit`/);

    // A head that deletes the file still gates on the base.
    const deleted = pr('--gate-rules', path.join(dir, 'rules.json'), '--proposed-rules', path.join(dir, 'absent.json'));
    assert.match(deleted.stdout, /This PR deletes/);
    assert.match(deleted.stdout, /\*\*Rules:\*\* 1 violated/);

    // The same file on both sides is not a proposal.
    const same = pr('--gate-rules', path.join(dir, 'rules.json'), '--proposed-rules', path.join(dir, 'rules.json'));
    assert.doesNotMatch(same.stdout, /Proposed rules/);

    // A missing rule file is reported, not an error.
    const none = pr('--rules', path.join(dir, 'absent.json'));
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

/** action.yml's steps, each as its raw text. */
function actionSteps(action) {
  const body = action.slice(action.indexOf('  steps:\n'));
  return body.split(/\n {4}- /).slice(1);
}

test('[6.27] with fail-on none the action cannot fail the job, and never uses pull_request_target', () => {
  const action = fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
  assert.match(action, /using: composite/);
  assert.match(action, /fail-on:[\s\S]*?default: none/, 'drift-only by default');
  assert.match(action, /rules-from:[\s\S]*?default: base/, 'a PR must not choose the rules that judge it');
  assert.match(action, /comment:[\s\S]*?default: 'true'/);
  assert.match(action, /comment-author:[\s\S]*?default: github-actions\[bot\]/);
  // Mirofy runs from the action's own checkout; npm ci in the caller's tree
  // would install THEIR dependencies, and Mirofy has none of its own.
  assert.match(action, /GITHUB_ACTION_PATH/);
  assert.doesNotMatch(action, /npm (ci|install)/);

  // GitHub's plain `shell: bash` runs with -e, so any failing command would
  // fail the job. Every run step must use a shell without it, and none may
  // turn it back on.
  assert.doesNotMatch(action, /^\s*shell: bash\s*$/m, 'a step runs under bash -e');
  assert.doesNotMatch(action, /set -[a-z]*e/, 'a step turns on errexit');

  const steps = actionSteps(action);
  assert.ok(steps.length >= 8, 'could not split action.yml into steps');
  for (const step of steps) {
    const name = (step.match(/name: (.+)/) ?? ['', '(unnamed)'])[1];
    if (/uses: /.test(step.split('\n')[0]) || /^\s+uses: /m.test(step)) {
      assert.match(step, /continue-on-error: true/, `${name}: a third-party step can fail the job`);
      continue;
    }
    assert.match(step, /shell: bash --noprofile --norc \{0\}/, `${name}: unexpected shell`);
    const exits = step.split('\n').filter((line) => /\bexit [1-9]/.test(line));
    if (name === 'Apply fail-on') {
      // The gate: every non-zero exit sits behind the opt-in.
      const guard = step.indexOf('case "$FAIL_ON" in\n          rule-violation|gate-block) ;;\n          *) exit 0 ;;\n        esac');
      assert.ok(guard > 0, 'the gate is not guarded by fail-on');
      assert.ok(exits.length > 0 && step.indexOf('exit 1') > guard, 'a gate exit comes before the guard');
    } else if (name === 'Prepare the base worktree') {
      // The one hard error: an invalid fail-on, a typo in the caller's workflow.
      assert.deepEqual(exits.map((line) => /fail-on must be/.test(line)), [true],
        'prepare can fail the job for something other than an invalid fail-on');
    } else {
      assert.deepEqual(exits, [], `${name} can exit non-zero`);
    }
  }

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
  assert.match(untrusted, /RULES_ERROR/, 'the report half gates differently from the action');
  assert.match(trusted, /^on:\n\s+workflow_run:/m);
  assert.match(trusted, new RegExp(`workflows: \\[${untrusted.match(/^name: (.+)$/m)[1]}\\]`),
    'the comment workflow listens for a workflow name the report workflow does not have');
  assert.doesNotMatch(trusted, /actions\/checkout|uses: \.\/|Hasan-Laraib\/Mirofy@|\bnode\b|npm /,
    'the trusted half must never run pull request code');
  assert.match(trusted, /head_sha/, 'the PR number from an artifact must be checked against the run');
  // Its body is attacker-authored: mentions broken, raw HTML escaped.
  assert.match(trusted, /gsub\("<\(\?!\/\?\(details\|summary\|sub\)>\)"; "&lt;"\)/);
  assert.match(trusted, /gsub\("@\(\?=\[A-Za-z0-9\]\)"; "@\\u200d"\)/);
  assert.match(trusted, /\.user\.login == "github-actions\[bot\]"/);

  for (const file of ['examples/workflows/mirofy-pr.yml', 'examples/workflows/mirofy-pr-fork-safe.yml']) {
    assert.match(read(file), /concurrency:\n\s+group: .*pull_request\.number[^\n]*\n\s+cancel-in-progress: true/,
      `${file} lets two runs race for the sticky comment`);
  }
});

// The fork-safe comment half posts a report the fork wrote, and its only
// defence is one jq program. Asserting on the program's text proves nothing
// about what jq does with it, so the program is pulled out of the workflow
// and run. jq ships on every GitHub-hosted runner; a machine without it skips.
const jqMissing = spawnSync('jq', ['--version'], { encoding: 'utf8' }).status !== 0;

test('[6.27] the fork-safe sanitiser neutralises mentions and raw HTML when jq runs it', {
  skip: jqMissing ? 'jq is not installed on this machine; GitHub-hosted runners have it, so CI runs this' : false,
}, () => {
  const workflow = fs.readFileSync(path.join(repoRoot, 'examples/workflows/mirofy-pr-fork-safe-comment.yml'), 'utf8');
  const program = workflow.match(/jq -n --rawfile body "[^"]+" --arg m "\$marker" '\n([\s\S]*?)' > /);
  assert.ok(program, 'could not find the jq program in the comment workflow');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-jq-'));
  try {
    const fixture = path.join(dir, 'report.md');
    fs.writeFileSync(fixture, [
      PR_REPORT_MARKER,
      '## Report @octocat and &#64;octocat and &#x40;team',
      '<img src=x onerror=alert(1)> <script>x</script> <a href="https://evil.test">a</a>',
      `${PR_REPORT_MARKER} planted again`,
      '<details><summary>Added (1)</summary>',
      '',
      '- `a` **imports** `b`',
      '',
      '</details>',
      '<sub>footer</sub>',
      'a@b.test',
    ].join('\n'));
    const ran = spawnSync('jq', ['-n', '--rawfile', 'body', fixture, '--arg', 'm', PR_REPORT_MARKER, program[1]],
      { encoding: 'utf8' });
    assert.equal(ran.status, 0, ran.stderr);
    const { body } = JSON.parse(ran.stdout);

    assert.ok(body.startsWith(`${PR_REPORT_MARKER}\n`), 'the marker the comment is found by is gone');
    const rest = body.slice(PR_REPORT_MARKER.length);
    assert.doesNotMatch(rest, /@octocat|@team/, 'a mention survived');
    assert.match(rest, /@\u200Doctocat/);
    assert.doesNotMatch(rest, /&#64;|&#x40;/, 'an entity mention survived');
    assert.match(rest, /&amp;#64;octocat/);
    assert.doesNotMatch(rest, /<img|<script|<a |<!--/, 'raw HTML survived');
    assert.match(rest, /&lt;img src=x/);
    for (const tag of ['<details>', '<summary>', '</summary>', '</details>', '<sub>', '</sub>']) {
      assert.ok(rest.includes(tag), `${tag} was escaped; the report needs it`);
    }
    assert.ok(body.length <= 65000);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.27] the dogfood workflow uses this action, read-only and without a comment', () => {
  const workflow = fs.readFileSync(path.join(repoRoot, '.github/workflows/evidence-drift.yml'), 'utf8');
  assert.match(workflow, /uses: \.\//);
  assert.match(workflow, /comment: false/);
  assert.doesNotMatch(workflow, /fail-on: rule-violation/);
  assert.doesNotMatch(workflow, /permissions:[\s\S]*write/);
});

// ---------------------------------------------------------------- the gate ----
// Task 6 of the gate: `mirofy gate` in the Action. Its verdict leads the
// comment; `fail-on: gate-block` fails on block or unproven; the pull
// request's text reaches the gate through the environment and a file only.

/** action.yml's step of this name, as its raw text. */
const stepNamed = (action, name) => actionSteps(action).find((step) => (step.match(/name: (.+)/) ?? [])[1] === name);
/** A step's `run: |` block, dedented. */
function runOf(step) {
  const lines = step.split('\n');
  const start = lines.findIndex((line) => /^ {6}run: \|$/.test(line));
  assert.ok(start >= 0, 'the step has no run block');
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !line.startsWith(' '.repeat(8))) break;
    body.push(line.slice(8));
  }
  return `${body.join('\n').trimEnd()}\n`;
}
const slash = (file) => file.split(path.sep).join('/');
const hasBash = spawnSync('bash', ['--version'], { encoding: 'utf8' }).status === 0;
const noBash = hasBash ? false : 'bash is not installed on this machine; GitHub-hosted runners have it, so CI runs this';

test('[gate] the action takes gate, registry and allow-gate-changes, and passes the pull request text through env only', () => {
  const action = fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
  assert.match(action, /\n {2}gate:\n {4}description:[^\n]*\n {4}required: false\n {4}default: 'true'\n/);
  assert.match(action, /\n {2}registry:\n {4}description:[^\n]*\n {4}required: false\n {4}default: 'false'\n/);
  assert.match(action, /\n {2}allow-gate-changes:\n {4}description:[^\n]*\n {4}required: false\n {4}default: 'false'\n/);
  assert.match(action, /\n {2}fail-on:\n {4}description:[^\n]*`gate-block`[^\n]*\n/);
  assert.match(action, /\n {2}gate:\n {4}description:[^\n]*\n {4}value: \$\{\{ steps\.gate\.outputs\.verdict \}\}\n/);

  const step = stepNamed(action, 'Judge the change with the gate');
  assert.ok(step, 'no gate step');
  const names = actionSteps(action).map((each) => (each.match(/name: (.+)/) ?? ['', ''])[1]);
  assert.ok(names.indexOf('Judge the change with the gate') > names.indexOf('Prepare the base worktree'));
  assert.ok(names.indexOf('Judge the change with the gate') < names.indexOf('Build the report'));
  assert.match(step, /\n {6}id: gate\n/);
  assert.match(step, /\n {6}if: steps\.prepare\.outputs\.ok == 'true' && inputs\.gate == 'true'\n/);
  assert.match(step, /\n {6}continue-on-error: true\n/);
  assert.match(step, /\n {8}PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}\n/);
  const run = runOf(step);
  assert.doesNotMatch(run, /\$\{\{/, 'a workflow value is interpolated into the script, not passed through env');
  assert.ok(run.includes(`printf '%s' "$PR_BODY" > "$OUT/pr-body.md"`), 'the body is not written with printf');
  assert.equal(run.split('PR_BODY').length, 2, 'the body is used for anything but the file');
  for (const needle of ['--range "$BASE_SHA..$HEAD_SHA"', '--format json', '::stop-commands::',
    '[ "$ALLOW_GATE_CHANGES" != "true" ] || set -- "$@" --allow-gate-changes', '[ "$REGISTRY" != "true" ] || set -- "$@" --registry',
    '--rules "${RULES:-architecture-rules.json}"', '[ -z "$BASELINE" ] || set -- "$@" --baseline "$BASELINE"']) {
    assert.ok(run.includes(needle), `the gate step does not hold ${needle}`);
  }
  assert.doesNotMatch(run, /(set --|gate) [^\n]*--ci\b/, 'the gate step decides nothing: only Apply fail-on fails the job');
  // No `${{ github.event.pull_request.body }}` anywhere but the gate step's env.
  assert.equal(action.split('github.event.pull_request.body').length, 2);

  const report = stepNamed(action, 'Build the report');
  assert.ok(runOf(report).includes('[ "$GATE" != "true" ] || set -- "$@" --gate "$OUT/gate.json" --gate-failure "$OUT/gate-failure"'));
  const docs = fs.readFileSync(path.join(repoRoot, 'docs/github-action.md'), 'utf8');
  for (const input of ['gate', 'registry', 'allow-gate-changes']) assert.match(docs, new RegExp(`\\| \`${input}\` \\|`));
  assert.match(docs, /`gate-block` \(requires v0\.18\.0 or later\)/);
});

test('[gate] Apply fail-on: gate-block exits 1 on block, unproven or no verdict and 0 on pass; an invalid fail-on still fails loudly', {
  skip: noBash,
}, () => {
  const action = fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
  const apply = runOf(stepNamed(action, 'Apply fail-on'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-fail-on-'));
  try {
    const verdictFile = (verdict) => {
      const out = fs.mkdtempSync(path.join(dir, 'out-'));
      if (verdict) fs.writeFileSync(path.join(out, 'gate.json'), JSON.stringify({ schemaVersion: 1, kind: 'gate', verdict }));
      return slash(out);
    };
    const runApply = (environment) => spawnSync('bash', ['--noprofile', '--norc', '-c', apply],
      { encoding: 'utf8', env: { ...process.env, REPORT_OK: 'true', VIOLATIONS: '0', RULES_ERROR: 'false', GATE: 'true', ...environment } });
    const gateBlock = (verdict, extra = {}) => runApply({ FAIL_ON: 'gate-block', OUT: verdictFile(verdict), ...extra });

    assert.equal(gateBlock('pass').status, 0);
    const blocked = gateBlock('block');
    assert.equal(blocked.status, 1);
    assert.match(blocked.stdout, /::error::The gate blocks this change/);
    assert.equal(gateBlock('unproven').status, 1);
    assert.equal(gateBlock(null).status, 1, 'no verdict is not a pass');
    assert.equal(gateBlock('maybe').status, 1, 'an unknown verdict is not a pass');
    assert.equal(runApply({ FAIL_ON: 'gate-block', OUT: '' }).status, 1, 'no work directory is not a pass');
    const off = gateBlock('pass', { GATE: 'false' });
    assert.equal(off.status, 1, 'gate-block with the gate off has nothing to pass');
    assert.match(off.stdout, /needs the gate input/);
    // gate-block judges the verdict, which already holds a violated rule; the report's count is not read.
    assert.equal(gateBlock('pass', { VIOLATIONS: '3' }).status, 0);

    // The other values are as they were.
    assert.equal(runApply({ FAIL_ON: 'none', OUT: verdictFile('block') }).status, 0, 'fail-on none never fails');
    assert.equal(runApply({ FAIL_ON: 'rule-violation', OUT: verdictFile('block') }).status, 0, 'rule-violation does not read the gate');
    assert.equal(runApply({ FAIL_ON: 'rule-violation', OUT: verdictFile('pass'), VIOLATIONS: '1' }).status, 1);

    // An invalid fail-on fails the prepare step loudly; gate-block is valid and goes on.
    const prepare = runOf(stepNamed(action, 'Prepare the base worktree'));
    const runPrepare = (failOn) => spawnSync('bash', ['--noprofile', '--norc', '-c', prepare], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, FAIL_ON: failOn, RULES_FROM: 'base', INPUT_BASE: '', PR_BASE_SHA: '',
        RUNNER_TEMP: slash(dir), GITHUB_OUTPUT: slash(path.join(dir, 'prepare-output')),
        GITHUB_STEP_SUMMARY: slash(path.join(dir, 'summary.md')) },
    });
    const typo = runPrepare('gate-blocks');
    assert.equal(typo.status, 2);
    assert.match(typo.stdout, /::error::fail-on must be 'none', 'rule-violation' or 'gate-block', not 'gate-blocks'/);
    assert.equal(runPrepare('gate-block').status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('[gate] the gate step judges base..head under the base policy, writes the text only to a file, and says why when it cannot', {
  skip: noBash,
}, () => {
  const action = fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
  const script = runOf(stepNamed(action, 'Judge the change with the gate'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-gate-step-'));
  try {
    const env = fixtureEnv(dir);
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const write = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), text);
    };
    const TEST = "import { it } from 'node:test';\nit('adds', () => {\n  if (1 + 2 !== 3) throw new Error('no');\n});\n";
    git('init', '-q', '-b', 'main');
    write('src/math.test.js', TEST);
    write('mirofy-gate.json', '{ "version": 1 }\n');
    git('add', '-A'); git('commit', '-q', '-m', 'base');
    const main = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'skip');
    write('src/math.test.js', TEST.replace("it('adds'", "it.skip('adds'"));
    git('commit', '-q', '-am', 'skip');
    const skip = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'policy', 'main');
    write('mirofy-gate.json', '{ "version": 1, "warn": [] }\n');
    git('commit', '-q', '-am', 'policy');
    const policy = git('rev-parse', 'HEAD');
    // A head policy that switches the check off, on the same skip: the base's policy still judges.
    git('checkout', '-q', '-b', 'loosen', 'skip');
    write('mirofy-gate.json', '{ "version": 1, "off": ["test-skipped"] }\n');
    git('commit', '-q', '-am', 'loosen');
    const loosen = git('rev-parse', 'HEAD');
    // A rule file at a non-default path, emptied by the change.
    git('checkout', '-q', '-b', 'rules-base', 'main');
    write('config/rules.json', `${JSON.stringify({ rules: [{ id: 'no-cycles', kind: 'no-cycles' }] }, null, 2)}\n`);
    git('add', '-A'); git('commit', '-q', '-m', 'rules');
    const rulesBase = git('rev-parse', 'HEAD');
    write('config/rules.json', `${JSON.stringify({ rules: [] })}\n`);
    git('commit', '-q', '-am', 'empty the rules');
    const rulesEmptied = git('rev-parse', 'HEAD');
    // A baseline at a path the rule file does not imply, edited by the change.
    git('checkout', '-q', '-b', 'baseline', rulesBase);
    write('config/known.json', `${JSON.stringify({ schemaVersion: 1, violations: [] })}\n`);
    git('add', '-A'); git('commit', '-q', '-m', 'baseline');
    const baselineBase = git('rev-parse', 'HEAD');
    write('config/known.json', `${JSON.stringify({ schemaVersion: 1, violations: [{ rule: 'no-cycles', fingerprint: 'no-cycles:a>b>a' }] })}\n`);
    git('commit', '-q', '-am', 'accept a cycle');
    const baselineEdited = git('rev-parse', 'HEAD');

    const BODY = 'Fixes #1\n$(touch pwned) `touch pwned2` "quoted\' ${HOME}\n\\n trailing';
    const runStep = (extra) => {
      const out = fs.mkdtempSync(path.join(dir, 'out-'));
      const outputs = path.join(out, 'github-output');
      fs.writeFileSync(outputs, '');
      const ran = spawnSync('bash', ['--noprofile', '--norc', '-c', script], {
        cwd: repo, encoding: 'utf8',
        env: { ...env, OUT: slash(out), BASE_SHA: main, HEAD_SHA: skip, PR_NUMBER: '7', PR_BODY: BODY,
          REGISTRY: 'false', ALLOW_GATE_CHANGES: 'false', RULES: 'architecture-rules.json', BASELINE: '', GITHUB_ACTION_PATH: slash(repoRoot), GITHUB_OUTPUT: slash(outputs), ...extra },
      });
      assert.equal(ran.status, 0, ran.stderr);
      const gateFile = path.join(out, 'gate.json');
      return {
        ran, out, outputs: fs.readFileSync(outputs, 'utf8'),
        gate: fs.existsSync(gateFile) ? JSON.parse(fs.readFileSync(gateFile, 'utf8')) : null,
        failure: fs.existsSync(path.join(out, 'gate-failure')) ? fs.readFileSync(path.join(out, 'gate-failure'), 'utf8') : null,
      };
    };

    const blocked = runStep({});
    assert.equal(blocked.gate.verdict, 'block');
    assert.deepEqual(blocked.gate.reasons.map((reason) => reason.id), ['test-skipped']);
    assert.equal(blocked.gate.change.mode, 'range');
    assert.equal(blocked.gate.policy.source, 'base');
    assert.match(blocked.outputs, /^verdict=block$/m);
    assert.match(blocked.outputs, /^ok=true$/m);
    assert.equal(blocked.failure, null);
    // The text arrived as it was written, and nothing in it ran.
    assert.equal(fs.readFileSync(path.join(blocked.out, 'pr-body.md'), 'utf8'), BODY);
    assert.ok(!fs.existsSync(path.join(repo, 'pwned')) && !fs.existsSync(path.join(repo, 'pwned2')), 'the pull request text ran');
    assert.equal(blocked.gate.registry, null, 'the registry was read without registry: true');
    assert.ok(blocked.ran.stdout.includes('::stop-commands::'));

    // The registry only with `true` (no new package here, so nothing is fetched; the verdict says it was asked).
    assert.deepEqual(runStep({ REGISTRY: 'true' }).gate.registry, []);
    assert.equal(runStep({ REGISTRY: 'yes' }).gate.registry, null);

    // Editing the gate's own policy blocks, unless the input allows it; the base's policy judges either way.
    const edited = runStep({ HEAD_SHA: policy });
    assert.equal(edited.gate.verdict, 'block');
    assert.ok(edited.gate.reasons.some((reason) => reason.id === 'gate-edited'));
    const allowed = runStep({ HEAD_SHA: policy, ALLOW_GATE_CHANGES: 'true' });
    assert.equal(allowed.gate.verdict, 'pass');
    assert.equal(allowed.gate.allowGateChanges, true);

    // A head policy that turns the skipped-test check off does not judge its own change, even when gate changes are allowed.
    for (const allow of ['false', 'true']) {
      const loosened = runStep({ HEAD_SHA: loosen, ALLOW_GATE_CHANGES: allow });
      assert.equal(loosened.gate.verdict, 'block');
      assert.equal(loosened.gate.policy.source, 'base');
      assert.ok(loosened.gate.reasons.some((reason) => reason.id === 'test-skipped'), JSON.stringify(loosened.gate.reasons));
    }

    // The rules input reaches the gate: emptying that file is the change editing its own gate.
    const emptied = runStep({ BASE_SHA: rulesBase, HEAD_SHA: rulesEmptied, RULES: 'config/rules.json' });
    assert.equal(emptied.gate.verdict, 'block');
    const edit = emptied.gate.reasons.find((reason) => reason.id === 'gate-edited');
    assert.ok(edit, JSON.stringify(emptied.gate.reasons));
    assert.ok(edit.items.some((item) => item.code === 'rule-file-changed' && item.path === 'config/rules.json'));
    // An empty rules input means the default file, as the report step reads it.
    assert.equal(runStep({ BASE_SHA: rulesBase, HEAD_SHA: rulesEmptied, RULES: '' }).gate.verdict, 'pass');
    // The baseline input reaches the gate too: a change that edits the baseline that judges it edits its own gate.
    const rulesOnly = { BASE_SHA: baselineBase, HEAD_SHA: baselineEdited, RULES: 'config/rules.json' };
    const baselined = runStep({ ...rulesOnly, BASELINE: 'config/known.json' });
    assert.equal(baselined.gate.verdict, 'block', JSON.stringify(baselined.gate.reasons));
    assert.ok(baselined.gate.reasons.find((reason) => reason.id === 'gate-edited').items.some((item) => item.code === 'baseline-changed'));
    assert.equal(runStep({ ...rulesOnly, BASELINE: '' }).gate.verdict, 'pass', 'without the input, that file is not a baseline');

    // Off a pull request there is no text, so the checks that need one are not applicable.
    const push = runStep({ PR_NUMBER: '' });
    assert.ok(!fs.existsSync(path.join(push.out, 'pr-body.md')));
    assert.equal(push.gate.verdict, 'block');

    // A gate that cannot judge: no verdict file, the reason in gate-failure, exit 0.
    const broken = runStep({ BASE_SHA: 'f'.repeat(40) });
    assert.equal(broken.gate, null);
    assert.match(broken.failure, /^mirofy gate exited 2: /);
    assert.doesNotMatch(broken.outputs, /verdict=/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('[gate] the verdict is the first section of the comment; without one, the section says why and the rest is the same', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-gate-report-'));
  try {
    const base = path.join(dir, 'base');
    const head = path.join(dir, 'head');
    fs.mkdirSync(base);
    fs.mkdirSync(head);
    fs.writeFileSync(path.join(base, 'evidence-graph.json'), JSON.stringify(graph([])));
    fs.writeFileSync(path.join(head, 'evidence-graph.json'), JSON.stringify(graph([fact('web', 'imports', 'db', 'src/web.js')])));
    const bin = path.join(repoRoot, 'packages/explain/bin/pr-report.mjs');
    const pr = (...args) => {
      const ran = spawnSync(process.execPath, [bin, '--base', base, '--head', head, '--rules', path.join(dir, 'absent.json'), ...args],
        { encoding: 'utf8' });
      assert.equal(ran.status, 0, ran.stderr);
      return ran.stdout;
    };
    const verdict = {
      schemaVersion: 1, kind: 'gate', verdict: 'block',
      change: { mode: 'range', range: 'a..b', base: { ref: 'a', sha: 'a'.repeat(40) }, head: { ref: 'b', sha: 'b'.repeat(40) } },
      policy: { source: 'default', path: null, revision: null },
      reasons: [{ id: 'test-skipped', title: 'A test was skipped', fix: 'Fix the test instead of skipping it.', policyLine: null,
        items: [{ path: 'src/a.test.js', line: 3, matched: 'it.skip(' }] }],
      warnings: [], unproven: [], notApplicable: [], notChecked: [], allowedItems: [], notes: [], claim: 'One verdict.',
    };
    const gateJson = path.join(dir, 'gate.json');
    fs.writeFileSync(gateJson, JSON.stringify(verdict));
    const failure = path.join(dir, 'gate-failure');
    fs.writeFileSync(failure, 'mirofy gate exited 2: mirofy-gate.json: unknown check "tests-skiped" <img src=x>\nsecond line\n');

    const judged = pr('--gate', gateJson, '--gate-failure', failure);
    const lines = judged.split('\n');
    assert.equal(lines[0], PR_REPORT_MARKER);
    assert.match(lines[1], /^## \u2717 Gate: block$/);
    assert.ok(judged.indexOf('Gate: block') < judged.indexOf('## Mirofy architecture report'));
    assert.match(judged, /test-skipped/);
    assert.doesNotMatch(judged, /<!-- mirofy:gate -->/, 'a second marker the fork-safe sanitiser would show as text');
    assert.match(judged, /only with `fail-on: gate-block`/);

    const missing = pr('--gate', path.join(dir, 'no-gate.json'), '--gate-failure', failure);
    assert.match(missing, /^<!-- mirofy:pr-report -->\n## \? Gate: not run\n/);
    assert.match(missing, /The gate gave no verdict: mirofy gate exited 2: mirofy-gate\.json: unknown check/);
    assert.doesNotMatch(missing, /<img/, 'the reason is rendered as text');
    assert.doesNotMatch(missing, /second line/);
    assert.match(missing, /This is not a pass/);
    const rest = (markdown) => markdown.slice(markdown.indexOf('## Mirofy architecture report'));
    assert.equal(rest(missing), rest(judged), 'the rest of the comment changed with the gate');

    // No failure file: the section still says there is no verdict.
    assert.match(pr('--gate', path.join(dir, 'no-gate.json')), /The gate gave no verdict: the gate step wrote no verdict/);
    // Without --gate the report is what it was.
    const without = pr();
    assert.ok(without.startsWith(`${PR_REPORT_MARKER}\n## Mirofy architecture report`));
    assert.doesNotMatch(without, /Gate/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
