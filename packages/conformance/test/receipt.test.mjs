// Row 6.102. The change receipt: one artefact for one change -- the delta, the
// reach, the rules crossed and the claims, each cited at the head, and Proof
// run on a dangling snapshot -- with the user's checkout untouched.
// The fixture is built once by helpers/receipt-fixture.mjs; see it for the branches.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixtureEnv, makeReceiptFixture, MATH, MATH_IMPORTING_APP } from './helpers/receipt-fixture.mjs';
import { impactForRepository } from '../../explain/src/impact-repo.mjs';
import { ChangeSetError } from '../../explain/src/git-history.mjs';
import { applyBaseline, buildBaseline, fingerprintViolation, readBaseline } from '../../explain/src/baseline.mjs';
import { RECEIPT_CLAIM, assembleReceipt, parseRange, proofNotRunReason, proofVerdict, rulesCrossed } from '../../explain/src/receipt.mjs';
import { snapshotCommit } from '../../explain/src/git-history.mjs';
import { receiptForRepository } from '../../explain/src/receipt-repo.mjs';
import { RECEIPT_MARKER, RECEIPT_NO_COMMANDS, receiptFailures, renderReceiptMarkdown, renderReceiptText } from '../../explain/src/receipt-view.mjs';
import { MAX_BODY } from '../../explain/src/pr-report.mjs';
import { resolveShares } from '../../explain/src/proof.mjs';
import { MCP_MAX_IMPACT_FILES, TOOLS, handleMessage } from '../../mcp/src/server.mjs';
import { SUPPORTED_LOCALES, catalogKeys, escapeHtml, translateMessage } from '../../core/renderers/shared/i18n.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-receipt-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const { dir, refs } = await makeReceiptFixture(tmp);
const env = fixtureEnv(tmp);

const git = (cwd, args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let clones = 0;
/** A fresh clone of the fixture, checked out at main, with every file's times in the past (no racily clean entries). */
function cloneAtMain() {
  clones += 1;
  const target = path.join(tmp, `clone-${clones}`);
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', dir, target], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  return target;
}

/** Old file times, then one status, so the index is settled before anything is measured. */
function settle(cwd) {
  const past = new Date('2026-01-01T00:00:00Z');
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else fs.utimesSync(full, past, past);
    }
  };
  walk(cwd);
  git(cwd, ['status', '--porcelain']);
}

const write = (cwd, file, text) => {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
};

// The scratch this process makes is named with its pid; other test files
// running beside this one make their own and are not this test's business.
const scratchEntries = () => fs.readdirSync(os.tmpdir())
  .filter((name) => name.startsWith('mirofy-') && name.includes(`-${process.pid}-`)).sort();

/** Everything the receipt must leave as it found it. */
function checkoutState(cwd) {
  const status = git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  return {
    index: createHash('sha256').update(fs.readFileSync(path.join(cwd, '.git', 'index'))).digest('hex'),
    status,
    refs: git(cwd, ['for-each-ref']),
    worktrees: git(cwd, ['worktree', 'list', '--porcelain']),
    scratch: scratchEntries(),
  };
}

const relationship = (receipt, from, to) => receipt.delta.relationships.find((entry) => entry.from === from && entry.to === to);

test('[6.102] a receipt of a range carries the delta, the reach, the rules crossed and the claims, each cited at the head commit', async () => {
  const claims = [{ kind: 'imports', from: 'src/lib', to: 'src/app' }, { kind: 'no-cycle' }];
  const { receipt } = await receiptForRepository(dir, { range: 'main..feature', claims });
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.kind, 'change-receipt');
  assert.equal(receipt.change.mode, 'range');
  assert.equal(receipt.change.range, 'main..feature');
  assert.deepEqual(receipt.change.base, { ref: 'main', sha: refs.main });
  assert.equal(receipt.change.head.sha, refs.feature);
  assert.equal(receipt.change.head.kind, 'revision');
  assert.equal(relationship(receipt, 'src/lib', 'src/app')?.status, 'added', JSON.stringify(receipt.delta.relationships));
  assert.equal(receipt.delta.head.revision, refs.feature);
  assert.equal(receipt.delta.base.revision, refs.main);

  const { report } = await impactForRepository(dir, { base: 'main', head: 'feature' });
  assert.deepEqual(receipt.reach, report);

  assert.deepEqual(receipt.rules.crossed.map((entry) => entry.id), ['lib-is-a-leaf', 'no-cycles']);
  for (const entry of receipt.rules.crossed) {
    assert.equal(entry.base, 'pass', entry.id);
    assert.equal(entry.head, 'fail', entry.id);
    assert.ok(entry.violations.length > 0, entry.id);
  }
  assert.equal(receipt.rules.path, 'architecture-rules.json');
  assert.equal(receipt.rules.baseline, null);
  assert.deepEqual(receipt.rules.base, { passed: 2, failed: 0, unproven: 0, notEvaluable: 0 });
  assert.deepEqual(receipt.rules.head, { passed: 0, failed: 2, unproven: 0, notEvaluable: 0 });
  assert.deepEqual(receipt.rules.notes, []);

  assert.deepEqual(receipt.claims.results.map((result) => result.outcome), ['pass', 'fail']);
  assert.ok(receipt.claims.results[0].citations.some((citation) => citation.cite === `src/lib/math.js:1@${refs.feature}`),
    JSON.stringify(receipt.claims.results[0].citations));
  assert.equal(receipt.claims.revision, refs.feature);
  assert.equal(receipt.proof, null);

  const again = await receiptForRepository(dir, { range: 'main..feature', claims });
  assert.equal(JSON.stringify(again.receipt), JSON.stringify(receipt));
});

test('[6.102] the default receipt reads the working tree with untracked files and leaves the index, the tree and the refs untouched', async () => {
  const clone = cloneAtMain();
  write(clone, 'src/lib/math.js', 'export const add = (a, b) => b + a;\n');
  write(clone, 'src/app/extra.js', 'export const extra = 1;\n');
  write(clone, 'receipt.html', '<!doctype html><title>an earlier receipt</title>\n');
  settle(clone);
  const before = checkoutState(clone);

  const { receipt } = await receiptForRepository(clone, { ownOutputs: [path.join(clone, 'receipt.html')] });

  assert.deepEqual(checkoutState(clone), before);
  assert.equal(receipt.change.mode, 'working-tree');
  assert.equal(receipt.change.range, null);
  assert.deepEqual(receipt.change.base, { ref: 'HEAD', sha: refs.main });
  assert.deepEqual(receipt.change.head, { kind: 'working-tree', label: 'working-tree', sha: null });
  assert.ok(receipt.reach.changed.some((entry) => entry.path === 'src/app/extra.js' && entry.untracked === true), JSON.stringify(receipt.reach.changed));
  assert.ok(receipt.reach.changed.some((entry) => entry.path === 'src/lib/math.js' && !entry.untracked));
  assert.ok(!receipt.reach.changed.some((entry) => entry.path === 'receipt.html'), 'the previous receipt is not part of the change');
  assert.equal(receipt.change.files.untracked, 1);
  assert.equal(receipt.change.files.changed, 2);
  assert.equal(receipt.change.files.deleted, 0);
  assert.equal(receipt.delta.head.revision, 'working-tree');
});

test('[6.102] --staged reads only the index, and a staged edit and an unstaged one to the same file are told apart', async () => {
  const clone = cloneAtMain();
  write(clone, 'src/lib/math.js', MATH_IMPORTING_APP);
  git(clone, ['add', 'src/lib/math.js']);
  write(clone, 'src/lib/math.js', MATH);
  settle(clone);
  const before = checkoutState(clone);

  const staged = (await receiptForRepository(clone, { staged: true })).receipt;
  const tree = (await receiptForRepository(clone, {})).receipt;

  assert.deepEqual(checkoutState(clone), before);
  assert.equal(staged.change.mode, 'staged');
  assert.deepEqual(staged.change.head, { kind: 'index', label: 'index', sha: null });
  assert.equal(relationship(staged, 'src/lib', 'src/app')?.status, 'added');
  assert.deepEqual(staged.rules.crossed.map((entry) => entry.id), ['lib-is-a-leaf', 'no-cycles']);
  assert.equal(tree.change.mode, 'working-tree');
  assert.equal(relationship(tree, 'src/lib', 'src/app'), undefined, 'the working tree has no such relationship');
  assert.deepEqual(tree.rules.crossed, []);
});

test('[6.102] a baseline beside the rules marks a crossed rule\'s violation as known, and the receipt names the file it applied', async () => {
  const known = (await receiptForRepository(dir, { range: 'main..known' })).receipt;
  assert.deepEqual(known.rules.baseline, { path: 'architecture-baseline.json', source: 'default' });
  assert.deepEqual(known.rules.crossed.map((entry) => entry.id), ['lib-is-a-leaf', 'no-cycles']);
  for (const entry of known.rules.crossed) {
    assert.ok(entry.violations.length > 0, entry.id);
    for (const violation of entry.violations) assert.equal(violation.baselineState, 'unchanged', entry.id);
  }

  const none = (await receiptForRepository(dir, { range: 'main..known', baseline: false })).receipt;
  assert.equal(none.rules.baseline, null);
  for (const entry of none.rules.crossed) {
    for (const violation of entry.violations) assert.equal('baselineState' in violation, false, entry.id);
  }

  const file = path.join(tmp, 'given-baseline.json');
  fs.writeFileSync(file, git(dir, ['show', 'known:architecture-baseline.json']));
  const given = (await receiptForRepository(dir, { range: 'main..feature', baseline: file })).receipt;
  assert.equal(given.rules.baseline.source, 'given');
  for (const entry of given.rules.crossed) {
    for (const violation of entry.violations) assert.equal(violation.baselineState, 'unchanged', entry.id);
  }
});

