// Trace import: an OpenTelemetry or Jaeger JSON export becomes a waterfall.
//
// The importer's promise is the Mermaid importer's: never guess. So the tests
// hold it to both halves -- what it maps lands in the right field with the
// right time, and what it cannot map comes back as a Gap naming where it was,
// never as a silent drop and never as an invented value (a service kind, a
// parent for an orphan, a shifted clock).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { importTrace } from '../../import/src/trace.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

// Through the CLI rather than by importing the generated validators: those
// are typed for core's own build, which this package's typecheck excludes.
function validates(document) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-trace-validate-'));
  try {
    const file = path.join(dir, 'doc.json');
    fs.writeFileSync(file, JSON.stringify(document));
    const result = spawnSync(process.execPath, [path.join(repoRoot, 'packages/core/bin/mirofy.mjs'), 'validate', 'waterfall', file, '--json'],
      { encoding: 'utf8' });
    return { ok: result.status === 0, detail: `${result.stdout}${result.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const otlp = () => ({
  resourceSpans: [
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'storefront' } }, { key: 'host.name', value: { stringValue: 'web-1' } }] },
      scopeSpans: [{
        spans: [
          { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', name: 'GET /cart', kind: 2,
            // Past 2^53: a Number would round these to the same value.
            startTimeUnixNano: '1702468800000000000', endTimeUnixNano: '1702468800250000001', status: {} },
          { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: 'a1b2c3d4e5f60718', parentSpanId: '00f067aa0ba902b7', name: 'render',
            startTimeUnixNano: '1702468800180000000', endTimeUnixNano: '1702468800245500500', status: { code: 2 } },
        ],
      }],
    },
    {
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'cart-api' } }] },
      scopeSpans: [{
        spans: [
          { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '1111111111111111', parentSpanId: '00f067aa0ba902b7', name: 'load cart',
            startTimeUnixNano: '1702468800010000000', endTimeUnixNano: '1702468800170000000', status: { code: 'STATUS_CODE_OK' },
            attributes: [{ key: 'db.system', value: { stringValue: 'postgresql' } }],
            events: [{ name: 'cache miss' }],
            links: [{ traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: 'a1b2c3d4e5f60718' }] },
        ],
      }],
    },
  ],
});

const jaeger = () => ({
  data: [{
    traceID: 'abc123',
    spans: [
      { traceID: 'abc123', spanID: 'root1', operationName: 'HTTP GET /orders', references: [], startTime: 1702468800000000, duration: 90000, tags: [], processID: 'p1' },
      { traceID: 'abc123', spanID: 'db1', operationName: 'SELECT orders', references: [{ refType: 'CHILD_OF', traceID: 'abc123', spanID: 'root1' }],
        startTime: 1702468800010000, duration: 40000, tags: [{ key: 'error', type: 'bool', value: true }, { key: 'db.type', value: 'sql' }], processID: 'p2', logs: [{ timestamp: 1 }] },
      { traceID: 'abc123', spanID: 'mail1', operationName: 'send mail', references: [{ refType: 'FOLLOWS_FROM', traceID: 'abc123', spanID: 'db1' }],
        startTime: 1702468800060000, duration: 5000, tags: [], processID: 'p1' },
      { traceID: 'abc123', spanID: 'orphan', operationName: 'retry', references: [{ refType: 'CHILD_OF', traceID: 'abc123', spanID: 'gone' }],
        startTime: 1702468800070000, duration: 1000, tags: [], processID: 'p1' },
    ],
    processes: { p1: { serviceName: 'orders', tags: [] }, p2: { serviceName: 'postgres', tags: [{ key: 'hostname', value: 'db-1' }] } },
  }],
});

test('an OpenTelemetry export maps ids, parents, services, times and status, in microseconds from the start', () => {
  const { document, diagramType, gaps } = importTrace(JSON.stringify(otlp()));
  assert.equal(diagramType, 'waterfall');
  const verdict = validates(document);
  assert.ok(verdict.ok, verdict.detail);
  assert.equal(document.unit, 'us');
  const byId = new Map(document.spans.map((span) => [span.id, span]));
  assert.deepEqual(byId.get('s-00f067aa0ba902b7'), { id: 's-00f067aa0ba902b7', label: 'GET /cart', start: 0, end: 250000.001, service: 'svc-storefront' });
  assert.equal(byId.get('s-a1b2c3d4e5f60718').parent, 's-00f067aa0ba902b7');
  assert.equal(byId.get('s-a1b2c3d4e5f60718').status, 'error');
  assert.equal(byId.get('s-a1b2c3d4e5f60718').end, 245500.5);
  assert.equal(byId.get('s-1111111111111111').status, 'ok');
  assert.deepEqual(document.links, [{ from: 's-a1b2c3d4e5f60718', to: 's-1111111111111111' }]);
  // A trace does not say what kind of thing a service is, so none is invented.
  assert.deepEqual(document.services, [{ id: 'svc-storefront', label: 'storefront' }, { id: 'svc-cart-api', label: 'cart-api' }]);
  const text = gaps.map((gap) => `${gap.path} ${gap.text}`).join('\n');
  for (const field of ['kind', 'attributes', 'events', 'resource attributes']) assert.match(text, new RegExp(`${field} on \\d+`), field);
  assert.match(text, /services\[\]\.kind/);
});

test('a Jaeger export maps CHILD_OF to parent, FOLLOWS_FROM to a link, and the error tag to status', () => {
  const { document, gaps } = importTrace(jaeger());
  const verdict = validates(document);
  assert.ok(verdict.ok, verdict.detail);
  const byId = new Map(document.spans.map((span) => [span.id, span]));
  assert.deepEqual(byId.get('s-db1'), { id: 's-db1', label: 'SELECT orders', start: 10000, end: 50000, parent: 's-root1', service: 'svc-postgres', status: 'error' });
  assert.deepEqual(document.links, [{ from: 's-db1', to: 's-mail1' }]);
  // An orphan stays a root and says so; it is not adopted by a guessed parent.
  assert.equal(byId.get('s-orphan').parent, undefined);
  const text = gaps.map((gap) => gap.text).join('\n');
  assert.match(text, /names parent gone, which is not in the export/);
  assert.match(text, /logs on 1 span/);
  assert.match(text, /tags on 1 span/);
  assert.match(text, /process tags on 1 trace/);
});

test('clock skew is reported, never corrected', () => {
  const input = jaeger();
  input.data[0].spans[1].startTime = 1702468799999000; // 1 ms before its parent
  const { document, gaps } = importTrace(input);
  // The times are the export's own: the child is earliest, so the axis starts there.
  assert.equal(document.spans.find((span) => span.id === 's-db1').start, 0);
  assert.equal(document.spans.find((span) => span.id === 's-root1').start, 1000);
  assert.ok(gaps.some((gap) => /starts 1000 µs before its parent s-root1/.test(gap.text)));
});

test('mirofy import trace writes a waterfall that renders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-trace-import-'));
  try {
    const input = path.join(dir, 'trace.json');
    const output = path.join(dir, 'trace.waterfall.json');
    fs.writeFileSync(input, JSON.stringify(jaeger()));
    const cli = path.join(repoRoot, 'packages/core/bin/mirofy.mjs');
    const imported = spawnSync(process.execPath, [cli, 'import', 'trace', input, output, '--json'], { encoding: 'utf8' });
    assert.equal(imported.status, 0, imported.stderr);
    const report = JSON.parse(imported.stdout);
    assert.equal(report.format, 'trace');
    assert.equal(report.diagramType, 'waterfall');
    assert.ok(report.gaps.length > 0);
    const rendered = spawnSync(process.execPath, [cli, 'render', 'waterfall', output, path.join(dir, 'out.html')], { encoding: 'utf8' });
    assert.equal(rendered.status, 0, rendered.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('something that is not a trace export is refused, naming both formats', () => {
  assert.throws(() => importTrace('{"hello": 1}'), /OpenTelemetry .* Jaeger/);
});

test('mirofy import trace never overwrites its input: the default output is <stem>.waterfall.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-trace-default-'));
  try {
    const input = path.join(dir, 'trace.json');
    const original = JSON.stringify(jaeger());
    fs.writeFileSync(input, original);
    const cli = path.join(repoRoot, 'packages/core/bin/mirofy.mjs');
    const imported = spawnSync(process.execPath, [cli, 'import', 'trace', input, '--json'], { encoding: 'utf8' });
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(JSON.parse(imported.stdout).output, path.join(dir, 'trace.waterfall.json'));
    assert.equal(fs.readFileSync(input, 'utf8'), original, 'the trace export was changed');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'trace.waterfall.json'), 'utf8')).diagram_type, 'waterfall');

    // Naming the input as the output is refused, and the input survives.
    const refused = spawnSync(process.execPath, [cli, 'import', 'trace', input, input], { encoding: 'utf8' });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /is the input file/);
    assert.equal(fs.readFileSync(input, 'utf8'), original, 'the trace export was overwritten');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const oneSpanOtlp = (span, extra = {}) => ({
  resourceSpans: [{ scopeSpans: [{ spans: [{ spanId: 'a', name: 'a', startTimeUnixNano: '1000', endTimeUnixNano: '5000', ...span }, ...(extra.more ?? [])] }] }],
});
const gapTexts = (input) => importTrace(input).gaps.map((gap) => `${gap.path}: ${gap.text}`).join('\n');

test('a status the importer cannot read is a gap, never a guess', () => {
  assert.match(gapTexts(oneSpanOtlp({ status: { code: 7 } })), /status\/code: status code 7 is not one OpenTelemetry defines/);
  assert.match(gapTexts(oneSpanOtlp({ status: 'ERROR' })), /\/status: status is string "ERROR", not an object/);
  assert.equal(importTrace(oneSpanOtlp({ status: { code: 7 } })).document.spans[0].status, undefined);

  const jaegerSpan = (tags) => ({ data: [{ traceID: 't', spans: [{ spanID: 'a', operationName: 'a', startTime: 10, duration: 5, tags }] }] });
  assert.match(gapTexts(jaegerSpan([{ key: 'otel.status_code', value: 'WEIRD' }])), /otel\.status_code "WEIRD" is not OK, ERROR or UNSET/);
  assert.match(gapTexts(jaegerSpan([{ key: 'error', value: 'maybe' }])), /error tag "maybe" is neither true nor false/);
  assert.equal(gapTexts(jaegerSpan([{ key: 'otel.status_code', value: 'UNSET' }])), '');
});

test('Jaeger references, processes and lists the importer cannot carry are gaps', () => {
  const trace = {
    data: [{
      traceID: 't',
      processes: { p1: { serviceName: 'web' } },
      spans: [
        { spanID: 'a', operationName: 'a', startTime: 10, duration: 50, processID: 'p1' },
        { spanID: 'b', operationName: 'b', startTime: 20, duration: 10, processID: 'p1',
          references: [{ refType: 'CHILD_OF', spanID: 'a' }, { refType: 'CHILD_OF', spanID: 'z' }, { refType: 'SPAWNED_BY', spanID: 'a' }] },
        { spanID: 'c', operationName: 'c', startTime: 30, duration: 5, processID: 'nope', tags: 'x', references: [null] },
      ],
    }],
  };
  const texts = gapTexts(trace);
  assert.match(texts, /span b has 2 CHILD_OF references; the first \(a\) is its parent/);
  assert.match(texts, /references\/2: reference type "SPAWNED_BY" is neither CHILD_OF nor FOLLOWS_FROM/);
  assert.match(texts, /processID: processID "nope" is not in the trace's processes/);
  assert.match(texts, /spans\/2\/tags: expected a list, found string "x"/);
  assert.match(texts, /spans\/2\/references\/0: expected an object, found null/);
  assert.equal(importTrace(trace).document.spans.find((span) => span.id === 's-b').parent, 's-a');
});

test('duplicate and colliding span ids, unsafe nanosecond numbers, backwards spans and long labels are reported', () => {
  const duplicate = oneSpanOtlp({}, { more: [{ spanId: 'a', name: 'again', startTimeUnixNano: '1000', endTimeUnixNano: '2000' }] });
  assert.equal(importTrace(duplicate).document.spans.length, 1);
  assert.match(gapTexts(duplicate), /span id a appears again/);

  const colliding = oneSpanOtlp({ spanId: 'a.b' }, { more: [{ spanId: 'a_b', name: 'b', startTimeUnixNano: '1000', endTimeUnixNano: '2000' }] });
  assert.deepEqual(importTrace(colliding).document.spans.map((span) => span.id), ['s-a_b', 's-a_b-2']);
  assert.match(gapTexts(colliding), /span ids a\.b and a_b both become s-a_b as document ids; a_b is written as s-a_b-2/);

  // 1702468800123456789 is not representable as a double; JSON.parse has already rounded it.
  const unsafe = '{"resourceSpans":[{"scopeSpans":[{"spans":[{"spanId":"a","name":"a","startTimeUnixNano":"1702468800000000000","endTimeUnixNano":"1702468800500000000"},'
    + '{"spanId":"b","name":"b","startTimeUnixNano":1702468800123456789,"endTimeUnixNano":"1702468800200000000"}]}]}]}';
  assert.equal(importTrace(unsafe).document.spans.length, 1);
  assert.match(gapTexts(unsafe), /span b was not imported: startTimeUnixNano \d+ is a JSON number past 2\^53, so the JSON parser has already rounded it/);

  assert.match(gapTexts(oneSpanOtlp({ startTimeUnixNano: '9000' })), /span a ends 4 µs before it starts/);
  assert.match(gapTexts(oneSpanOtlp({ name: 'x'.repeat(90) })), /label is 90 characters/);
});
