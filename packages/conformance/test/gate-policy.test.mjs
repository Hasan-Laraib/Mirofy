// The gate's policy: which checks block or warn, what is protected, what a
// pull request must say, and the draft `gate init` makes from the
// repository's own contributing text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_POLICY, GATE_CHECKS, POLICY_FILE, PolicyError, allowed, bodyChecks, draftPolicy, levelOf, protectedPaths, readPolicy,
} from '../../explain/src/gate-policy.mjs';

/** @returns {any} */
const read = (value) => readPolicy(typeof value === 'string' ? value : JSON.stringify(value), POLICY_FILE);
const refuses = (value, pattern) => assert.throws(() => read(value), (error) => {
  assert.ok(error instanceof PolicyError);
  assert.equal(error.exitCode, 2);
  assert.match(error.message, pattern);
  return true;
});
const disclosure = (pattern, extra = {}) => ({ require: { disclosure: { pattern, because: 'asked', ...extra } } });

test('the default policy puts every check at one level, and protects nothing', () => {
  assert.equal(POLICY_FILE, 'mirofy-gate.json');
  assert.equal(GATE_CHECKS.length, 23);
  assert.ok(Object.isFrozen(GATE_CHECKS));
  assert.deepEqual([...DEFAULT_POLICY.block, ...DEFAULT_POLICY.warn].sort(), [...GATE_CHECKS].sort());
  // checks-silenced and autorun-added fired on more than 5% of the replayed merges (docs/gate-replay.md).
  assert.deepEqual([...DEFAULT_POLICY.warn], ['many-files', 'ci-edited', 'new-packages', 'package-brand-new',
    'checks-silenced', 'autorun-added', 'tests-missing', 'linked-issue-missing', 'disclosure-missing']);
  assert.deepEqual([...DEFAULT_POLICY.block], ['tests-deleted', 'test-skipped', 'assertions-removed', 'ci-loosened',
    'scripts-loosened', 'config-loosened', 'package-not-found', 'package-lookalike', 'package-not-locked',
    'hidden-unicode-added', 'protected-path', 'rule-violation', 'claim-contradicted', 'gate-edited']);
  assert.deepEqual([...DEFAULT_POLICY.protect], []);
  assert.deepEqual({ ...DEFAULT_POLICY.require }, { linkedIssue: false, disclosure: null, testsWithSource: false });
  assert.deepEqual([...DEFAULT_POLICY.allow], []);
  assert.deepEqual(globalThis.structuredClone(DEFAULT_POLICY.guard), { failClosed: false, shellCommands: true,
    deny: ['test-skipped', 'checks-silenced', 'ci-loosened', 'scripts-loosened', 'config-loosened',
      'autorun-added', 'hidden-unicode-added', 'protected-path', 'package-lookalike', 'tests-deleted'] });
  assert.equal(levelOf(DEFAULT_POLICY, 'test-skipped'), 'block');
  assert.equal(levelOf(DEFAULT_POLICY, 'many-files'), 'warn');
});

test('no policy file means the default, as a copy that can be changed', () => {
  const out = /** @type {any} */ (readPolicy(null, POLICY_FILE));
  assert.equal(out.source, 'default');
  assert.equal(out.lines.size, 0);
  assert.deepEqual(out.policy, globalThis.structuredClone(DEFAULT_POLICY));
  out.policy.block.push('x');
  assert.ok(!DEFAULT_POLICY.block.includes('x'));
});