test('[6.102] Proof runs the user\'s command on the base and on a snapshot of the working tree, never in the checkout, and the snapshot is a dangling commit', async () => {
  const clone = cloneAtMain();
  write(clone, 'src/app/extra.js', 'export const extra = 1;\n');
  settle(clone);
  const before = checkoutState(clone);

  const { receipt } = await receiptForRepository(clone, { prove: { command: 'node check-extra.mjs' } });

  const { proof } = receipt;
  assert.equal(proof.command, 'node check-extra.mjs');
  assert.deepEqual(proof.runs.map((run) => [run.state, run.outcome, run.snapshot]), [['base', 'pass', false], ['head', 'fail', true]]);
  assert.equal(proof.runs[0].sha, refs.main);
  assert.equal(proof.verdict, 'broken-by-change');
  const head = proof.runs[1].sha;
  assert.match(head, /^[0-9a-f]{40,64}$/);
  assert.equal(git(clone, ['cat-file', '-t', head]).trim(), 'commit');
  assert.equal(git(clone, ['for-each-ref', '--contains', head]), '', 'no ref names the snapshot');
  assert.ok(git(clone, ['ls-tree', '-r', '--name-only', head]).split('\n').includes('src/app/extra.js'), 'the snapshot holds the untracked file');
  assert.equal(fs.existsSync(path.join(clone, 'proof-ran.txt')), false, 'the command never ran in the checkout');
  assert.deepEqual(checkoutState(clone), before);

  const again = (await receiptForRepository(clone, { prove: { command: 'node check-extra.mjs' } })).receipt;
  assert.equal(again.proof.runs[1].sha, head, 'the same working tree gives the same snapshot');

  // An index mid-merge has no tree to snapshot: Proof is not-run, with the
  // reason, and the receipt is still written.
  const merging = cloneAtMain();
  git(merging, ['checkout', '-q', 'tidy']);
  assert.throws(() => git(merging, ['merge', '-q', '--no-edit', 'origin/feature']));
  settle(merging);
  const mid = checkoutState(merging);
  const unmerged = (await receiptForRepository(merging, { prove: { command: 'node check-extra.mjs' } })).receipt;
  assert.equal(unmerged.proof.verdict, 'not-run');
  assert.deepEqual(unmerged.proof.runs, []);
  assert.ok(unmerged.warnings.some((warning) => /Proof did not run: .*unmerged paths \(src\/lib\/math\.js\)/.test(warning)), JSON.stringify(unmerged.warnings));
  assert.equal(fs.existsSync(path.join(merging, 'proof-ran.txt')), false);
  assert.deepEqual(checkoutState(merging), mid);
});

test('[6.102] a range is base..head or base...head, and a bad range, staged with a range, or an unusable Proof setting is refused before anything is scanned', async () => {
  assert.deepEqual(parseRange('main..feature'), { base: 'main', head: 'feature' });
  assert.deepEqual(parseRange('main...feature'), { base: 'main', head: 'feature' });
  for (const bad of ['..feature', 'main..', 'main', '-x..y', 'a..b..c']) {
    assert.throws(() => parseRange(bad), (error) => error instanceof ChangeSetError, bad);
  }
  const before = scratchEntries();
  await assert.rejects(receiptForRepository(dir, { staged: true, range: 'main..feature' }), (error) => error instanceof ChangeSetError);
  await assert.rejects(receiptForRepository(dir, { range: 'main' }), (error) => error instanceof ChangeSetError);
  await assert.rejects(receiptForRepository(dir, { prove: { command: '' } }), (error) => error instanceof ChangeSetError);
  await assert.rejects(receiptForRepository(dir, { prove: { command: 'x', timeoutSeconds: 0 } }), (error) => error instanceof ChangeSetError);
  assert.deepEqual(scratchEntries(), before);
});

test('[6.102] a working tree with nothing changed is a receipt that says so, not an error', async () => {
  const clone = cloneAtMain();
  settle(clone);
  const { receipt } = await receiptForRepository(clone, {});
  assert.equal(receipt.change.files.changed, 0);
  assert.equal(receipt.reach.summary.changed, 0);
  for (const entry of [...receipt.delta.components, ...receipt.delta.relationships]) assert.equal(entry.status, 'unchanged', entry.id);
  assert.ok(receipt.delta.components.length > 0);
  assert.deepEqual(receipt.rules.crossed, []);
  assert.deepEqual(receipt.rules.improved, []);
});

const RULES_WITH = (extra) => `${JSON.stringify({ rules: [
  { id: 'lib-is-a-leaf', kind: 'forbid-dependency', from: 'src/lib', to: 'src/app' },
  { kind: 'no-cycles' },
  ...extra,
] }, null, 2)}\n`;

test('[6.102] a rule about a component the change adds is judged at the head only, and one about a component it removes is crossed because it no longer applies', async () => {
  const clone = cloneAtMain();
  write(clone, 'architecture-rules.json', RULES_WITH([
    { id: 'plugins-not-app', kind: 'forbid-dependency', from: 'src/plugins', to: 'src/app' },
    { id: 'server-not-app', kind: 'forbid-dependency', from: 'src/server', to: 'src/app' },
  ]));
  write(clone, 'src/plugins/p.js', "import { add } from '../lib/math.js';\nexport const p = add(1, 1);\n");
  fs.rmSync(path.join(clone, 'src/server/routes.js'));
  settle(clone);

  const { rules } = (await receiptForRepository(clone, {})).receipt;
  assert.equal(rules.total, 4);
  assert.deepEqual(rules.base, { passed: 3, failed: 0, unproven: 0, notEvaluable: 1 });
  assert.deepEqual(rules.head, { passed: 3, failed: 0, unproven: 0, notEvaluable: 1 });
  // Added: judged at the head, unchanged with a note, never improved.
  assert.ok(rules.unchanged.includes('plugins-not-app'));
  assert.ok(!rules.improved.some((entry) => entry.id === 'plugins-not-app'));
  const note = rules.notes.find((entry) => entry.id === 'plugins-not-app');
  assert.match(note?.note ?? '', /^src\/plugins matches nothing at the base, so this rule is judged at the head only: pass/);
  // Removed: crossed, so a gate stops on it.
  const removed = rules.crossed.find((entry) => entry.id === 'server-not-app');
  assert.deepEqual({ base: removed?.base, head: removed?.head, reason: removed?.reason, violations: removed?.violations },
    { base: 'pass', head: 'not-evaluable', reason: 'the rule no longer applies at the head: src/server matches nothing', violations: [] });

  // An added component that breaks the rule it is named in is crossed, with its violation.
  write(clone, 'src/plugins/p.js', "import { total } from '../app/main.js';\nexport const p = total;\n");
  const broken = (await receiptForRepository(clone, {})).receipt.rules;
  const added = broken.crossed.find((entry) => entry.id === 'plugins-not-app');
  assert.equal(added?.base, 'not-evaluable');
  assert.equal(added?.head, 'fail');
  assert.equal(added?.violations.length, 1);
  assert.match(added?.reason ?? '', /^src\/plugins matches nothing at the base, so this rule is judged at the head only, where it has 1 violation/);
});

test('[6.102] a rule the receipt cannot evaluate is refused naming it: an unknown kind, a missing limit, or a selector that matches nothing on either side', async () => {
  const clone = cloneAtMain();
  const refused = async (rule, pattern) => {
    write(clone, 'architecture-rules.json', RULES_WITH([rule]));
    await assert.rejects(receiptForRepository(clone, {}), (error) => error instanceof ChangeSetError && pattern.test(error.message), JSON.stringify(rule));
  };
  await refused({ id: 'typo', kind: 'forbid-dependency', from: 'src/lbi', to: 'src/app' }, /rule "typo".*"src\/lbi" matches no component at the base or at the head/);
  await refused({ id: 'misspelt', kind: 'forbid-dependancy', from: 'src/lib', to: 'src/app' }, /rule "misspelt" in architecture-rules\.json cannot be evaluated: .*unknown rule kind/);
  await refused({ id: 'fan', kind: 'max-fan-in', select: '*' }, /rule "fan" in architecture-rules\.json cannot be evaluated: .*numeric limit/);
  write(clone, 'architecture-rules.json', '{"rules": []}\n');
  await assert.rejects(receiptForRepository(clone, {}), (error) => error instanceof ChangeSetError && /has no rules/.test(error.message));
});

/** Every file under .git except the object store, by path. */
function gitDirFiles(cwd) {
  const out = [];
  const walk = (at, rel) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (next === 'objects') continue;
      if (entry.isDirectory()) walk(path.join(at, entry.name), next);
      else out.push(next);
    }
  };
  walk(path.join(cwd, '.git'), '');
  return out.sort();
}

