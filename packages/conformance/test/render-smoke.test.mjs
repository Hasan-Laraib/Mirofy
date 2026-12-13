import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODES, renderFixture } from '../src/render.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'product-smoke-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

test('all five diagram modes render from their v1-baseline fixture', () => {
  // MODES comes from the type registry, so pin the v1 baseline instead of a
  // count: registering a type adds a mode, and none of these five may drop out.
  const modes = MODES.map(({ mode }) => mode);
  for (const mode of ['architecture', 'workflow', 'sequence', 'dataflow', 'lifecycle']) {
    assert.ok(modes.includes(mode), `${mode} is no longer a rendered mode`);
  }
  for (const { mode, fixture } of MODES) {
    const out = path.join(tmp, `${mode}.html`);
    renderFixture(mode, fixture, out);
    const html = fs.readFileSync(out, 'utf8');
    assert.ok(html.startsWith('<!DOCTYPE html>'), `${mode}: not an HTML document`);
    assert.ok(html.includes('<svg'), `${mode}: no inline SVG`);
    assert.ok(html.length > 500_000, `${mode}: suspiciously small (${html.length} bytes)`);
  }
});