test('an id the file names takes that level; every other id keeps its default level', () => {
  const { policy, source } = read({ version: 1, block: ['checks-silenced'] });
  assert.equal(source, 'file');
  assert.equal(levelOf(policy, 'checks-silenced'), 'block');
  // Naming one check at block switches no default check off.
  assert.equal(levelOf(policy, 'test-skipped'), 'block');
  assert.equal(levelOf(policy, 'autorun-added'), 'warn');
  assert.equal(levelOf(policy, 'many-files'), 'warn');
  assert.ok(!policy.warn.includes('checks-silenced'));
  assert.deepEqual([...policy.block, ...policy.warn].sort(), [...GATE_CHECKS].sort());
  assert.equal(levelOf(read({ block: [], warn: [] }).policy, 'test-skipped'), 'block');
  assert.equal(levelOf(read({ block: [], warn: [] }).policy, 'gate-edited'), 'block');
  assert.equal(levelOf(read({ warn: ['test-skipped'] }).policy, 'test-skipped'), 'warn');
});

test('off switches a check off; gate-edited can be neither off nor warn', () => {
  const { policy } = read({ off: ['many-files', 'test-skipped'] });
  assert.equal(levelOf(policy, 'many-files'), 'off');
  assert.equal(levelOf(policy, 'test-skipped'), 'off');
  assert.equal(levelOf(policy, 'ci-edited'), 'warn');
  assert.deepEqual(policy.off, ['many-files', 'test-skipped']);
  assert.ok(!policy.block.includes('test-skipped') && !policy.warn.includes('many-files'));
  assert.equal(levelOf(read({ block: ['gate-edited'] }).policy, 'gate-edited'), 'block');
  refuses({ warn: ['gate-edited'] }, /"gate-edited" cannot be in warn/);
  refuses({ off: ['gate-edited'] }, /"gate-edited" cannot be in off/);
  refuses({ off: ['nope'] }, /unknown check "nope"/);
  refuses({ off: 'many-files' }, /off must be a list/);
  refuses({ warn: ['many-files'], off: ['many-files'] }, /"many-files" is in both warn and off/);
  refuses({ block: ['many-files'], off: ['many-files'] }, /"many-files" is in both block and off/);
  assert.deepEqual([...read('{\n  "off": [\n    "many-files"\n  ]\n}').lines], [['off:many-files', 3]]);
});

test('a list the file leaves out keeps its default, without the ids the other lists name', () => {
  const { policy } = read({ block: ['many-files'], require: { linkedIssue: true } });
  assert.equal(levelOf(policy, 'many-files'), 'block');
  assert.equal(levelOf(policy, 'ci-edited'), 'warn');
  assert.deepEqual(policy.require, { linkedIssue: true, disclosure: null, testsWithSource: false });
  assert.equal(levelOf(read({}).policy, 'test-skipped'), 'block');
});

test('a typo is refused and named, never read as a check that is off', () => {
  refuses('{', /mirofy-gate\.json: not valid JSON/);
  refuses('[]', /must be a JSON object/);
  refuses({ block: ['test-skiped'] }, /unknown check "test-skiped"/);
  refuses({ warn: ['nope'] }, /unknown check "nope"/);
  refuses({ block: ['ci-edited'], warn: ['ci-edited'] }, /"ci-edited" is in both block and warn/);
  refuses({ blok: [] }, /unknown key "blok"/);
  refuses({ version: 2 }, /version/);
  refuses({ block: 'ci-edited' }, /block must be a list/);
  refuses({ protect: [{ path: 'a/**' }] }, /protect\[0\].*because/);
  refuses({ protect: [{ because: 'x' }] }, /protect\[0\].*path/);
  refuses({ allow: [{ check: 'test-skipped', path: 'a' }] }, /allow\[0\].*because/);
  refuses({ allow: [{ check: 'test-skipped', because: 'x' }] }, /allow\[0\].*path/);
  refuses({ allow: [{ check: 'test-skiped', path: 'a', because: 'x' }] }, /unknown check "test-skiped"/);
  refuses({ allow: [{ check: 'gate-edited', path: '**', because: 'x' }] }, /allow-gate-changes/);
  refuses({ protect: [{ path: 'a'.repeat(600), because: 'x' }] }, /protect\[0\]/);
  refuses({ require: { linkedIssue: 'yes' } }, /require\.linkedIssue/);
  refuses({ require: { linkedIsue: true } }, /unknown key "require\.linkedIsue"/);
  refuses({ guard: { shellCommands: 1 } }, /guard\.shellCommands/);
  refuses({ guard: { deny: 'checks-silenced' } }, /guard\.deny must be a list/);
  refuses({ guard: { deny: ['checks-silence'] } }, /unknown check "checks-silence"/);
  // The guard reads no registry in this version, so the policy cannot ask it to.
  refuses({ guard: { registry: true } }, /unknown key "guard\.registry"/);
});

