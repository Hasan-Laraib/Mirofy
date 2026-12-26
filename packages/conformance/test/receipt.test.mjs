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
import { parseRange } from '../../explain/src/receipt.mjs';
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
  assert.deepEqual(receipt.rules.base, { passed: 2, failed: 0, unproven: 0 });
  assert.deepEqual(receipt.rules.head, { passed: 0, failed: 2, unproven: 0 });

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
