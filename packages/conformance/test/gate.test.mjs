// The gate's verdict, pure: every check at the level the policy gives it,
// joined into pass, block or unproven, and the views of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GATE_CLAIM, VERDICTS, assembleGate, fixFor, policyWords, verdictLine } from '../../explain/src/gate.mjs';
import { gateJson, gateMarkdown, gateSarif, gateText, gateFailures } from '../../explain/src/gate-view.mjs';
import { GATE_CHECKS, POLICY_FILE, readPolicy } from '../../explain/src/gate-policy.mjs';

const BASE = 'b'.repeat(40);
const change = { mode: 'range', base: { ref: 'main', sha: BASE }, head: { ref: 'feature', sha: 'h'.repeat(40) } };
const check = (id, items = [], extra = {}) => ({ id, checked: true, applicable: true, reason: null, items, ...extra });
const skip = { path: 'src/a.test.ts', line: 14, side: 'head', matched: 'it.skip(', text: "it.skip('adds', () => {", cite: 'src/a.test.ts:14@h' };

/** @param {any[]} checks @param {{policy?: any, allowGateChanges?: boolean, warnings?: string[]}} [options] @returns {any} */
const gate = (checks, { policy = {}, allowGateChanges = false, warnings = [] } = {}) => {
  const text = JSON.stringify(policy, null, 2);
  const read = readPolicy(text, POLICY_FILE);
  return assembleGate({
    policy: read.policy, policyLines: read.lines, change, checks, warnings, allowGateChanges,
    policySource: { source: 'base', path: POLICY_FILE, revision: BASE },
  });
};

test('a block-level check that found something blocks, citing the policy line and the fix', () => {
  const out = gate([check('test-skipped', [skip]), check('many-files')], { policy: { block: ['test-skipped'], warn: ['many-files'] } });
  assert.equal(out.kind, 'gate');
  assert.equal(out.verdict, 'block');
  assert.deepEqual(VERDICTS, ['pass', 'block', 'unproven']);
  assert.equal(out.reasons.length, 1);
  const [reason] = out.reasons;
  assert.equal(reason.id, 'test-skipped');
  assert.equal(reason.fix, 'Fix the test instead of skipping it, or add an allow entry with a reason.');
  assert.equal(reason.policyLine, 'mirofy-gate.json:3');
  assert.equal(reason.items[0].cite, 'src/a.test.ts:14@h');
  assert.equal(out.checks.find((entry) => entry.id === 'test-skipped').level, 'block');
  assert.equal(out.claim, GATE_CLAIM);
  assert.match(verdictLine(out), /^BLOCK {2}1 reason · 0 warnings · policy mirofy-gate\.json@bbbbbbb$/);
});

test('a block-level check that could not read its input is unproven, with the reason', () => {
  const out = gate([check('assertions-removed', [], { checked: false, reason: 'could not read src/big.js: patch over 5 MB' })]);
  assert.equal(out.verdict, 'unproven');
  assert.deepEqual(out.unproven.map((entry) => [entry.id, entry.reason]), [['assertions-removed', 'could not read src/big.js: patch over 5 MB']]);
  assert.match(verdictLine(out), /^UNPROVEN {2}1 unproven/);
});

test('a check with no input by design is not applicable, and passes', () => {
  const out = gate([check('rule-violation', [], { applicable: false, reason: 'no rule file' }), check('test-skipped')]);
  assert.equal(out.verdict, 'pass');
  assert.deepEqual(out.notApplicable, [{ id: 'rule-violation', level: 'block', reason: 'no rule file' }]);
  assert.deepEqual(out.unproven, []);
  assert.match(verdictLine(out), /^PASS {2}0 reasons/);
});

test('warn-level findings are listed under a pass and never change it', () => {
  const out = gate([check('many-files', [{ path: 'a.js' }]), check('ci-edited', [{ path: '.github/workflows/ci.yml' }])]);
  assert.equal(out.verdict, 'pass');
  assert.deepEqual(out.warnings.map((entry) => entry.id), ['many-files', 'ci-edited']);
  assert.match(verdictLine(out), /^PASS {2}0 reasons · 2 warnings/);
  // A warn-level check that could not read is listed, and is not unproven.
  const unread = gate([check('ci-edited', [], { checked: false, reason: 'x' })]);
  assert.equal(unread.verdict, 'pass');
  assert.deepEqual(unread.notChecked, [{ id: 'ci-edited', reason: 'x' }]);
});

