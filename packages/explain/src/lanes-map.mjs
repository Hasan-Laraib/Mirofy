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
  const keyIndex = new Map(keys.map((k) => [k.name, k.index]));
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
    for (const name of [...owners.get(path)].sort((x, y) => keyIndex.get(x) - keyIndex.get(y))) {
      const owner = sideOf(name)?.componentOf?.(path) ?? null;
      if (owner) { found = owner; break; }
    }
    files[path] = found ? { component: found, where: 'lane' } : { component: null, where: null };
  }
  return { schemaVersion: 1, base: { sha: base.sha, ref: base.ref ?? String(base.sha).slice(0, 12) }, keys, components, relationships, files };
}

export const DEFAULT_BUDGET = 24;

/**
 * What the map draws under a budget, and everything it cannot draw.
 *
 * Order: components some lane changed (collisions, then more lanes, then the
 * lowest lane position, then id); endpoints of relationships carrying a cited
 * link; direct non-external neighbours of changed components by degree. The
 * budget cuts that order; nothing cut is dropped, it is listed.
 *
 * @param {object} drawing from lanesDrawing
 * @param {object} report the lanes report
 * @param {{budget?: number}} [options]
 */
export function selectLanesDrawn(drawing, report, { budget = DEFAULT_BUDGET } = {}) {
  const keys = asArray(drawing?.keys);
  const keyIndex = new Map(keys.map((k) => [k.name, k.index]));
  const at = (name) => keyIndex.get(name) ?? keys.length;
  const files = drawing?.files ?? {};
  const components = new Map(asArray(drawing?.components).map((c) => [c.id, c]));
  const relationships = [...asArray(drawing?.relationships)].sort((x, y) => byText(x.id, y.id));
  const isExternal = (id) => components.get(id)?.kind === 'external';

  // Which lanes change which drawable component, and what is changed but cannot be placed.
  const laneNames = new Map();
  const changedFiles = []; // {lane, path, component|null, reason|null}
  const lanes = [...asArray(report?.lanes)].sort((x, y) => at(x.name) - at(y.name) || byText(x.name, y.name));
  for (const lane of lanes) {
    for (const path of [...new Set(asArray(lane.changed).map(slash))].sort(byText)) {
      const f = files[path];
      if (f?.where === 'base' && components.has(f.component)) {
        if (!laneNames.has(f.component)) laneNames.set(f.component, new Set());
        laneNames.get(f.component).add(lane.name);
        changedFiles.push({ lane: lane.name, path, component: f.component, reason: null });
      } else {
        changedFiles.push({ lane: lane.name, path, component: null, reason: f?.where === 'lane' ? 'not-in-base' : 'no-component' });
      }
    }
  }
  const laneList = (id) => [...laneNames.get(id)].sort((x, y) => at(x) - at(y) || byText(x, y));
  const changed = [...laneNames.keys()].sort((x, y) => {
    const lx = laneList(x); const ly = laneList(y);
    return Number(ly.length >= 2) - Number(lx.length >= 2) || ly.length - lx.length || at(lx[0]) - at(ly[0]) || byText(x, y);
  });

  // Links, placed on the base relationship they run along.
  const links = asArray(report?.pairs).flatMap((pair) => asArray(pair.coupling))
    .sort((x, y) => at(x.from) - at(y.from) || byText(x.importer, y.importer) || byText(x.imported, y.imported) || at(x.to) - at(y.to));
  const placed = []; // {link, rel}
  const unplaced = [];
  for (const l of links) {
    const a = files[slash(l.importer)];
    const b = files[slash(l.imported)];
    const ca = a?.where === 'base' ? a.component : null;
    const cb = b?.where === 'base' ? b.component : null;
    if (!ca || !cb) {
      // A file no component owns is the plainer reason; otherwise an endpoint's component exists only on a lane.
      const owner = (f) => Boolean(f?.component);
      unplaced.push({ link: l, reason: owner(a) && owner(b) ? 'not-in-base' : 'no-component' });
      continue;
    }
    if (ca === cb) { unplaced.push({ link: l, reason: 'same-component', component: ca }); continue; }
    const rel = relationships.find((r) => r.from === ca && r.to === cb);
    if (!rel) { unplaced.push({ link: l, reason: 'no-relationship' }); continue; }
    placed.push({ link: l, rel });
  }

  // Draw order.
  const order = [];
  const seen = new Set();
  const push = (id) => { if (components.has(id) && !seen.has(id)) { seen.add(id); order.push(id); } };
  changed.forEach(push);
  const carrying = new Set(placed.map((p) => p.rel.id));
  for (const r of relationships) if (carrying.has(r.id)) { push(r.from); push(r.to); }
  const degree = new Map();
  const neighbours = new Set();
  for (const r of relationships) {
    if (isExternal(r.from) || isExternal(r.to)) continue;
    for (const id of [r.from, r.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
    if (laneNames.has(r.from)) neighbours.add(r.to);
    if (laneNames.has(r.to)) neighbours.add(r.from);
  }
  [...neighbours].filter((id) => components.has(id) && !isExternal(id))
    .sort((x, y) => (degree.get(y) - degree.get(x)) || byText(x, y)).forEach(push);

  const drawnIds = new Set(order.slice(0, Math.max(0, budget)));
  const nodes = order.filter((id) => drawnIds.has(id)).map((id) => {
    const c = components.get(id);
    const ls = laneNames.has(id) ? laneList(id) : [];
    return { id, label: c.label, kind: c.kind, lanes: ls, collision: ls.length >= 2 };
  });

  const linksOf = new Map();
  for (const { link, rel } of placed) {
    if (!drawnIds.has(rel.from) || !drawnIds.has(rel.to)) { unplaced.push({ link, reason: 'budget' }); continue; }
    if (!linksOf.has(rel.id)) linksOf.set(rel.id, []);
    linksOf.get(rel.id).push(link);
  }
  const edges = relationships.filter((r) => drawnIds.has(r.from) && drawnIds.has(r.to))
    .map((r) => ({ id: r.id, from: r.from, to: r.to, label: r.label, links: linksOf.get(r.id) ?? [] }));

  const offMap = changedFiles
    .filter((f) => f.reason || !drawnIds.has(f.component))
    .map((f) => ({ lane: f.lane, path: f.path, reason: f.reason ?? 'budget' }))
    .sort((x, y) => at(x.lane) - at(y.lane) || byText(x.path, y.path));
  unplaced.sort((x, y) => at(x.link.from) - at(y.link.from) || byText(x.link.importer, y.link.importer) || byText(x.link.imported, y.link.imported));
  return { budget, nodes, edges, offMap, unplaced };
}