test('[6.102] the Proof snapshot writes nothing beside the index with core.splitIndex on, leaves the receipt\'s own outputs out as literal paths, and names no scratch path when cleanup fails', async () => {
  const clone = cloneAtMain();
  git(clone, ['config', 'core.splitIndex', 'true']);
  git(clone, ['update-index', '--split-index']);
  write(clone, 'src/app/extra.js', 'export const extra = 1;\n');
  write(clone, 'receipt.html', '<!doctype html><title>an earlier receipt</title>\n');
  write(clone, 'r[ab].html', 'own output with glob characters in its name\n');
  write(clone, 'ra.html', 'a file the glob r[ab].html would match, and a literal path does not\n');
  settle(clone);
  const before = checkoutState(clone);
  const gitFiles = gitDirFiles(clone);
  assert.ok(gitFiles.some((file) => file.startsWith('sharedindex.')), 'the clone\'s index is split');

  const ownOutputs = [path.join(clone, 'receipt.html'), path.join(clone, 'r[ab].html')];
  const { receipt } = await receiptForRepository(clone, { prove: { command: 'node check-extra.mjs' }, ownOutputs });
  const head = receipt.proof.runs[1];
  assert.equal(head.snapshot, true);
  const tree = git(clone, ['ls-tree', '-r', '--name-only', head.sha]).split('\n');
  assert.ok(tree.includes('src/app/extra.js'));
  assert.ok(tree.includes('ra.html'), 'a literal exclusion does not widen to what its glob would match');
  assert.ok(!tree.includes('receipt.html') && !tree.includes('r[ab].html'), 'the receipt\'s own outputs are not in the snapshot');
  assert.deepEqual(gitDirFiles(clone), gitFiles, 'no sharedindex or other file appeared under .git');
  assert.deepEqual(checkoutState(clone), before);

  // A scratch directory that cannot be removed is a warning that names no path.
  const remove = fs.rmSync;
  const warnings = [];
  fs.rmSync = (target, options) => {
    if (String(target).includes(`mirofy-receipt-${process.pid}-`)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return remove(target, options);
  };
  try {
    snapshotCommit(clone, {}, warnings);
  } finally {
    fs.rmSync = remove;
  }
  for (const name of scratchEntries().filter((entry) => entry.startsWith(`mirofy-receipt-${process.pid}-`))) {
    fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /EBUSY/);
  assert.ok(!warnings[0].includes(os.tmpdir()) && !warnings[0].includes(fs.realpathSync.native(os.tmpdir())), warnings[0]);
  assert.doesNotMatch(warnings[0], /mirofy-receipt-\d+-/);
});

test('[6.102] the Proof verdict compares two completed runs only, and rules cross and improve in the order pass, unproven, fail', () => {
  const outcomes = ['pass', 'fail', 'timeout', 'setup-failed', 'skipped'];
  const completed = { 'pass/pass': 'pass', 'fail/pass': 'fixed', 'pass/fail': 'broken-by-change', 'fail/fail': 'failing-before-and-after' };
  for (const base of outcomes) {
    for (const head of outcomes) {
      const expected = completed[`${base}/${head}`] ?? 'not-run';
      assert.equal(proofVerdict({ outcome: base }, { outcome: head }), expected, `base ${base}, head ${head}`);
      const reason = proofNotRunReason({ outcome: base }, { outcome: head });
      if (expected === 'not-run') {
        for (const [side, outcome] of [['base', base], ['head', head]]) {
          if (outcome !== 'pass' && outcome !== 'fail') assert.match(reason, new RegExp(`the ${side} did not complete \\(${outcome}\\)`));
        }
      } else {
        assert.equal(reason, null);
      }
    }
  }
  assert.equal(proofVerdict({ outcome: 'pass' }, null), 'not-run');
  assert.match(proofNotRunReason({ outcome: 'pass' }, null), /the head was not run/);

  const violation = (fingerprint) => ({ fingerprint });
  const result = (id, outcome, fingerprints = []) => ({ id, kind: 'forbid-dependency', outcome, reason: outcome, violations: fingerprints.map(violation) });
  const pairs = [
    ['pass-pass', 'pass', [], 'pass', []],
    ['pass-unproven', 'pass', [], 'unproven', []],
    ['pass-fail', 'pass', [], 'fail', ['a']],
    ['unproven-fail', 'unproven', [], 'fail', ['b']],
    ['fail-unproven', 'fail', ['c'], 'unproven', []],
    ['unproven-pass', 'unproven', [], 'pass', []],
    ['fail-pass', 'fail', ['d'], 'pass', []],
    ['fail-same', 'fail', ['e'], 'fail', ['e']],
    ['fail-grown', 'fail', ['f'], 'fail', ['f', 'g']],
  ];
  const report = (side) => ({ total: pairs.length, results: pairs.map((pair) => (side === 'base'
    ? result(String(pair[0]), String(pair[1]), /** @type {string[]} */ (pair[2]))
    : result(String(pair[0]), String(pair[3]), /** @type {string[]} */ (pair[4])))) });
  const rules = rulesCrossed({ base: report('base'), head: report('head') });
  assert.deepEqual(rules.crossed.map((entry) => [entry.id, entry.violations.map((v) => v.fingerprint)]),
    [['pass-unproven', []], ['pass-fail', ['a']], ['unproven-fail', ['b']], ['fail-grown', ['g']]]);
  assert.deepEqual(rules.improved.map((entry) => entry.id), ['fail-unproven', 'unproven-pass', 'fail-pass']);
  assert.deepEqual(rules.unchanged, ['pass-pass', 'fail-same']);
  assert.deepEqual(rules.base, { passed: 3, failed: 4, unproven: 2, notEvaluable: 0 });
  assert.deepEqual(rules.head, { passed: 3, failed: 4, unproven: 2, notEvaluable: 0 });
});

test('[6.102] a rule about a component the change adds is crossed when the head does not show it holds, and stays unchanged with a note only when it passes there', () => {
  const absent = (id) => ({ id, kind: 'forbid-dependency', outcome: 'not-evaluable', selector: 'src/plugins', violations: [],
    reason: 'src/plugins matches no component at the base' });
  const base = { total: 3, results: [absent('added-pass'), absent('added-unproven'), absent('added-fail-bare')] };
  const head = { total: 3, results: [
    { id: 'added-pass', kind: 'forbid-dependency', outcome: 'pass', reason: 'No violation, over a complete scan.', violations: [] },
    { id: 'added-unproven', kind: 'forbid-dependency', outcome: 'unproven', reason: 'No violation found, but 1 file was not read.', violations: [] },
    { id: 'added-fail-bare', kind: 'forbid-dependency', outcome: 'fail', reason: 'fails with no violation listed', violations: [] },
  ] };
  const rules = rulesCrossed({ base, head, path: 'architecture-rules.json' });
  assert.deepEqual(rules.crossed.map((entry) => [entry.id, entry.base, entry.head]),
    [['added-unproven', 'not-evaluable', 'unproven'], ['added-fail-bare', 'not-evaluable', 'fail']]);
  assert.match(rules.crossed[0].reason, /^src\/plugins matches nothing at the base, so this rule is judged at the head only, where it is unproven/);
  assert.deepEqual(rules.unchanged, ['added-pass']);
  assert.deepEqual(rules.notes.map((entry) => entry.id), ['added-pass']);
  assert.deepEqual(rules.improved, []);

  // And the gate sees both: unproven unless --allow-unproven, a failure always.
  const receipt = assembleReceipt({ change: { mode: 'staged' }, delta: {}, reach: {}, rules });
  const failures = receiptFailures(receipt);
  assert.ok(failures.some((line) => line.includes('added-unproven')), JSON.stringify(failures));
  assert.ok(failures.some((line) => line.includes('added-fail-bare')), JSON.stringify(failures));
  assert.ok(!failures.some((line) => line.includes('added-pass')), JSON.stringify(failures));
  const allowed = receiptFailures(receipt, { allowUnproven: true });
  assert.ok(!allowed.some((line) => line.includes('added-unproven')), JSON.stringify(allowed));
  assert.ok(allowed.some((line) => line.includes('added-fail-bare')), JSON.stringify(allowed));
});

test('[6.102] the receipt\'s own output and a shared directory whose names start with two dots are still inside the repository', async () => {
  const clone = cloneAtMain();
  write(clone, '..x.html', '<!doctype html><title>an earlier receipt</title>\n');
  write(clone, 'src/app/extra.js', 'export const extra = 1;\n');
  fs.mkdirSync(path.join(clone, '..cache'));
  write(clone, '..cache/kept.txt', 'shared\n');
  settle(clone);
  const before = checkoutState(clone);

  const { receipt } = await receiptForRepository(clone, { prove: { command: 'node check-extra.mjs' }, ownOutputs: [path.join(clone, '..x.html')] });
  assert.ok(!receipt.reach.changed.some((entry) => entry.path === '..x.html'), JSON.stringify(receipt.reach.changed.map((entry) => entry.path)));
  assert.ok(receipt.reach.changed.some((entry) => entry.path === 'src/app/extra.js'));
  const tree = git(clone, ['ls-tree', '-r', '--name-only', receipt.proof.runs[1].sha]).split('\n');
  assert.ok(tree.includes('src/app/extra.js'));
  assert.ok(!tree.includes('..x.html'), 'the receipt\'s own output is not in the snapshot');
  assert.deepEqual(checkoutState(clone), before);

  assert.deepEqual(resolveShares(clone, ['..cache']).map((share) => share.rel), ['..cache']);
  assert.throws(() => resolveShares(clone, ['../outside']), (error) => error instanceof ChangeSetError && /outside the repository/.test(error.message));
});

test('[6.102] a baseline applied at the head leaves a rule about a removed component crossed as not-evaluable, and --ci stops on it', async () => {
  const clone = cloneAtMain();
  write(clone, 'architecture-rules.json', RULES_WITH([{ id: 'server-not-app', kind: 'forbid-dependency', from: 'src/server', to: 'src/app' }]));
  write(clone, 'architecture-baseline.json', git(dir, ['show', 'known:architecture-baseline.json']));
  fs.rmSync(path.join(clone, 'src/server/routes.js'));
  settle(clone);

  const { receipt } = await receiptForRepository(clone, {});
  const { rules } = receipt;
  assert.deepEqual(rules.baseline, { path: 'architecture-baseline.json', source: 'default' });
  assert.deepEqual(rules.head, { passed: 2, failed: 0, unproven: 0, notEvaluable: 1 });
  const removed = rules.crossed.find((entry) => entry.id === 'server-not-app');
  assert.deepEqual({ base: removed?.base, head: removed?.head, violations: removed?.violations },
    { base: 'pass', head: 'not-evaluable', violations: [] });
  for (const allowUnproven of [false, true]) {
    const failures = receiptFailures(receipt, { allowUnproven });
    assert.ok(failures.some((line) => line.includes('server-not-app') && /no longer applies/.test(line)), JSON.stringify(failures));
  }
});

// Review I1: a fingerprint names the pair or the component, not its size, so
// five more forbidden imports along a pair the base already broke were never
// "crossed", and --ci passed where `assert --baseline` fails.
test('[6.102] a violation that grows from the base to the head is crossed with its size at the base, and the gate stops on it as assert --baseline does', () => {
  const forbid = (imports) => {
    const violation = { from: 'src/ui', to: 'src/db', imports, sites: [{ path: 'src/ui/a.js', startLine: 1, endLine: 1 }] };
    return { ...violation, fingerprint: fingerprintViolation('ui-not-db', 'forbid-dependency', violation) };
  };
  const fan = (degree) => {
    const violation = { component: 'src/core', degree, limit: 5, sites: [] };
    return { ...violation, fingerprint: fingerprintViolation('core-fan', 'max-fan-out', violation) };
  };
  const result = (id, kind, violations) => ({ id, kind, outcome: violations.length ? 'fail' : 'pass', reason: 'as evaluated', violations });
  const report = (results) => ({ total: results.length, outstandingGaps: 0, results });
  // Each row: id, kind, the violations at the base, the violations at the head.
  const rows = [
    ['grown', 'forbid-dependency', [forbid(2)], [forbid(7)]],
    ['same', 'forbid-dependency', [forbid(2)], [forbid(2)]],
    ['shrunk', 'forbid-dependency', [forbid(7)], [forbid(2)]],
    ['fan-grown', 'max-fan-out', [fan(6)], [fan(9)]],
    ['fan-same', 'max-fan-out', [fan(6)], [fan(6)]],
  ];
  const base = report(rows.map(([id, kind, before]) => result(id, kind, before)));
  const head = report(rows.map(([id, kind, , after]) => result(id, kind, after)));
  const rules = rulesCrossed({ base, head });
  assert.deepEqual(rules.crossed.map((entry) => entry.id), ['grown', 'fan-grown']);
  assert.deepEqual(rules.crossed.map((entry) => entry.violations.map((v) => [v.imports ?? v.degree, v.baseImports ?? v.baseDegree])),
    [[[7, 2]], [[9, 6]]]);
  assert.match(rules.crossed[0].reason, /^1 violation\(s\) grew since the base/);
  assert.deepEqual(rules.unchanged, ['same', 'shrunk', 'fan-same']);
  assert.deepEqual(rules.improved, []);
  const text = renderReceiptText(assembleReceipt({ change: { mode: 'staged' }, delta: {}, reach: {}, rules }));
  assert.ok(text.includes('src/ui -> src/db (7 imports, 2 at the base)'), text);
  assert.ok(text.includes('src/core: 9 > 5 (6 at the base)'), text);

  // The review's probe: a baseline recording the base's 2 imports. assert --baseline
  // calls the 7 grown and fails; the receipt crosses the rule and its gate stops too.
  const probeBase = report([result('r', 'forbid-dependency', [{ ...forbid(2), fingerprint: fingerprintViolation('r', 'forbid-dependency', forbid(2)) }])]);
  const probeHead = report([result('r', 'forbid-dependency', [{ ...forbid(7), fingerprint: fingerprintViolation('r', 'forbid-dependency', forbid(7)) }])]);
  const baseline = readBaseline(buildBaseline(probeBase));
  const applied = applyBaseline(probeHead, baseline);
  assert.equal(applied.ok, false, 'assert --baseline fails on the grown violation');
  assert.equal(applied.results[0].violations[0].baselineState, 'updated');
  const probe = rulesCrossed({ base: probeBase, head: applied, baseline: { path: 'architecture-baseline.json', source: 'default' } });
  assert.deepEqual(probe.crossed.map((entry) => entry.id), ['r']);
  const failures = receiptFailures(assembleReceipt({ change: { mode: 'staged' }, delta: {}, reach: {}, rules: probe }));
  assert.equal(failures.length, 1, JSON.stringify(failures));
  assert.match(failures[0], /rule r crossed fail -> fail with 1 violation\(s\) no baseline accepts; first: src\/ui -> src\/db \(7 imports, 2 at the base\)/);
});

// Review I4: the change could switch off its own gate by deleting the rule
// file, dropping a rule, or writing its violations into the baseline applied
// at the head.
test('[6.102] a change that edits its own gate says so in every format, and the gate stops on a removed rule file, a removed rule or an edited baseline unless allowed', async () => {
  const gateOf = (receipt) => receipt.gateChanges.map((change) => [change.code, change.ci]);
  const failuresOf = (receipt, options) => receiptFailures(receipt, options).filter((line) => line.startsWith('gate: '));

  const deleted = cloneAtMain();
  fs.rmSync(path.join(deleted, 'architecture-rules.json'));
  settle(deleted);
  const noRules = (await receiptForRepository(deleted, {})).receipt;
  assert.equal(noRules.rules, null);
  assert.deepEqual(gateOf(noRules), [['rule-file-removed', true]]);
  assert.ok(noRules.warnings.some((warning) => /removes the rule file architecture-rules\.json/.test(warning)), JSON.stringify(noRules.warnings));
  assert.equal(failuresOf(noRules).length, 1);
  assert.match(failuresOf(noRules)[0], /--allow-gate-changes accepts it/);
  assert.deepEqual(failuresOf(noRules, { allowGateChanges: true }), []);
  // Every format carries it: JSON (the warnings), Markdown, and the text over MCP (warnings first).
  assert.match(renderReceiptMarkdown(noRules), /> \*\*Warning:\*\* the change removes the rule file/);

  const dropped = cloneAtMain();
  write(dropped, 'architecture-rules.json', `${JSON.stringify({ rules: [{ kind: 'no-cycles' }] }, null, 2)}\n`);
  settle(dropped);
  const fewer = (await receiptForRepository(dropped, {})).receipt;
  assert.deepEqual(gateOf(fewer), [['rule-file-changed', false], ['rules-removed', true]]);
  assert.match(failuresOf(fewer)[0], /removes 1 rule\(s\) from architecture-rules\.json: "lib-is-a-leaf"/);

  // An edit that keeps every rule is named, and does not stop the gate.
  const edited = cloneAtMain();
  write(edited, 'architecture-rules.json', RULES_WITH([{ id: 'server-not-lib', kind: 'forbid-dependency', from: 'src/server', to: 'src/lib' }]));
  settle(edited);
  const more = (await receiptForRepository(edited, {})).receipt;
  assert.deepEqual(gateOf(more), [['rule-file-changed', false]]);
  assert.deepEqual(failuresOf(more), []);
  assert.ok(more.warnings.some((warning) => /edits the rule file architecture-rules\.json/.test(warning)));

  // The change both breaks a rule and writes the violations into the baseline applied at the head.
  const excused = cloneAtMain();
  write(excused, 'src/lib/math.js', MATH_IMPORTING_APP);
  write(excused, 'architecture-baseline.json', git(dir, ['show', 'known:architecture-baseline.json']));
  settle(excused);
  const known = (await receiptForRepository(excused, {})).receipt;
  for (const entry of known.rules.crossed) for (const violation of entry.violations) assert.equal(violation.baselineState, 'unchanged');
  assert.deepEqual(gateOf(known), [['baseline-changed', true]]);
  assert.deepEqual(receiptFailures(known).length, 1, 'the gate change is the only reason');
  assert.match(failuresOf(known)[0], /adds the baseline architecture-baseline\.json that is applied at the head/);
  assert.deepEqual(receiptFailures(known, { allowGateChanges: true }), []);
  // A baseline from outside the change judges it instead: no gate change stops it, and the edit is still named.
  const outside = path.join(tmp, 'outside-baseline.json');
  fs.writeFileSync(outside, git(dir, ['show', 'known:architecture-baseline.json']));
  const judged = (await receiptForRepository(excused, { baseline: outside })).receipt;
  assert.deepEqual(gateOf(judged), [['baseline-in-change', false]]);
  assert.deepEqual(receiptFailures(judged), []);

  // Nothing about the gate changed: nothing is said.
  const plain = cloneAtMain();
  write(plain, 'src/app/extra.js', 'export const extra = 1;\n');
  settle(plain);
  assert.deepEqual((await receiptForRepository(plain, {})).receipt.gateChanges, []);
});

// Re-review N3, M-a and M-d: a --baseline naming a file the change edits is the
// change judging itself; a change that brings rules in with their baseline had
// no gate to switch off; and removing the applied baseline is a gate change.
test('[6.102] a --baseline inside the repository that the change touches gates as the default one does, adopting rules with their baseline only warns, and removing the applied baseline stops the gate', async () => {
  const gateOf = (receipt) => receipt.gateChanges.map((change) => [change.code, change.ci]);
  const gateFailures = (receipt) => receiptFailures(receipt).filter((line) => line.startsWith('gate: '));
  const knownBaseline = git(dir, ['show', 'known:architecture-baseline.json']);

  // The change breaks a rule and writes its violations into the baseline it then names with --baseline.
  const named = cloneAtMain();
  write(named, 'src/lib/math.js', MATH_IMPORTING_APP);
  write(named, 'architecture-baseline.json', knownBaseline);
  settle(named);
  const full = path.join(named, 'architecture-baseline.json');
  const spellings = [full, path.relative(process.cwd(), full)];
  if (process.platform === 'win32') spellings.push(full.toUpperCase());
  for (const spelling of spellings) {
    const receipt = (await receiptForRepository(named, { baseline: spelling })).receipt;
    assert.deepEqual(gateOf(receipt), [['baseline-changed', true]], spelling);
    const [change] = receipt.gateChanges;
    assert.match(change.message, /^the change adds the baseline architecture-baseline\.json, given by --baseline and applied at the head/);
    assert.doesNotMatch(change.message, /not applied/);
    assert.equal(gateFailures(receipt).length, 1, spelling);
  }
  // Another file in the repository, edited by the change, is the same.
  write(named, 'ci/accepted.json', knownBaseline);
  settle(named);
  const elsewhere = (await receiptForRepository(named, { baseline: path.join(named, 'ci', 'accepted.json') })).receipt;
  assert.deepEqual(gateOf(elsewhere), [['baseline-changed', true], ['baseline-in-change', false]]);
  // Printed as the repository names it, never as typed (re-review 2, M2).
  assert.deepEqual(elsewhere.rules.baseline, { path: 'ci/accepted.json', source: 'given' });
  for (const spelling of [named, named.split(path.sep).join('/')]) assert.ok(!renderReceiptMarkdown(elsewhere).includes(spelling), spelling);
  assert.match(elsewhere.gateChanges[0].message, /adds the baseline ci\/accepted\.json, given by --baseline and applied at the head/);
  assert.match(elsewhere.gateChanges[1].message, /adds the baseline architecture-baseline\.json; it is not applied at the head: --baseline ci\/accepted\.json is$/);
  // A baseline in the repository that the change leaves alone judges it like one from outside.
  const committed = cloneAtMain();
  write(committed, 'ci/accepted.json', knownBaseline);
  git(committed, ['add', 'ci/accepted.json']);
  git(committed, ['commit', '-q', '-m', 'accept']);
  write(committed, 'src/lib/math.js', MATH_IMPORTING_APP);
  settle(committed);
  const untouched = (await receiptForRepository(committed, { baseline: path.join(committed, 'ci', 'accepted.json') })).receipt;
  assert.deepEqual(untouched.gateChanges, []);
  assert.deepEqual(receiptFailures(untouched), []);
  // --no-baseline with an edited default baseline: said as it is.
  const none = (await receiptForRepository(named, { baseline: false })).receipt;
  assert.match(none.gateChanges.find((change) => change.code === 'baseline-in-change').message,
    /it is not applied at the head: --no-baseline/);

  // Adoption: the base has no rule file; the change adds the rules and the baseline written for them.
  const adopting = cloneAtMain();
  fs.rmSync(path.join(adopting, 'architecture-rules.json'));
  git(adopting, ['commit', '-q', '-a', '-m', 'no rules yet']);
  write(adopting, 'src/lib/math.js', MATH_IMPORTING_APP);
  git(adopting, ['commit', '-q', '-a', '-m', 'the violation exists already']);
  write(adopting, 'architecture-rules.json', git(dir, ['show', 'main:architecture-rules.json']));
  write(adopting, 'architecture-baseline.json', knownBaseline);
  settle(adopting);
  const adopted = (await receiptForRepository(adopting, {})).receipt;
  assert.deepEqual(gateOf(adopted), [['rule-file-added', false], ['baseline-adopted', false]]);
  assert.match(adopted.gateChanges[1].message, /adds the baseline architecture-baseline\.json with the rule file architecture-rules\.json, which the base did not have/);
  assert.deepEqual(receiptFailures(adopted), []);

  // Removing the applied baseline while the rules stay.
  const removing = cloneAtMain();
  git(removing, ['checkout', '-q', 'origin/known']);
  fs.rmSync(path.join(removing, 'architecture-baseline.json'));
  settle(removing);
  const removed = (await receiptForRepository(removing, {})).receipt;
  assert.deepEqual(gateOf(removed), [['baseline-changed', true]]);
  assert.match(removed.gateChanges[0].message, /^the change removes the baseline architecture-baseline\.json that the gate applied before it/);
  assert.equal(gateFailures(removed).length, 1);
  assert.equal(receiptFailures(removed, { allowGateChanges: true }).length, receiptFailures(removed).length - 1);
});

// Re-review 2, M3: run from a subdirectory with the rule file or the baseline
// at the repository's top, the gate read one working-tree file for both sides.
test('[6.102] a rule file or a --baseline inside the repository but outside the directory the receipt runs in is still part of the gate', async () => {
  const gateOf = (receipt) => receipt.gateChanges.map((change) => [change.code, change.ci]);
  const knownBaseline = git(dir, ['show', 'known:architecture-baseline.json']);

  const deleting = cloneAtMain();
  const rules = path.join(deleting, 'architecture-rules.json');
  fs.rmSync(rules);
  settle(deleting);
  const gone = (await receiptForRepository(path.join(deleting, 'src'), { rulesPath: rules })).receipt;
  assert.deepEqual(gateOf(gone), [['rule-file-removed', true]]);
  assert.match(gone.gateChanges[0].message, /removes the rule file \.\.\/architecture-rules\.json/);

  // Seen from src/, the components are lib and app: the rules at the top name them so.
  const editing = cloneAtMain();
  write(editing, 'architecture-rules.json', `${JSON.stringify({ rules: [{ id: 'lib-is-a-leaf', kind: 'forbid-dependency', from: 'lib', to: 'app' }] })}\n`);
  git(editing, ['commit', '-q', '-a', '-m', 'rules for src']);
  write(editing, 'src/lib/math.js', MATH_IMPORTING_APP);
  write(editing, 'ci/accepted.json', knownBaseline);
  settle(editing);
  const top = (file) => path.join(editing, file);
  const judged = (await receiptForRepository(path.join(editing, 'src'),
    { rulesPath: top('architecture-rules.json'), baseline: top('ci/accepted.json') })).receipt;
  assert.equal(judged.rules.path, '../architecture-rules.json');
  assert.deepEqual(judged.rules.baseline, { path: '../ci/accepted.json', source: 'given' });
  assert.deepEqual(gateOf(judged), [['baseline-changed', true]]);
  assert.match(judged.gateChanges[0].message, /^the change adds the baseline \.\.\/ci\/accepted\.json, given by --baseline and applied at the head/);
  const body = renderReceiptMarkdown(judged);
  for (const spelling of [editing, editing.split(path.sep).join('/')]) assert.ok(!body.includes(spelling), spelling);
});

// Review M1: a docs-only change with --prove "... {tests}" --ci exited 1, and
// the only way out, --allow-unproven, also relaxed every claim and rule.
test('[6.102] a head Proof run skipped because the change reaches no test does not stop the gate, while one skipped for a path the shell cannot take still does', () => {
  const run = (state, outcome, extra = {}) => ({ state, sha: 'a'.repeat(40), snapshot: state === 'head', outcome, exitCode: null,
    durationMs: 0, ran: false, command: 'node t.mjs {tests}', tail: ['why'], checkout: 'x', ...extra });
  const receiptWith = (head) => assembleReceipt({ change: { mode: 'working-tree' }, delta: {}, reach: {},
    proof: { command: 'node t.mjs {tests}', setup: null, share: [], timeoutSeconds: 600, testPatterns: [], verdict: 'not-run',
      runs: [run('base', 'skipped', { skip: 'no-tests' }), head] } });
  assert.deepEqual(receiptFailures(receiptWith(run('head', 'skipped', { skip: 'no-tests' }))), []);
  const unquotable = receiptFailures(receiptWith(run('head', 'skipped', { skip: 'unquotable' })));
  assert.equal(unquotable.length, 1);
  assert.match(unquotable[0], /gave no result at the head \(--allow-unproven accepts it\)/);
  // A receipt that does not say why a run was skipped is read as the worse case.
  assert.equal(receiptFailures(receiptWith(run('head', 'skipped'))).length, 1);
  const text = renderReceiptText(receiptWith(run('head', 'skipped', { skip: 'no-tests', tail: ['this state reaches no test files, so the command was not run'] })));
  assert.match(text, /head {2}a{12} {2}snapshot of the working tree {2}skipped\n {6}\| this state reaches no test files/);
});

// Review M2: the snapshot's work is synchronous, so its signal handlers could
// only run after `finally` removed them, and while installed they swallowed
// Ctrl-C's default exit.
test('[6.102] the Proof snapshot installs no signal handler, so an interrupt is never swallowed while git runs', () => {
  const clone = cloneAtMain();
  write(clone, 'src/app/extra.js', 'export const extra = 1;\n');
  const installed = [];
  const on = process.on;
  process.on = function spy(event, listener) {
    if (event === 'SIGINT' || event === 'SIGTERM') installed.push(event);
    return on.call(this, event, listener);
  };
  try {
    snapshotCommit(clone, {}, []);
  } finally {
    process.on = on;
  }
  assert.deepEqual(installed, []);
});

// Review M11: a test runner prints absolute paths, and the temporary checkout's
// path (on Windows, C:\Users\<name>\AppData\Local\Temp\...) went into a
// pull-request body.
test('[6.102] Proof output names the temporary checkout <checkout>, never its path, and Markdown shows the output of runs that did not pass', async () => {
  const clone = cloneAtMain();
  write(clone, 'where.mjs', "console.log(`cwd ${process.cwd()}`);\nconsole.log(`url ${import.meta.url}`);\nprocess.exit(1);\n");
  settle(clone);
  const { receipt } = await receiptForRepository(clone, { prove: { command: 'node where.mjs' } });
  const [baseRun, headRun] = receipt.proof.runs;
  assert.equal(headRun.outcome, 'fail');
  const scratch = [os.tmpdir(), fs.realpathSync(os.tmpdir()), fs.realpathSync.native(os.tmpdir())]
    .flatMap((dir) => [dir, dir.split(path.sep).join('/')]);
  for (const line of [...baseRun.tail, ...headRun.tail]) {
    for (const spelling of scratch) assert.ok(!line.toLowerCase().includes(spelling.toLowerCase()), `${line} names ${spelling}`);
  }
  assert.ok(headRun.tail.includes('cwd <checkout>'), JSON.stringify(headRun.tail));
  assert.ok(headRun.tail.some((line) => /^url file:\/\/\/?<checkout>\/where\.mjs$/.test(line)), JSON.stringify(headRun.tail));
  const markdown = renderReceiptMarkdown(receipt);
  assert.ok(markdown.includes('cwd &lt;checkout&gt;') || markdown.includes('cwd <checkout>'), markdown.slice(-1500));

  // A run that passed shows no output in the pull-request body, as in the text.
  const passing = { ...receipt, proof: { ...receipt.proof, runs: [{ ...baseRun, outcome: 'pass', exitCode: 0, tail: ['all 42 passed'] }, headRun] } };
  assert.ok(!renderReceiptMarkdown(passing).includes('all 42 passed'));
  assert.ok(!renderReceiptText(passing).includes('all 42 passed'));
});

// ---- Row 6.103: the command and the MCP tool ----

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../core/bin/mirofy.mjs');
/** `mirofy receipt ...` in `cwd`, with the fixture's git environment. */
function runReceipt(cwd, args, input = '') {
  return spawnSync(process.execPath, [cli, 'receipt', ...args], { cwd, env, encoding: 'utf8', input });
}
const claimsFile = (name, claims) => {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, JSON.stringify(claims));
  return file;
};

