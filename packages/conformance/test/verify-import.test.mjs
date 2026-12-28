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
});
