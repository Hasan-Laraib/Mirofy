// Rows 1.19 and 1.20. Deriving a model from the scan, and laying it out.
//
// The README's headline claim was that pointing this at a repository builds a
// model of the system. It did not. Components came only from AUTHORED
// documents; the evidence graph was used solely to attach citations to names
// that already matched, so this repository's 987 scanned facts joined to
// nothing and `timeline` reported 62 of 62 components as uncited.
//
// Row 1.19 closes that: components and relationships come out of the facts.
// Row 1.20 closes the other end, where `compile` produced a view IR the
// renderer refused -- the pipeline stopped one step short of a diagram, and
// the README documented a command that could not work.
//
// The rule running through both: nothing is invented. A component is a package
// a manifest was found for. A relationship is an import that was read, and it
// carries the file and line that produced it. Where a decision has to be made
// that the evidence cannot settle -- a package's "type", what to do with 734
// imports of node:fs -- the answer is recorded rather than guessed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveFromGraph, packageIndex, moduleIndex, ownerOf, classifyTarget } from '../../model/src/derive.mjs';
import { viewToDocument, schemaTypeFor, safeId, layeredPositions, sameColumnDetours, skipLevelDetours } from '../../layout/src/document.mjs';

/** Two packages, one importing the other, plus a builtin and an external. */
function graph() {
  return {
    schemaVersion: 1,
    facts: [
      {
        subject: '@acme/root', predicate: 'contains-package', object: '@acme/api',
        provenance: 'config-derived', location: { path: 'packages/api/package.json' },
      },
      {
        subject: '@acme/root', predicate: 'contains-package', object: '@acme/core',
        provenance: 'config-derived', location: { path: 'packages/core/package.json' },
      },
      {
        subject: 'packages/api/src/index.mjs', predicate: 'depends-on', object: 'packages/core/src/core.mjs',
        provenance: 'statically-derived', location: { path: 'packages/api/src/index.mjs', lines: [3, 3] },
      },
      {
        subject: 'packages/api/src/other.mjs', predicate: 'depends-on', object: 'packages/core/src/core.mjs',
        provenance: 'statically-derived', location: { path: 'packages/api/src/other.mjs', lines: [7, 7] },
      },
      {
        subject: 'packages/api/src/index.mjs', predicate: 'depends-on', object: 'package:node:fs',
        provenance: 'statically-derived', location: { path: 'packages/api/src/index.mjs', lines: [1, 1] },
      },
      {
        subject: 'packages/api/src/index.mjs', predicate: 'depends-on', object: 'packages/api/src/util.mjs',
        provenance: 'statically-derived', location: { path: 'packages/api/src/index.mjs', lines: [4, 4] },
      },
      {
        subject: 'packages/core/src/core.mjs', predicate: 'depends-on', object: 'package:webcola',
        provenance: 'statically-derived', location: { path: 'packages/core/src/core.mjs', lines: [2, 2] },
      },
    ],
    gaps: [],
  };
}

/** A repository that declares no workspaces at all: no manifest facts, just
 *  imports between files in two source directories. This is the shape of most
 *  repositories, and the shape that used to model to nothing. */
function flatGraph() {
  return {
    schemaVersion: 1,
    facts: [
      {
        subject: 'src/api/server.mjs', predicate: 'depends-on', object: 'src/db/pool.mjs',
        provenance: 'statically-derived', location: { path: 'src/api/server.mjs', lines: [2, 2] },
      },
      {
        subject: 'src/api/server.mjs', predicate: 'depends-on', object: 'src/api/cache.mjs',
        provenance: 'statically-derived', location: { path: 'src/api/server.mjs', lines: [3, 3] },
      },
      {
        subject: 'src/db/pool.mjs', predicate: 'depends-on', object: 'package:node:process',
        provenance: 'statically-derived', location: { path: 'src/db/pool.mjs', lines: [1, 1] },
      },
    ],
    gaps: [],
  };
}

test('[1.19] a repository with no workspaces models its source directories, not nothing', () => {
  const { components, relationships, notModelled } = deriveFromGraph(flatGraph());
  const ids = components.filter((c) => c.kind === 'module').map((c) => c.id).sort();
  assert.deepEqual(ids, ['src/api', 'src/db'],
    'a repo that declares no packages derived no components at all, which is most repositories');
  const edge = relationships.find((r) => r.from === 'src/api' && r.to === 'src/db');
  assert.ok(edge, 'the import from src/api into src/db is an edge between two modules');
  assert.equal(edge.evidenceRefs[0].path, 'src/api/server.mjs',
    'the edge cites the file it was read from');
  // The import inside src/api is the inside of one module, not an edge.
  assert.ok(!relationships.some((r) => r.from === 'src/api' && r.to === 'src/api'));
  assert.ok(!notModelled.some((n) => /outside any package/.test(n.reason ?? '')),
    'every edge found an owner, so nothing should be reported as unattributable');
});

