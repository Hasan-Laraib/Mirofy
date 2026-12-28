// Row 6.112. The importer's positional flowchart read: every link with its
// line and kind, chains and `&` groups expanded, arrows inside quoted labels
// left alone, nested subgraphs kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = async () => (await import('../../import/src/mermaid.mjs')).importMermaid;

test('[6.112] every flowchart link is read with its line and kind: directed, undirected and bidirectional', async () => {
  const importMermaid = await load();
  const { flow, gaps, document } = importMermaid('flowchart LR\na --> b\nb -.-> c\nc ==> d\nd --- e\ne -.- f\nf === g\ng ~~~ h\nh <--> i\ni <-.-> j\nj <==> k\nk ----> l\n');
  assert.equal(flow.direction, 'LR');
  assert.deepEqual(flow.edges.map((e) => [e.from, e.to, e.line, e.kind, e.link]), [
    ['a', 'b', 2, 'directed', '-->'], ['b', 'c', 3, 'directed', '-.->'], ['c', 'd', 4, 'directed', '==>'],
    ['d', 'e', 5, 'undirected', '---'], ['e', 'f', 6, 'undirected', '-.-'], ['f', 'g', 7, 'undirected', '==='],
    ['g', 'h', 8, 'undirected', '~~~'], ['h', 'i', 9, 'bidirectional', '<-->'], ['i', 'j', 10, 'bidirectional', '<-.->'],
    ['j', 'k', 11, 'bidirectional', '<==>'], ['k', 'l', 12, 'directed', '---->'],
  ]);
  assert.deepEqual(flow.nodes[0], { id: 'a', label: 'a', type: 'backend', line: 2 });
  assert.deepEqual(gaps, []);
  assert.equal(document.connections.length, 11);
  assert.equal(importMermaid('graph\na-->b').flow.direction, null);
});

test('[6.112] chains and & groups give one edge per pair, labels are read in every link form, and an arrow inside a quoted label is not a link', async () => {
  const importMermaid = await load();
  const text = 'flowchart TD\na --> b --> c\nd & e --> f & g\nA["x --> y"] --> B\nA -- uses --> C\nA -. maybe .-> D\nA == hot ==> E\nA -->|"q"| F\n';
  const { flow, document, gaps } = importMermaid(text);
  assert.deepEqual(gaps, []);
  assert.deepEqual(flow.edges.slice(0, 7).map((e) => [e.from, e.to, e.line]), [
    ['a', 'b', 2], ['b', 'c', 2], ['d', 'f', 3], ['d', 'g', 3], ['e', 'f', 3], ['e', 'g', 3], ['A', 'B', 4],
  ]);
  assert.deepEqual(flow.edges.slice(7).map((e) => [e.label, e.line]), [['uses', 5], ['maybe', 6], ['hot', 7], ['q', 8]]);
  assert.equal(flow.nodes.find((n) => n.id === 'A').label, 'x --> y');
  const pairs = document.connections.map((c) => `${c.from}>${c.to}`);
  assert.ok(pairs.includes('b>c') && pairs.includes('e>g'));
  assert.deepEqual(importMermaid(text.replace(/\n/g, '\r\n')).flow, flow);
});

test('[6.112] import keeps its document and gaps: links it cannot read stay gaps with their line, subgraphs nest, other diagram kinds have no flow', async () => {
  const importMermaid = await load();
  const unread = importMermaid('flowchart TD\na --x b\na --o c\nclassDef hot fill:#f96\n');
  assert.deepEqual(unread.gaps.map((g) => g.line), [2, 3, 4]);
  assert.equal(unread.flow.edges.length, 0);

  const nested = importMermaid('flowchart TD\nsubgraph outer[Outer]\nsubgraph inner\na\nend\nb\nend\n');
  assert.deepEqual(nested.flow.subgraphs, [
    { label: 'Outer', line: 2, parent: null, nodes: ['b'] },
    { label: 'inner', line: 3, parent: 0, nodes: ['a'] },
  ]);
  assert.deepEqual(nested.document.boundaries, [
    { kind: 'region', label: 'inner', wraps: ['a'] },
    { kind: 'region', label: 'Outer', wraps: ['a', 'b'] },
  ]);
  assert.equal(importMermaid('sequenceDiagram\nA->>B: hi').flow, null);
  assert.equal(importMermaid('stateDiagram-v2\n[*] --> A').flow, null);

  // A multi-line accDescr block is display text: no node, no gap.
  const described = importMermaid('flowchart TD\naccDescr {\n api\n store\n}\nweb --> api');
  assert.deepEqual(described.flow.nodes.map((n) => n.id), ['web', 'api']);
  assert.deepEqual(described.document.components.map((c) => c.id), ['web', 'api']);
  assert.deepEqual(described.flow.display, [2, 3, 4, 5]);
  assert.deepEqual(described.gaps, []);
  const oneLine = importMermaid('flowchart TD\naccDescr{ the shop }\na --> b');
  assert.deepEqual([oneLine.flow.nodes.map((n) => n.id), oneLine.flow.display, oneLine.gaps], [['a', 'b'], [2], []]);
  // Unclosed, it is read as any other line; the single-line forms stay as they were.
  const unclosed = importMermaid('flowchart TD\naccDescr {\na --> b');
  assert.deepEqual([unclosed.flow.edges.length, unclosed.flow.display, unclosed.gaps.map((g) => g.line)], [1, [], [2]]);
  const single = importMermaid('flowchart TD\naccTitle: Shop\naccDescr: The shop\na --> b');
  assert.deepEqual([single.flow.display, single.gaps.map((g) => g.line)], [[], [2, 3]]);
});

