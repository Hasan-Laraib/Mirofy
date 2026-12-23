// Rows 6.80-6.86. `lanes` -- which parallel git changes collide.
// The fixture is built by helpers/lanes-fixture.mjs; see it for the branches.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeLanesFixture } from './helpers/lanes-fixture.mjs';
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

test('[6.80] ruleOutcomes judges each side by the rule file it is given', async () => {
  const a = await readRevisionSide(dir, 'cyc-a');
  const outcomes = ruleOutcomes(a.side, a.ruleFile);
  assert.equal(outcomes.get('no-cycles').outcome, 'pass');
  assert.equal(ruleOutcomes(a.side, null).size, 0);
});