test('[1.19] a module that imports nothing is still a component, not a dropped edge', () => {
  // A leaf: imported by others, importing nothing itself. Constants, types, a
  // pure helper. Taking module directories only from the IMPORTING side made it
  // invisible, and the edge pointing at it was then discarded as unattributable
  // -- a silent omission dressed up as a clean model.
  const { components, relationships, notModelled } = deriveFromGraph({
    schemaVersion: 1,
    facts: [{
      subject: 'src/api/routes.mjs', predicate: 'depends-on', object: 'src/store/repo.mjs',
      provenance: 'statically-derived', location: { path: 'src/api/routes.mjs', lines: [1, 1] },
    }],
    gaps: [],
  });
  const ids = components.map((c) => c.id).sort();
  assert.deepEqual(ids, ['src/api', 'src/store'],
    'the imported-but-never-importing module must still be a component');
  assert.equal(relationships.length, 1, 'and the edge into it must survive');
  assert.ok(!notModelled.some((n) => /outside any package/.test(n.reason ?? '')));
});

test('[1.19] a module is statically-derived, never labelled config-derived like a package', () => {
  const { components } = deriveFromGraph(flatGraph());
  const api = components.find((c) => c.id === 'src/api');
  assert.equal(api.kind, 'module');
  assert.equal(api.provenance, 'statically-derived',
    'a directory read off import statements is not configuration and must not claim to be');
  assert.equal(api.labels[0], 'api', 'the label is the directory name, not the whole path');
});

test('[1.19] a real workspace keeps package granularity and never falls back to directories', () => {
  const { components } = deriveFromGraph(graph());
  assert.ok(components.some((c) => c.id === '@acme/api' && c.kind === 'package'));
  assert.ok(!components.some((c) => c.kind === 'module'),
    'two or more declared packages must keep package granularity -- this is what protects '
    + 'the model of this repository, and every golden digest, from the fallback');
  assert.equal(moduleIndex(graph().facts).length > 0, true,
    'moduleIndex still computes; it is simply not the one used here');
});

test('[1.19] components come out of the scan, each citing its manifest', () => {
  const derived = deriveFromGraph(graph());
  const packages = derived.components.filter((c) => c.kind === 'package');
  assert.deepEqual(packages.map((c) => c.id).sort(), ['@acme/api', '@acme/core']);
  for (const component of packages) {
    assert.equal(component.provenance, 'config-derived');
    assert.equal(component.authoredId, false, 'a derived id claims to be authored');
    assert.ok(component.sources[0].path.endsWith('package.json'),
      'a derived component cannot be checked against anything');
  }
});

test('[1.19] a package kind is `package`, not a guess at what it does', () => {
  // The scanner knows a manifest exists. It does not know whether something is
  // a backend or a database, and labelling it would dress a guess as a fact.
  for (const component of deriveFromGraph(graph()).components) {
    assert.ok(['package', 'external'].includes(component.kind),
      `a derived component claims to be a ${component.kind}`);
  }
});

test('[1.19] relationships are real imports, aggregated, citing every line', () => {
  const derived = deriveFromGraph(graph());
  const edge = derived.relationships.find((r) => r.from === '@acme/api' && r.to === '@acme/core');
  assert.ok(edge, 'the import between two packages produced no relationship');
  assert.equal(edge.provenance, 'statically-derived');
  // Two files import core; one edge, two citations. Emitting two edges would
  // draw the same dependency twice.
  assert.equal(edge.metadata.importCount, 2);
  assert.equal(edge.evidenceRefs.length, 2);
  assert.deepEqual(edge.evidenceRefs.map((r) => r.lines[0]).sort(), [3, 7]);
});

test('[1.19] an import inside one package is not an edge between two', () => {
  // `api/index.mjs` imports `api/util.mjs`. That is the inside of a component,
  // and drawing it would put a self-loop on every package in the diagram.
  const derived = deriveFromGraph(graph());
  assert.ok(!derived.relationships.some((r) => r.from === r.to), 'a package depends on itself');
  const internal = derived.notModelled.find((n) => /within one package/.test(n.what));
  assert.equal(internal.count, 1, 'the internal import was dropped without being counted');
});

test('[1.19] what is not modelled is reported, with its reason', () => {
  // The judgement this row has to make and cannot avoid: every package imports
  // node:fs, and drawing those edges would bury the architecture. Leaving them
  // out is a decision, so it comes back with a reason rather than vanishing.
  const derived = deriveFromGraph(graph());
  const builtins = derived.notModelled.find((n) => /builtin/.test(n.what));
  assert.ok(builtins, 'node builtins were dropped silently');
  assert.equal(builtins.count, 1);
  assert.match(builtins.reason, /bury the architecture/);
  for (const entry of derived.notModelled) {
    assert.ok(entry.reason && entry.reason.length > 20, `${entry.what} was dropped without a reason`);
  }
});

test('[1.19] an external package becomes a component, a builtin does not', () => {
  const derived = deriveFromGraph(graph());
  const external = derived.components.find((c) => c.id === 'webcola');
  assert.ok(external, 'a real third-party dependency was dropped');
  assert.equal(external.kind, 'external');
  assert.ok(!derived.components.some((c) => /node:/.test(c.id)), 'a Node builtin became a component');
});