test('[6.112] a link with an arrowhead before x or o is an edge, text after a bare id or a broken node is a gap', async () => {
  const importMermaid = await load();
  for (const end of ['x', 'o']) {
    const r = importMermaid(`flowchart TD\na-->${end}`);
    assert.deepEqual(r.flow.edges.map((e) => [e.from, e.to]), [['a', end]]);
    assert.deepEqual(r.gaps, []);
  }
  const bare = importMermaid('flowchart TD\na b --> c');
  assert.deepEqual(bare.gaps.map((g) => g.line), [2]);
  assert.equal(bare.flow.edges.length, 0);
  assert.equal(bare.flow.nodes.length, 0);
  const broken = importMermaid('flowchart TD\nA[it"s] --> B');
  assert.deepEqual(broken.gaps.map((g) => g.line), [2]);
  assert.equal(broken.flow.edges.length, 0);
});

test('[6.112] a 200,000-character line of unclosed labelled openers is read in linear time', async () => {
  const importMermaid = await load();
  for (const opener of ['-- ', '== ', '-. ', '-->']) {
    const line = opener.repeat(Math.ceil(200000 / opener.length));
    const started = Date.now();
    importMermaid(`flowchart TD\n${line}`);
    assert.ok(Date.now() - started < 2000, `${JSON.stringify(opener)} took ${Date.now() - started} ms`);
  }
  const spaces = ' '.repeat(200000);
  for (const [open, text] of [['--', `a -- x${spaces}y`], ['==', `a == x${spaces}y`], ['-.', `a -. x${spaces}y`], ['--', `a -- ${spaces}x --> b`]]) {
    const started = Date.now();
    importMermaid(`flowchart TD\n${text}`);
    assert.ok(Date.now() - started < 2000, `${open} with a long run of spaces took ${Date.now() - started} ms`);
  }
  // A closer that starts exactly where the opener ends has no label text: not a labelled link.
  const empty = importMermaid('flowchart TD\na -- --> b');
  assert.equal(empty.flow.edges.length, 0);
  assert.deepEqual(empty.gaps.map((g) => g.line), [2]);
  const labelled = 'a -- one --> b\n'.repeat(1);
  assert.equal(importMermaid(`flowchart TD\n${labelled}`).flow.edges[0].label, 'one');
});