test('an allowed item does not block, and is listed with its because', () => {
  const policy = { allow: [{ check: 'test-skipped', path: 'src/**', because: 'flaky upstream, tracked in #12' }] };
  const out = gate([check('test-skipped', [skip])], { policy });
  assert.equal(out.verdict, 'pass');
  assert.deepEqual(out.reasons, []);
  assert.equal(out.allowedItems.length, 1);
  assert.equal(out.allowedItems[0].items[0].because, 'flaky upstream, tracked in #12');
  assert.match(out.allowedItems[0].items[0].policyLine, /^mirofy-gate\.json:\d+$/);
  // Allowing an item never makes a check that could not read pass.
  const unread = gate([check('test-skipped', [skip], { checked: false, reason: 'unread' })], { policy });
  assert.equal(unread.verdict, 'unproven');
});

test('gate-edited blocks unless the run allows gate changes', () => {
  const item = { path: 'mirofy-gate.json', detail: 'the change edits the policy file' };
  const off = { off: GATE_CHECKS.filter((id) => id !== 'gate-edited') };
  assert.equal(gate([check('gate-edited', [item])], { policy: off }).verdict, 'block');
  const allowedRun = gate([check('gate-edited', [item])], { policy: off, allowGateChanges: true });
  assert.equal(allowedRun.verdict, 'pass');
  assert.equal(allowedRun.allowedItems[0].items[0].because, 'the run passed --allow-gate-changes');
  // An allow entry cannot name it; a `**` entry for another check leaves it blocking.
  assert.equal(gate([check('gate-edited', [item])], { policy: { allow: [{ check: 'many-files', path: '**', because: 'x' }] } }).verdict, 'block');
});

test('an off check is reported and judges nothing', () => {
  const out = gate([check('many-files', [{ path: 'a' }], { checked: false, reason: 'x' })], { policy: { off: ['many-files'] } });
  assert.equal(out.verdict, 'pass');
  assert.equal(out.checks[0].level, 'off');
  assert.deepEqual([out.warnings, out.notChecked, out.notApplicable], [[], [], []]);
});

test('fix hints fill in the item and the policy', () => {
  assert.equal(fixFor('package-lookalike', { target: 'react' }), 'Check the name: it looks like react.');
  assert.equal(fixFor('package-brand-new', { days: 3 }), 'First published 3 days ago: confirm it is the package you meant.');
  assert.equal(fixFor('protected-path', { because: 'CI runs with secrets.' }), 'This path needs a maintainer: CI runs with secrets');
  assert.equal(fixFor('linked-issue-missing', null, {}), 'The policy asks for this: require.linkedIssue.');
  assert.equal(fixFor('disclosure-missing', null, { require: { disclosure: { because: 'Say if a coding agent wrote it.' } } }),
    'The policy asks for this: Say if a coding agent wrote it.');
  assert.equal(policyWords({ source: 'default', path: null, revision: null }), 'policy default');
  assert.equal(policyWords({ source: 'head (base has none)', path: 'mirofy-gate.json', revision: 'working tree' }),
    'policy mirofy-gate.json (working tree)');
});