test('[6.103] mirofy receipt prints the change as text by default and as a pull-request description with --format markdown', async () => {
  const text = runReceipt(dir, ['--range', 'main..feature']);
  assert.equal(text.status, 0, text.stderr);
  assert.ok(text.stdout.includes('lib-is-a-leaf'), text.stdout);
  assert.ok(text.stdout.includes('src/lib/math.js:1@'), text.stdout);
  assert.ok(text.stdout.includes(RECEIPT_CLAIM), text.stdout);

  const markdown = runReceipt(dir, ['--range', 'main..feature', '--format', 'markdown']);
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.equal(markdown.stdout.split('\n')[0].trim(), RECEIPT_MARKER);
  for (const heading of ['### Architecture delta', '### Reach', '### Rules crossed']) assert.ok(markdown.stdout.includes(heading), heading);
  assert.ok(!markdown.stdout.includes('### Proof'));
  assert.ok(!markdown.stdout.includes('### Claims'));

  const claims = claimsFile('receipt-claims.json', [{ kind: 'imports', from: 'src/lib', to: 'src/app' }, { kind: 'no-cycle' }]);
  const withClaims = runReceipt(dir, ['--range', 'main..feature', '--format', 'markdown', '--claims', claims]);
  assert.equal(withClaims.status, 0, withClaims.stderr);
  assert.ok(withClaims.stdout.includes('### Claims'));
  assert.ok(withClaims.stdout.includes('✗ fail'), withClaims.stdout);
  // The same claims from stdin.
  const piped = runReceipt(dir, ['--range', 'main..feature', '--format', 'markdown', '--claims', '-'], fs.readFileSync(claims, 'utf8'));
  assert.equal(piped.stdout, withClaims.stdout);

  const json = runReceipt(dir, ['--range', 'main..feature', '--format', 'json']);
  assert.equal(json.status, 0, json.stderr);
  const { receipt } = await receiptForRepository(dir, { range: 'main..feature' });
  assert.deepEqual(JSON.parse(json.stdout), receipt);
});