test('a byte order mark is not part of the policy', () => {
  assert.equal(levelOf(read('\uFEFF{"block":["ci-edited"]}').policy, 'ci-edited'), 'block');
});

test('a disclosure pattern that could stall the gate is refused, naming the rule', () => {
  for (const pattern of ['(a)\\1', '(?<x>a)\\k<x>', '(?<=a)b', '(?<!a)b', '(a+)+', '(a*)*', '((ab)+c)*', '(a|a)+', '(?:x\\d+){2,}',
    '(a?a)+', 'a'.repeat(201), '(', '']) {
    refuses(disclosure(pattern), /require\.disclosure/);
  }
  refuses(disclosure('ai', { flags: 'g' }), /require\.disclosure.*flags/);
  refuses({ require: { disclosure: { pattern: 'ai' } } }, /require\.disclosure.*because/);
  refuses({ require: { disclosure: 'ai' } }, /require\.disclosure/);
});

test('ordinary disclosure patterns are accepted', () => {
  for (const pattern of ['(generated|assisted|written) (by|with)|\\bai\\b|\\bagent\\b', '[(a+)+]', '\\(a+\\)+', '(?:ab)+c+', '(a+)?', '(?<tool>\\w+) helped', 'a'.repeat(200)]) {
    assert.equal(read(disclosure(pattern, { flags: 'i' })).policy.require.disclosure.pattern, pattern);
  }
});

test('each entry knows the line of the file that says it', () => {
  const { lines } = read('{\n  "block": ["ci-edited",\n    "test-skipped"],\n  "warn": ["many-files"]\n}');
  assert.deepEqual([...lines], [['block:ci-edited', 2], ['block:test-skipped', 3], ['warn:many-files', 4]]);
  const more = read([
    '{', ' "protect": [', '  {"path": "a/**", "because": "one \\"two\\" {"},', '  {', '   "path": "b", "because": "y"}', ' ],',
    ' "allow": [{"check": "test-skipped", "path": "c", "because": "z"}],', ' "require": {', '  "linkedIssue": true,',
    '  "testsWithSource": false', ' }', '}',
  ].join('\r\n')).lines;
  assert.deepEqual([...more], [['protect:0', 3], ['protect:1', 4], ['allow:0', 7], ['require.linkedIssue', 9], ['require.testsWithSource', 10]]);
});

test('allow exempts one check on matching paths, and says why', () => {
  const { policy } = read({ allow: [
    { check: 'checks-silenced', path: 'src/legacy/**', because: 'old code' },
    { check: 'test-skipped', path: 'test/*.js', because: 'flaky' },
  ] });
  assert.deepEqual(allowed(policy, 'checks-silenced', 'src/legacy/a/b.ts'), { because: 'old code', index: 0 });
  assert.deepEqual(allowed(policy, 'test-skipped', 'test/a.js'), { because: 'flaky', index: 1 });
  assert.equal(allowed(policy, 'test-skipped', 'test/deep/a.js'), null);
  assert.equal(allowed(policy, 'checks-silenced', 'src/new/a.ts'), null);
  assert.equal(allowed(policy, 'checks-silenced', null), null);
  assert.equal(allowed({ ...policy, allow: [{ check: 'gate-edited', path: '**', because: 'x' }] }, 'gate-edited', 'a'), null);
});

