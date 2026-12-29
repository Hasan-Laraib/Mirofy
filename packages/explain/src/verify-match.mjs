// Matching the boxes of a diagram to the components of a model (row 6.113).
//
// A box is matched by the first rule that finds any component: the mapping
// file (explicit beats inferred), then the exact component id, then the
// normalised name, then a segment of the component's directory. Two or more
// components by that rule is `ambiguous` with every candidate listed; none by
// any rule is `unmatched`. A guess between candidates would turn an arrow into
// a verdict about the wrong module, so there is none.
//
// Pure, and linear: each rule is indexed over every component once per call,
// and a box is then a handful of lookups.

import { inert } from './autorun.mjs';
import { asArray } from './claims-scan.mjs';

/** A diagram or mapping file the reader refuses: the caller's input, not a fault in the scan. */
export class VerifyError extends TypeError {
  constructor(message) {
    super(message);
    this.name = 'VerifyError';
  }
}

/** The mapping file `mirofy verify` reads from the scanned directory. */
export const MAPPING_FILE = 'mirofy-verify.json';

const SEPARATORS = /[\s_\-./:\\]/g;
const SCOPE = /^@[^/]*\//;

/**
 * NFKC, lower case, a leading `@scope/` dropped, separators removed, then one
 * trailing `s` dropped when more than 3 characters remain: `Stores` and
 * `store` are one name, `Bus` and `bus` too, `@shop/Web_App` is `webapp`.
 */
export function normaliseName(value) {
  const name = String(value).normalize('NFKC').toLowerCase().replace(SCOPE, '').replace(SEPARATORS, '');
  return name.length > 3 && name.endsWith('s') ? name.slice(0, -1) : name;
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// A key, a value or a path from the caller's file: JSON-quoted, with C1 controls
// and invisible characters escaped, so a message cannot drive a terminal.
const quote = (value) => inert(String(value));
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The mapping file, checked: `{schemaVersion?: 1, boxes: {<node id or label>: <component id> | null}}`.
 * A stale mapping fails loudly, naming the key, as a claim about a missing
 * component does. Returns the boxes in key order.
 */
export function readMapping(document, { model, path = MAPPING_FILE }) {
  const where = `verify: the mapping file ${quote(path)}`;
  if (!isObject(document) || !isObject(document.boxes)) {
    throw new VerifyError(`${where}: the mapping file is an object with "boxes": {"<box id or label>": "<component id>" | null}`);
  }
  for (const key of Object.keys(document)) {
    if (key !== 'schemaVersion' && key !== 'boxes') throw new VerifyError(`${where}: unknown field ${quote(key)}`);
  }
  if (document.schemaVersion !== undefined && document.schemaVersion !== 1) {
    throw new VerifyError(`${where}: schemaVersion ${typeof document.schemaVersion === 'number' ? document.schemaVersion : quote(document.schemaVersion)} is not supported; this version reads 1`);
  }
  const ids = new Set(asArray(model?.components).map((component) => component.id));
  const mapping = new Map();
  for (const key of Object.keys(document.boxes).sort(byText)) {
    const value = document.boxes[key];
    if (value !== null && typeof value !== 'string') {
      throw new VerifyError(`${where}: ${quote(key)} maps to a component id or null, not ${Array.isArray(value) ? 'an array' : typeof value}`);
    }
    if (value !== null && !ids.has(value)) {
      throw new VerifyError(`${where}: ${quote(key)} maps to ${quote(value)}, which matches no component in the model`);
    }
    mapping.set(key, value);
  }
  return mapping;
}

const directoryOf = (component) => {
  const module = component.metadata?.modulePath;
  if (typeof module === 'string' && module !== '') return module;
  const source = asArray(component.sources)[0]?.path;
  if (typeof source !== 'string') return '';
  const cut = source.lastIndexOf('/');
  return cut < 0 ? '' : source.slice(0, cut);
};

const addTo = (index, key, id) => {
  if (key === '') return;
  const set = index.get(key);
  if (set) set.add(id);
  else index.set(key, new Set([id]));
};

/** Each rule over every component, once. */
function indexComponents(model) {
  const ids = new Set();
  const names = new Map();
  const segments = new Map();
  for (const component of asArray(model?.components)) {
    const id = component.id;
    ids.add(id);
    const last = id.slice(id.lastIndexOf('/') + 1);
    for (const name of [...asArray(component.labels), id, last]) addTo(names, normaliseName(name), id);
    for (const segment of directoryOf(component).split('/')) addTo(segments, normaliseName(segment), id);
  }
  return { ids, names, segments };
}

const found = (rule, set) => {
  const candidates = [...set].sort(byText);
  return candidates.length === 1
    ? { status: 'matched', component: candidates[0], rule, candidates: [] }
    : { status: 'ambiguous', component: null, rule, candidates };
};

/**
 * `nodes` is `[{id, label}]`; the answer is a Map from node id to
 * `{status: 'matched'|'ambiguous'|'unmatched'|'outside', component, rule, candidates}`.
 * `mapping` is `readMapping`'s Map, or null.
 */
export function matchBoxes(nodes, model, mapping = null) {
  const index = indexComponents(model);
  const result = new Map();
  const lookup = (rule, keys, table) => {
    const hits = new Set();
    for (const key of keys) for (const id of table.get(key) ?? []) hits.add(id);
    return hits.size === 0 ? null : found(rule, hits);
  };
  const byId = (texts) => {
    const hits = new Set(texts.filter((text) => index.ids.has(text)));
    return hits.size === 0 ? null : found('id', hits);
  };
  for (const node of nodes) {
    const texts = [node.id, node.label].filter((text) => typeof text === 'string');
    const mapped = [node.id, node.label].find((key) => mapping?.has(key));
    let match = null;
    if (mapped !== undefined) {
      const component = mapping.get(mapped);
      match = component === null
        ? { status: 'outside', component: null, rule: 'mapping', candidates: [] }
        : { status: 'matched', component, rule: 'mapping', candidates: [] };
    }
    match ??= byId(texts);
    if (match === null) {
      const keys = [...new Set(texts.map(normaliseName))].filter((key) => key !== '');
      match = lookup('name', keys, index.names) ?? lookup('path', keys, index.segments);
    }
    result.set(node.id, match ?? { status: 'unmatched', component: null, rule: null, candidates: [] });
  }
  return result;
}
