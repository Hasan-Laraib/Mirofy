// Row 6.26. Mermaid export -- the inverse of the Mermaid importer (row 1.13).
//
// Mermaid is the one diagram format that renders where people already write:
// GitHub and GitLab markdown, Notion, Obsidian, most wikis. An export to it is
// the cheapest way out of this tool, and the cheapest way back in, because the
// importer already reads it.
//
// So the test that matters most here is the ROUND TRIP. A Mermaid file that
// renders but does not come back as the same diagram is a one-way door, and
// nobody notices until they try to walk back through it. The importer is the
// reader used, not a fresh parser written for the test, so the round trip
// proves the two halves agree rather than that the exporter agrees with
// itself.
//
// What the importer does not read (subgraphs) is asserted only on the export
// side, and the loss report stays honest about it: Mermaid has no counterpart
// for evidence citations, lanes, or authored coordinates, and an export that
// did not say so would hand someone a file that looks complete and is not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { toMermaid, escapeMermaid } from '../../export/src/mermaid.mjs';
import { EXPORTERS } from '../../export/src/index.mjs';
import { importMermaid } from '../../import/src/mermaid.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Every shape the importer reads, kebab-case ids, and labelled edges. */
function flowchart() {
  return {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: { title: 'Checkout' },
    components: [
      { id: 'web-app', type: 'frontend', label: 'Web app' },
      { id: 'api', type: 'backend', label: 'API' },
      { id: 'orders-db', type: 'database', label: 'Orders DB' },
      { id: 'stripe', type: 'external', label: 'Stripe' },
      { id: 'bus', type: 'messagebus', label: 'Event bus' },
      { id: 'auth', type: 'security', label: 'Auth' },
    ],
    connections: [
      { from: 'web-app', to: 'api', label: 'calls' },
      { from: 'api', to: 'orders-db', label: 'reads' },
      { from: 'api', to: 'stripe' },
      { from: 'api', to: 'bus', label: 'publishes' },
      { from: 'web-app', to: 'auth', label: 'signs in' },
    ],
  };
}

const bodyLines = (content) => content.split('\n').map((line) => line.trim())
  .filter((line) => line && !line.startsWith('%%'));

test('[6.26] architecture, workflow and dataflow become a flowchart', () => {
  const { content, extension } = toMermaid(flowchart(), 'architecture');
  assert.equal(extension, '.mmd');
  assert.equal(bodyLines(content)[0], 'flowchart LR');
  // The importer's shape vocabulary, inverted, so a component's type survives.
  assert.ok(bodyLines(content).includes('web-app("Web app")'));
  assert.ok(bodyLines(content).includes('api["API"]'));
  assert.ok(bodyLines(content).includes('orders-db[("Orders DB")]'));
  assert.ok(bodyLines(content).includes('stripe(("Stripe"))'));
  assert.ok(bodyLines(content).includes('bus{{"Event bus"}}'));
  assert.ok(bodyLines(content).includes('auth{"Auth"}'));
  assert.ok(bodyLines(content).includes('web-app -->|"calls"| api'));
  assert.ok(bodyLines(content).includes('api --> stripe'));

  const workflow = toMermaid({
    meta: { title: 'Flow' },
    lanes: [{ id: 'ops', label: 'Ops' }],
    nodes: [{ id: 'a', lane: 'ops', col: 0, type: 'backend', label: 'A' }, { id: 'b', lane: 'ops', col: 1, type: 'backend', label: 'B' }],
    edges: [{ from: 'a', to: 'b', variant: 'dashed' }],
  }, 'workflow');
  assert.equal(bodyLines(workflow.content)[0], 'flowchart LR');
  assert.ok(bodyLines(workflow.content).includes('a -.-> b'));

  const dataflow = toMermaid({
    meta: { title: 'Data' },
    nodes: [{ id: 'a', type: 'backend', label: 'A' }, { id: 'b', type: 'database', label: 'B' }],
    flows: [{ from: 'a', to: 'b', label: 'rows', variant: 'emphasis' }],
  }, 'dataflow');
  assert.equal(bodyLines(dataflow.content)[0], 'flowchart LR');
  assert.ok(bodyLines(dataflow.content).includes('a ==>|"rows"| b'));
});