test('[1.19] a module path is labelled by what a developer calls it', async () => {
  // A Go module path carries its host. In a 180px box
  // `github.com/stretchr/testify/assert` renders as
  // `github.com/str...estify/assert` -- the truncation keeps the part every Go
  // dependency shares and eats the part that identifies this one.
  //
  // A display choice, stated rather than implied: the component keeps its full
  // id, and the passport and citations still carry it.
  const { shortExternal } = await import('../../model/src/derive.mjs');
  assert.equal(shortExternal('github.com/stretchr/testify/assert'), 'testify/assert');
  assert.equal(shortExternal('golang.org/x/sync/errgroup'), 'sync/errgroup');
  // A Go major-version segment carries no identity: `gotest.tools/v3/assert`
  // shortened to `v3/assert`, which names the version and drops the library.
  assert.equal(shortExternal('gotest.tools/v3/assert'), 'gotest.tools/assert');
  assert.equal(shortExternal('github.com/containerd/containerd/v2/core'), 'containerd/core');
  // Only a name shaped like a module path: a first segment with a dot in it.
  assert.equal(shortExternal('@acme/thing'), '@acme/thing', 'an npm scope is untouched');
  assert.equal(shortExternal('react'), 'react');
  assert.equal(shortExternal('org.springframework.boot'), 'org.springframework.boot',
    'a Java package has no slashes and is not a path');
  assert.equal(shortExternal('gopkg.in/yaml.v3'), 'gopkg.in/yaml.v3',
    'two segments is already short enough to leave alone');
});

test('[1.19] a builtin imported by its bare name is a builtin too', () => {
  // `import fs from 'fs'` and `import fs from 'node:fs'` are the same module,
  // and only the prefixed spelling was recognised. Both appear in the same
  // evidence graph of the same repository, so half the builtins were excluded
  // and half were drawn as architecture components.
  //
  // Pointed at shadcn-ui/ui, Mirofy drew `fs`, `path` and `crypto` as boxes,
  // while the README promises builtins are "counted and named, not drawn".
  //
  // The assertion above this one tested `/node:/` against component ids, which
  // a bare `fs` passes without difficulty -- the check was written around the
  // spelling rather than around the thing.
  const withBare = graph();
  withBare.facts.push({
    subject: 'packages/api/src/index.mjs', predicate: 'depends-on', object: 'package:fs',
    provenance: 'statically-derived', location: { path: 'packages/api/src/index.mjs', lines: [1, 1] },
  });
  withBare.facts.push({
    subject: 'packages/api/src/index.mjs', predicate: 'depends-on', object: 'package:webcola',
    provenance: 'statically-derived', location: { path: 'packages/api/src/index.mjs', lines: [2, 2] },
  });
  const derived = deriveFromGraph(withBare);
  const ids = derived.components.map((component) => component.id);
  assert.ok(!ids.includes('fs'),
    `a bare builtin import became a component: ${JSON.stringify(ids)}`);
  assert.ok(ids.includes('webcola'),
    'a real dependency must still be drawn -- this must not become a filter for short names');
});

test('[1.19] importing a sibling workspace package is not a third-party dependency', () => {
  // In a monorepo you import your neighbour BY ITS PACKAGE NAME, which looks
  // exactly like an npm specifier until you check the manifests the scan has
  // already read. The external record then overwrote the workspace package of
  // the same name in the component map, so the repository came out depending
  // on packages it builds itself.
  //
  // vercel/next.js drew `next`, `@next/env` and `@next/mdx` as dashed
  // third-party boxes. All three are in its own packages/ directory and the
  // workspace adapter had found all twenty of them.
  const sibling = graph();
  sibling.facts.push({
    subject: 'packages/api/src/index.mjs', predicate: 'depends-on', object: 'package:@acme/core',
    provenance: 'statically-derived', location: { path: 'packages/api/src/index.mjs', lines: [1, 1] },
  });
  const derived = deriveFromGraph(sibling);
  const core = derived.components.find((component) => component.id === '@acme/core');
  assert.ok(core, '@acme/core is declared by a manifest in this repository');
  assert.equal(core.kind, 'package',
    'a workspace package must not be overwritten by an import of its own name');
  assert.ok(core.sources.length && core.sources[0].path.endsWith('package.json'),
    'and it must keep the manifest that proves it is ours');

  // The edge is real either way; what changes is which component it lands on.
  const edge = derived.relationships.find((r) => r.from === '@acme/api' && r.to === '@acme/core');
  assert.ok(edge, 'the import between two workspace packages should still be an edge');
});

test('[1.19] path ownership resolves to the longest matching package', () => {
  // With a shorter prefix checked first, a nested package's files would be
  // attributed to its parent, and every edge from it would point at the wrong
  // component.
  const packages = packageIndex([
    { predicate: 'contains-package', object: '@acme/outer', location: { path: 'packages/package.json' } },
    { predicate: 'contains-package', object: '@acme/inner', location: { path: 'packages/inner/package.json' } },
  ]);
  assert.equal(ownerOf('packages/inner/src/x.mjs', packages).name, '@acme/inner');
  assert.equal(ownerOf('packages/other/x.mjs', packages).name, '@acme/outer');
  assert.equal(ownerOf('elsewhere/x.mjs', packages), null);
});

test('[1.19] dependency targets are classified without guessing', () => {
  assert.equal(classifyTarget('package:node:fs').kind, 'node-builtin');
  assert.equal(classifyTarget('package:webcola').kind, 'external-package');
  assert.equal(classifyTarget('packages/core/src/x.mjs').kind, 'path');
});