test('[6.103] --ci exits 1 on a failed claim, a new rule violation or a failing Proof run at the head, and 0 when every check holds', () => {
  const tidy = runReceipt(dir, ['--range', 'main..tidy', '--ci']);
  assert.equal(tidy.status, 0, tidy.stderr);
  const feature = runReceipt(dir, ['--range', 'main..feature', '--ci']);
  assert.equal(feature.status, 1, feature.stderr);
  assert.match(feature.stderr, /lib-is-a-leaf/);
  // known accepts its violations in a baseline it adds itself: a gate change, allowed here
  // (see the --allow-gate-changes test); every other check holds.
  const known = runReceipt(dir, ['--range', 'main..known', '--ci', '--allow-gate-changes']);
  assert.equal(known.status, 0, known.stderr);

  const calls = claimsFile('receipt-calls.json', [{ kind: 'calls', from: 'src/app', to: 'src/lib' }]);
  const unproven = runReceipt(dir, ['--range', 'main..tidy', '--claims', calls, '--ci']);
  assert.equal(unproven.status, 1, unproven.stderr);
  assert.match(unproven.stderr, /calls:/);
  assert.equal(runReceipt(dir, ['--range', 'main..tidy', '--claims', calls, '--ci', '--allow-unproven']).status, 0);

  const clone = cloneAtMain();
  write(clone, 'src/app/extra.js', 'export const extra = 1;\n');
  settle(clone);
  const proved = runReceipt(clone, ['--prove', 'node check-extra.mjs', '--ci']);
  assert.equal(proved.status, 1, proved.stderr);
  assert.ok(proved.stderr.includes('mirofy receipt: --ci: Proof: node check-extra.mjs at the head: fail, exit code 1\n'), proved.stderr);

  // Without --ci the command reports and exits 0.
  assert.equal(runReceipt(dir, ['--range', 'main..feature']).status, 0);
  assert.equal(runReceipt(dir, ['--range', 'main..tidy', '--claims', calls]).status, 0);
  const reported = runReceipt(clone, ['--prove', 'node check-extra.mjs']);
  assert.equal(reported.status, 0, reported.stderr);
  assert.match(reported.stdout, /broken-by-change/);
});