test('[6.26] lifecycle becomes a state diagram and sequence a sequence diagram', () => {
  const lifecycle = toMermaid({
    meta: { title: 'Order' },
    lanes: [{ id: 'main', label: 'States' }],
    states: [
      { id: 'pending', type: 'start', label: 'Pending', lane: 'main', col: 0 },
      { id: 'paid', type: 'success', label: 'Paid', lane: 'main', col: 1 },
    ],
    transitions: [{ from: 'pending', to: 'paid', label: 'charge' }],
  }, 'lifecycle');
  assert.deepEqual(bodyLines(lifecycle.content), [
    'stateDiagram-v2',
    'pending : Pending',
    'paid : Paid',
    'pending --> paid : charge',
  ]);
  // No `[*]`: the importer would read it as two new states. The types are
  // reported lost instead.
  assert.ok(lifecycle.dropped.some((line) => /2 state type\(s\) \(start, success\)/.test(line)));

  // Messages are written in the order their `y` puts them, because in a
  // sequence diagram order IS the meaning, and array order is only authoring.
  const sequence = toMermaid({
    meta: { title: 'Login' },
    participants: [{ id: 'user', type: 'external', label: 'User' }, { id: 'api', type: 'backend', label: 'API' }],
    messages: [
      { from: 'api', to: 'user', y: 300, label: 'token', variant: 'return' },
      { from: 'user', to: 'api', y: 200, label: 'POST /login' },
    ],
  }, 'sequence');
  assert.deepEqual(bodyLines(sequence.content), [
    'sequenceDiagram',
    'participant user as User',
    'participant api as API',
    'user ->> api: POST /login',
    'api -->> user: token',
  ]);
});

test('[6.26] boundaries become subgraphs, nested where one contains another', () => {
  const doc = flowchart();
  doc.boundaries = [
    { kind: 'region', label: 'us-east-1', wraps: ['api', 'orders-db', 'bus'] },
    { kind: 'security-group', label: 'data tier', wraps: ['orders-db'] },
  ];
  const lines = bodyLines(toMermaid(doc, 'architecture').content);
  const open = lines.indexOf('subgraph boundary_0["us-east-1"]');
  const inner = lines.indexOf('subgraph boundary_1["data tier"]');
  assert.ok(open > 0, 'the region is not a subgraph');
  assert.ok(inner > open, 'the security group is not nested inside the region');
  // api and bus sit in the outer boundary, orders-db in the innermost one.
  assert.deepEqual(lines.slice(open + 1, inner), ['api["API"]', 'bus{{"Event bus"}}']);
  assert.deepEqual(lines.slice(inner + 1, inner + 4), ['orders-db[("Orders DB")]', 'end', 'end']);
  // Every subgraph is closed.
  assert.equal(lines.filter((l) => l.startsWith('subgraph ')).length, lines.filter((l) => l === 'end').length);

  // Mermaid puts a node in ONE subgraph. Two overlapping boundaries cannot
  // both hold it, and the receipt says so rather than drawing one silently.
  doc.boundaries.push({ kind: 'region', label: 'edge', wraps: ['web-app', 'api'] });
  const { dropped } = toMermaid(doc, 'architecture');
  assert.ok(dropped.some((line) => /more than one boundary/.test(line)), 'overlapping membership lost silently');
});

test('[6.26] labels are escaped with Mermaid entity codes, never passed raw', () => {
  assert.equal(escapeMermaid('a "b" [c] |d| <e> & f; #g'),
    'a #quot;b#quot; #91;c#93; #124;d#124; #lt;e#gt; #amp; f#59; #35;g');
  const doc = flowchart();
  doc.components[1].label = 'API <prod> "v2" [beta]';
  doc.connections[0].label = 'a|b';
  const lines = bodyLines(toMermaid(doc, 'architecture').content);
  assert.ok(lines.includes('api["API #lt;prod#gt; #quot;v2#quot; #91;beta#93;"]'));
  assert.ok(lines.includes('web-app -->|"a#124;b"| api'));
  // A newline in a label would end the statement; it becomes a space.
  assert.equal(escapeMermaid('two\nlines'), 'two lines');
});