// ---------------------------------------------------------------------------
// Row 1.20 — the view IR becomes a document the renderer accepts.
// ---------------------------------------------------------------------------

const view = () => ({
  schemaVersion: 1,
  type: 'architecture',
  nodes: [
    { id: '@acme/api', label: 'api', kind: 'package', evidenceRefs: [{ path: 'packages/api/package.json' }] },
    { id: '@acme/core', label: 'core', kind: 'package', evidenceRefs: [{ path: 'packages/core/package.json' }] },
    { id: 'webcola', label: 'webcola', kind: 'external', evidenceRefs: [] },
  ],
  edges: [
    { from: '@acme/api', to: '@acme/core', label: 'imports' },
    { from: '@acme/core', to: 'webcola', label: 'imports' },
  ],
  omissions: [{ id: 'dropped', reason: 'over budget' }],
});

test('[1.20] a compiled view becomes a document the schema accepts', () => {
  const { document } = viewToDocument(view(), { title: 'Packages', repository: { url: 'https://github.com/a/b', revision: 'a'.repeat(40) } });
  assert.equal(document.schema_version, 1, 'the view IR key was passed straight through');
  assert.equal(document.diagram_type, 'architecture');
  assert.equal(document.meta.title, 'Packages');
  assert.equal(document.components.length, 3);
  assert.equal(document.connections.length, 2);
  for (const component of document.components) {
    assert.ok(Array.isArray(component.pos) && component.pos.length === 2, 'a component has no position');
    assert.ok(Array.isArray(component.size), 'a component has no size');
  }
});

test('[1.20] ids are made schema-safe consistently, and edges follow', () => {
  // The schema requires ^[a-zA-Z][a-zA-Z0-9_-]*$ and a real id is `@acme/api`.
  // Renaming components without renaming the edges would produce a diagram of
  // disconnected boxes -- valid, and wrong.
  const { document, receipt } = viewToDocument(view(), { title: 'x' });
  const ids = new Set(document.components.map((c) => c.id));
  for (const id of ids) assert.match(id, /^[a-zA-Z][a-zA-Z0-9_-]*$/, `${id} is not a legal id`);
  for (const connection of document.connections) {
    assert.ok(ids.has(connection.from), `edge from ${connection.from} points at no component`);
    assert.ok(ids.has(connection.to), `edge to ${connection.to} points at no component`);
  }
  assert.equal(receipt.renamed.length, 2, 'the rename was not reported');
  assert.equal(safeId('@acme/api'), 'acme-api');
  assert.equal(safeId('123-bad'), 'n-123-bad');
});

test('[1.20] a kind the schema does not have becomes external, and says so', () => {
  // Guessing "backend" from a package name would be the invention refused
  // everywhere else, so an unrecognised kind becomes the type that claims
  // least and the original is kept as a tag.
  //
  // `package` is no longer one of those. A workspace package is derived from a
  // manifest INSIDE the tree and carries it as evidence, so `module` -- code in
  // this repository -- is not a guess about what it does, it is the one thing
  // actually known about it. Sending it to `external`, which is drawn dashed to
  // mean “outside the system”, stated the opposite: shadcn-ui/ui came out with
  // every one of shadcn's own packages dashed beside its npm dependencies.
  const { document, receipt } = viewToDocument(view(), { title: 'x' });
  const api = document.components.find((c) => c.label === 'api');
  assert.equal(api.type, 'module', 'a workspace package is code in this repository');
  assert.equal(api.tag, 'package', 'the original kind was lost');
  assert.ok(receipt.retyped.length >= 2, 'retyping was not reported');
  assert.equal(schemaTypeFor('database'), 'database');
  assert.equal(schemaTypeFor('package'), 'module');
  // The rule this row is really about, on a kind nothing knows anything about.
  assert.equal(schemaTypeFor('quantum-widget'), 'external');
});

test('[1.20] citations are kept only when they can be verified', () => {
  // A citation with no pinned repository cannot be checked. Emitting it would
  // be worse than emitting none, so it is dropped and counted.
  const withRepo = viewToDocument(view(), { title: 'x', repository: { url: 'https://github.com/a/b', revision: 'b'.repeat(40) } });
  assert.ok(withRepo.document.meta.repository, 'the repository was not declared');
  assert.ok(withRepo.document.components.some((c) => c.sources?.length > 0), 'citations were lost');
  assert.equal(withRepo.receipt.citationsDropped, 0);

  const without = viewToDocument(view(), { title: 'x' });
  assert.equal(without.document.meta.repository, undefined);
  assert.ok(!without.document.components.some((c) => c.sources), 'unverifiable citations were emitted');
  assert.ok(without.receipt.citationsDropped > 0, 'dropped citations were not counted');
});

