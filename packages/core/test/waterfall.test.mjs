// The waterfall type: trace spans on a shared time axis.
//
// The model functions are held to their stated rules directly (row order, the
// critical path, the axis, what is refused); the renderer is held to what a
// reader relies on in the drawing -- errors marked by shape, the critical path
// marked, durations placed where they fit -- by rendering through the CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  axisTicks,
  criticalPath,
  formatDuration,
  niceStep,
  overruns,
  waterfallBars,
  waterfallProblems,
  waterfallRows,
} from '../renderers/waterfall/waterfall-model.mjs';

const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(coreRoot, 'bin/mirofy.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-waterfall-'));
const example = (name) => JSON.parse(fs.readFileSync(path.join(coreRoot, 'examples', name), 'utf8'));

function doc(spans, extra = {}) {
  return { schema_version: 1, diagram_type: 'waterfall', meta: { title: 'Trace' }, unit: 'ms', spans, ...extra };
}

let runs = 0;
function render(document, command = 'render') {
  runs += 1;
  const input = path.join(tmp, `${runs}.json`);
  const output = path.join(tmp, `${runs}.html`);
  fs.writeFileSync(input, JSON.stringify(document));
  const args = command === 'render' ? [cli, 'render', 'waterfall', input, output] : [cli, 'validate', 'waterfall', input, '--json'];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { ...result, html: result.status === 0 && command === 'render' ? fs.readFileSync(output, 'utf8') : '' };
}

test('axis steps are 1, 2 or 5 times a power of ten', () => {
  assert.equal(niceStep(0.7), 1);
  assert.equal(niceStep(1.3), 2);
  assert.equal(niceStep(3), 5);
  assert.equal(niceStep(7), 10);
  assert.equal(niceStep(0.03), 0.05);
  assert.equal(niceStep(140), 200);
  for (const raw of [0.0013, 0.4, 9, 57, 333, 4100, 123456]) {
    const step = niceStep(raw);
    const mantissa = step / 10 ** Math.floor(Math.log10(step) + 1e-9);
    assert.ok([1, 2, 5].some((m) => Math.abs(mantissa - m) < 1e-9), `${raw} -> ${step}`);
    assert.ok(step >= raw * (1 - 1e-9));
  }
});

