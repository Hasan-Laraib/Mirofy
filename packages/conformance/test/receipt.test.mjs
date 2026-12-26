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
import { execFileSync } from 'node:child_process';
import { fixtureEnv, makeReceiptFixture, MATH, MATH_IMPORTING_APP } from './helpers/receipt-fixture.mjs';
import { impactForRepository } from '../../explain/src/impact-repo.mjs';
import { ChangeSetError } from '../../explain/src/git-history.mjs';
import { parseRange, proofNotRunReason, proofVerdict, rulesCrossed } from '../../explain/src/receipt.mjs';
import { snapshotCommit } from '../../explain/src/git-history.mjs';
import { receiptForRepository } from '../../explain/src/receipt-repo.mjs';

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
