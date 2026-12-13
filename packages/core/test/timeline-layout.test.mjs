// The timeline type: its validation, its tick choice and its label placement,
// asserted on the layout's numbers rather than read off an SVG, plus the few
// facts only a real render can show (diagnostics on the wire, determinism
// across time zones, an empty document that still draws).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { layoutTimeline, parseInstant } from '../renderers/timeline/layout.mjs';
import { translateMessage } from '../renderers/shared/i18n.mjs';
import * as validators from '../renderers/shared/generated-validators.mjs';

const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const renderer = path.join(coreRoot, 'renderers/timeline/render-timeline.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-timeline-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const lay = (doc, locale = 'en') => layoutTimeline(doc, { locale, text: (key, values) => translateMessage(locale, key, values) });
const base = (extra = {}) => ({ schema_version: 1, diagram_type: 'timeline', meta: { title: 'T' }, events: [], ...extra });
const example = (name) => JSON.parse(fs.readFileSync(path.join(coreRoot, 'examples', name), 'utf8'));

function render(doc, env = {}) {
  const input = path.join(tmp, `in-${Math.random().toString(36).slice(2)}.json`);
  const output = input.replace(/\.json$/, '.html');
  fs.writeFileSync(input, JSON.stringify(doc));
  const result = spawnSync(process.execPath, [renderer, input, output], {
    encoding: 'utf8', env: { ...process.env, MIROFY_DIAGNOSTIC_FORMAT: 'json', ...env },
  });
  return { ...result, html: result.status === 0 ? fs.readFileSync(output, 'utf8') : '' };
}

/** Ten-a-month events in three lanes, with a long quiet gap in the middle. */
function busy(count) {
  const kinds = ['milestone', 'release', 'incident', 'change', 'note'];
  const events = [];
  let t = Date.UTC(2019, 0, 10);
  for (let i = 0; i < count; i += 1) {
    t += (i === Math.floor(count / 2) ? 900 : 5 + ((i * 37) % 23)) * 86_400_000;
    events.push({
      id: `e${i}`,
      label: i % 7 === 0 ? `A considerably longer event label ${i}` : `Event ${i}`,
      at: new Date(t).toISOString().slice(0, 10),
      lane: ['a', 'b', 'c'][i % 3],
      kind: kinds[i % 5],
    });
  }
  return base({ lanes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }], events });
}

test('timeline: impossible calendar dates are refused, real ones parsed in UTC', () => {
  assert.equal(parseInstant('2024-02-30'), null);
  assert.equal(parseInstant('2023-02-29'), null);
  assert.equal(parseInstant('2024-13-01'), null);
  assert.equal(parseInstant('2024-03-14T24:00Z'), null);
  assert.equal(parseInstant('March 14'), null);
  assert.equal(parseInstant('2024-02-29').ms, Date.UTC(2024, 1, 29));
  assert.equal(parseInstant('2024-03-14T09:05').ms, Date.UTC(2024, 2, 14, 9, 5));
  assert.equal(parseInstant('2024-03-14T09:05+02:00').ms, Date.UTC(2024, 2, 14, 7, 5));
  assert.equal(parseInstant('2024-03-14').hasTime, false);
});

test('timeline: a reversed span, an unknown lane, a bad date and a mixed axis are all reported, by code', () => {
  const { problems, layout } = lay(base({
    lanes: [{ id: 'ops', label: 'Ops' }],
    events: [
      { id: 'a', label: 'A', at: '2024-02-30', kind: 'note' },
      { id: 'b', label: 'B', at: '2024-03-01', lane: 'nowhere', kind: 'note' },
    ],
    spans: [{ id: 's', label: 'S', from: '2024-03-10', to: '2024-03-01' }],
  }));
  assert.equal(layout, null);
  const codes = problems.map((problem) => problem.code).sort();
  assert.deepEqual(codes, ['timeline/invalid-date', 'timeline/span-reversed', 'timeline/unknown-lane']);
  assert.equal(problems.find((p) => p.code === 'timeline/unknown-lane').path, '/events/1/lane');

  const mixed = lay(base({ events: [
    { id: 'a', label: 'A', at: '2024-03-01', kind: 'note' },
    { id: 'b', label: 'B', order: 2, kind: 'note' },
  ] }));
  assert.deepEqual(mixed.problems.map((p) => p.code), ['timeline/mixed-axis']);
});

test('timeline: validation errors reach the caller as diagnostics, not a crash', () => {
  const result = render(base({ events: [{ id: 'a', label: 'A', at: '2024-03-01', kind: 'note' }],
    spans: [{ id: 's', label: 'S', from: '2024-03-10', to: '2024-03-01' }] }));
  assert.notEqual(result.status, 0);
  const payload = JSON.parse(result.stderr.trim().split('\n').pop());
  assert.deepEqual(payload.diagnostics.map((d) => d.code), ['timeline/span-reversed']);
  assert.equal(payload.diagnostics[0].subject.path, '/spans/0');
});