const change = (path, status = 'modified', from) => ({ status, path, ...(from ? { from } : {}) });
const requiring = (require) => read({ require }).policy;
const all = requiring({ linkedIssue: true, testsWithSource: true, disclosure: { pattern: 'assisted by', flags: 'i', because: 'AI_POLICY' } });
const byId = (checks) => Object.fromEntries(checks.map((check) => [check.id, check]));
const body = (text, policy = all, changes = [], testPatterns) => byId(bodyChecks({ policy, body: text, changes, testPatterns }));

test('the three requirement checks, in order, are not applicable unless the policy asks', () => {
  const out = bodyChecks({ policy: readPolicy(null, POLICY_FILE).policy, body: 'x', changes: [change('src/a.js')] });
  assert.deepEqual(out.map((check) => check.id), ['linked-issue-missing', 'disclosure-missing', 'tests-missing']);
  for (const check of out) {
    assert.deepEqual(check, { id: check.id, checked: true, applicable: false, reason: 'not required by the policy', items: [] });
  }
});

test('without pull-request text the two text checks are not applicable', () => {
  const out = byId(bodyChecks({ policy: all, body: null, changes: [change('src/a.js')] }));
  for (const id of ['linked-issue-missing', 'disclosure-missing']) {
    assert.deepEqual([out[id].applicable, out[id].reason, out[id].items], [false, 'no pull-request text given', []]);
  }
  assert.equal(out['tests-missing'].items.length, 1);
});

test('a linked issue is a number, another repository\'s number, or an issue address', () => {
  for (const text of ['Fixes #12', '#3', 'see octo/repo.js#4', 'https://github.com/o/r/issues/9']) {
    assert.deepEqual(body(text)['linked-issue-missing'].items, [], text);
  }
  for (const text of ['', 'fixes it', 'colour#123abc', 'https://github.com/o/r/pull/9', '<!-- Fixes #123 -->']) {
    const { items, applicable, checked } = body(text)['linked-issue-missing'];
    assert.equal(items.length, 1, text);
    assert.deepEqual([checked, applicable, items[0].path, items[0].line, 'cite' in items[0]], [true, true, null, null, false]);
  }
});

test('disclosure is matched against what the author wrote, not the template\'s comments', () => {
  assert.deepEqual(body('This was Assisted By a coding agent.')['disclosure-missing'].items, []);
  assert.equal(body('Nothing to say.')['disclosure-missing'].items.length, 1);
  assert.equal(body('<!-- Say if it was assisted by a tool -->')['disclosure-missing'].items.length, 1);
});

test('tests-missing names the source files changed when no test was added or changed', () => {
  const missing = (changes, testPatterns) => body('', all, changes, testPatterns)['tests-missing'].items.map((item) => item.path);
  assert.deepEqual(missing([change('src/b.py', 'added'), change('src/a.js'), change('README.md')]), ['src/a.js', 'src/b.py']);
  assert.deepEqual(missing([change('src/a.js'), change('test/a.test.js', 'added')]), []);
  assert.deepEqual(missing([change('src/a.js'), change('test/a.test.js', 'deleted')]), ['src/a.js']);
  assert.deepEqual(missing([change('README.md'), change('src/gone.js', 'deleted')]), []);
  assert.deepEqual(missing([change('src/a.js'), change('checks/a.js')], ['checks/**']), []);
  const [item] = body('', all, [change('src/a.js')])['tests-missing'].items;
  assert.deepEqual([item.line, item.cite], [null, 'src/a.js']);
});

test('a changed protected path is reported with its reason and entry', () => {
  const { policy } = read({ protect: [{ path: 'infra/**', because: 'production' }, { path: '**/*.pem', because: 'keys' }] });
  const out = protectedPaths({ policy, changes: [change('keys/a.pem', 'added'), change('src/a.js'), change('docs/x.tf', 'renamed', 'infra/x.tf')] });
  assert.deepEqual([out.id, out.checked, out.applicable, out.reason], ['protected-path', true, true, null]);
  assert.deepEqual(out.items, [
    { path: 'infra/x.tf', line: null, status: 'renamed', because: 'production', index: 0, cite: 'infra/x.tf' },
    { path: 'keys/a.pem', line: null, status: 'added', because: 'keys', index: 1, cite: 'keys/a.pem' },
  ]);
  const none = protectedPaths({ policy: readPolicy(null, POLICY_FILE).policy, changes: [change('a')] });
  assert.deepEqual([none.applicable, none.reason, none.items], [false, 'no protected paths in the policy', []]);
});

