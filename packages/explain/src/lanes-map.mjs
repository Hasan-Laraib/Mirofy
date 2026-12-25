// The lanes map's data: which letter each lane carries, and what the base
// architecture and the owner of every changed file look like to the drawing.
// Pure: it reads the scanned sides it is handed and the report, nothing else.

import { MAX_LANES } from './lanes.mjs';

export const LANE_LETTERS = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);

const asArray = (value) => (Array.isArray(value) ? value : []);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const slash = (file) => String(file).replaceAll('\\', '/');

/** The lanes in the order given, each with its letter and position. */
export function laneKeys(given) {
  const names = asArray(given).map(String);
  if (names.length > MAX_LANES) throw new TypeError(`lanes: at most ${MAX_LANES} lanes are drawn; got ${names.length}`);
  if (new Set(names).size !== names.length) throw new TypeError('lanes: every lane needs its own name');
  return names.map((name, index) => ({ name, letter: LANE_LETTERS[index], index }));
}

/**
 * The base model and the component of every changed path and coupling-link endpoint.
 *
 * @param {object} input
 * @param {{sha: string, ref?: string}} input.base
 * @param {string[]} input.given lane names in the order given
 * @param {object} input.baseSide the scanned base (componentOf, model)
 * @param {Map<string, object>|Record<string, object>} input.laneSides each lane's scanned side, by lane name
 * @param {object} input.report the lanes report
 */
export function lanesDrawing({ base, given, baseSide, laneSides, report }) {
  const keys = laneKeys(given);
  const sideOf = (name) => (laneSides instanceof Map ? laneSides.get(name) : laneSides?.[name]) ?? null;
  const model = baseSide?.model ?? {};
  const components = asArray(model.components)
    .map((c) => ({ id: String(c.id), label: String(asArray(c.labels)[0] ?? c.id), kind: String(c.kind ?? '') }))
    .sort((x, y) => byText(x.id, y.id));
  const relationships = asArray(model.relationships)
    .map((r) => ({ id: String(r.id), from: String(r.from), to: String(r.to), label: asArray(r.labels)[0] ?? null }))
    .sort((x, y) => byText(x.id, y.id));
  const baseIds = new Set(components.map((c) => c.id));

  // Path -> the lanes whose side may own it when the base does not.
  const owners = new Map();
  const note = (file, lanes) => {
    const path = slash(file);
    if (!owners.has(path)) owners.set(path, new Set());
    for (const lane of lanes) owners.get(path).add(lane);
  };
  for (const lane of asArray(report?.lanes)) for (const file of asArray(lane.changed)) note(file, [lane.name]);
  for (const pair of asArray(report?.pairs)) {
    for (const link of asArray(pair.coupling)) {
      note(link.importer, [link.from, link.to]);
      note(link.imported, [link.from, link.to]);
    }
  }

  const files = {};
  for (const path of [...owners.keys()].sort(byText)) {
    const inBase = baseSide?.componentOf?.(path) ?? null;
    if (inBase && baseIds.has(inBase)) { files[path] = { component: inBase, where: 'base' }; continue; }
    let found = null;
    for (const name of [...owners.get(path)].sort((x, y) => keys.findIndex((k) => k.name === x) - keys.findIndex((k) => k.name === y))) {
      const owner = sideOf(name)?.componentOf?.(path) ?? null;
      if (owner) { found = owner; break; }
    }
    files[path] = found ? { component: found, where: 'lane' } : { component: null, where: null };
  }
  return { schemaVersion: 1, base: { sha: base.sha, ref: base.ref ?? String(base.sha).slice(0, 12) }, keys, components, relationships, files };
}
