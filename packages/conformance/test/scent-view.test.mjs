// Rendering of marks: text, Markdown and JSON, all inert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scentJson, scentJsonText, scentMarkdown, scentText } from '../../explain/src/scent-view.mjs';

const NOW = Date.parse('2026-12-03T10:00:00Z');
const mark = (p, n, { via = null, strength = 0.71, t = '2026-11-18T10:00:00.000Z' } = {}) => ({
  path: p, strength, via,
  record: {
    v: 1, kind: 'alarm', source: 'revert', path: via ? via.file : p, t, deposit: 1, halfLife: 2592000000,
    evidence: { reverted: `${5}d6e7f8`.padEnd(40, '0').slice(0, 39) + n, revert: `1a2b3c4`.padEnd(39, '0') + n },
  },
});
const result = (marks, gaps = []) => ({ now: NOW, paths: ['a.js'], marks, gaps, store: '/abs/x/scent.jsonl', storeShown: '.git/mirofy/scent.jsonl' });
const BIDI = String.fromCharCode(0x202e);

test('text: one line per mark with strength, kind, path, shas and whole days', () => {
  const out = scentText({ ...result([mark('src/a.js', 1), mark('src/a.js', 2, { via: { file: 'src/b.js' }, strength: 0.356 })]), paths: ['src/a.js'] });
  const lines = out.split('\n');
  assert.equal(lines[0], 'src/a.js');
  assert.equal(lines[1], '0.71  alarm  src/a.js  reverted in 1a2b3c4 (reverts 5d6e7f8), 15 days ago');
  assert.match(lines[2], /^0\.36 {2}alarm {2}src\/a\.js {2}reverted in 1a2b3c4 \(reverts 5d6e7f8\), 15 days ago, through an import of src\/b\.js$/);
});

test('text: no marks, a future mark, and a heading per path', () => {
  assert.equal(scentText(result([])), 'a.js\nno marks on a.js');
  const future = scentText(result([mark('a.js', 1, { t: '2027-01-01T00:00:00.000Z' })]));
  assert.match(future, /, 0 days ago/);
  const several = scentText({ ...result([mark('a.js', 1)]), paths: ['a.js', 'b.js'] });
  assert.match(several, /^a\.js\n/m);
  assert.match(several, /^b\.js\nno marks on b\.js$/m);
});

test('twelve marks render eight lines and "…and 4 more"; JSON has all twelve', () => {
  const marks = Array.from({ length: 12 }, (_, i) => mark('a.js', i, { strength: 0.9 - i * 0.01 }));
  const lines = scentText(result(marks)).split('\n');
  assert.equal(lines.length, 10);
  assert.equal(lines[9], '…and 4 more');
  assert.equal(scentMarkdown(result(marks)).split('\n').filter((l) => l.startsWith('- ')).length, 8);
  assert.match(scentMarkdown(result(marks)), /…and 4 more/);
  assert.equal(scentJson(result(marks)).marks.length, 12);
});

test('gaps are listed after the marks', () => {
  const out = scentText(result([mark('a.js', 1)], [{ line: 3, reason: 'bad line' }, { path: '../x', reason: 'not a path inside the repository' }]));
  const lines = out.split('\n');
  assert.match(lines.at(-2), /^gap: line 3: "?bad line"?$|bad line/);
  assert.match(lines.at(-1), /not a path inside the repository/);
});

test('hostile strings never reach output raw', () => {
  const hostile = `evil${BIDI}\u001b[31m\nname.js`;
  const m = mark(hostile, 1);
  const r = result([m], [{ reason: `oops ${BIDI}\u0007` }]);
  for (const out of [scentText(r), scentMarkdown(r), scentJsonText(r)]) {
    assert.ok(!out.includes(BIDI), 'no bidi');
    assert.ok(!out.includes('\u001b'), 'no escape');
    assert.ok(!out.includes('\u0007'), 'no bell');
  }
  assert.equal(scentText(r).split('\n').length, 3, 'the hostile newline did not make a line');
});

test('JSON: plain object, rounded strength, ISO now, no absolute store path', () => {
  const json = scentJson(result([mark('a.js', 1, { strength: 0.123456789 })]));
  assert.equal(json.now, '2026-12-03T10:00:00.000Z');
  assert.equal(json.store, '.git/mirofy/scent.jsonl');
  assert.equal(json.marks[0].strength, 0.1235);
  assert.deepEqual(Object.keys(json.marks[0]), ['path', 'kind', 'source', 'strength', 'via', 't', 'evidence']);
  assert.equal(json.marks[0].via, null);
  assert.equal(scentJson({ ...result([]), storeShown: undefined }).store, '<git-common-dir>/mirofy/scent.jsonl');
});

test('output is identical across two runs with the same now', () => {
  const r = result([mark('a.js', 1), mark('b.js', 2, { via: { file: 'a.js' } })]);
  assert.equal(scentText(r), scentText(r));
  assert.equal(scentMarkdown(r), scentMarkdown(r));
  assert.equal(scentJsonText(r), scentJsonText(r));
});

test('JSON: scentJson is raw data and scentJsonText escapes once', () => {
  const name = `a${BIDI}b.js`;
  const r = result([mark(name, 1)]);
  assert.equal(scentJson(r).marks[0].path, name);
  const text = scentJsonText(r);
  assert.ok(!text.includes(BIDI));
  assert.ok(text.includes('\\u202e'));
  assert.ok(!text.includes('\\\\u202e'), 'escaped once');
  assert.equal(JSON.parse(text).marks[0].path, name);
});

test('a path with backticks stays inside one code span in Markdown', () => {
  const name = 'a``b`.js';
  const out = scentMarkdown({ ...result([mark(name, 1)]), paths: [name] });
  assert.ok(out.includes('````' + ' ' + name + ' ' + '````') || out.includes('```a``b`.js```') || out.includes('``` ' + name + ' ```'), out);
  assert.ok(out.includes('### ```'), 'the heading fence is longer than the longest run inside');
  const empty = scentMarkdown({ ...result([]), paths: [''] });
  assert.ok(empty.includes('`""`') && !/(^|[^`])``([^`]|$)/.test(empty), empty);
});

test('an absolute rejected input is not echoed', () => {
  const gaps = [{ path: '<outside the repository>', reason: 'not a path inside the repository' }];
  for (const out of [scentText(result([], gaps)), scentMarkdown(result([], gaps)), scentJsonText(result([], gaps))]) {
    assert.ok(out.includes('<outside the repository>') || out.includes('\\u003c') || out.includes('&lt;'), out);
  }
});