test('timeline: an empty document and a one-event document both render', () => {
  const empty = render(base());
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.html, />No events yet</);
  const one = render(base({ events: [{ id: 'x', label: 'Launch', at: '2024-05-01', kind: 'release' }] }));
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.html, /data-node-id="x"/);
});

test('timeline: the tick unit follows the range, and a date-only document never shows clock times', () => {
  assert.match(lay(example('checkout-outage-postmortem.timeline.json')).layout.unit, /minute/);
  assert.equal(lay(example('product-releases.timeline.json')).layout.unit, 'quarter');
  const decade = lay(base({ events: [
    { id: 'a', label: 'A', at: '2010-01-01', kind: 'note' }, { id: 'b', label: 'B', at: '2024-06-01', kind: 'note' },
  ] })).layout;
  assert.match(decade.unit, /year/);
  const fortnight = lay(base({ events: [
    { id: 'a', label: 'A', at: '2024-03-01', kind: 'note' }, { id: 'b', label: 'B', at: '2024-03-15', kind: 'note' },
  ] })).layout;
  assert.match(fortnight.unit, /day|week/);
  const single = lay(base({ events: [{ id: 'a', label: 'A', at: '2024-03-01', kind: 'note' }] })).layout;
  assert.doesNotMatch(single.unit, /minute|hour/);
  for (const ticks of [decade.ticks, fortnight.ticks, single.ticks]) assert.ok(ticks.length >= 2);
});

test('timeline: tick labels never collide', () => {
  for (const doc of [busy(60), example('product-releases.timeline.json'), example('checkout-outage-postmortem.timeline.json')]) {
    const { ticks } = lay(doc).layout;
    for (let i = 1; i < ticks.length; i += 1) {
      const gap = ticks[i].x - ticks[i - 1].x;
      assert.ok(gap >= (ticks[i].label.length + ticks[i - 1].label.length) * 9.5 * 0.6 / 2, `${ticks[i - 1].label} / ${ticks[i].label}`);
    }
  }
});

test('timeline: labels never overlap, stay on the canvas, and no leader runs under another label', () => {
  for (const doc of [busy(5), busy(25), busy(60), example('product-releases.timeline.json'), example('checkout-outage-postmortem.timeline.json')]) {
    const { layout } = lay(doc);
    // Members of a cluster share one box; it is placed, and checked, once.
    const seen = new Set();
    const boxes = layout.events.filter((event) => !seen.has(event.box) && seen.add(event.box))
      .map((event) => ({ ...event.box, id: event.id, x0: event.x, markerY: event.markerY }));
    for (const box of boxes) {
      assert.ok(box.x >= 0 && box.x + box.width <= layout.width, `${box.id} leaves the canvas`);
      assert.ok(box.y >= 0 && box.y + box.height <= layout.axisY, `${box.id} crosses the axis`);
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = 0; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        if (i < j) {
          const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
          assert.ok(!overlap, `${a.id} overlaps ${b.id}`);
        }
        if (i === j) continue;
        // a's leader: the vertical from its marker to its box.
        const top = a.side === 'up' ? a.y + a.height : a.markerY;
        const bottom = a.side === 'up' ? a.markerY : a.y;
        const crosses = a.x0 > b.x && a.x0 < b.x + b.width && b.y < bottom - 9 && b.y + b.height > top + 9;
        assert.ok(!crosses, `${a.id}'s leader runs under ${b.id}`);
      }
    }
  }
});

test('timeline: labels alternate above and below before they stack', () => {
  const doc = base({ events: [0, 1, 2, 3].map((n) => ({ id: `e${n}`, label: `Event ${n}`, at: `2024-03-0${n + 1}`, kind: 'note' })) });
  const sides = lay(doc).layout.events.map((event) => `${event.box.side}${event.box.tier}`);
  assert.deepEqual(sides.slice(0, 2), ['up1', 'down1']);
});

test('timeline: a long quiet stretch becomes an axis break; an evenly sparse one does not', () => {
  assert.equal(lay(busy(30)).layout.breaks.length, 1);
  assert.equal(lay(example('checkout-outage-postmortem.timeline.json')).layout.breaks.length, 0);
});

