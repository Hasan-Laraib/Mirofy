// Row 6.43: row 6.41, in a real browser. The Before / Delta / After switch is runtime
// behaviour -- which elements the browser stops painting, where focus goes,
// what a screen reader is told is selected -- so a static parse can only show
// that the markup exists, not that it works.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../src/render.mjs';
import { chromeAvailable, launch } from './helpers/browser.mjs';
import { deltaFixtureRepo } from './helpers/delta-fixture.mjs';

const skip = chromeAvailable() ? false : 'set MIROFY_CHROME to run the real browser regression';
const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

let fixture;
let browser;
let evaluate;
let navigate;
let fileUrl;

before(async () => {
  if (!chromeAvailable()) return;
  fixture = deltaFixtureRepo();
  const out = path.join(fixture.dir, 'delta.html');
  const ran = spawnSync(process.execPath, [path.join(repoRoot, 'packages/core/bin/mirofy.mjs'), 'delta',
    '--base', 'HEAD~1', '--head', 'HEAD', '--format', 'html', '--out', out], { cwd: fixture.repo, encoding: 'utf8' });
  if (ran.status !== 0) throw new Error(ran.stderr);
  fileUrl = pathToFileURL(out).href;
  ({ browser, evaluate, navigate } = await launch());
});

after(async () => {
  if (browser) await browser.close();
  if (fixture) fs.rmSync(fixture.dir, { recursive: true, force: true });
});

const painted = (id) => `getComputedStyle(document.querySelector('[data-node-id="${id}"]')).display !== 'none'`;
const key = (name) => `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${name}', bubbles: true, cancelable: true }))`;
const checked = `document.querySelector('[data-delta-view][aria-checked="true"]').getAttribute('data-delta-view')`;

test('[6.43] Before, Delta and After switch from the keyboard and show only that side', { skip }, async () => {
  await navigate(fileUrl);
  assert.equal(await evaluate(checked), 'delta');
  assert.equal(await evaluate(painted('src-cli')), true);
  assert.equal(await evaluate(painted('src-legacy')), true);
  assert.equal(await evaluate(`document.querySelector('.delta-stage svg').classList.contains('delta-marks')`), true);

  await evaluate(`document.querySelector('[data-delta-view="delta"]').focus()`);
  await evaluate(key('ArrowLeft'));
  assert.equal(await evaluate(checked), 'base');
  assert.equal(await evaluate(`document.activeElement.getAttribute('data-delta-view')`), 'base', 'focus follows the selection');
  assert.equal(await evaluate(painted('src-cli')), false, 'Before does not show what the head added');
  assert.equal(await evaluate(painted('src-legacy')), true);
  assert.equal(await evaluate(`document.querySelector('.delta-stage svg').classList.contains('delta-marks')`), false,
    'Before draws the base plainly, without marks');

  await evaluate(key('End'));
  assert.equal(await evaluate(checked), 'head');
  assert.equal(await evaluate(painted('src-legacy')), false, 'After does not show what the head removed');
  assert.equal(await evaluate(painted('src-cli')), true);

  // A change in the list returns to Delta and lands on its node.
  await evaluate(`document.querySelector('a.delta-target[data-delta-target="src-cli"]').click()`);
  assert.equal(await evaluate(checked), 'delta');
  assert.equal(await evaluate(`document.querySelector('[data-node-id="src-cli"]').classList.contains('delta-focus')`), true);
  assert.equal(await evaluate(`document.activeElement.getAttribute('data-node-id')`), 'src-cli');
});

test('[6.43] axe-core finds no serious or critical violation on the delta page, light or dark', { skip }, async () => {
  for (const theme of ['light', 'dark']) {
    await navigate(fileUrl);
    await evaluate(`document.documentElement.setAttribute('data-theme', '${theme}')`);
    // The artifact's stylesheet animates a theme change; measure the settled page.
    await evaluate('new Promise(function (resolve) { setTimeout(resolve, 600); })');
    await evaluate(axeSource);
    const results = JSON.parse(await evaluate(`axe.run(document, { resultTypes: ['violations'] }).then(function (r) {
      return JSON.stringify(r.violations.filter(function (v) { return v.impact === 'serious' || v.impact === 'critical'; })
        .map(function (v) { return { id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map(function (n) { return n.target.join(' '); }) }; }));
    })`));
    assert.deepEqual(results, [], `${theme}: ${JSON.stringify(results, null, 2)}`);
  }
});