test('[1.20] layers run left to right by longest path, not shortest', () => {
  // With shortest-path depth, a node reachable both directly and through two
  // hops lands in column one, and its long edge runs backwards across the
  // diagram. Longest path puts it after everything it depends on.
  const diamond = {
    type: 'architecture',
    nodes: ['a', 'b', 'c', 'd'].map((id) => ({ id, label: id, kind: 'package' })),
    edges: [
      { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd' }, { from: 'a', to: 'd' },
    ],
  };
  const { positions } = layeredPositions(diamond);
  assert.ok(positions.d[0] > positions.c[0], 'd was placed before the chain that reaches it');
  assert.ok(positions.b[0] > positions.a[0]);
});

test('[1.20] a cycle is drawn rather than refused', () => {
  // Real dependency graphs occasionally contain one. Refusing to draw the
  // whole system because of it would be worse than drawing it.
  const cyclic = {
    type: 'architecture',
    nodes: ['a', 'b'].map((id) => ({ id, label: id, kind: 'package' })),
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }],
  };
  const { positions } = layeredPositions(cyclic);
  assert.ok(positions.a && positions.b, 'a cycle produced no layout at all');
  assert.notDeepEqual(positions.a, positions.b, 'both nodes were placed on top of each other');
});

test('[1.20] a view of the wrong type is refused, not silently converted', () => {
  assert.throws(() => viewToDocument({ type: 'sequence', nodes: [] }), /only architecture views/);
  assert.throws(() => viewToDocument({}), /nodes\[\] is required/);
});

test('[1.20] the compiler’s omissions survive into the receipt', () => {
  // A view that dropped items and says nothing is the failure this project
  // exists to prevent; the count has to reach whoever reads the diagram.
  const { receipt } = viewToDocument(view(), { title: 'x' });
  assert.equal(receipt.omissions, 1);
});

// ---------------------------------------------------------------------------
// Same-column edges, which the layered placement used to run through whatever
// was standing between their endpoints.
//
// Found when this repository's own self-model stopped rendering: the layout
// engine produced a document its own renderer refused, because a tenth package
// joined a layer and an edge from the first to the fourth crossed two nodes.
// ---------------------------------------------------------------------------

test('an edge between adjacent members of a column is left straight', () => {
  /** @type {Record<string, [number, number]>} */
  const positions = { a: [380, 80], b: [380, 180] };
  const detours = sameColumnDetours([{ from: 'a', to: 'b' }], positions, [180, 60], 120);
  assert.equal(detours.size, 0,
    'nothing stands between adjacent members, so a detour would go around nothing');
});

test('an edge that would cross an intervening node is routed around the column', () => {
  /** @type {Record<string, [number, number]>} */
  const positions = { a: [380, 80], b: [380, 180], c: [380, 280], d: [380, 380] };
  const detours = sameColumnDetours([{ from: 'a', to: 'd' }], positions, [180, 60], 120);
  assert.equal(detours.size, 1);
  const route = detours.get(0);
  assert.equal(route.fromSide, 'left');
  assert.equal(route.toSide, 'left');
  // The channel has to sit clear of the column it is dodging, or the detour
  // runs through the very nodes it was supposed to avoid.
  for (const [x] of route.via) assert.ok(x < 380, `channel at ${x} is inside the column`);
  // Both via points share one x, so the middle segment is vertical and the two
  // end segments are horizontal -- perpendicular to the left border, which is
  // what the endpoint-side rule asks of them.
  assert.equal(route.via[0][0], route.via[1][0]);
  assert.equal(route.via[0][1], 110, 'the detour should leave at the source row centre');
  assert.equal(route.via[1][1], 410, 'and arrive at the target row centre');
});

test('edges in different columns are not touched', () => {
  /** @type {Record<string, [number, number]>} */
  const positions = { a: [80, 80], b: [380, 380] };
  const detours = sameColumnDetours([{ from: 'a', to: 'b' }], positions, [180, 60], 120);
  assert.equal(detours.size, 0);
});

test('two detours in one gap take separate channels', () => {
  /** @type {Record<string, [number, number]>} */
  const positions = { a: [380, 80], b: [380, 180], c: [380, 280], d: [380, 380] };
  const detours = sameColumnDetours(
    [{ from: 'a', to: 'd' }, { from: 'b', to: 'd' }], positions, [180, 60], 120,
  );
  assert.equal(detours.size, 2);
  const [first, second] = [detours.get(0), detours.get(1)];
  assert.notEqual(first.via[0][0], second.via[0][0],
    'both detours share a channel, so they merge into one ambiguous corridor');
});

test('a detour with nowhere to go is left straight rather than sent off-canvas', () => {
  // A column hard against the left edge has no gap to route through. Leaving
  // the edge alone lets the gate report it; a channel at x -20 would be a
  // different, undiagnosed problem.
  /** @type {Record<string, [number, number]>} */
  const positions = { a: [8, 80], b: [8, 180], c: [8, 280], d: [8, 380] };
  const detours = sameColumnDetours([{ from: 'a', to: 'd' }], positions, [180, 60], 120);
  assert.equal(detours.size, 0);
});