test('[6.26] a label cannot inject a %%{init}%% directive', () => {
  // `%%` opens a comment or a directive wherever it appears, so a repository
  // label holding one could reconfigure whatever renders the export.
  assert.equal(escapeMermaid('a %%{init: {"theme":"dark"}}%% b'),
    'a #37;#37;{init: {#quot;theme#quot;:#quot;dark#quot;}}#37;#37; b');
  const doc = flowchart();
  doc.components[1].label = '%%{init}%%';
  assert.doesNotMatch(toMermaid(doc, 'architecture').content, /%%\{init/);
});

test('[6.26] a flowchart export round-trips through the Mermaid importer', () => {
  const doc = flowchart();
  // Labels that need escaping come back as written: the importer decodes
  // the entity codes the exporter writes.
  doc.components[1].label = 'API <prod> "v2" [beta]';
  doc.connections[0].label = 'a|b';
  const { document: back, gaps, diagramType } = importMermaid(toMermaid(doc, 'architecture').content);
  assert.equal(diagramType, 'architecture');
  assert.deepEqual(gaps, [], 'the importer could not read a line the exporter wrote');
  assert.deepEqual(back.components.map((c) => c.id), doc.components.map((c) => c.id));
  assert.deepEqual(back.components.map((c) => c.type), doc.components.map((c) => c.type));
  assert.deepEqual(back.components.map((c) => c.label), doc.components.map((c) => c.label));
  assert.deepEqual(
    back.connections.map(({ from, to, label }) => ({ from, to, label })),
    doc.connections.map(({ from, to, label }) => ({ from, to, label })),
  );
});

test('[6.26] boundaries survive the round trip, and no `end` becomes a component', () => {
  const doc = flowchart();
  doc.boundaries = [
    { kind: 'region', label: 'us-east-1', wraps: ['api', 'orders-db', 'bus'] },
    { kind: 'region', label: 'data tier', wraps: ['orders-db'] },
  ];
  const { document: back, gaps } = importMermaid(toMermaid(doc, 'architecture').content);
  assert.deepEqual(gaps, []);
  assert.ok(!back.components.some((c) => c.id === 'end'), 'a subgraph `end` came back as a component');
  assert.deepEqual(back.components.map((c) => c.id).sort(), doc.components.map((c) => c.id).sort());
  const asSets = (boundaries) => boundaries.map((b) => ({ kind: b.kind, label: b.label, wraps: [...b.wraps].sort() }))
    .sort((a, b) => a.label.localeCompare(b.label));
  assert.deepEqual(asSets(back.boundaries), asSets(doc.boundaries));
});

test('[6.26] sequence and state exports read back without a gap', () => {
  const sequence = {
    participants: [{ id: 'user', type: 'external', label: 'User' }, { id: 'api', type: 'backend', label: 'API' }],
    messages: [
      { from: 'user', to: 'api', y: 200, label: 'POST /login' },
      { from: 'api', to: 'user', y: 260, label: 'token', variant: 'dashed' },
    ],
  };
  const seq = importMermaid(toMermaid(sequence, 'sequence').content);
  assert.deepEqual(seq.gaps, []);
  assert.deepEqual(seq.document.participants.map((p) => [p.id, p.label]), [['user', 'User'], ['api', 'API']]);
  assert.deepEqual(seq.document.messages.map((m) => [m.from, m.to, m.label, m.variant]),
    [['user', 'api', 'POST /login', undefined], ['api', 'user', 'token', 'dashed']]);

  const lifecycle = {
    states: [{ id: 'idle', label: 'Idle' }, { id: 'busy', label: 'Busy' }],
    transitions: [{ from: 'idle', to: 'busy', label: 'start' }, { from: 'busy', to: 'idle' }],
  };
  const state = importMermaid(toMermaid(lifecycle, 'lifecycle').content);

  // A TYPED lifecycle comes back with the same states and no invented ones,
  // including a real state whose id is `start`.
  const typed = {
    states: [
      { id: 'start', type: 'start', label: 'Begin' },
      { id: 'paid', type: 'success', label: 'Paid' },
      { id: 'failed', type: 'failure', label: 'Failed' },
    ],
    transitions: [{ from: 'start', to: 'paid' }, { from: 'start', to: 'failed' }],
  };
  const typedBack = importMermaid(toMermaid(typed, 'lifecycle').content);
  assert.deepEqual(typedBack.gaps, []);
  assert.deepEqual(typedBack.document.states.map((s) => [s.id, s.label]), [['start', 'Begin'], ['paid', 'Paid'], ['failed', 'Failed']]);
  assert.deepEqual(typedBack.document.transitions.map(({ from, to }) => [from, to]), [['start', 'paid'], ['start', 'failed']]);
  assert.deepEqual(state.gaps, []);
  assert.deepEqual(state.document.states.map((s) => [s.id, s.label]), [['idle', 'Idle'], ['busy', 'Busy']]);
  assert.deepEqual(state.document.transitions.map(({ from, to }) => [from, to]), [['idle', 'busy'], ['busy', 'idle']]);
});

test('[6.26] the export names the evidence it could not carry', () => {
  const doc = flowchart();
  doc.components[0].sources = [{ path: 'src/web.js' }];
  doc.connections[0].sources = [{ path: 'src/web.js', line: 12 }];
  doc.components[1].pos = [400, 100];
  const { dropped } = toMermaid(doc, 'architecture');
  assert.ok(dropped.some((line) => /component\(s\) carry source citations/.test(line)), 'component citations lost silently');
  assert.ok(dropped.some((line) => /relationship\(s\) carry source citations/.test(line)), 'relationship citations lost silently');
  assert.ok(dropped.some((line) => /lays the diagram out itself/.test(line)), 'authored positions lost silently');

  const lanes = toMermaid({
    lanes: [{ id: 'main', label: 'States' }],
    states: [{ id: 'a', type: 'start', label: 'A', lane: 'main', col: 0 }],
    transitions: [],
  }, 'lifecycle').dropped;
  assert.ok(lanes.some((line) => /lane/.test(line)), 'lanes lost silently');

  // An untyped or unshaped node is named by the type the document gave it.
  const untyped = toMermaid({
    nodes: [{ id: 'a', label: 'A' }, { id: 'b', type: 'cloud', label: 'B' }],
    edges: [],
  }, 'workflow');
  assert.ok(untyped.dropped.some((line) => /2 node\(s\) of type \(none\), cloud/.test(line)));
  assert.ok(bodyLines(untyped.content).includes('a["A"]'), 'an untyped node was drawn as an outside actor');

  // A title starting with `{` would open a `%%{...}%%` directive.
  assert.match(toMermaid({ meta: { title: '{init}' }, components: [] }, 'architecture').content, /^%% #123;init}\n/);

  // Nothing to lose, nothing reported: a disclaimer printed every time is
  // noise, and noise gets skipped on the day it matters.
  assert.deepEqual(toMermaid(flowchart(), 'architecture').dropped, []);
});

test('[6.26] an id Mermaid cannot hold is renamed and reported, a dangling edge is left out', () => {
  const { content, dropped } = toMermaid({
    components: [
      { id: 'end', type: 'backend', label: 'End' },
      { id: 'a--b', type: 'backend', label: 'AB' },
    ],
    connections: [{ from: 'end', to: 'a--b' }, { from: 'end', to: 'ghost' }],
  }, 'architecture');
  const lines = bodyLines(content);
  // `end` closes a subgraph in Mermaid, and `--` starts an arrow.
  assert.ok(!lines.some((line) => /^end\[/.test(line)));
  assert.ok(lines.includes('end_["End"]'));
  assert.ok(lines.includes('a_b["AB"]'));
  assert.ok(lines.includes('end_ --> a_b'));
  assert.ok(dropped.some((line) => /renamed/.test(line) && /end → end_/.test(line)));
  // Mermaid would draw `ghost` as a node of its own: an invented component.
  assert.ok(!content.includes('ghost'));
  assert.ok(dropped.some((line) => /not there/.test(line)));

  // `default` is a flowchart keyword, and a keyword followed by a hyphen can
  // lex as the keyword: `end-user` would close a subgraph.
  const keywords = toMermaid({
    components: [{ id: 'default', type: 'backend', label: 'D' }, { id: 'end-user', type: 'external', label: 'U' }],
    connections: [{ from: 'end-user', to: 'default' }],
  }, 'architecture');
  assert.ok(bodyLines(keywords.content).includes('end_user --> default_'));
  assert.ok(keywords.dropped.some((line) => /default → default_/.test(line) && /end-user → end_user/.test(line)));
  const actors = toMermaid({
    participants: [{ id: 'note-taker', label: 'N' }, { id: 'api', label: 'A' }],
    messages: [{ from: 'note-taker', to: 'api', y: 100, label: 'hi' }],
  }, 'sequence');
  assert.ok(bodyLines(actors.content).includes('note_taker ->> api: hi'));

  // State ids cannot hold a hyphen at all.
  const state = toMermaid({ states: [{ id: 'in-review', label: 'In review' }], transitions: [] }, 'lifecycle');
  assert.ok(bodyLines(state.content).includes('in_review : In review'));
});

test('[6.26] the export CLI writes Mermaid through the shared exporter map', () => {
  assert.equal(EXPORTERS.mermaid, toMermaid);
  assert.ok(EXPORTERS.drawio && EXPORTERS.excalidraw, 'the existing formats left the map');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-mermaid-'));
  const input = path.join(dir, 'in.json');
  fs.writeFileSync(input, JSON.stringify(flowchart()));
  const out = execFileSync(process.execPath, [path.join(repoRoot, 'packages/export/bin/export.mjs'), 'mermaid', 'architecture', input, '--json'], { encoding: 'utf8' });
  const receipt = JSON.parse(out);
  assert.equal(receipt.format, 'mermaid');
  assert.equal(receipt.output, path.join(dir, 'in.mmd'));
  assert.equal(bodyLines(fs.readFileSync(receipt.output, 'utf8'))[0], 'flowchart LR');
});