// Final verify review I3: `&` groups multiplied without bound, so one long line
// of `a0&...&a2bf-->b0&...` drew millions of links and ran Node out of memory.
test('[6.112] & groups are bounded: a line drawing over 1,000 links, and every link line past 20,000 links in a block, is a gap with the reason, in bounded time', async () => {
  const importMermaid = await load();
  const group = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i.toString(16)}`).join('&');
  const atCap = importMermaid(`flowchart TD\n${group('a', 40)} --> ${group('b', 25)}\n`);
  assert.equal(atCap.flow.edges.length, 1000);
  assert.deepEqual(atCap.gaps, []);
  const over = importMermaid(`flowchart TD\nx --> y\n${group('a', 40)} --> ${group('b', 25)} --> c\n`);
  assert.deepEqual(over.flow.edges.map((e) => [e.from, e.to]), [['x', 'y']]);
  assert.deepEqual(over.gaps.map((g) => g.line), [3]);
  assert.match(over.gaps[0].reason, /^line 3 draws 1025 links through & groups, over the 1,000 one line is read for; it was not read$/);
  assert.equal(over.flow.nodes.length, 2);

  // A block reads 20,000 links; every link line after that is a gap.
  const lines = Array.from({ length: 23 }, (_, i) => `${group(`r${i}x`, 40)} --> ${group(`r${i}y`, 25)}`);
  const full = importMermaid(`flowchart TD\n${lines.join('\n')}\nlast1 --> last2\nalone\n`);
  assert.equal(full.flow.edges.length, 20000);
  assert.deepEqual(full.gaps.map((g) => g.line), [22, 23, 24, 25]);
  assert.match(full.gaps[0].reason, /^line 22 would take this diagram past 20,000 links, the most one diagram is read for; it was not read$/);
  assert.ok(full.flow.nodes.some((n) => n.id === 'alone'));

  // The lines of the review: 27 KB and 120 KB of & groups, both sides.
  for (const n of [0x2c0, 0x2c00]) {
    const line = `${group('a', n)}-->${group('b', n)}`;
    const started = Date.now();
    const read = importMermaid(`flowchart TD\n${line}\n`);
    const elapsed = Date.now() - started;
    assert.equal(read.flow.edges.length, 0);
    assert.deepEqual(read.gaps.map((g) => g.line), [2]);
    assert.ok(elapsed < 2000, `${line.length} characters took ${elapsed} ms`);
  }
});

// Final verify review I5, M9, N1: the canonical `;` style, an id with a space
// before a shape, and text after an accDescr block.
test('[6.112] a trailing statement ; is read as Mermaid reads it, a shaped node whose id holds a space is a gap, and text after an accDescr block is a gap', async () => {
  const importMermaid = await load();
  const canonical = importMermaid('graph TD;\n    A-->B;\n    A-->C;\n    B["x;"] --> D(y;) ;\n    E;\n');
  assert.equal(canonical.flow.direction, 'TD');
  assert.deepEqual(canonical.flow.edges.map((e) => [e.from, e.to, e.line]), [['A', 'B', 2], ['A', 'C', 3], ['B', 'D', 4]]);
  assert.deepEqual(canonical.flow.nodes.map((n) => [n.id, n.label]), [['A', 'A'], ['B', 'x;'], ['C', 'C'], ['D', 'y;'], ['E', 'E']]);
  assert.deepEqual(canonical.gaps, []);
  const spaced = importMermaid('flowchart LR;\nA --> B ;\n');
  assert.equal(spaced.flow.direction, 'LR');
  assert.deepEqual([spaced.flow.edges.map((e) => [e.from, e.to]), spaced.gaps], [[['A', 'B']], []]);
  // Only one, and only outside quotes and brackets.
  assert.deepEqual(importMermaid('flowchart TD\nA --> B;;\n').gaps.map((g) => g.line), [2]);
  assert.deepEqual(importMermaid('flowchart TD\nA --> B["x"]\n').flow.nodes[1].label, 'x');

  for (const text of ['x --> evil stuff["y"]', 'evil stuff["y"]', 'x --> evil stuff(y)']) {
    const read = importMermaid(`flowchart TD\n${text}\n`);
    assert.deepEqual(read.gaps.map((g) => g.line), [2], text);
    assert.equal(read.flow.edges.length, 0, text);
    assert.ok(!read.flow.nodes.some((n) => /\s/.test(n.id)), text);
  }

  /** @type {Array<[string, number]>} */
  const trailing = [['accDescr { the shop } --> api', 2], ['accDescr {\n the shop\n} --> api', 4], ['accDescr{x}web --> api', 2]];
  for (const [text, line] of trailing) {
    const read = importMermaid(`flowchart TD\n${text}\na --> b\n`);
    assert.deepEqual(read.gaps.map((g) => g.line), [line], text);
    assert.match(read.gaps[0].reason, new RegExp(`^line ${line} holds text after the accDescr block closes`), text);
    assert.deepEqual(read.flow.edges.map((e) => [e.from, e.to]), [['a', 'b']], text);
  }
  assert.deepEqual(importMermaid('flowchart TD\naccDescr { the shop }  \na --> b\n').gaps, []);
});

// Re-review: an odd number of `"` hid a link inside a node label, so
// `x["a\"q"] --> y["b"]` became one box with no edge and no gap.
test('[6.112] a node line whose quotes do not pair, or whose label holds quotes around a link, is a gap, never one box swallowing a link', async () => {
  const importMermaid = await load();
  for (const text of ['x["a\\"q"] --> y["b"]', 'x[a "] --> y[" b]', 'x["a"q"]', 'x(say "hi" --> there)']) {
    const read = importMermaid(`flowchart TD\n${text}\na --> b\n`);
    assert.deepEqual(read.gaps.map((g) => g.line), [2], text);
    assert.deepEqual(read.flow.nodes.map((n) => n.id), ['a', 'b'], text);
    assert.deepEqual(read.flow.edges.map((e) => [e.from, e.to]), [['a', 'b']], text);
  }
  for (const [text, label] of [['A["x --> y"]', 'x --> y'], ['B{{"bus"}}', 'bus'], ['C[(store)]', 'store'], ['D[plain words]', 'plain words']]) {
    const read = importMermaid(`flowchart TD\n${text}\n`);
    assert.deepEqual([read.gaps, read.flow.nodes[0]?.label], [[], label], text);
  }
});