test('the layered layout emits a document its own renderer accepts', () => {
  // Two nodes share a column when the depth pass cannot settle them, which is
  // what a CYCLE does -- and a package graph is full of cycles. Here `a` and
  // `e` point at each other, so both fall to the same depth as b and c, and
  // the a -> e edge has two nodes standing in its way.
  //
  // FOUR at that depth, not five: a column wraps at four, so a fifth would put
  // `e` in the next column and this would silently stop testing anything. The
  // assertion below says so rather than trusting the fixture, and it is what
  // caught the change that took the cap from five to four.
  const view = {
    type: 'architecture',
    nodes: ['root', 'a', 'b', 'c', 'e'].map((id) => ({ id, label: id, kind: 'package' })),
    edges: [
      { from: 'root', to: 'a' }, { from: 'root', to: 'b' }, { from: 'root', to: 'c' },
      { from: 'root', to: 'e' },
      { from: 'a', to: 'e', label: 'imports' }, { from: 'e', to: 'a' },
    ],
  };
  const { document } = viewToDocument(view, { title: 'Column crossing' });
  const crossing = document.connections.find((connection) => connection.via);
  assert.ok(crossing, 'the edge across the column was left straight');
  const columnX = document.components.find((component) => component.id === 'a').pos[0];
  assert.equal(document.components.find((component) => component.id === 'e').pos[0], columnX,
    'the fixture no longer puts the two endpoints in one column, so it proves nothing');
  for (const [x] of crossing.via) {
    assert.ok(x < columnX, `the detour runs at x ${x}, inside the ${columnX} column`);
  }
});

test('[1.20] an edge that skips a column routes around what sits in it', () => {
  // A imports B, A imports C, B imports C -- the commonest three-module shape
  // there is. Layered, that is three boxes in one row, and the A-to-C edge runs
  // straight through B. Clean Flow rejects it, correctly, so `mirofy map`
  // failed outright on an ordinary small repository.
  /** @type {Record<string, [number, number]>} */
  const positions = { a: [80, 100], b: [380, 100], c: [680, 100] };
  const size = /** @type {[number, number]} */ ([180, 60]);
  const detours = skipLevelDetours([{ from: 'a', to: 'c' }], positions, size);
  const route = detours.get(0);
  assert.ok(route, 'the skip-level edge was left to run through the node between its ends');

  // Asserted as the INVARIANT -- no part of the route touches the box in the
  // middle -- rather than as one particular shape. The first version of this
  // test named the shape ('bottom' on both ends, every waypoint below every
  // box) and so failed the day the route improved, while a route that dived
  // below and came back up THROUGH b would have satisfied every line of it.
  assert.equal(route.fromSide, 'right', 'a left-to-right edge leaves by the right face');
  assert.equal(route.toSide, 'left');

  const [width, height] = size;
  const anchors = [
    [positions.a[0] + width, positions.a[1] + height / 2],
    ...route.via,
    [positions.c[0], positions.c[1] + height / 2],
  ];
  const [bx, by] = positions.b;
  /** Does the axis-aligned segment p->q enter b's box? */
  const hitsB = (p, q) => {
    const [minX, maxX] = [Math.min(p[0], q[0]), Math.max(p[0], q[0])];
    const [minY, maxY] = [Math.min(p[1], q[1]), Math.max(p[1], q[1])];
    return maxX > bx && minX < bx + width && maxY > by && minY < by + height;
  };
  for (let leg = 0; leg < anchors.length - 1; leg += 1) {
    assert.ok(!hitsB(anchors[leg], anchors[leg + 1]),
      `segment ${JSON.stringify(anchors[leg])} -> ${JSON.stringify(anchors[leg + 1])} `
      + `runs through the box at ${JSON.stringify(positions.b)}`);
  }
  // And the crossing run really does clear the row, rather than threading a
  // gap that only happens to be empty in this fixture.
  const lowest = 100 + height;
  const channel = route.via.filter(([, y]) => y > lowest || y < 100);
  assert.ok(channel.length >= 2, 'the route never leaves the row it started in');
});

test('[1.20] a skip-level edge escapes even when its own column is full', () => {
  // The case the three-in-a-row fixture cannot reach, and the one that was
  // actually broken. The detour used to drop from the source's own centre,
  // which means dropping through the source's own COLUMN -- fine when the
  // source is alone in it, impossible when it is not. Here `src` has a
  // neighbour above and below, so there is no way down and no way up, and the
  // old router gave up and left the edge running straight through `mid`.
  //
  // This repository's own map hit it on three of twelve edges, which is how
  // it was found: adding the missing layout step to build-hero produced a
  // diagram the Clean Flow gate refused.
  /** @type {Record<string, [number, number]>} */
  const positions = {
    src: [380, 180], above: [380, 80], below: [380, 280],
    mid: [680, 180], dst: [980, 180],
  };
  const size = /** @type {[number, number]} */ ([180, 60]);
  const route = skipLevelDetours([{ from: 'src', to: 'dst' }], positions, size).get(0);
  assert.ok(route, 'a full column left the edge running straight through mid');

  const [width, height] = size;
  const path = [
    [positions.src[0] + width, positions.src[1] + height / 2],
    ...route.via,
    [positions.dst[0], positions.dst[1] + height / 2],
  ];
  const hits = ([bx, by]) => (p, q) => {
    const [minX, maxX] = [Math.min(p[0], q[0]), Math.max(p[0], q[0])];
    const [minY, maxY] = [Math.min(p[1], q[1]), Math.max(p[1], q[1])];
    return maxX > bx && minX < bx + width && maxY > by && minY < by + height;
  };
  for (const name of ['above', 'below', 'mid']) {
    const blocked = hits(positions[name]);
    for (let leg = 0; leg < path.length - 1; leg += 1) {
      assert.ok(!blocked(path[leg], path[leg + 1]),
        `segment ${JSON.stringify(path[leg])} -> ${JSON.stringify(path[leg + 1])} `
        + `runs through ${name} at ${JSON.stringify(positions[name])}`);
    }
  }
});