/** A receipt far larger than any pull-request body, with a hostile claim id. */
async function hugeReceipt() {
  const claims = [{ kind: 'imports', from: 'src/lib', to: 'src/app' }, { kind: 'no-cycle' }];
  const big = JSON.parse(JSON.stringify((await receiptForRepository(dir, { range: 'main..feature', claims })).receipt));
  big.reach.changed = Array.from({ length: 5000 }, (_, at) => ({
    path: `src/generated/module-${String(at).padStart(4, '0')}/index.js`, status: 'added', component: 'src/generated', analysed: true, test: false,
  }));
  big.reach.summary.changed = 5000;
  big.change.files.changed = 5000;
  big.delta.components.push(...Array.from({ length: 300 }, (_, at) => ({
    id: `src/generated/module-${String(at).padStart(4, '0')}`, status: 'added', changes: [], base: null,
    head: { label: `module-${at}`, kind: 'module', evidence: [{ path: `src/generated/module-${at}/index.js`, line: 1, side: 'head',
      revision: refs.feature, ref: `src/generated/module-${at}/index.js:1@${refs.feature.slice(0, 12)}` }] },
  })));
  big.delta.summary.components.added += 300;
  big.claims.results[1].id = '`<script>x</script>`@org/team|';
  // What grows with the Markdown limit: crossed rules with long reasons, Proof's
  // output, warnings. At the first limit these alone are far over a body.
  const violation = (at) => ({ from: `src/generated/module-${at}`, to: 'src/app', imports: 1, fingerprint: `rule-${at} | forbid-dependency`,
    sites: [{ path: `src/generated/module-${at}/index.js`, startLine: 1, endLine: 1 }] });
  big.rules.crossed = Array.from({ length: 2000 }, (_, at) => ({ id: `rule-${String(at).padStart(4, '0')}`, kind: 'forbid-dependency',
    base: 'pass', head: 'fail', reason: `pass at the base, fail at the head. ${'a reason that goes on '.repeat(20)}`,
    violations: Array.from({ length: 12 }, () => violation(at)) }));
  big.rules.notes = Array.from({ length: 60 }, (_, at) => ({ id: `note-${at}`, note: 'judged at the head only' }));
  big.reach.gaps = Array.from({ length: 60 }, (_, at) => ({ kind: 'not-analysed', reason: `gap ${at}` }));
  big.delta.gaps = Array.from({ length: 60 }, (_, at) => ({ code: 'delta-gap', message: `delta gap ${at}` }));
  const tail = Array.from({ length: 40 }, (_, at) => `line ${at} ${'`'.repeat(5)} ${'x'.repeat(280)}`);
  big.proof = { command: 'npm test', setup: null, share: [], timeoutSeconds: 600, testPatterns: [], verdict: 'broken-by-change',
    runs: [{ state: 'base', sha: refs.main, snapshot: false, outcome: 'pass', exitCode: 0, durationMs: 1, ran: true, command: 'npm test', tail, checkout: 'x' },
      { state: 'head', sha: refs.feature, snapshot: false, outcome: 'fail', exitCode: 1, durationMs: 1, ran: true, command: 'npm test', tail, checkout: 'x' }] };
  big.warnings = Array.from({ length: 50 }, (_, at) => `warning ${at}: ${'w'.repeat(400)}`);
  return big;
}

test('[6.103] the markdown receipt fits a pull-request body however large the change, and stays inert with hostile names', async () => {
  const big = await hugeReceipt();
  const markdown = renderReceiptMarkdown(big);
  assert.ok(markdown.length <= MAX_BODY, `${markdown.length} characters`);
  assert.ok(markdown.startsWith(`${RECEIPT_MARKER}\n`));
  assert.ok(markdown.includes('…and'), 'a cut list says how many more');
  assert.ok(!markdown.includes('<script'), 'no raw HTML from a claim');
  assert.ok(markdown.includes('@\u200Dorg'), 'the mention is broken');
  assert.ok(markdown.includes(`> ${RECEIPT_CLAIM}`));
  assert.equal(renderReceiptMarkdown(big), markdown, 'deterministic');

  const text = renderReceiptText(big, { top: 40 });
  assert.ok(text.includes(`…and ${5000 - 40} more`), 'the changed files stop at top');
  assert.ok(!text.includes('src/generated/module-0040/index.js'));
  assert.ok(text.includes(JSON.stringify(big.claims.results[1].id)), 'a hostile id prints JSON-quoted');
  // The rule table was cut to fit, and says how many rules it left out.
  assert.match(markdown, /\| …and \d+ more rule\(s\) \| \| \|/);
  assert.ok(markdown.includes('### Proof'));
  // Every text list stops at top: the reach gaps, the delta gaps and the notes too.
  for (const what of ['  not-analysed: gap 39', '  delta-gap: delta gap 39', 'note: note-39']) assert.ok(text.includes(what), what);
  for (const what of ['gap 40\n', 'delta gap 40\n', 'note-40:']) assert.ok(!text.includes(what), what);
  assert.ok(text.split('…and 20 more (all in the JSON)').length - 1 >= 3, 'each of the three lists says how many more');
});

test('[6.103] receipt flags are checked: html-only flags, --staged with --range, --setup without --prove, and unknown flags exit 2', () => {
  const clone = cloneAtMain();
  settle(clone);
  const before = checkoutState(clone);
  /** @type {Array<[string[], RegExp]>} */
  const cases = [
    [['--out', 'x.html'], /receipt: --out only applies with --format html/],
    [['--staged', '--range', 'a..b'], /receipt: .*--staged.*--range/],
    [['--setup', 'x'], /receipt: --setup only applies with --prove/],
    [['--baseline', 'f', '--no-baseline'], /receipt: .*--baseline.*--no-baseline/],
    [['--range', 'main'], /receipt: --range "main"/],
    [['--frobnicate'], /receipt: unknown flag --frobnicate/],
  ];
  for (const [args, pattern] of cases) {
    const ran = runReceipt(clone, args);
    assert.equal(ran.status, 2, `${args.join(' ')}: ${ran.stderr}`);
    assert.match(ran.stderr, pattern, args.join(' '));
    assert.equal(ran.stdout, '', args.join(' '));
  }
  assert.equal(fs.existsSync(path.join(clone, 'x.html')), false);
  assert.deepEqual(checkoutState(clone), before);
});

/** A tools/call of `receipt` against a session whose host reads the fixture, recording every call. */
function receiptSession() {
  const calls = [];
  const context = {
    model: { components: [], relationships: [] },
    graph: null,
    receiptFor: (options) => {
      calls.push(options);
      return receiptForRepository(dir, { ...options, prove: null });
    },
  };
  const call = (args) => Promise.resolve(handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'receipt', arguments: args } }, context)).then((response) => response.result);
  return { calls, call };
}

test('[6.103] receipt over MCP is structural only: it refuses a command, never passes one to the host, and says how to run Proof', async () => {
  const tool = TOOLS.find((entry) => entry.name === 'receipt');
  assert.ok(tool, 'receipt is advertised');
  assert.equal(tool.inputSchema.additionalProperties, false);
  for (const name of ['prove', 'setup', 'share', 'timeout', 'command']) {
    assert.equal(Object.hasOwn(tool.inputSchema.properties, name), false, name);
  }
  assert.match(tool.description, /never runs a command/);

  const { calls, call } = receiptSession();
  const refusedCommand = await call({ range: 'main..feature', prove: 'npm test' });
  assert.equal(refusedCommand.isError, true);
  assert.ok(refusedCommand.content[0].text.includes(RECEIPT_NO_COMMANDS), refusedCommand.content[0].text);
  const both = await call({ staged: true, range: 'main..feature' });
  assert.equal(both.isError, true);
  const long = await call({ range: `${'a'.repeat(300)}..${'b'.repeat(298)}` });
  assert.equal(long.isError, true);
  assert.deepEqual(calls, [], 'no refused call reached the host');

  const good = await call({ range: 'main..feature' });
  assert.equal(good.isError, false, good.content[0].text);
  assert.ok(good.content[0].text.endsWith(RECEIPT_NO_COMMANDS));
  assert.ok(good.content[0].text.includes('lib-is-a-leaf'));
  assert.deepEqual(calls, [{ range: 'main..feature', maxFiles: MCP_MAX_IMPACT_FILES }]);

  const markdown = await call({ range: 'main..feature', format: 'markdown' });
  assert.ok(markdown.content[0].text.startsWith(RECEIPT_MARKER), markdown.content[0].text.slice(0, 80));

  const nothing = await call({ range: 'main..feature', claims: [{ kind: 'imports', from: 'src/nope', to: 'src/app' }] });
  assert.equal(nothing.isError, true);
  assert.match(nothing.content[0].text, /matches no component/);
});

test('[6.103] the same change gives the same receipt from the CLI and over MCP', async () => {
  const ran = runReceipt(dir, ['--range', 'main..feature', '--max-files', String(MCP_MAX_IMPACT_FILES), '--format', 'json']);
  assert.equal(ran.status, 0, ran.stderr);
  const { call } = receiptSession();
  const answer = await call({ range: 'main..feature' });
  assert.equal(answer.isError, false, answer.content[0].text);
  assert.deepEqual(JSON.parse(ran.stdout), JSON.parse(answer.content[1].text));
});

test('[6.103] --prove with --ci fails when the head gave no result (no snapshot could be made) unless --allow-unproven, and not when the change reaches no test or only the base did not complete', () => {
  // An index mid-merge: no snapshot can be made, so the head never ran.
  const merging = cloneAtMain();
  git(merging, ['checkout', '-q', 'tidy']);
  assert.throws(() => git(merging, ['merge', '-q', '--no-edit', 'origin/feature']));
  // The file is resolved in the working tree but not in the index, so only Proof is held back.
  write(merging, 'src/lib/math.js', MATH);
  settle(merging);
  const stopped = runReceipt(merging, ['--prove', 'node check-extra.mjs', '--ci']);
  assert.equal(stopped.status, 1, stopped.stderr);
  assert.match(stopped.stderr, /mirofy receipt: --ci: Proof: node check-extra\.mjs gave no result at the head \(--allow-unproven accepts it\): Proof did not run: .*unmerged paths/);
  const allowed = runReceipt(merging, ['--prove', 'node check-extra.mjs', '--ci', '--allow-unproven']);
  assert.equal(allowed.status, 0, allowed.stderr);

  // A {tests} command on a change that reaches no test: skipped at the head, with
  // the reason, and nothing for the gate to stop on (its claims and rules still gate).
  const untested = cloneAtMain();
  write(untested, 'src/server/routes.js', `${fs.readFileSync(path.join(untested, 'src/server/routes.js'), 'utf8')}// a comment\n`);
  settle(untested);
  const skipped = runReceipt(untested, ['--prove', 'node check-extra.mjs {tests}', '--ci']);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.doesNotMatch(skipped.stderr, /--ci:/);
  assert.match(skipped.stdout, /head {2}[0-9a-f]{12} {2}snapshot of the working tree {2}skipped\n {6}\| this state reaches no test files, so the command was not run/);
  const calls = claimsFile('untested-calls.json', [{ kind: 'calls', from: 'src/app', to: 'src/lib' }]);
  assert.equal(runReceipt(untested, ['--prove', 'node check-extra.mjs {tests}', '--claims', calls, '--ci']).status, 1, 'a claim still gates');

  // The base's setup fails (the setup script exists only in the change) and the head passes: the check held at the head.
  const setupOnlyAtHead = cloneAtMain();
  write(setupOnlyAtHead, 'setup.mjs', 'process.exit(0);\n');
  settle(setupOnlyAtHead);
  const held = runReceipt(setupOnlyAtHead, ['--prove', 'node check-extra.mjs', '--setup', 'node setup.mjs', '--ci']);
  assert.equal(held.status, 0, held.stderr);
  assert.match(held.stdout, /Proof: not-run/);
  assert.match(held.stdout, /base {2}[0-9a-f]{12} {2}setup-failed/);
  assert.match(held.stdout, /head {2}[0-9a-f]{12} {2}snapshot of the working tree {2}pass/);
  assert.doesNotMatch(held.stderr, /--ci:/);
});

