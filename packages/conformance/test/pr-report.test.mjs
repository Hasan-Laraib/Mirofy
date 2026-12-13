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
import { prReport, PR_REPORT_MARKER, MAX_BODY } from '../../explain/src/pr-report.mjs';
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
      const guard = step.indexOf('[ "$FAIL_ON" = "rule-violation" ] || exit 0');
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