test('[1.20] a wide layer wraps before it grows taller than a screen', () => {
  // A column of five 60px boxes with 40px gaps is 460px of nodes, and the
  // routing channels sit below that. spring-projects/spring-boot came out
  // 780px tall inside a 900px viewport and its own `visual-check` refused it,
  // correctly: the bottom row was cut off.
  //
  // Asserted as a HEIGHT rather than as the constant, because the constant is
  // not the point -- what matters is that a dozen nodes fit on a screen. A
  // future change to box size or gap that quietly reintroduces the overflow
  // fails here rather than in somebody's browser.
  // TEN, measured rather than assumed. Twelve wraps to four per column at
  // either cap, so a fixture of twelve cannot tell the two apart and the first
  // version of this test passed against the layout it was written to change.
  // Ten gives five per column at the old cap and four at the new one.
  const nodes = Array.from({ length: 10 }, (_, i) => ({
    id: `n${i}`, label: `n${i}`, kind: 'module', evidenceRefs: [],
  }));
  const positions = layeredPositions({ nodes, edges: [] });
  const bottom = Math.max(...Object.values(positions.positions).map(([, y]) => y)) + 60;
  assert.ok(bottom <= 500,
    `ten nodes reached ${bottom}px, which does not leave room for the routing `
    + `channels below them inside a 900px viewport`);
  assert.ok(positions.tallest <= 4,
    `a column holds at most four: ${positions.tallest}`);
});

test('[1.20] a skip-level edge over an empty column is left straight', () => {
  // Bending an edge that crosses nothing is decoration, and decoration in a
  // layout engine is a lie about what was in the way.
  /** @type {Record<string, [number, number]>} */
  const positions = { a: [80, 100], c: [680, 100], b: [380, 400] };
  const detours = skipLevelDetours([{ from: 'a', to: 'c' }], positions,
    /** @type {[number, number]} */ ([180, 60]));
  assert.equal(detours.size, 0, 'nothing sits between a and c on their row, so nothing to route around');
});

test('[1.20] adjacent columns are never detoured', () => {
  /** @type {Record<string, [number, number]>} */
  const positions = { a: [80, 100], b: [380, 100] };
  const detours = skipLevelDetours([{ from: 'a', to: 'b' }], positions,
    /** @type {[number, number]} */ ([180, 60]));
  assert.equal(detours.size, 0);
});

test('[1.20] a detour never routes through another node', () => {
  // The routers picked a channel by arithmetic and checked only that it stayed
  // on the canvas, so a detour could dodge its column-mates by running straight
  // through a node sitting in the gap -- trading one Clean Flow violation for a
  // less predictable one. Found by mapping a seven-module Python repository.
  const size = /** @type {[number, number]} */ ([80, 40]);
  /** @type {Record<string, [number, number]>} */
  const positions = {
    a: [300, 100],
    // A column-mate between them: two ADJACENT rows run straight and need no
    // detour at all, which is what the first version of this fixture measured.
    middle: [300, 200],
    b: [300, 300],
    // Sits across the first two candidate channels (32px and 58px out) and
    // clear of the third, so a correct router has somewhere to go and an
    // arithmetic-only one lands inside it.
    blocker: [240, 180],
  };
  const route = sameColumnDetours([{ from: 'a', to: 'b' }], positions, size, 200).get(0);
  assert.ok(route, 'a same-column edge spanning two rows still needs a route around its column');
  const channelX = route.via[0][0];
  const clear = channelX + 6 < 240 || channelX - 6 > 240 + size[0];
  assert.ok(clear, `channel at x=${channelX} runs through the node spanning 240..${240 + size[0]}`);
});

test('[1.20] a component with more citations than the schema allows is truncated, and says so', () => {
  // The schema permits three sources per component. The document was built from
  // every evidence ref the model held, so a dependency imported from four files
  // -- which is most dependencies in most repositories -- produced a document
  // the renderer then refused. One real repository arrived with 43 on `fastapi`.
  const view = {
    nodes: [{
      id: 'fastapi',
      kind: 'external',
      evidenceRefs: Array.from({ length: 9 }, (_, i) => ({ path: `src/m${8 - i}.py`, lines: [i + 1, i + 1] })),
    }],
    edges: [],
  };
  // A repository must be resolvable or citations are dropped wholesale -- a
  // citation nobody can verify against a commit is worse than none, which is a
  // separate rule and not the one under test here.
  const { document, receipt } = viewToDocument(view,
    { repository: { url: 'https://example.invalid/repo', revision: 'a'.repeat(40) } });
  const sources = document.components[0].sources;
  assert.equal(sources.length, 3, 'the schema allows three, so three is what the document may carry');
  assert.equal(receipt.citationsTruncated, 6, 'and the ones left behind are counted, not dropped in silence');
  // Deterministic, so the same view renders the same document twice.
  assert.deepEqual(sources.map((s) => s.path), ['src/m0.py', 'src/m1.py', 'src/m2.py']);
});

