// Rows 6.94-6.98. `lanes` as a map: the drawing data and the surfaces built on it.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeLanesFixture } from './helpers/lanes-fixture.mjs';
import { lanesForRepository } from '../../explain/src/lanes-repo.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-lanes-map-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
const { dir, refs } = makeLanesFixture(tmp);

test('[6.94] lanesForRepository hands the drawing the base model and the component of every changed file, and the report is unchanged', async () => {
  const { report, drawing } = await lanesForRepository(dir, { refs: ['report', 'docs', 'rename'], base: 'main' });
  assert.equal(drawing.base.sha, refs.main);
  const ids = drawing.components.map((c) => c.id);
  assert.ok(ids.includes('src') && ids.includes('src/lib'));
  assert.ok(drawing.relationships.some((r) => r.from === 'src' && r.to === 'src/lib'));
  assert.deepEqual(drawing.files['src/report.js'], { component: 'src', where: 'base' });
  assert.equal(drawing.files['src/lib/arith.js'].component, 'src/lib');
  assert.deepEqual(drawing.files['README.md'], { component: null, where: null });
  assert.deepEqual(drawing.keys.map((k) => k.letter + k.name), ['Areport', 'Bdocs', 'Crename']);
  assert.equal('drawing' in report, false);

  const reversed = await lanesForRepository(dir, { refs: ['rename', 'docs', 'report'], base: 'main' });
  assert.deepEqual(reversed.report, report);
  assert.equal(reversed.drawing.keys[0].name, 'rename');
});

test('[6.94] planned scopes are drawn from the base too, with letters in the order the scopes are given', async () => {
  const { drawing } = await lanesForRepository(dir, {
    scopes: [{ name: 'app', globs: ['src/app.js'] }, { name: 'lib', globs: ['src/lib/**'] }], base: 'main' });
  assert.deepEqual(drawing.keys.map((k) => k.letter + k.name), ['Aapp', 'Blib']);
  assert.equal(drawing.files['src/app.js'].component, 'src');
});

test('[6.94] a lane that changes only files no component owns maps them to no component, never to a guessed one', async () => {
  const { drawing } = await lanesForRepository(dir, { refs: ['hub-a', 'hub-b'], base: 'main' });
  assert.deepEqual(drawing.files['CHANGELOG.md'], { component: null, where: null });
});
