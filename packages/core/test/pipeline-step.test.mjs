// Which copy of a pipeline step `map` runs.
//
// packages/core/pipeline/ is a git-ignored COPY of the workspace packages,
// made for publishing. In a checkout it sat there stale: `map` preferred it,
// so a Ruby and a PHP adapter that existed in packages/scanner never ran --
// "0 of 282 files analysed" -- under a banner, printed by the live core,
// claiming both were supported. These tests build both layouts around a copy
// of the real entry points, with stub steps that only say which copy ran.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const core = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A stub step that records which copy it is and stops the pipeline. */
const stub = (label) => `import fs from 'node:fs';\nfs.writeFileSync('which.txt', ${JSON.stringify(label)});\nprocess.exit(3);\n`;

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/**
 * A packages/ tree with core's two entry points, a pipeline copy, and a
 * sibling `scanner/` that is either the workspace package or something else
 * that happens to have that name (as node_modules/scanner would, installed).
 */
function layout(t, { workspace }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-step-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pkgCore = path.join(root, 'packages', 'core');
  write(path.join(pkgCore, 'bin', 'mirofy.mjs'), fs.readFileSync(path.join(core, 'bin', 'mirofy.mjs')));
  write(path.join(pkgCore, 'api.mjs'), fs.readFileSync(path.join(core, 'api.mjs')));
  // Both entry points refuse to start without the diagram-type registry
  // (a self-contained module), so the copy carries it as a real install does.
  const registry = path.join('renderers', 'shared', 'diagram-types.mjs');
  write(path.join(pkgCore, registry), fs.readFileSync(path.join(core, registry)));
  write(path.join(pkgCore, 'pipeline', 'scanner', 'bin', 'scan.mjs'), stub('pipeline'));
  write(path.join(root, 'packages', 'scanner', 'bin', 'scan.mjs'), stub('sibling'));
  write(path.join(root, 'packages', 'scanner', 'package.json'),
    JSON.stringify({ name: workspace ? '@mirofy/scanner' : 'scanner' }));
  const target = path.join(root, 'repo');
  fs.mkdirSync(target);
  execFileSync('git', ['init', '-q'], { cwd: target, stdio: 'ignore' });
  return { pkgCore, target };
}

/**
 * `map` through the programmatic API, in its own process: a copy of api.mjs
 * imported here would stay cached across both tests.
 */
function viaApi(pkgCore, target) {
  const url = pathToFileURL(path.join(pkgCore, 'api.mjs')).href;
  return spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { map } from ${JSON.stringify(url)}; await map(${JSON.stringify(target)});`], { encoding: 'utf8' });
}

const which = (target) => fs.readFileSync(path.join(target, 'which.txt'), 'utf8');

test('in a checkout, map runs the workspace step, not the stale pipeline copy', (t) => {
  const { pkgCore, target } = layout(t, { workspace: true });
  const cli = spawnSync(process.execPath, [path.join(pkgCore, 'bin', 'mirofy.mjs'), 'map', target, '--quiet'],
    { encoding: 'utf8' });
  assert.notEqual(cli.status, 0);
  assert.equal(which(target), 'sibling');

  fs.rmSync(path.join(target, 'which.txt'));
  assert.notEqual(viaApi(pkgCore, target).status, 0);
  assert.equal(which(target), 'sibling');
});

test('installed, map runs the pipeline copy, never a same-named stranger beside it', (t) => {
  const { pkgCore, target } = layout(t, { workspace: false });
  spawnSync(process.execPath, [path.join(pkgCore, 'bin', 'mirofy.mjs'), 'map', target, '--quiet'],
    { encoding: 'utf8' });
  assert.equal(which(target), 'pipeline');

  fs.rmSync(path.join(target, 'which.txt'));
  assert.notEqual(viaApi(pkgCore, target).status, 0);
  assert.equal(which(target), 'pipeline');
});