test('[1.20] a detour search does not give up because its rotation started out of range', () => {
  // The starting offset rotates per edge so successive detours do not stack. It
  // used to `break` on an offset that was too wide for the gap, which abandoned
  // the search before trying any of the valid ones -- so once enough edges had
  // been routed, later ones got no route and ran straight through whatever was
  // between their ends. Isolated it always worked, because the counter is zero
  // on the first edge.
  const size = /** @type {[number, number]} */ ([180, 60]);
  /** @type {Record<string, [number, number]>} */
  const positions = {};
  for (let row = 0; row < 8; row += 1) positions[`n${row}`] = [380, 80 + row * 100];
  // Enough same-column edges to push the rotation right round.
  const edges = [];
  for (let i = 0; i < 8; i += 1) edges.push({ from: 'n0', to: `n${(i % 6) + 2}` });
  const detours = sameColumnDetours(edges, positions, size, 120);
  assert.equal(detours.size, edges.length,
    `every same-column edge spanning two rows needs a route; got ${detours.size} of ${edges.length}`);
});

/** hiredis in miniature: the library at the root, examples and adapters in subdirectories. */
function rootLibraryGraph() {
  const dep = (from, to, line, provenance = 'statically-derived') => ({
    subject: from, predicate: 'depends-on', object: to, provenance, location: { path: from, lines: [line, line] },
  });
  return {
    schemaVersion: 1,
    facts: [
      dep('hiredis.c', 'net.h', 1),
      dep('net.c', 'net.h', 1),
      dep('hiredis.c', 'package:cpp:stdio.h', 2),
      dep('examples/example.c', 'hiredis.h', 3),
      dep('examples/example.c', 'adapters/libev.h', 4),
      dep('adapters/libev.h', 'hiredis.h', 5),
    ],
    gaps: [],
  };
}

test('[1.19] root-level code that other directories use is a component, named after the repository', () => {
  // hiredis keeps its whole library at the repository root. Root files formed
  // no component, so every edge into the library was dropped as "outside any
  // package" and the diagram of hiredis drew two boxes, neither of them hiredis.
  const { components, relationships, notModelled } = deriveFromGraph(rootLibraryGraph(), { rootLabel: 'hiredis' });
  const root = components.find((c) => c.id === '.');
  assert.ok(root, JSON.stringify(components.map((c) => c.id)));
  assert.deepEqual(root.labels, ['hiredis']);
  assert.equal(root.kind, 'module');
  assert.deepEqual(relationships.map((r) => `${r.from} -> ${r.to}`).sort(),
    ['adapters -> .', 'examples -> .', 'examples -> adapters']);
  assert.ok(!notModelled.some((n) => /outside any package/.test(n.what ?? '')),
    JSON.stringify(notModelled));
  // Without a name to give it, it is still said to be the root.
  assert.deepEqual(deriveFromGraph(rootLibraryGraph()).components.find((c) => c.id === '.').labels,
    ['(repository root)']);
});

test('[1.19] a root that holds only configuration forms no component', () => {
  // A config file at the root imports packages and is imported by nothing in
  // a subdirectory; reading `../package.json` for a version string is data,
  // not code. Neither makes the root a part of the architecture.
  const dep = (from, to, line) => ({
    subject: from, predicate: 'depends-on', object: to, provenance: 'statically-derived',
    location: { path: from, lines: [line, line] },
  });
  const { components } = deriveFromGraph({
    schemaVersion: 1,
    facts: [
      dep('vite.config.ts', 'package:vite', 1),
      dep('vitest.config.ts', 'vite.config.ts', 1),
      dep('src/app/main.ts', 'src/lib/util.ts', 1),
      dep('src/app/main.ts', 'package.json', 2),
    ],
    gaps: [],
  }, { rootLabel: 'web' });
  assert.deepEqual(components.filter((c) => c.kind === 'module').map((c) => c.id).sort(), ['src/app', 'src/lib']);
});

test('[1.19] the root component owns real root files only, never a bare name a config fact points at', () => {
  // Compose writes `depends_on: db`, a service name with no slash in it. With
  // a root component, "no slash" read as "a file at the root" and drew
  // deploy -> . from deploy/docker-compose.yml, an edge nothing in the
  // repository states.
  const graphWithCompose = rootLibraryGraph();
  graphWithCompose.facts.push({
    subject: 'deploy/docker-compose.yml#web', predicate: 'depends-on', object: 'db',
    provenance: 'config-derived', location: { path: 'deploy/docker-compose.yml', lines: [7, 7] },
  }, {
    subject: 'deploy/docker-compose.yml#web', predicate: 'depends-on', object: 'hiredis.h',
    provenance: 'config-derived', location: { path: 'deploy/docker-compose.yml', lines: [8, 8] },
  }, {
    // A bare name a statically-derived fact never named as a file is not one either.
    subject: 'examples/example.c', predicate: 'depends-on', object: 'nowhere.h',
    provenance: 'config-derived', location: { path: 'examples/example.c', lines: [9, 9] },
  });
  const { relationships } = deriveFromGraph(graphWithCompose, { rootLabel: 'hiredis' });
  assert.ok(!relationships.some((r) => r.from === 'deploy'),
    JSON.stringify(relationships.map((r) => `${r.from} -> ${r.to}`)));
  const intoRoot = relationships.filter((r) => r.to === '.');
  assert.deepEqual(intoRoot.map((r) => `${r.from} x${r.metadata.importCount}`).sort(), ['adapters x1', 'examples x1']);
});