test('[6.103] mirofy mcp answers receipt from the repository it stands in, naming the origin without credentials as mirofy receipt does', () => {
  const clone = cloneAtMain();
  git(clone, ['remote', 'set-url', 'origin', 'https://reader:s3cret@example.invalid/org/fixture.git']);
  const model = path.join(tmp, 'mcp-model.json');
  fs.writeFileSync(model, JSON.stringify({ components: [], relationships: [] }));
  const fromCli = runReceipt(clone, ['--range', 'main..origin/feature', '--max-files', String(MCP_MAX_IMPACT_FILES), '--format', 'json']);
  assert.equal(fromCli.status, 0, fromCli.stderr);

  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'receipt', arguments: { range: 'main..origin/feature' } } },
  ].map((message) => JSON.stringify(message)).join('\n');
  const served = spawnSync(process.execPath, [cli, 'mcp', '--model', model, '--graph', path.join(tmp, 'no-graph.json')],
    { cwd: clone, env, encoding: 'utf8', input: `${requests}\n` });
  assert.equal(served.status, 0, served.stderr);
  const answer = served.stdout.trim().split('\n').map((line) => JSON.parse(line)).find((message) => message.id === 2)?.result;
  assert.equal(answer?.isError, false, answer?.content?.[0]?.text);
  assert.ok(answer.content[0].text.endsWith(RECEIPT_NO_COMMANDS));
  const viaMcp = JSON.parse(answer.content[1].text);
  assert.match(String(viaMcp.delta.repository), /^https:\/\/example\.invalid\/org\/fixture(\.git)?$/);
  assert.ok(!served.stdout.includes('s3cret') && !fromCli.stdout.includes('s3cret'), 'no credential in either answer');
  assert.deepEqual(JSON.parse(fromCli.stdout), viaMcp);
});

// Re-review 3, N1: a baseline git ignores is in no commit, so a working-tree
// receipt read it as added by the change and --ci failed on a file the
// change never touched.
test('[6.103] a gate file git ignores is not part of the change: a working-tree receipt neither warns nor stops on it', () => {
  const clone = cloneAtMain();
  const knownBaseline = git(dir, ['show', 'known:architecture-baseline.json']);
  fs.appendFileSync(path.join(clone, '.git', 'info', 'exclude'), 'ci/\narchitecture-baseline.json\n');
  write(clone, 'ci/accepted.json', knownBaseline);
  write(clone, 'architecture-baseline.json', knownBaseline);
  write(clone, 'src/app/extra.js', 'export const extra = 1;\n');
  settle(clone);
  for (const args of [['--baseline', 'ci/accepted.json'], ['--baseline', path.join(clone, 'ci', 'accepted.json')], []]) {
    const ran = runReceipt(clone, [...args, '--ci', '--format', 'json']);
    assert.equal(ran.status, 0, `${args.join(' ')}: ${ran.stderr}`);
    assert.doesNotMatch(ran.stderr, /warning: the change/, args.join(' '));
    assert.deepEqual(JSON.parse(ran.stdout).gateChanges, [], args.join(' '));
  }
});

test('[6.103] --ci stops on a change that edits its own gate unless --allow-gate-changes, the warning reaches every format, and receipt over MCP takes no such argument', async () => {
  // known adds the baseline its own violations are written in.
  const stopped = runReceipt(dir, ['--range', 'main..known', '--ci']);
  assert.equal(stopped.status, 1, stopped.stderr);
  assert.match(stopped.stderr, /mirofy receipt: --ci: gate: the change adds the baseline architecture-baseline\.json that is applied at the head.*\(--allow-gate-changes accepts it\)/);
  assert.match(stopped.stderr, /mirofy receipt: warning: the change adds the baseline architecture-baseline\.json/);
  const allowed = runReceipt(dir, ['--range', 'main..known', '--ci', '--allow-gate-changes']);
  assert.equal(allowed.status, 0, allowed.stderr);
  // --allow-unproven is not --allow-gate-changes.
  assert.equal(runReceipt(dir, ['--range', 'main..known', '--ci', '--allow-unproven']).status, 1);
  // A baseline from outside the change: nothing to allow.
  const outside = path.join(tmp, 'outside-known-baseline.json');
  fs.writeFileSync(outside, git(dir, ['show', 'known:architecture-baseline.json']));
  assert.equal(runReceipt(dir, ['--range', 'main..known', '--baseline', outside, '--ci']).status, 0);

  const markdown = runReceipt(dir, ['--range', 'main..known', '--format', 'markdown']);
  assert.match(markdown.stdout, /> \*\*Warning:\*\* the change adds the baseline/);
  const json = JSON.parse(runReceipt(dir, ['--range', 'main..known', '--format', 'json']).stdout);
  assert.deepEqual(json.gateChanges.map((change) => change.code), ['baseline-changed']);
  assert.ok(json.warnings.some((warning) => warning.startsWith('the change adds the baseline')));

  const { calls, call } = receiptSession();
  const refused = await call({ range: 'main..known', allowGateChanges: true });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /unknown argument\(s\) "allowGateChanges"/);
  assert.deepEqual(calls, []);
  const answered = await call({ range: 'main..known' });
  assert.match(answered.content[0].text, /^warning: the change adds the baseline/m);
});

// Review M5 and M7: a rule file that is JSON `null` crashed with a TypeError
// (read as "input it cannot read" only by accident), and an absolute --rules
// put the user's own directory into a pull-request body.
test('[6.103] a rule file that is not a JSON object exits 2 naming it, an absolute --rules inside the repository is read on each side and printed relative to it, and --baseline with no rule file at the head says it was not applied', async () => {
  const nulled = cloneAtMain();
  write(nulled, 'architecture-rules.json', 'null\n');
  settle(nulled);
  const refused = runReceipt(nulled, []);
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /^receipt: the rule file architecture-rules\.json is not a JSON object or array/);
  assert.doesNotMatch(refused.stderr, /TypeError|at .*\.mjs:\d+/);

  const clone = cloneAtMain();
  const absolute = (await receiptForRepository(clone, { range: 'main..origin/known', rulesPath: path.join(clone, 'architecture-rules.json') })).receipt;
  assert.equal(absolute.rules.path, 'architecture-rules.json');
  assert.deepEqual(absolute.rules.baseline, { path: 'architecture-baseline.json', source: 'default' });
  const body = renderReceiptMarkdown(absolute);
  for (const spelling of [clone, clone.split(path.sep).join('/')]) assert.ok(!body.includes(spelling), spelling);
  // Each side reads its own copy of the file (re-review M-c): the baseline known adds is seen, and gates.
  assert.deepEqual(absolute.gateChanges.map((change) => [change.code, change.ci]), [['baseline-changed', true]]);
  const deleting = cloneAtMain();
  fs.rmSync(path.join(deleting, 'architecture-rules.json'));
  settle(deleting);
  const gone = (await receiptForRepository(deleting, { rulesPath: path.join(deleting, 'architecture-rules.json') })).receipt;
  assert.deepEqual(gone.gateChanges.map((change) => [change.code, change.ci]), [['rule-file-removed', true]]);

  const ruleless = cloneAtMain();
  fs.rmSync(path.join(ruleless, 'architecture-rules.json'));
  settle(ruleless);
  const given = path.join(tmp, 'ruleless-baseline.json');
  fs.writeFileSync(given, git(dir, ['show', 'known:architecture-baseline.json']));
  const unused = (await receiptForRepository(ruleless, { baseline: given })).receipt;
  assert.ok(unused.warnings.some((warning) => /--baseline .*ruleless-baseline\.json was not applied: there is no rule file at the head/.test(warning)),
    JSON.stringify(unused.warnings));
});

// ---- Row 6.104: the receipt as one offline page ----

const receiptView = () => import('../../core/receipt/receipt-view.mjs');
// The scratch the page's render makes; this file's own temporary directory shares the prefix.
const receiptScratch = () => fs.readdirSync(os.tmpdir())
  .filter((name) => name.startsWith('mirofy-receipt-') && path.join(os.tmpdir(), name) !== tmp).sort();
const PAGE_CLAIMS = [{ kind: 'imports', from: 'src/lib', to: 'src/app' }, { kind: 'no-cycle' }];

test('[6.104] mirofy receipt --format html writes one offline page: the delta drawn, and reach, rules, claims and gaps tabled', () => {
  const clone = cloneAtMain();
  git(clone, ['branch', '-q', 'feature', 'origin/feature']);
  settle(clone);
  const claims = claimsFile('receipt-page-claims.json', PAGE_CLAIMS);
  // Inside the repository, its parents missing, written as the platform writes paths.
  const out = path.join(clone, 'nested', 'deeper', 'receipt.html');
  const scratchBefore = receiptScratch();
  const ran = runReceipt(clone, ['--range', 'main..feature', '--claims', claims, '--format', 'html', '--out', out]);
  assert.equal(ran.status, 0, ran.stderr + ran.stdout);
  assert.ok(ran.stdout.includes(out), ran.stdout);
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /<html lang="en" dir="ltr"/);
  assert.doesNotMatch(html, /<script src|<link\b/);
  assert.doesNotMatch(html.replaceAll('http://www.w3.org/2000/svg', ''), /http/);
  // The added relationship, drawn with its mark: the element that carries its
  // data-edge-id (the renderer draws an unlabelled edge as one path) and a badge.
  const edge = /<path [^>]*data-edge-from="src-lib" data-edge-to="src-app"[^>]*data-edge-id="[^"]+"[^>]*>/.exec(html)?.[0] ?? '';
  assert.ok(edge, 'the relationship src/lib -> src/app is drawn');
  assert.match(edge, /class="[^"]*\bdelta-added\b[^"]*\bdelta-path-added\b/, edge);
  assert.match(html, /<svg [^>]*class="[^"]*\bdelta-marks\b/, 'the marks are on');
  assert.match(html, /delta-badge-added/);
  // Rules crossed, with the site cited at the head.
  const rule = html.split('<tr').find((chunk) => chunk.includes('lib-is-a-leaf')) ?? '';
  assert.ok(rule, 'a row for lib-is-a-leaf');
  assert.ok(rule.includes(`src/lib/math.js:1@${refs.feature.slice(0, 12)}`), rule);
  // The failed claim: a glyph and a word, never colour alone.
  const claim = html.split('<tr').find((chunk) => chunk.includes('no-cycle:*')) ?? '';
  assert.ok(claim.includes('\u2717'), claim);
  assert.ok(claim.includes(escapeHtml(translateMessage('en', 'receipt.outcome.fail'))), claim);
  assert.ok(html.includes('src/lib/math.js:1@'));
  for (const id of ['changes', 'reach', 'rules', 'claims', 'gaps', 'commits']) assert.ok(html.includes(`id="receipt-${id}-title"`), id);
  assert.ok(html.includes('test/math.test.js'), 'the test reached is listed');

  const again = path.join(tmp, 'receipt-again.html');
  assert.equal(runReceipt(clone, ['--range', 'main..feature', '--claims', claims, '--format', 'html', '--out', again]).status, 0);
  assert.deepEqual(fs.readFileSync(again), fs.readFileSync(out), 'the same change gives the same bytes');

  // The page left in the repository is untracked: a receipt that does not
  // write it sees it, the one that writes it does not.
  const plain = runReceipt(clone, ['--format', 'json']);
  assert.ok(JSON.parse(plain.stdout).reach.changed.some((entry) => entry.path === 'nested/deeper/receipt.html'), 'the page is untracked');
  const working = runReceipt(clone, ['--format', 'html', '--out', out]);
  assert.equal(working.status, 0, working.stderr);
  const page = fs.readFileSync(out, 'utf8');
  assert.ok(!page.includes('nested/deeper/receipt.html'), 'the receipt is not part of the change it describes');
  assert.ok(page.includes(escapeHtml(translateMessage('en', 'receipt.mode.working-tree'))));
  assert.deepEqual(receiptScratch(), scratchBefore, 'no scratch left behind');
});

