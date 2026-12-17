import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIAGRAM_TYPES } from '../renderers/shared/diagram-types.mjs';

const skillRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(skillRoot, 'bin/mirofy.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-init-'));
const run = (args) => spawnSync(process.execPath, [cli, ...args], { cwd: tmp, encoding: 'utf8' });

// A new registry type fails here until renderers/shared/diagram-starters.mjs has a starter for it.
for (const type of DIAGRAM_TYPES) {
  test(`init ${type} writes a ${type} document that validates and renders`, () => {
    const file = path.join(tmp, `starter-${type}.json`);
    const init = run(['init', type, file]);
    assert.equal(init.status, 0, init.stderr);
    assert.doesNotMatch(init.stdout, /no starter/);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).diagram_type, type);

    const validate = run(['validate', type, file]);
    assert.equal(validate.status, 0, validate.stdout + validate.stderr);

    const html = path.join(tmp, `starter-${type}.html`);
    const render = run(['render', type, file, html]);
    assert.equal(render.status, 0, render.stdout + render.stderr);
    assert.ok(fs.existsSync(html));
  });
}

test('init refuses to overwrite an existing file', () => {
  const file = path.join(tmp, 'existing.json');
  fs.writeFileSync(file, 'keep');
  const result = run(['init', 'workflow', file]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /already exists/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

test('init defaults the file name to <type>.json', () => {
  assert.equal(run(['init', 'tree']).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'tree.json'), 'utf8')).diagram_type, 'tree');
});

test('init with an unknown type lists the valid types', () => {
  const result = run(['init', 'bogus', path.join(tmp, 'x.json')]);
  assert.notEqual(result.status, 0);
  for (const type of DIAGRAM_TYPES) assert.ok(result.stderr.includes(type), type);
  assert.ok(!fs.existsSync(path.join(tmp, 'x.json')));
});
