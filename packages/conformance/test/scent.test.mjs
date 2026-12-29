// Scent phase 1, the pure core: strength, tidy, parse and serialise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HALF_LIVES, MAX_RECORD_BYTES, REMOVE_BELOW, ScentError, parseStore, recordKey, serialise, strengthOf, tidy, validRecord,
} from '../../explain/src/scent.mjs';

const DAY = 86400e3;
const NOW = Date.parse('2026-12-29T00:00:00.000Z');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
/** @param {Record<string, unknown>} [over] @returns {any} */
const make = (over = {}) => ({
  v: 1, kind: 'alarm', source: 'revert', path: 'src/a.mjs', t: new Date(NOW).toISOString(),
  deposit: 1, halfLife: HALF_LIVES['alarm:revert'], evidence: { reverted: A, revert: B }, ...over,
});
const atAge = (ms, over = {}) => make({ t: new Date(NOW - ms).toISOString(), ...over });

test('strengthOf: the deposit at t, half after one half-life, half after 30 days for a revert', () => {
  assert.equal(strengthOf(make({ deposit: 2 }), NOW), 2);
  assert.equal(strengthOf(atAge(10 * DAY, { halfLife: 10 * DAY }), NOW), 0.5);
  assert.equal(strengthOf(atAge(30 * DAY), NOW), 0.5);
});

test('strengthOf: a clock before t returns the deposit', () => {
  assert.equal(strengthOf(make({ deposit: 3 }), NOW - 5 * DAY), 3);
});

test('tidy: removes 0.049, keeps 0.051, drops duplicate keys keeping the first, stable order', () => {
  assert.equal(REMOVE_BELOW, 0.05);
  const low = make({ deposit: 0.049, path: 'low.mjs' });
  const high = make({ deposit: 0.051, path: 'high.mjs' });
  assert.deepEqual(tidy([low, high], NOW), { kept: [high], removed: 1 });
  const first = make({ deposit: 2 });
  const second = make({ deposit: 5 });
  const other = make({ path: 'z.mjs' });
  const out = tidy([first, other, second], NOW);
  assert.deepEqual(out.kept, [first, other]);
  assert.equal(out.removed, 1);
});

test('parseStore: gaps for bad JSON, ../ path, a 2 KB line, a short sha, with 1-based line numbers', () => {
  const lines = [
    serialise(make()),
    '{not json',
    '',
    JSON.stringify(make({ path: '../x' })),
    JSON.stringify(make({ path: 'p'.repeat(2048) })),
    JSON.stringify(make({ evidence: { reverted: 'abc', revert: B } })),
    serialise(make({ path: 'ok.mjs' })),
  ];
  const { records, gaps } = parseStore(lines.join('\n'));
  assert.equal(records.length, 2);
  assert.deepEqual(gaps.map((g) => g.line), [2, 4, 5, 6]);
  for (const gap of gaps) assert.equal(typeof gap.reason, 'string');
  assert.ok(!gaps.some((g) => g.reason.includes('{not json')));
});

test('validRecord: rejects extra and missing keys, leading slash, bad time, bad deposit, bad half-life, unknown kind', () => {
  assert.equal(validRecord(make()).ok, true);
  const bad = [
    { ...make(), extra: 1 },
    (() => { const r = make(); delete r.deposit; return r; })(),
    make({ path: '/abs' }), make({ path: 'a/../b' }), make({ t: 'yesterday' }), make({ t: '2026-12-29T00:00:00+01:00' }),
    make({ deposit: 0 }), make({ deposit: 11 }), make({ deposit: Infinity }), make({ halfLife: 0 }),
    make({ kind: 'note' }), make({ source: 'x' }), make({ evidence: { reverted: A, revert: B, extra: A } }),
    make({ evidence: { reverted: A.toUpperCase(), revert: B } }), null, [], 'x',
  ];
  for (const value of bad) assert.equal(validRecord(value).ok, false, JSON.stringify(value));
});

test('serialise: round-trips through parseStore, keeps key order, refuses an over-long record', () => {
  const record = make();
  const line = serialise(record);
  assert.ok(!line.includes('\n'));
  assert.deepEqual(Object.keys(JSON.parse(line)), ['v', 'kind', 'source', 'path', 't', 'deposit', 'halfLife', 'evidence']);
  assert.deepEqual(parseStore(`${line}\n`), { records: [record], gaps: [] });
  assert.throws(() => serialise(make({ path: 'p'.repeat(MAX_RECORD_BYTES) })), ScentError);
});

test('recordKey: kind|source|path|revert sha', () => {
  assert.equal(recordKey(make()), `alarm|revert|src/a.mjs|${B}`);
});
