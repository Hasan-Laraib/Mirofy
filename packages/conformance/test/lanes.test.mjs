// Rows 6.80-6.86. `lanes` -- which parallel git changes collide.
// The fixture is built by helpers/lanes-fixture.mjs; see it for the branches.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeLanesFixture } from './helpers/lanes-fixture.mjs';
import { mergeTrees, mergeCommit } from '../../explain/src/git-history.mjs';
import { readRevisionSide } from '../../explain/src/impact-repo.mjs';
import { ruleOutcomes } from '../../explain/src/impact.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-lanes-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { dir, refs } = makeLanesFixture(tmp);

test('[6.80] readRevisionSide scans a revision as a clean checkout, whatever the working tree holds', async () => {
  fs.writeFileSync(path.join(dir, 'src/app.js'), "export const total = 0;\n");
  try {
    const { side, ruleFile, scannedAt } = await readRevisionSide(dir, 'main');
    // The model rolls imports up to directories: src -> src/lib, sourced at the import's line.
    const edge = side.model.relationships.find((r) => r.from === 'src' && r.to === 'src/lib'
      && r.sources.some((s) => s.path === 'src/app.js' && s.line === 1));
    assert.ok(edge, 'src/app.js:1 importing ./lib/math.js is read from main, not from the dirty file');
    assert.equal(side.state.revision, refs.main);
    assert.equal(ruleFile.rules.length, 1);
    assert.match(scannedAt, /temporary checkout/);
  } finally {
    fs.writeFileSync(path.join(dir, 'src/app.js'), "import { add } from './lib/math.js';\nexport const total = add(1, 2);\n");
  }
});

// The fixture's rule file acknowledges the computed import() in test/run.js (a
// scan gap by design); without that, every outcome here would be `unproven`.
test('[6.80] ruleOutcomes judges each side by the rule file it is given', async () => {
  const a = await readRevisionSide(dir, 'cyc-a');
  const b = await readRevisionSide(dir, 'cyc-b');
  assert.equal(ruleOutcomes(a.side, a.ruleFile).get('no-cycles').outcome, 'pass');
  assert.equal(ruleOutcomes(b.side, b.ruleFile).get('no-cycles').outcome, 'pass');
  assert.equal(ruleOutcomes(a.side, null).size, 0);

  // Merge the two in memory: a dangling commit, no ref, no branch touched.
  const { tree } = mergeTrees(dir, refs['cyc-a'], refs['cyc-b']);
  const merged = mergeCommit(dir, tree, refs['cyc-a'], refs['cyc-b']);
  const m = await readRevisionSide(dir, merged);
  const outcome = ruleOutcomes(m.side, m.ruleFile).get('no-cycles');
  assert.equal(outcome.outcome, 'fail');
  assert.equal(outcome.violations, 1);
});

const snapshot = () => ['status --porcelain', 'for-each-ref'].map((c) => execFileSync('git', c.split(' '), { cwd: dir, encoding: 'utf8' })).join('\n--\n');

test('[6.81] mergeTrees reports a clean merge and a text conflict without changing any ref or file', () => {
  const before = snapshot();
  const clean = mergeTrees(dir, refs.rename, refs.report);
  assert.equal(clean.clean, true);
  assert.deepEqual(clean.conflicts, []);
  assert.match(clean.tree, /^[0-9a-f]{40,64}$/);
  const bad = mergeTrees(dir, refs.rename, refs.conflict);
  assert.equal(bad.clean, false);
  assert.deepEqual(bad.conflicts, ['src/app.js']);
  assert.equal(snapshot(), before);
});

test('[6.81] mergeCommit gives the same sha for the same merge every time', () => {
  const { tree } = mergeTrees(dir, refs.rename, refs.report);
  const first = mergeCommit(dir, tree, refs.rename, refs.report);
  assert.match(first, /^[0-9a-f]{40,64}$/);
  assert.equal(mergeCommit(dir, tree, refs.rename, refs.report), first);
});

test('[6.81] mergeCommit gives the same sha whatever i18n.commitEncoding the user has set', () => {
  const { tree } = mergeTrees(dir, refs.rename, refs.report);
  const plain = mergeCommit(dir, tree, refs.rename, refs.report);
  const keys = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];
  const saved = keys.map((k) => process.env[k]);
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'i18n.commitEncoding', GIT_CONFIG_VALUE_0: 'ISO-8859-1' });
  try {
    assert.equal(mergeCommit(dir, tree, refs.rename, refs.report), plain);
  } finally {
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  }
});