test('timeline: an ordered document is laid out by step, with step ticks', () => {
  const { layout, problems } = lay(base({ events: [1, 2, 3].map((n) => ({ id: `s${n}`, label: `S${n}`, order: n, kind: 'change' })),
    spans: [{ id: 'p', label: 'P', from: 1, to: 3 }] }));
  assert.deepEqual(problems, []);
  assert.equal(layout.mode, 'order');
  assert.deepEqual(layout.ticks.map((tick) => tick.label), ['Step 1', 'Step 2', 'Step 3']);
  assert.ok(layout.events[0].x < layout.events[1].x && layout.events[1].x < layout.events[2].x);
});

test('timeline: dates are formatted in the document locale and in UTC, whatever the machine zone', () => {
  const doc = example('checkout-outage-postmortem.timeline.json');
  const utc = render(doc, { TZ: 'UTC' });
  const tokyo = render(doc, { TZ: 'Asia/Tokyo' });
  assert.equal(utc.status, 0, utc.stderr);
  assert.equal(utc.html, tokyo.html);
  assert.match(utc.html, />09:04 UTC</);
  const zh = lay(example('product-releases.timeline.json'), 'zh-CN').layout;
  assert.equal(zh.events.find((event) => event.id === 'v1-0').dateText, '2023年11月7日');
});

test('timeline: both examples validate against the schema', () => {
  for (const name of ['product-releases.timeline.json', 'checkout-outage-postmortem.timeline.json']) {
    assert.equal(validators.timeline(example(name)), true, JSON.stringify(validators.timeline.errors));
  }
  assert.equal(validators.timeline(base({ events: [{ id: 'a', label: 'A', kind: 'note' }] })), false,
    'an event with neither "at" nor "order" must fail the schema');
});

test('timeline: events at one instant share a marker with a count, and every one stays a node', () => {
  const events = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, label: `Same instant event ${i}`, at: '2024-03-10', kind: i % 3 ? 'release' : 'incident' }));
  events.push({ id: 'before', label: 'Earlier', at: '2024-03-01', kind: 'note' }, { id: 'after', label: 'Later', at: '2024-03-20', kind: 'note' });
  const doc = base({ events, relationships: [{ from: 's3', to: 'after', label: 'fixed by' }] });
  const { layout } = lay(doc);
  const clustered = layout.events.filter((event) => event.cluster);
  assert.equal(clustered.length, 40);
  assert.equal(new Set(clustered.map((event) => event.box)).size, 1, 'one shared box');
  assert.equal(clustered[0].cluster.count, 40);
  assert.ok(clustered[0].box.tier <= 2, `the cluster sits near its marker (tier ${clustered[0].box.tier})`);
  assert.ok(layout.height < 500, `forty same-day events no longer stack twenty tiers deep (${layout.height}px)`);
  assert.equal(layout.events.find((event) => event.id === 'before').cluster, undefined);

  const { status, html, stderr } = render(doc);
  assert.equal(status, 0, stderr);
  for (const event of events) assert.match(html, new RegExp(`data-node-id="${event.id}"`), event.id);
  const marker = /<g role="img" aria-label="([^"]*)">\s*<title>/.exec(html);
  assert.ok(marker, 'the shared marker has an accessible name');
  assert.match(marker[1], /^40 events at Mar 10, 2024: Same instant event 0; Same instant event 1;/);
  assert.match(marker[1], /Same instant event 39$/);
});

test('timeline: an event is announced with its kind and its commit, and a span with its kind', () => {
  const { status, html, stderr } = render(example('checkout-outage-postmortem.timeline.json'));
  assert.equal(status, 0, stderr);
  const aria = (id) => new RegExp(`data-node-id="${id}"[^>]*aria-label="([^"]*)"`).exec(html)?.[1] ?? '';
  const doc = example('checkout-outage-postmortem.timeline.json');
  const committed = doc.events.find((event) => event.commit);
  assert.match(aria(committed.id), new RegExp(`^Focus ${committed.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, [A-Z][a-z]+, .*commit ${committed.commit.slice(0, 7)}`));
  const incident = doc.events.find((event) => event.kind === 'incident');
  assert.match(aria(incident.id), /, Incident, /);
  const span = doc.spans.find((item) => item.kind && item.kind !== 'phase');
  assert.match(aria(span.id), new RegExp(`, ${translateMessage('en', `viewer.kind.${span.kind}`)}, `));

  // Not by colour alone: a non-phase span carries its kind's glyph.
  const group = new RegExp(`data-node-id="${span.id}"[\\s\\S]*?</g>\\s*</g>`).exec(html)?.[0] ?? '';
  assert.match(group, /<g aria-hidden="true"><path/);

  // The same name in another language.
  const fr = render({ ...doc, meta: { ...doc.meta, locale: 'fr' } });
  assert.match(new RegExp(`data-node-id="${incident.id}"[^>]*aria-label="([^"]*)"`).exec(fr.html)?.[1] ?? '', /Panne/);
});