const draft = (path, ...rows) => draftPolicy([{ path, text: rows.join('\n') }]);

test('the draft cites the sentence that asked for a linked issue', () => {
  const { policy, drafted } = draft('CONTRIBUTING.md', '# Contributing', '', 'Thanks.', '', '## Pull requests', '',
    'Please link the related issue in your PR. Keep it small.');
  assert.equal(policy.require.linkedIssue, true);
  assert.deepEqual(drafted, [{ field: 'require.linkedIssue', from: 'CONTRIBUTING.md:7', sentence: 'Please link the related issue in your PR.' }]);
  assert.deepEqual(policy.drafted, [{ field: 'require.linkedIssue', from: 'CONTRIBUTING.md:7' }]);
  assert.deepEqual(policy.block, [...DEFAULT_POLICY.block]);
  assert.deepEqual(policy.protect, []);
});

test('each fixed phrasing drafts its requirement', () => {
  for (const text of ['Reference an issue.', 'OPEN AN ISSUE first.', 'link issue', 'Fixes #', '- `Closes #123`']) {
    assert.equal(draft('AGENTS.md', text).policy.require.linkedIssue, true, text);
  }
  for (const text of ['Disclose any AI use.', 'State whether an LLM helped.', 'Mention if code was generated.', 'You must **disclose** that an agent wrote it.']) {
    const { require } = draft('AI_POLICY.md', text).policy;
    assert.equal(require.disclosure?.flags, 'i', text);
    assert.equal(require.disclosure.pattern, '(generated|assisted|written) (by|with)|\\bai\\b|\\bagent\\b');
    assert.ok(require.disclosure.because.length > 0);
  }
  for (const text of ['Please include tests.', 'Add a unit test.', 'Write tests for new code.', 'Every change must have a test.']) {
    assert.equal(draft('.github/CONTRIBUTING.md', text).policy.require.testsWithSource, true, text);
  }
});

test('a sentence wrapped over lines is one sentence, cited where it starts', () => {
  const { drafted } = draft('.github/PULL_REQUEST_TEMPLATE.md', '<!--', 'Please link', 'the related issue', 'here.', '-->');
  assert.deepEqual(drafted, [{ field: 'require.linkedIssue', from: '.github/PULL_REQUEST_TEMPLATE.md:2', sentence: 'Please link the related issue here.' }]);
});

test('unrelated, negated, quoted-in-code and unlisted text drafts nothing', () => {
  const nothing = (path, ...rows) => {
    const out = draft(path, ...rows);
    assert.deepEqual(out.drafted, [], rows.join('/'));
    // The draft is the default, with no `off` list, since it switches nothing off.
    const { off, ...rest } = globalThis.structuredClone(DEFAULT_POLICY);
    assert.deepEqual(off, []);
    assert.deepEqual(out.policy, rest);
    assert.ok(!('off' in out.policy));
  };
  nothing('CONTRIBUTING.md', 'Be kind. Run the linter.', 'Browse the open issues.', 'We state our aims here.');
  nothing('CONTRIBUTING.md', 'For typos there is no need to open an issue.', 'You do not need to add tests for docs.');
  nothing('CONTRIBUTING.md', '```', 'git commit -m "fixes #1"', '```');
  nothing('CONTRIBUTING.md', '- Please link', '- the issue tracker');
  nothing('README.md', 'Please link the related issue.');
});

