// Starter documents for `mirofy init <type>`: one small, valid document per diagram type.
//
// WHY A MODULE OF ITS OWN. `init` used to hold one starter inline and quietly
// wrote it for every type, so `init workflow` produced an architecture document
// that `validate workflow` then rejected. Keeping the starters beside the
// registry means a type's starter is found the same way its schema and example
// are, and test/init-every-type.test.mjs fails a new registry type until it has one.
//
// WHY SMALL. Three to five objects, every required key, and no optional ones:
// an absent key is correct and an empty one is rejected, so a starter full of
// placeholders would teach the opposite. The full reference documents are the
// registry examples under packages/core/examples/.

const starters = {
  architecture: {
    meta: { title: 'My system' },
    layout: { mode: 'grid', cols: 3 },
    components: [
      { id: 'web', type: 'frontend', label: 'Web App', sublabel: 'browser', row: 0, col: 0 },
      { id: 'api', type: 'backend', label: 'API', sublabel: 'HTTP', row: 0, col: 1 },
      { id: 'db', type: 'database', label: 'Postgres', sublabel: 'primary', row: 0, col: 2 },
    ],
    connections: [
      { from: 'web', to: 'api', label: 'requests' },
      { from: 'api', to: 'db', label: 'reads / writes' },
    ],
  },
  workflow: {
    meta: { title: 'My workflow' },
    lanes: [{ id: 'main', label: 'Main' }],
    nodes: [
      { id: 'start', lane: 'main', col: 0, type: 'external', label: 'Start' },
      { id: 'work', lane: 'main', col: 1, type: 'backend', label: 'Do the work' },
      { id: 'done', lane: 'main', col: 2, type: 'frontend', label: 'Done' },
    ],
    edges: [
      { id: 'start-work', from: 'start', to: 'work' },
      { id: 'work-done', from: 'work', to: 'done' },
    ],
  },
  sequence: {
    meta: { title: 'My sequence' },
    participants: [
      { id: 'user', type: 'external', label: 'User' },
      { id: 'api', type: 'backend', label: 'API' },
      { id: 'db', type: 'database', label: 'Database' },
    ],
    messages: [
      { id: 'ask', from: 'user', to: 'api', y: 180, label: 'request' },
      { id: 'query', from: 'api', to: 'db', y: 230, label: 'query' },
      { id: 'reply', from: 'api', to: 'user', y: 280, label: 'response' },
    ],
  },
  dataflow: {
    meta: { title: 'My data flow' },
    stages: [{ label: 'Source' }, { label: 'Process' }, { label: 'Store' }],
    nodes: [
      { id: 'app', type: 'frontend', label: 'App', stage: 0, row: 0 },
      { id: 'worker', type: 'backend', label: 'Worker', stage: 1, row: 0 },
      { id: 'warehouse', type: 'database', label: 'Warehouse', stage: 2, row: 0 },
    ],
    flows: [
      { id: 'app-worker', from: 'app', to: 'worker', label: 'events' },
      { id: 'worker-warehouse', from: 'worker', to: 'warehouse', label: 'rows' },
    ],
  },
  lifecycle: {
    meta: { title: 'My lifecycle' },
    lanes: [{ id: 'main', label: 'Lifecycle' }],
    states: [
      { id: 'queued', type: 'start', label: 'Queued', lane: 'main', col: 0 },
      { id: 'running', type: 'active', label: 'Running', lane: 'main', col: 1 },
      { id: 'finished', type: 'success', label: 'Finished', lane: 'main', col: 2 },
    ],
    transitions: [
      { id: 'start-run', from: 'queued', to: 'running' },
      { id: 'run-finish', from: 'running', to: 'finished' },
    ],
  },
  tree: {
    meta: { title: 'My tree' },
    nodes: [
      { id: 'root', label: 'Root' },
      { id: 'left', parent: 'root', label: 'Left branch' },
      { id: 'right', parent: 'root', label: 'Right branch' },
    ],
  },
  timeline: {
    meta: { title: 'My timeline' },
    lanes: [{ id: 'main', label: 'Main' }],
    events: [
      { id: 'kickoff', label: 'Kickoff', at: '2026-01-05', lane: 'main', kind: 'milestone' },
      { id: 'beta', label: 'Beta', at: '2026-03-02', lane: 'main', kind: 'release' },
      { id: 'launch', label: 'Launch', at: '2026-05-18', lane: 'main', kind: 'release' },
    ],
  },
  erd: {
    meta: { title: 'My schema' },
    entities: [
      {
        id: 'accounts',
        label: 'accounts',
        columns: [
          { name: 'id', type: 'uuid', pk: true },
          { name: 'name', type: 'text' },
        ],
      },
      {
        id: 'orders',
        label: 'orders',
        columns: [
          { name: 'id', type: 'uuid', pk: true },
          { name: 'account_id', type: 'uuid' },
        ],
      },
    ],
    relationships: [
      { id: 'account-orders', from: 'accounts', to: 'orders', cardinality: '1:N', label: 'places' },
    ],
  },
  waterfall: {
    meta: { title: 'My trace' },
    unit: 'ms',
    services: [
      { id: 'web', label: 'Web', kind: 'frontend' },
      { id: 'api', label: 'API', kind: 'backend' },
    ],
    spans: [
      { id: 'request', label: 'GET /items', start: 0, end: 120, service: 'web' },
      { id: 'handle', label: 'handle request', start: 10, end: 110, parent: 'request', service: 'api' },
      { id: 'query', label: 'query', start: 30, end: 90, parent: 'handle', service: 'api' },
    ],
  },
  class: {
    meta: { title: 'My classes' },
    classes: [
      { id: 'Shape', label: 'Shape', kind: 'abstract', members: [{ name: 'area', type: 'number', visibility: '+', kind: 'method', abstract: true }] },
      { id: 'Circle', label: 'Circle', kind: 'class', members: [{ name: 'radius', type: 'number', visibility: '-', kind: 'field' }] },
    ],
    relations: [
      { id: 'circle-extends', from: 'Circle', to: 'Shape', kind: 'extends' },
    ],
  },
};

/**
 * The starter document for a diagram type, or null when the type has none.
 * A fresh copy each call: callers write it out and must not share state.
 *
 * @param {string} type a registry id
 * @returns {object|null}
 */
export function starterDocument(type) {
  const body = starters[type];
  if (!body) return null;
  const { meta, ...rest } = structuredClone(body);
  return { schema_version: 1, diagram_type: type, meta, ...rest };
}
