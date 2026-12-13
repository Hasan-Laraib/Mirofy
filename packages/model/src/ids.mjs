// Stable semantic IDs (row 1.12).
//
// The row says IDs are "mandatory for every object". Read as tightening the
// five authored schemas to require `id`, that breaks every document ever
// written, every fixture and all 25 golden digests, for a capability the
// MODEL needs and authors do not. So the model assigns instead:
//
//   - an authored id is used VERBATIM and marked authoredId: true;
//   - otherwise an id is DERIVED deterministically and marked
//     authoredId: false.
//
// The mark is the honest part. A derived id is stable only while the content
// it derives from is: rename the label and the id changes, and anything that
// stored the old one is now pointing at nothing. That is a real limitation of
// deriving identity from content, and the model states it per object rather
// than presenting every id as equally durable. An author who needs a durable
// id supplies one.

import { createHash } from 'node:crypto';

// Which array holds a type's relationships is the type registry's to say.
// build-pipeline rewrites this specifier for the copy packages/core ships.
import { diagramType } from '../../core/renderers/shared/diagram-types.mjs';

/**
 * Derive an id from the parts that distinguish one object from another.
 *
 * Position is included deliberately: two components sharing a type and label
 * and differing only in where they sit are two real things, and a derivation
 * keyed on content alone would collapse them into one id and silently merge
 * them.
 *
 * @param {string} kind
 * @param {Array<unknown>} parts
 * @returns {string}
 */
export function stableId(kind, parts) {
  const material = parts.map((part) => (part === undefined || part === null ? '' : String(part))).join('\u0000');
  const digest = createHash('sha256').update(`${kind}\u0000${material}`).digest('hex').slice(0, 12);
  return `${kind}-${digest}`;
}

function assign(entries, kind, keyOf, taken) {
  const out = [];
  const pending = [];
  // Two passes: authored ids are claimed FIRST, so a derived id can never
  // displace one. The alternative -- first-come-first-served in document
  // order -- would let a derived id win a collision purely by appearing
  // earlier, which is arbitrary.
  for (const [index, entry] of entries.entries()) {
    const authored = typeof entry.id === 'string' && entry.id.trim() !== '';
    if (authored) {
      taken.add(entry.id);
      out[index] = { ...entry, id: entry.id, authoredId: true };
    } else {
      pending.push(index);
    }
  }
  for (const index of pending) {
    const entry = entries[index];
    let id = stableId(kind, keyOf(entry, index));
    // A derived id colliding with a claimed one is re-derived with a
    // disambiguator rather than overwriting anything.
    let salt = 0;
    while (taken.has(id)) {
      salt += 1;
      id = stableId(kind, [...keyOf(entry, index), `#${salt}`]);
    }
    taken.add(id);
    out[index] = { ...entry, id, authoredId: false };
  }
  return out;
}

/**
 * Give every component, boundary and relationship in a document an id.
 *
 * @param {object} document
 * @returns {{components: object[], boundaries: object[], relationships: object[]}}
 */
export function assignIds(document) {
  const taken = new Set();
  const type = document?.diagram_type;
  const relationshipKey = diagramType(type)?.relationships ?? 'connections';

  const componentSource = Array.isArray(document?.components) ? document.components
    : Array.isArray(document?.nodes) ? document.nodes
      : Array.isArray(document?.states) ? document.states
        : Array.isArray(document?.participants) ? document.participants : [];

  const components = assign(componentSource, 'component',
    (entry) => [entry.type, entry.label, entry.pos?.[0], entry.pos?.[1]], taken);

  const boundaries = assign(Array.isArray(document?.boundaries) ? document.boundaries : [], 'boundary',
    (entry) => [entry.kind, entry.label, (entry.wraps ?? []).join(',')], taken);

  // A tree keeps its relationships as parent pointers on its nodes (the
  // registry names `nodes` for both), so its relationships are derived here:
  // reading the nodes as relationships would give every node a second id as
  // an edge with no ends.
  const relationshipSource = relationshipKey === diagramType(type)?.nodes
    ? (Array.isArray(document?.nodes) ? document.nodes : [])
      .filter((node) => node.parent !== undefined)
      .map((node) => ({ from: node.parent, to: node.id }))
    : (Array.isArray(document?.[relationshipKey]) ? document[relationshipKey] : []);
  const relationships = assign(relationshipSource, 'relationship',
    (entry, index) => [entry.from, entry.to, entry.label, index], taken);

  return { components, boundaries, relationships };
}