test('[6.104] a receipt page with nothing to draw still holds every table and says why', () => {
  const clone = cloneAtMain();
  settle(clone);
  const out = path.join(tmp, 'clean-receipt.html');
  const ran = runReceipt(clone, ['--format', 'html', '--out', out]);
  assert.equal(ran.status, 0, ran.stderr);
  const html = fs.readFileSync(out, 'utf8');
  assert.doesNotMatch(html, /<figure/);
  assert.ok(html.includes(`<p class="receipt-empty">${escapeHtml(translateMessage('en', 'receipt.empty'))}</p>`));
  for (const id of ['reach', 'rules']) assert.ok(html.includes(`id="receipt-${id}-title"`), id);
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'receipt.rules.none'))), 'no rule crossed, said');
  assert.equal((html.match(/<script\b/g) ?? []).length, 1, 'one inline script, for the theme');
  // Page flags are checked before anything is scanned.
  /** @type {Array<[string[], RegExp]>} */
  const refusals = [[['--out', tmp], /--out names a directory/], [['--budget', '1'], /--budget/], [['--theme', 'blue'], /--theme/], [['--lang', 'xx'], /--lang/]];
  for (const [args, pattern] of refusals) {
    const refused = runReceipt(clone, ['--format', 'html', ...args]);
    assert.equal(refused.status, 2, args.join(' '));
    assert.match(refused.stderr, pattern);
  }
});

test('[6.104] every receipt string is translated in all 12 locales, and Arabic reads right to left with the diagram left to right', () => {
  const keys = catalogKeys().filter((key) => key.startsWith('receipt.'));
  assert.ok(keys.length >= 40, `only ${keys.length} receipt keys`);
  for (const key of keys) {
    for (const locale of SUPPORTED_LOCALES) assert.ok(translateMessage(locale, key).trim(), `${key} is empty in ${locale}`);
  }
  const seen = ['receipt.page.title', 'receipt.claim', 'receipt.claims.title', 'receipt.rules.title',
    ...keys.filter((key) => key.startsWith('receipt.outcome.'))];
  assert.equal(seen.length, 7);
  for (const key of seen) {
    for (const locale of SUPPORTED_LOCALES.filter((entry) => entry !== 'en')) {
      assert.notEqual(translateMessage(locale, key), translateMessage('en', key), `${key} is English in ${locale}`);
    }
  }
  const out = path.join(tmp, 'receipt-ar.html');
  const ran = runReceipt(dir, ['--range', 'main..feature', '--format', 'html', '--lang', 'ar', '--out', out]);
  assert.equal(ran.status, 0, ran.stderr);
  const html = fs.readFileSync(out, 'utf8');
  assert.match(html, /<html lang="ar" dir="rtl"/);
  assert.ok(html.includes('<figure class="receipt-stage" dir="ltr">'));
  assert.ok(html.includes(escapeHtml(translateMessage('ar', 'receipt.rules.title'))));
});

test('[6.104] claim ids, rule reasons, file names and Proof output on the receipt page are escaped everywhere', async () => {
  const { renderReceiptHtml, OUTCOME_GLYPHS } = await receiptView();
  assert.deepEqual(OUTCOME_GLYPHS, { pass: '\u2713', fail: '\u2717', unproven: '?' });
  const hostile = '<img src=x onerror=alert(1)>';
  const receipt = JSON.parse(JSON.stringify((await receiptForRepository(dir, { range: 'main..feature', claims: PAGE_CLAIMS })).receipt));
  receipt.claims.results[0].id = hostile;
  receipt.claims.results[1].reason = `a reason ${hostile}`;
  receipt.claims.results[1].blockedBy = [{ path: 'src/<b>x</b>.js', reason: hostile, adapter: null, cite: 'src/<b>x</b>.js:1@abc' }];
  receipt.rules.crossed[0].id = hostile;
  receipt.rules.crossed[0].reason = `crossed ${hostile}`;
  receipt.rules.notes = [{ id: hostile, note: hostile }];
  receipt.reach.changed.push({ path: 'src/<b>x</b>.js', status: 'added', component: '<b>x</b>', analysed: true, test: false, untracked: true });
  receipt.reach.gaps.push({ kind: '<b>x</b>', count: 1, reason: hostile, paths: ['src/<b>x</b>.js'] });
  receipt.delta.components.push({ id: 'src/<b>x</b>', status: 'added', changes: [], base: null,
    head: { label: '<b>x</b>', kind: 'module', evidence: [{ path: 'src/<b>x</b>.js', line: 1, side: 'head', revision: null, ref: 'src/<b>x</b>.js:1' }] } });
  receipt.delta.gaps = [{ code: '<b>x</b>', message: hostile }];
  receipt.warnings = [hostile];
  const tail = ['</details><script>alert(1)</script>', hostile];
  receipt.proof = { command: `npm test ${hostile}`, setup: '<b>x</b>', share: ['<b>x</b>'], timeoutSeconds: 600, testPatterns: [], verdict: 'broken-by-change',
    runs: [{ state: 'base', sha: refs.main, snapshot: false, outcome: 'pass', exitCode: 0, durationMs: 1, ran: true, command: 'npm test', tail, checkout: 'x' },
      { state: 'head', sha: refs.feature, snapshot: false, outcome: 'fail', exitCode: 1, durationMs: 1, ran: true, command: 'npm test', tail, checkout: 'x' }] };
  const html = renderReceiptHtml({ receipt, drawn: { budget: 24, nodes: [], edges: [], omitted: [] }, svg: null, css: '',
    nodeIds: new Map(), edgeIds: new Map(), title: '<b>x</b>' });
  assert.ok(!html.includes('<img'), 'no image element from a claim id');
  assert.ok(!html.includes('<b>x'), 'no markup from a file name');
  assert.equal((html.match(/<script\b/g) ?? []).length, 1, 'one inline script, for the theme');
  assert.ok(html.includes('&lt;/details&gt;&lt;script&gt;alert(1)&lt;/script&gt;'), 'the Proof output is shown, escaped');
  for (const [, value] of html.matchAll(/aria-label="([^"]*)"/g)) assert.ok(!value.includes('<'), value);
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'receipt.proof.verdict.broken-by-change'))));
  assert.ok(html.includes(escapeHtml(translateMessage('en', 'receipt.untracked'))));
  assert.equal(renderReceiptHtml({ receipt, drawn: { budget: 24, nodes: [], edges: [], omitted: [] }, svg: null, css: '',
    nodeIds: new Map(), edgeIds: new Map(), title: '<b>x</b>' }), html, 'deterministic');
});

test('[6.104] a violation that grew since the base shows its size there on the page, in the language of the page', async () => {
  const { renderReceiptHtml } = await receiptView();
  const receipt = JSON.parse(JSON.stringify((await receiptForRepository(dir, { range: 'main..feature' })).receipt));
  const forbidden = receipt.rules.crossed.find((entry) => entry.violations.some((violation) => violation.from));
  const violation = forbidden.violations.find((entry) => entry.from);
  violation.imports = 7;
  violation.baseImports = 2;
  receipt.rules.crossed.push({ id: 'fan', kind: 'max-fan-out', base: 'fail', head: 'fail', reason: 'grew',
    violations: [{ component: 'src/core', degree: 9, limit: 5, baseDegree: 6 }] });
  for (const locale of ['en', 'de', 'ar']) {
    const html = renderReceiptHtml({ receipt, drawn: { budget: 24, nodes: [], edges: [], omitted: [] }, svg: null, css: '',
      nodeIds: new Map(), edgeIds: new Map(), title: 't', locale });
    assert.ok(html.includes(`(7; ${escapeHtml(translateMessage(locale, 'receipt.rules.atBase', { count: '2' }))})`), locale);
    assert.ok(html.includes(`(${escapeHtml(translateMessage(locale, 'receipt.rules.atBase', { count: '6' }))})`), locale);
  }
});

test('[6.104] a Proof run on the receipt page reads as a glyph and a translated word, and table code stays on one line', async () => {
  const { renderReceiptHtml } = await receiptView();
  const receipt = JSON.parse(JSON.stringify((await receiptForRepository(dir, { range: 'main..feature', claims: PAGE_CLAIMS })).receipt));
  const outcomes = ['pass', 'fail', 'timeout', 'skipped', 'setup-failed'];
  receipt.proof = { command: 'npm test', setup: null, share: [], timeoutSeconds: 600, testPatterns: [], verdict: 'not-run',
    runs: outcomes.map((outcome, index) => ({ state: index % 2 ? 'head' : 'base', sha: refs.main, snapshot: false, outcome,
      exitCode: outcome === 'pass' ? 0 : outcome === 'fail' ? 1 : null, durationMs: 1, ran: outcome !== 'skipped', command: 'npm test', tail: [], checkout: 'x' })) };
  const page = (locale) => renderReceiptHtml({ receipt, drawn: { budget: 24, nodes: [], edges: [], omitted: [] }, svg: null, css: '',
    nodeIds: new Map(), edgeIds: new Map(), title: 't', locale });
  for (const locale of ['en', 'de', 'ar']) {
    const html = page(locale);
    const proof = html.slice(html.indexOf('id="receipt-proof-title"'));
    for (const key of ['receipt.outcome.pass', 'receipt.outcome.fail', 'receipt.proof.run.timeout', 'lanes.proof.notRun', 'receipt.proof.run.setup-failed']) {
      assert.ok(proof.includes(escapeHtml(translateMessage(locale, key))), `${locale}: ${key}`);
    }
    for (const bare of ['<code>timeout</code>', '<code>setup-failed</code>', '<code>skipped</code>', '<code>pass</code>', '<code>fail</code>']) {
      assert.ok(!proof.includes(bare), `${locale}: no bare ${bare}`);
    }
  }
  const css = page('en');
  assert.ok(/\.receipt-table code\{[^}]*white-space:nowrap/.test(css), 'a table cell keeps a citation or id in one piece');
  assert.ok(!css.includes('overflow-wrap:anywhere'), 'nothing lets a code cell shrink to one character');
});
