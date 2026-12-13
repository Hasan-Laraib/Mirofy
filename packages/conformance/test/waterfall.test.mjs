// Row 4.19. The waterfall diagram type: trace spans over time.
//
// A waterfall is read for three things -- where the time went, what failed,
// and what the end of the request waited on -- so those are what this row
// proves from the rendered artifact: bars placed by time on a 1/2/5 axis,
// error spans marked by a glyph and an outline (never by colour alone), and
// the critical path marked on exactly the spans the documented walk picks.
//
// The exports are proved by SHAPE. Mermaid has no trace grammar; a gantt with
// `dateFormat x` is the closest, and its lines are checked against the gantt
// task syntax rather than trusted. draw.io and Excalidraw get bars as boxes at
// their start and length, and every export's loss report names what a
// waterfall loses there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { EXPORTERS } from '../../export/src/index.mjs';
import { criticalPath } from '../../core/renderers/waterfall/waterfall-model.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const examples = path.join(repoRoot, 'packages/core/examples');
const load = (name) => JSON.parse(fs.readFileSync(path.join(examples, name), 'utf8'));

function renderExample(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-waterfall-row-'));
  try {
    const out = path.join(dir, 'out.html');
    execFileSync(process.execPath, [path.join(repoRoot, 'packages/core/bin/mirofy.mjs'), 'render', 'waterfall', path.join(examples, name), out],
      { stdio: ['ignore', 'ignore', 'pipe'] });
    return fs.readFileSync(out, 'utf8');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const attr = (tag, name) => Number(tag.match(new RegExp(`\\b${name}="([^"]+)"`))?.[1]);

test('[4.19] a waterfall draws spans on a time axis, marks errors by shape and highlights the critical path', () => {
  for (const name of ['checkout-request.waterfall.json', 'slow-page-load.waterfall.json']) {
    const document = load(name);
    const html = renderExample(name);

    // Every span once, in its service's palette role.
    for (const span of document.spans) {
      assert.equal((html.match(new RegExp(`data-node-id="${span.id}"`, 'g')) ?? []).length, 1, `${name}: ${span.id}`);
    }

    // Bars are placed by time: a later start is further right, a longer span wider.
    const bars = new Map(document.spans.map((span) => {
      const group = html.match(new RegExp(`<g id="node-${span.id}"[\\s\\S]*?\\n {8}</g>`))[0];
      const bar = [...group.matchAll(/<rect [^>]*class="c-(?:frontend|backend|database|cloud|security|messagebus|module|external)"[^>]*>/g)]
        .map((match) => match[0]).find((tag) => attr(tag, 'width') !== 8);
      return [span.id, { x: attr(bar, 'x'), width: attr(bar, 'width') }];
    }));
    const pxPerUnit = (bars.get(document.spans[0].id).width) / (document.spans[0].end - document.spans[0].start);
    for (const span of document.spans) {
      const bar = bars.get(span.id);
      const expected = Math.max(2, (span.end - span.start) * pxPerUnit);
      assert.ok(Math.abs(bar.width - expected) < 0.6, `${name}: ${span.id} is ${bar.width}px, expected ${expected}`);
      assert.ok(Math.abs(bar.x - (bars.get(document.spans[0].id).x + (span.start - document.spans[0].start) * pxPerUnit)) < 0.6,
        `${name}: ${span.id} starts at the wrong x`);
    }

    // Axis ticks are 1, 2 or 5 times a power of ten.
    const ticks = [...html.matchAll(/data-waterfall-tick="([^"]+)"/g)].map((match) => Number(match[1]));
    assert.ok(ticks.length >= 3, `${name}: ${ticks.length} ticks`);
    const step = ticks[1] - ticks[0];
    const mantissa = step / 10 ** Math.floor(Math.log10(step) + 1e-9);
    assert.ok([1, 2, 5].some((m) => Math.abs(mantissa - m) < 1e-9), `${name}: step ${step}`);

    // Errors: a glyph AND an outline on every error span, on no other.
    for (const span of document.spans) {
      const group = html.match(new RegExp(`<g id="node-${span.id}"[\\s\\S]*?\\n {8}</g>`))[0];
      const isError = span.status === 'error';
      assert.equal(/data-waterfall-error=""/.test(group), isError, `${name}: ${span.id} error glyph`);
      assert.equal(/data-waterfall-error-outline=""/.test(group), isError, `${name}: ${span.id} error outline`);
    }

    // The critical path marked on exactly the spans the documented walk picks.
    const marked = new Set([...html.matchAll(/<g id="node-([^"]+)"[\s\S]*?\n {8}<\/g>/g)]
      .filter((match) => match[0].includes('data-waterfall-critical=""')).map((match) => match[1]));
    assert.deepEqual(marked, new Set(criticalPath(document)), name);
    assert.ok(marked.size < document.spans.length, `${name}: every span on the path proves nothing`);
  }
});

test('[4.19] a waterfall exports as a gantt chart, and as boxes at their start and length', () => {
  const document = load('slow-page-load.waterfall.json');

  const mermaid = EXPORTERS.mermaid(document, 'waterfall');
  const lines = mermaid.content.split('\n').filter((line) => line.trim() && !line.startsWith('%%'));
  assert.equal(lines[0], 'gantt');
  assert.equal(lines[1], '  dateFormat x');
  assert.match(lines[2], /^ {2}axisFormat \S/);
  const tasks = lines.slice(3);
  assert.equal(tasks.length, document.spans.length);
  const critical = new Set(criticalPath(document));
  const origin = Math.min(...document.spans.map((span) => span.start));
  for (const [index, line] of tasks.entries()) {
    // `name :[crit, ]id, start, end` -- no colon in the name, integer ms times.
    const match = line.match(/^ {2}([^:]+) :(crit, )?([A-Za-z][\w-]*), (\d+), (\d+)$/);
    assert.ok(match, `not a gantt task: ${JSON.stringify(line)}`);
    const span = document.spans.find((candidate) => candidate.id === match[3]);
    assert.ok(span, `unknown task id ${match[3]} (line ${index})`);
    assert.equal(Number(match[4]), span.start - origin);
    assert.equal(Number(match[5]), span.end - origin);
    assert.equal(Boolean(match[2]), critical.has(span.id), `${span.id} crit tag`);
  }
  assert.ok(mermaid.dropped.some((line) => /error span\(s\) keep a ⚠ prefix/.test(line)));
  assert.ok(mermaid.dropped.some((line) => /does not come back/.test(line)));
  assert.ok(!mermaid.dropped.some((line) => /critical path/.test(line)), 'gantt carries the critical path as crit');

  const drawio = EXPORTERS.drawio(document, 'waterfall');
  const page = document.spans.find((span) => span.id === 'page');
  const pageCell = drawio.content.match(/<mxCell id="page"[\s\S]*?<mxGeometry ([^>]*)\/>/)[1];
  const hydrateCell = drawio.content.match(/<mxCell id="hydrate"[\s\S]*?<mxGeometry ([^>]*)\/>/)[1];
  const hydrate = document.spans.find((span) => span.id === 'hydrate');
  const scale = attr(pageCell, 'width') / (page.end - page.start);
  assert.ok(Math.abs(attr(hydrateCell, 'width') - (hydrate.end - hydrate.start) * scale) < 0.02);
  assert.ok(Math.abs(attr(hydrateCell, 'x') - attr(pageCell, 'x') - (hydrate.start - page.start) * scale) < 0.02);
  assert.match(drawio.content, /value="⚠ GET \/api\/recommendations"/);
  assert.ok(drawio.dropped.some((line) => /time axis/.test(line)));
  assert.ok(drawio.dropped.some((line) => /critical path/.test(line)));

  const excalidraw = JSON.parse(EXPORTERS.excalidraw(document, 'waterfall').content);
  const rect = (id) => excalidraw.elements.find((element) => element.id === id && element.type === 'rectangle');
  assert.ok(rect('hydrate').x > rect('page').x && rect('hydrate').y > rect('page').y);

  const deck = EXPORTERS.pptx(document, 'waterfall');
  assert.ok(deck.content.length > 0);
  assert.ok(deck.dropped.some((line) => /time axis/.test(line)));
});