test('the views: text leads with the verdict line, JSON parses, Markdown and SARIF are inert', () => {
  const hostile = { ...skip, path: 'src/\u202Eevil.test.ts', text: 'it.skip(`<img src=x>`)' };
  const out = gate([check('test-skipped', [hostile]), check('rule-violation', [], { applicable: false, reason: 'no rule file' })],
    { warnings: ['the pull-request text was cut at 64 KB'] });
  const text = gateText(out);
  assert.equal(text.split('\n')[0], verdictLine(out));
  assert.doesNotMatch(text, /\u202E/);
  assert.match(text, /not applicable: rule-violation \(no rule file\)/);
  assert.match(text, /cut at 64 KB/);
  const json = JSON.parse(gateJson(out));
  assert.equal(json.kind, 'gate');
  assert.doesNotMatch(gateJson(out), /\u202E/);
  const markdown = gateMarkdown(out);
  assert.match(markdown, /^<!-- mirofy:gate -->/);
  assert.doesNotMatch(markdown, /<img/);
  assert.doesNotMatch(markdown, /\u202E/);
  const sarif = JSON.parse(gateSarif(out));
  assert.equal(sarif.version, '2.1.0');
  const [result] = sarif.runs[0].results;
  assert.equal(result.ruleId, 'test-skipped');
  assert.equal(result.level, 'error');
  assert.equal(result.locations[0].physicalLocation.region.startLine, 14);
  assert.equal(sarif.runs[0].properties.verdict, 'block');
});

test('--ci fails a block, and an unproven verdict unless allowed', () => {
  assert.deepEqual(gateFailures(gate([check('test-skipped')])), []);
  assert.equal(gateFailures(gate([check('test-skipped', [skip])])).length, 1);
  const unproven = gate([check('test-skipped', [], { checked: false, reason: 'unread' })]);
  assert.equal(gateFailures(unproven).length, 1);
  assert.deepEqual(gateFailures(unproven, { allowUnproven: true }), []);
});

test('the card page: every gate string in all 12 locales, Arabic right to left, repository text escaped', async () => {
  const { catalogKeys, translateMessage, SUPPORTED_LOCALES } = await import('../../core/renderers/shared/i18n.mjs');
  const { renderGateHtml } = await import('../../core/gate/gate-view.mjs');
  const keys = catalogKeys().filter((key) => key.startsWith('gate.'));
  assert.ok(keys.length >= 15, `${keys.length} gate keys`);
  for (const key of keys) {
    for (const locale of SUPPORTED_LOCALES) assert.ok(translateMessage(locale, key).trim().length > 0, `${key} in ${locale}`);
    if (['gate.claim', 'gate.page.title', 'gate.section.reasons'].includes(key)) {
      for (const locale of SUPPORTED_LOCALES.filter((entry) => entry !== 'en')) assert.notEqual(translateMessage(locale, key), translateMessage('en', key));
    }
  }
  assert.equal(translateMessage('en', 'gate.claim'), GATE_CLAIM, 'the English claim is the verdict claim');
  const hostile = { ...skip, path: 'src/<b>x.test.ts', cite: 'src/<b>x.test.ts:14@h', text: '"><img src=x onerror=1>\u202E' };
  const out = gate([check('test-skipped', [hostile])], { policy: { allow: [] } });
  const html = renderGateHtml({ gate: out, title: '<repo>', locale: 'ar', theme: 'dark' });
  assert.match(html, /<html lang="ar" dir="rtl" data-theme="dark">/);
  assert.match(html, /data-verdict="block"/);
  assert.ok(html.includes(translateMessage('ar', 'gate.verdict.block')));
  assert.doesNotMatch(html, /<img|<b>|<repo>/);
  assert.doesNotMatch(html, /\u202E/);
  assert.match(html, /\\u\{202E\}/);
  assert.match(html, /<code dir="ltr">/);
});

test('fix hints keep replacement patterns in repository text as they are', () => {
  assert.equal(fixFor('package-lookalike', { target: "$&$'x" }), "Check the name: it looks like $&$'x.");
  assert.equal(fixFor('protected-path', { because: 'keep $` and $1' }), 'This path needs a maintainer: keep $` and $1');
});

test('the first line counts what was not applicable, and the JSON says what warnings and notes hold', () => {
  const out = gate([check('rule-violation', [], { applicable: false, reason: 'no rule file' })]);
  assert.match(verdictLine(out), /^PASS {2}0 reasons · 0 warnings · policy mirofy-gate\.json@bbbbbbb · 1 not applicable$/);
  assert.match(out.legend.warnings, /warn-level findings/);
  assert.match(out.legend.notes, /strings/);
});
