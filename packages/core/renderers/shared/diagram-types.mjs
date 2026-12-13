// The diagram-type registry: the one place a diagram type is declared.
//
// WHY. The original five types used to be spelled out at eleven sites -- the CLI's
// accepted set, its init and doctor lists, the preview server, the library's
// DIAGRAM_TYPES, writeDiagram's guard, the composition table, the validator
// generator, the golden matrix -- plus four copies of "which array holds the
// relationships". Some were in one order, some in another, and none checked
// the others. A sixth type would have had to find all of them, and the one it
// missed would fail later, somewhere unrelated, as "unknown diagram type".
//
// So a type is one entry here plus its own files: the schema, the renderer
// and an example (the paths below are derived from the id, so a misnamed file
// is a test failure, not a silent fallback). test/diagram-types.test.mjs
// asserts every entry has all three, that the example validates and renders,
// and that the standalone validator was regenerated for it.
//
// WHERE. Inside packages/core because the published package is packages/core
// and nothing else: a registry outside it would be a specifier that resolves
// to nothing once installed. Other workspace packages import it the way they
// already reach into core (`../../core/renderers/shared/...`), which
// scripts/build-pipeline.mjs rewrites for the bundled copy.
//
// WHAT IS NOT HERE. Per-type facts that only one consumer needs and that are
// genuinely narrower than "every type": the constraint layout's axis readers
// (packages/layout/src/types.mjs), the view compiler's derivable types
// (packages/compile/src/request.mjs), the composition gate exemptions. Those
// keep their own tables, each saying why.

/** The Mermaid grammars packages/export can write. */
export const MERMAID_GRAMMARS = Object.freeze(['flowchart', 'sequence', 'state', 'timeline', 'er', 'gantt', 'class']);

/**
 * @typedef {object} DiagramTypeDescriptor
 * @property {string} id            the `diagram_type` value, CLI argument and file-name stem
 * @property {string} schema        schema path, relative to packages/core
 * @property {string} renderer      renderer script, relative to packages/core
 * @property {string} example       the type's reference example, a file name under
 *                                  packages/core/examples/ (and fixtures/sources/ for the golden matrix)
 * @property {string} nodes         the array the type keeps its semantic objects in
 * @property {string} relationships the array the type keeps its relationships in
 * @property {'flowchart'|'sequence'|'state'|'timeline'|'er'|'gantt'|'class'} mermaid  the grammar the Mermaid
 *                                  exporter (packages/export) writes it as
 * @property {boolean} evidence     whether `sources` on it resolve against a repository
 *                                  (`--repo-root`); false means the flag is refused, not ignored
 */

/**
 * @param {Omit<DiagramTypeDescriptor, 'schema'|'renderer'>} entry
 * @returns {Readonly<DiagramTypeDescriptor>}
 */
function register(entry) {
  return Object.freeze({
    id: entry.id,
    schema: `schemas/${entry.id}.schema.json`,
    renderer: `renderers/${entry.id}/render-${entry.id}.mjs`,
    example: entry.example,
    nodes: entry.nodes,
    relationships: entry.relationships,
    mermaid: entry.mermaid,
    evidence: entry.evidence,
  });
}

/**
 * Every diagram type, in the order the CLI lists them and the golden matrix
 * renders them. Order is part of the contract: the golden manifest and the
 * usage text are written in it.
 */
export const DIAGRAM_TYPE_DESCRIPTORS = Object.freeze([
  register({
    id: 'architecture',
    example: 'web-app.architecture.json',
    nodes: 'components',
    relationships: 'connections',
    mermaid: 'flowchart',
    evidence: true,
  }),
  register({
    id: 'workflow',
    example: 'agent-tool-call.workflow.json',
    nodes: 'nodes',
    relationships: 'edges',
    mermaid: 'flowchart',
    evidence: true,
  }),
  register({
    id: 'sequence',
    example: 'cache-miss-request.sequence.json',
    nodes: 'participants',
    relationships: 'messages',
    mermaid: 'sequence',
    evidence: true,
  }),
  register({
    id: 'dataflow',
    example: 'product-analytics.dataflow.json',
    nodes: 'nodes',
    relationships: 'flows',
    mermaid: 'flowchart',
    evidence: true,
  }),
  register({
    id: 'lifecycle',
    example: 'agent-run.lifecycle.json',
    nodes: 'states',
    relationships: 'transitions',
    mermaid: 'state',
    evidence: true,
  }),
  // A tree's relationships are its nodes' parent pointers, so both
  // collections are `nodes`; see renderers/tree/tree-layout.mjs.
  register({
    id: 'tree',
    example: 'service-org.tree.json',
    nodes: 'nodes',
    relationships: 'nodes',
    mermaid: 'flowchart',
    evidence: true,
  }),
  register({
    id: 'timeline',
    example: 'product-releases.timeline.json',
    nodes: 'events',
    relationships: 'relationships',
    mermaid: 'timeline',
    evidence: true,
  }),
  register({
    id: 'erd',
    example: 'saas-billing.erd.json',
    nodes: 'entities',
    relationships: 'relationships',
    mermaid: 'er',
    evidence: true,
  }),
  register({
    id: 'waterfall',
    example: 'checkout-request.waterfall.json',
    nodes: 'spans',
    // A span's parent is a field on the span, not a relationship of its own:
    // the hierarchy is the row order. The relationships a trace states
    // separately are its links (OpenTelemetry span links, Jaeger FOLLOWS_FROM),
    // so that is the array exporters and evidence walk as edges.
    relationships: 'links',
    mermaid: 'gantt',
    evidence: true,
  }),
  // Like the ERD, a class diagram has no authored geometry: inheritance
  // decides the layers. See renderers/shared/class-layout.mjs.
  register({
    id: 'class',
    example: 'payments-domain.class.json',
    nodes: 'classes',
    relationships: 'relations',
    mermaid: 'class',
    evidence: true,
  }),
]);

/**
 * The registered type ids, in registry order.
 *
 * @type {ReadonlyArray<string>}
 */
export const DIAGRAM_TYPES = Object.freeze(DIAGRAM_TYPE_DESCRIPTORS.map((entry) => entry.id));

// An empty registry is a broken one, not a configuration: every consumer
// would refuse every type with an empty "expected one of" list. Fail at load,
// naming the cause, instead.
if (DIAGRAM_TYPES.length === 0) throw new Error('diagram-types.mjs: the diagram-type registry is empty');

const BY_ID = new Map(DIAGRAM_TYPE_DESCRIPTORS.map((entry) => [entry.id, entry]));

/**
 * The descriptor for a type, or undefined when it is not registered.
 *
 * A Map rather than an object lookup: `diagramType('constructor')` must not
 * find Object.prototype and call it a diagram type.
 *
 * @param {unknown} id
 * @returns {Readonly<DiagramTypeDescriptor>|undefined}
 */
export function diagramType(id) {
  return typeof id === 'string' ? BY_ID.get(id) : undefined;
}

/**
 * @param {unknown} id
 * @returns {boolean}
 */
export function isDiagramType(id) {
  return diagramType(id) !== undefined;
}