test('a note that workflows need review is suggested, never switched on', () => {
  const { policy, drafted } = draft('AGENTS.md', '# Rules', 'Changes to workflows need maintainer approval.');
  assert.deepEqual(policy.protect, []);
  assert.deepEqual(policy.$suggest, [{ protect: { path: '.github/workflows/**', because: 'Changes to workflows need maintainer approval.' }, from: 'AGENTS.md:2' }]);
  assert.equal(drafted[0].field, '$suggest.protect');
  assert.deepEqual(read(policy).policy.protect, []);
});

test('what the draft writes reads back, with the first sentence for each field', () => {
  const out = draftPolicy([
    { path: 'AGENTS.md', text: 'Include tests.' },
    { path: 'CONTRIBUTING.md', text: 'Fixes #\n\nDisclose AI use.\n\nAdd tests.' },
  ]);
  assert.deepEqual(out.drafted.map((entry) => [entry.field, entry.from]), [
    ['require.linkedIssue', 'CONTRIBUTING.md:1'], ['require.disclosure', 'CONTRIBUTING.md:3'], ['require.testsWithSource', 'CONTRIBUTING.md:5'],
  ]);
  const back = read(JSON.stringify(out.policy, null, 2));
  assert.deepEqual(back.policy.require, out.policy.require);
});

test('a pattern that backtracks too long is reported as not decided', () => {
  const policy = requiring({ disclosure: { pattern: 'a*a*a*b', because: 'x' } });
  const started = Date.now();
  const out = body('a'.repeat(20000), policy)['disclosure-missing'];
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(out, {
    id: 'disclosure-missing', checked: false, applicable: true,
    reason: 'the disclosure pattern took over 500 ms; not decided', items: [],
  });
});

test('a sentence against opening an issue, or inviting a bug report, drafts no linked issue', () => {
  for (const text of [
    'Do not open an issue for typos.', "Don't open an issue, send the change.", 'Don’t open issue reports here; never open an issue.',
    'Never open an issue for security reports.', 'Found a bug? Open an issue.', '## Found a bug?\n\nPlease open an issue.',
    'Have a question? Open an issue.', 'If you find a bug, open an issue.',
  ]) {
    assert.deepEqual(draft('CONTRIBUTING.md', ...text.split('\n')).drafted, [], text);
  }
  for (const text of ['Submitting a change? Open an issue first.', "Don't forget to open an issue.", 'Fixing a bug? Link the related issue.']) {
    assert.equal(draft('CONTRIBUTING.md', text).policy.require.linkedIssue, true, text);
  }
});

test('a bare "note" asks for no disclosure', () => {
  assert.deepEqual(draft('CONTRIBUTING.md', 'Note that generated files are committed.').drafted, []);
});

test('an unknown key in a protect or allow entry is refused', () => {
  refuses({ protect: [{ path: 'a', because: 'x', becuase: 'y' }] }, /unknown key "protect\[0\]\.becuase"/);
  refuses({ allow: [{ check: 'test-skipped', path: 'a', because: 'x', paths: 'b' }] }, /unknown key "allow\[0\]\.paths"/);
});

test('a comment that never closes hides nothing after its marker', () => {
  assert.deepEqual(body('x <!-- see\n\nFixes #1')['linked-issue-missing'].items, []);
  assert.deepEqual(body('<!-- a --> <!-- assisted by a tool')['disclosure-missing'].items, []);
  assert.equal(body('<!-- #1 --> <!--')['linked-issue-missing'].items.length, 1);
});

test('only an allow entry for every path exempts a pull-request-text check', () => {
  const { policy } = read({ allow: [
    { check: 'linked-issue-missing', path: 'docs/**', because: 'docs' },
    { check: 'linked-issue-missing', path: '**', because: 'no tracker' },
  ] });
  assert.deepEqual(allowed(policy, 'linked-issue-missing', null), { because: 'no tracker', index: 1 });
  assert.equal(allowed(policy, 'disclosure-missing', null), null);
});