test('the axis ends at the trace end and ticks never accumulate float error', () => {
  const { step, end, ticks } = axisTicks(455, 6);
  assert.equal(step, 100);
  assert.equal(end, 455);
  assert.deepEqual(ticks, [0, 100, 200, 300, 400]);
  assert.deepEqual(axisTicks(1, 10).ticks, [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
  // A trace of instants still has an axis with a length.
  assert.equal(axisTicks(0).end, 1);
});

test('durations read in the unit that keeps them at or above one', () => {
  assert.equal(formatDuration(412, 'ms'), '412 ms');
  assert.equal(formatDuration(1500, 'ms'), '1.5 s');
  assert.equal(formatDuration(0.4, 'ms'), '400 µs');
  assert.equal(formatDuration(12.5, 'ms'), '12.5 ms');
  assert.equal(formatDuration(999.7, 'ms'), '1 s');
  assert.equal(formatDuration(2500, 'us'), '2.5 ms');
  assert.equal(formatDuration(0, 's'), '0 s');
});

test('rows are depth-first under their parent, siblings by start time', () => {
  const rows = waterfallRows(doc([
    { id: 'b', label: 'b', start: 50, end: 60, parent: 'root' },
    { id: 'root', label: 'root', start: 0, end: 100 },
    { id: 'a', label: 'a', start: 10, end: 40, parent: 'root' },
    { id: 'a1', label: 'a1', start: 12, end: 20, parent: 'a' },
  ]));
  assert.deepEqual(rows.map((row) => [row.span.id, row.depth]), [['root', 0], ['a', 1], ['a1', 2], ['b', 1]]);
});

test('the critical path walks back from the end through what each span waited on', () => {
  const document = doc([
    { id: 'root', label: 'root', start: 0, end: 100 },
    { id: 'first', label: 'first', start: 5, end: 40, parent: 'root' },
    { id: 'parallel', label: 'parallel', start: 6, end: 30, parent: 'root' },
    { id: 'second', label: 'second', start: 42, end: 95, parent: 'root' },
    { id: 'inner', label: 'inner', start: 50, end: 90, parent: 'second' },
    // Outlives its parent: the parent returned without it, so it is not a wait.
    { id: 'async', label: 'async', start: 96, end: 140, parent: 'root' },
  ]);
  const path = criticalPath(document);
  assert.deepEqual(new Set(path), new Set(['root', 'second', 'inner', 'first']));
  assert.ok(!path.includes('parallel'), 'a parallel sibling that finished earlier is not on the path');
  assert.ok(!path.includes('async'), 'a span that outlives its parent is not on the path');
  assert.deepEqual([...overruns(document).entries()], [['async', 100]]);
});

test('the checkout example leaves its parallel and fire-and-forget spans off the critical path', () => {
  const document = example('checkout-request.waterfall.json');
  const critical = new Set(criticalPath(document));
  const off = document.spans.filter((span) => !critical.has(span.id)).map((span) => span.id);
  assert.deepEqual(off.sort(), ['address', 'promotions', 'receipt', 'tokenize']);
});

test('problems: backwards spans, unknown parents and services, early children, loops', () => {
  assert.deepEqual(waterfallProblems(doc([{ id: 'a', label: 'a', start: 0, end: 10 }])), []);
  const problems = waterfallProblems(doc([
    { id: 'a', label: 'a', start: 10, end: 5 },
    { id: 'b', label: 'b', start: 0, end: 5, parent: 'ghost' },
    { id: 'c', label: 'c', start: 0, end: 5, service: 'nope' },
    { id: 'p', label: 'p', start: 10, end: 50 },
    { id: 'early', label: 'early', start: 9, end: 20, parent: 'p' },
    { id: 'x', label: 'x', start: 0, end: 1, parent: 'y' },
    { id: 'y', label: 'y', start: 0, end: 1, parent: 'x' },
  ], { links: [{ from: 'a', to: 'missing' }] }));
  const text = problems.join('\n');
  assert.match(text, /"a" ends \(5\) before it starts \(10\)/);
  assert.match(text, /"b" names unknown parent "ghost"/);
  assert.match(text, /"c" names unknown service "nope"/);
  assert.match(text, /"early" starts \(9\) before its parent "p" \(10\)/);
  assert.match(text, /x, y form a parent loop/);
  assert.match(text, /ends at unknown span "missing"/);
});

test('a child ending after its parent is allowed', () => {
  assert.deepEqual(waterfallProblems(doc([
    { id: 'p', label: 'p', start: 0, end: 10 },
    { id: 'c', label: 'c', start: 5, end: 30, parent: 'p' },
  ])), []);
});

test('export bars sit at their start and length, one row each', () => {
  const bars = waterfallBars(doc([
    { id: 'root', label: 'root', start: 100, end: 200 },
    { id: 'half', label: 'half', start: 150, end: 200, parent: 'root' },
  ]), { x: 0, y: 0, width: 1000, rowPitch: 40 });
  assert.deepEqual(bars.get('root'), { x: 0, y: 0, width: 1000, height: 28, depth: 0 });
  assert.deepEqual(bars.get('half'), { x: 500, y: 40, width: 500, height: 28, depth: 1 });
});

test('a one-span waterfall renders', () => {
  const result = render(doc([{ id: 'only', label: 'only span', start: 0, end: 3 }]));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.html, /data-node-id="only"/);
});

test('an empty or invalid waterfall fails through diagnostics, not a crash', () => {
  const empty = render(doc([]), 'validate');
  assert.notEqual(empty.status, 0);
  assert.doesNotMatch(empty.stderr, /\bat .*\.mjs:\d+/, 'a stack trace leaked');
  const backwards = render(doc([{ id: 'a', label: 'a', start: 10, end: 0 }]), 'validate');
  assert.notEqual(backwards.status, 0);
  assert.match(`${backwards.stdout}${backwards.stderr}`, /ends \(0\) before it starts \(10\)/);
  assert.doesNotMatch(backwards.stderr, /\bat .*\.mjs:\d+/, 'a stack trace leaked');
});

test('errors are marked by shape, the critical path by a rule, durations where they fit', () => {
  const result = render(example('slow-page-load.waterfall.json'));
  assert.equal(result.status, 0, result.stderr);
  const { html } = result;
  for (const id of ['recommendations', 'recs-score']) {
    const group = html.match(new RegExp(`<g id="node-${id}"[\\s\\S]*?\\n {8}</g>`))?.[0] ?? '';
    assert.match(group, /data-waterfall-error=""/, `${id} has no error glyph`);
    assert.match(group, /data-waterfall-error-outline=""/, `${id} has no error outline`);
  }
  const criticalIds = [...html.matchAll(/<g id="node-([^"]+)"[\s\S]*?\n {8}<\/g>/g)]
    .filter((match) => match[0].includes('data-waterfall-critical=""')).map((match) => match[1]);
  assert.deepEqual(new Set(criticalIds), new Set(criticalPath(example('slow-page-load.waterfall.json'))));
  assert.equal((html.match(/data-waterfall-critical=""/g) ?? []).length, criticalIds.length);
  assert.match(html, /data-waterfall-duration="inside"[^>]*>3\.84 s</);
  assert.match(html, /data-waterfall-duration="beside"[^>]*>8 ms</);
  // The beacon outlives the page and is drawn so.
  assert.match(html.match(/<g id="node-beacon"[\s\S]*?\n {8}<\/g>/)[0], /data-waterfall-overrun=""/);
});

test('every axis tick label is a 1/2/5 multiple, in one display unit', () => {
  const { html } = render(example('slow-page-load.waterfall.json'));
  const labels = [...html.matchAll(/data-waterfall-tick="[^"]*"[^>]*>([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(labels, ['0 s', '1 s', '2 s', '3 s', '4 s']);
  const checkout = render(example('checkout-request.waterfall.json')).html;
  assert.deepEqual([...checkout.matchAll(/data-waterfall-tick="[^"]*"[^>]*>([^<]+)</g)].map((match) => match[1]),
    ['0 ms', '100 ms', '200 ms', '300 ms', '400 ms']);
});

test('200 spans render with every span drawn once', () => {
  const spans = [{ id: 's0', label: 'root', start: 0, end: 10000 }];
  for (let index = 1; index < 200; index += 1) {
    const parent = `s${Math.floor((index - 1) / 3)}`;
    const parentSpan = spans[Math.floor((index - 1) / 3)];
    spans.push({ id: `s${index}`, label: `call ${index}`, start: parentSpan.start + 1, end: parentSpan.start + Math.max(2, (parentSpan.end - parentSpan.start) / 2), parent });
  }
  const result = render(doc(spans, { unit: 'us' }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal((result.html.match(/data-node-id="s\d+"/g) ?? []).length, 200);
});

test('Arabic isolates the durations it interpolates', () => {
  const result = render(doc([
    { id: 'p', label: 'p', start: 0, end: 10 },
    { id: 'c', label: 'c', start: 5, end: 30, parent: 'p' },
  ], { meta: { title: 'Trace', locale: 'ar' } }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.html, /⁨\d+ ms⁩/);
});

test('a span\'s accessible name says its status and whether it is on the critical path', () => {
  const { html } = render(example('slow-page-load.waterfall.json'));
  const aria = (id) => html.match(new RegExp(`<g id="node-${id}"[^>]*aria-label="([^"]*)"`))?.[1] ?? '';
  assert.match(aria('recommendations'), /error status/);
  assert.match(aria('recommendations'), /on the critical path/);
  for (const id of criticalPath(example('slow-page-load.waterfall.json'))) {
    assert.match(aria(id), /on the critical path/, `${id} is critical but its name does not say so`);
  }
  assert.doesNotMatch(aria('beacon'), /on the critical path/);
});

test('a link is routed clear of every bar between its rows', () => {
  // The source ends late and low; the target starts early and high; every row
  // between holds a bar across the source's end. A route straight up from the
  // source's end would cut through all of them.
  const spans = [
    { id: 'root', label: 'root', start: 0, end: 100 },
    { id: 'target', label: 'target', start: 1, end: 3, parent: 'root' },
  ];
  for (let index = 0; index < 6; index += 1) spans.push({ id: `wall${index}`, label: `wall ${index}`, start: 40 + index, end: 85, parent: 'root' });
  spans.push({ id: 'source', label: 'source', start: 50, end: 70, parent: 'root' });
  const result = render(doc(spans, { links: [{ from: 'source', to: 'target' }] }));
  assert.equal(result.status, 0, result.stderr);
  const points = result.html.match(/data-composition-points="([^"]+)"/)[1].split(';').map((pair) => pair.split(',').map(Number));
  const bars = [...result.html.matchAll(/<g id="node-([^"]+)"[\s\S]*?<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="3" class="c-mask"/g)]
    .map(([, id, x, y, w, h]) => ({ id, x: +x, y: +y, w: +w, h: +h }));
  assert.equal(bars.length, spans.length);
  for (const bar of bars.filter((entry) => entry.id !== 'source' && entry.id !== 'target')) {
    for (let index = 0; index < points.length - 1; index += 1) {
      const [[x0, y0], [x1, y1]] = [points[index], points[index + 1]];
      const crosses = Math.max(x0, x1) > bar.x && Math.min(x0, x1) < bar.x + bar.w
        && Math.max(y0, y1) > bar.y && Math.min(y0, y1) < bar.y + bar.h;
      assert.ok(!crosses, `segment ${index} of the link crosses ${bar.id}`);
    }
  }
});

test('the gantt export says when its clock-style axis wraps', async () => {
  const { toMermaid } = await import('../../export/src/mermaid.mjs');
  const short = toMermaid(doc([{ id: 'a', label: 'a', start: 0, end: 5 }], { unit: 's' }), 'waterfall');
  assert.ok(!short.dropped.some((line) => /wraps every 60 minutes/.test(line)));
  const long = toMermaid(doc([{ id: 'a', label: 'a', start: 0, end: 5400 }], { unit: 's' }), 'waterfall');
  assert.ok(long.dropped.some((line) => /wraps every 60 minutes/.test(line)), long.dropped.join('\n'));
});
