// Entity-relationship layout, shared by the ERD renderer and the exporters.
//
// WHY A SHARED MODULE. Every other type is authored with coordinates (pos,
// col, lane, y); an ERD is not. Nobody wants to place twenty tables by hand,
// and a schema is already a graph that says where things go: a table that is
// referenced belongs to the left of the tables that reference it. So the
// layout is derived. The renderer, the draw.io/Excalidraw exporters and the
// PowerPoint deck all need the SAME derived geometry -- an export that laid
// the tables out differently from the artifact would be a second diagram --
// and renderers are CLI scripts, not importable modules. Hence this file:
// pure, no I/O, no process state.
//
// WHAT IT DECIDES, IN ORDER.
//   1. The model: entities, their columns, and which column row each
//      relationship joins (the FK row on the referencing side, the referenced
//      column's row on the other). A reference to an entity or column that is
//      not declared is a PROBLEM, returned to the caller as a diagnostic,
//      never a silently dropped edge.
//   2. Columns of the layout ("layers"): longest path over the FK direction,
//      cycles broken at the first back edge in declaration order, sources
//      pulled right next to their nearest child so a lookup table does not sit
//      four columns away from the one table that uses it.
//   3. Order within a layer: barycentre sweeps, deterministic tie-breaks.
//   4. Vertical position: each table lines its join row up with the row it
//      joins on the left where it can, then stacks.
//   5. Orthogonal routes: every vertical run lives in a channel BETWEEN layers
//      and every horizontal run either ends at a card edge inside a channel or
//      crosses intermediate layers through a gap no card occupies. So no
//      route can pass through an unrelated table by construction; the shared
//      clean-flow gate still checks it, because "by construction" is a claim.
//
// Determinism: every sort below has a total tie-break on declaration index,
// and nothing reads the clock, the locale or object key order of user input.

import { textUnits } from './utils.mjs';

/** Geometry constants, px. Exported so tests and exporters read the same numbers. */
export const ERD_METRICS = Object.freeze({
  marginX: 48,
  marginTop: 40,
  marginBottom: 32,
  headerH: 32,
  rowH: 21,
  bodyPadBottom: 6,
  emptyBodyH: 14,
  padX: 10,
  minCardW: 168,
  labelFont: 11.5,
  nameFont: 9.5,
  typeFont: 8.5,
  badgeFont: 6.5,
  badgeW: 17,
  badgeH: 11,
  badgeGap: 3,
  sigilRoom: 22,
  nameTypeGap: 14,
  // Advance width per text unit per px of font size. The template's diagram
  // face is a monospace stack (0.6em advance); 0.62 leaves a hair of slack.
  advance: 0.62,
  rowGap: 40,
  // Straight run every route keeps at each end before its first bend: the
  // crow's-foot glyphs are drawn on it, so a bend inside it would bend the
  // notation.
  markerRun: 30,
  laneGap: 14,
  minChannel: 88,
  corridorGap: 12,
  corridorClear: 10,
  relationLabelFont: 8,
});

const M = ERD_METRICS;
const asArray = (value) => (Array.isArray(value) ? value : []);

/** Width of `text` at `font` px in the diagram face. */
export function erdTextWidth(text, font) {
  return textUnits(text) * font * M.advance;
}

/** The relation label box, shared by layout (channel width) and renderer (collision). */
export function erdLabelSize(label) {
  return { width: Math.max(32, textUnits(label) * 4.9 + 12), height: 16 };
}

function badgesOf(column) {
  const badges = [];
  if (column.pk) badges.push('PK');
  if (column.fk) badges.push('FK');
  if (column.unique && !column.pk) badges.push('UQ');
  return badges;
}

/**
 * The notation drawn at one end of a relationship.
 *
 * `one` is ||, `zero-or-one` is o|, `zero-or-many` is o<. The "1" end of a
 * 1:N is mandatory unless the foreign key that implements it is nullable --
 * a nullable FK is precisely a child that may have no parent. The "N" end is
 * always zero-or-many: a schema can say a child needs a parent, but nothing
 * in it says a parent needs a child, and drawing |< would claim one.
 */
function endNotations(cardinality, join) {
  const parentEnd = join?.nullable ? 'zero-or-one' : 'one';
  switch (cardinality) {
    case '1:N':
      return { from: parentEnd, to: 'zero-or-many' };
    case 'N:1':
      return { from: 'zero-or-many', to: parentEnd };
    case 'N:M':
      return { from: 'zero-or-many', to: 'zero-or-many' };
    case '1:1':
    default: {
      if (!join) return { from: 'one', to: 'one' };
      // The FK holder is the optional side of a 1:1: the referenced row can
      // exist without it.
      return join.childIsFrom
        ? { from: 'zero-or-one', to: parentEnd }
        : { from: parentEnd, to: 'zero-or-one' };
    }
  }
}

function problem(code, message, path, evidence = {}) {
  return {
    code,
    severity: 'error',
    message,
    subject: { diagramType: 'erd', path },
    evidence,
    supportedFixes: [],
  };
}

/**
 * Read a document into entities and resolved relationships.
 *
 * Never throws on bad references: it returns them as `problems`, so the
 * renderer can report every one at once and an exporter can still draw what
 * is well-formed.
 */
export function erdModel(document) {
  const problems = [];
  const entities = [];
  const byId = new Map();
  for (const [index, raw] of asArray(document?.entities).entries()) {
    if (!raw || typeof raw.id !== 'string') continue;
    if (byId.has(raw.id)) {
      problems.push(problem('erd/duplicate-entity', `Entity id "${raw.id}" is declared twice.`, `/entities/${index}/id`, { id: raw.id }));
      continue;
    }
    const columns = asArray(raw.columns).filter((column) => column && typeof column.name === 'string');
    const seen = new Set();
    columns.forEach((column, columnIndex) => {
      if (seen.has(column.name)) {
        problems.push(problem('erd/duplicate-column',
          `Entity "${raw.id}" declares column "${column.name}" twice.`,
          `/entities/${index}/columns/${columnIndex}/name`, { entity: raw.id, column: column.name }));
      }
      seen.add(column.name);
    });
    const entity = {
      id: raw.id,
      label: raw.label ?? raw.id,
      kind: raw.kind ?? 'database',
      index,
      raw,
      columns: columns.map((column, row) => ({ ...column, row, badges: badgesOf(column) })),
    };
    entities.push(entity);
    byId.set(entity.id, entity);
  }

  const rowOf = (entity, name) => entity.columns.findIndex((column) => column.name === name);

  // Every FK must land on something declared. Checked per column, not per
  // relationship, because an FK with no relationship drawn for it is still a
  // claim about the schema, and a wrong one should not pass because nobody
  // drew a line for it.
  for (const entity of entities) {
    for (const column of entity.columns) {
      if (!column.fk) continue;
      const target = byId.get(column.fk.entity);
      const path = `/entities/${entity.index}/columns/${column.row}/fk`;
      if (!target) {
        problems.push(problem('erd/fk-unknown-entity',
          `Column "${entity.id}.${column.name}" references entity "${column.fk.entity}", which this document does not declare.`,
          `${path}/entity`, { entity: entity.id, column: column.name, references: column.fk.entity }));
        continue;
      }
      if (rowOf(target, column.fk.column) === -1) {
        problems.push(problem('erd/fk-unknown-column',
          `Column "${entity.id}.${column.name}" references "${target.id}.${column.fk.column}", but "${target.id}" has no column "${column.fk.column}".`,
          `${path}/column`, { entity: entity.id, column: column.name, references: `${target.id}.${column.fk.column}` }));
      }
    }
  }

  const relationships = [];
  // An FK row implements at most one drawn relationship: two relationships
  // between the same pair (billing and shipping address, say) take the
  // matching FK columns in declaration order instead of both claiming the first.
  const claimed = new Set();
  const validFk = (entity, column, targetId) => column.fk && column.fk.entity === targetId
    && byId.has(targetId) && rowOf(byId.get(targetId), column.fk.column) !== -1;
  const findJoin = (child, parent) => {
    const column = child.columns.find((candidate) => validFk(child, candidate, parent.id)
      && !claimed.has(`${child.id}\u0000${candidate.name}`));
    if (!column) return null;
    claimed.add(`${child.id}\u0000${column.name}`);
    return { child: child.id, childRow: column.row, parent: parent.id, parentRow: rowOf(parent, column.fk.column), nullable: Boolean(column.nullable) };
  };

  for (const [index, rel] of asArray(document?.relationships).entries()) {
    if (!rel) continue;
    let missing = false;
    for (const end of ['from', 'to']) {
      if (!byId.has(rel[end])) {
        missing = true;
        problems.push(problem('erd/relationship-unknown-entity',
          `Relationship ${rel.id ? `"${rel.id}" ` : ''}"${rel.from}" -> "${rel.to}" names entity "${rel[end]}" as its ${end}, which this document does not declare.`,
          `/relationships/${index}/${end}`, { [end]: rel[end] }));
      }
    }
    if (missing) continue;
    const from = byId.get(rel.from);
    const to = byId.get(rel.to);
    // The cardinality says which side must hold the key: the N side of a
    // 1:N or N:1. A key found only on the other side contradicts it, and is
    // an error rather than something to reverse quietly: drawn either way,
    // one of the two claims in the document would be shown as true and the
    // other silently discarded. 1:1 and N:M name no side, so either is fine.
    const directed = rel.cardinality === '1:N' || rel.cardinality === 'N:1';
    const manySide = rel.cardinality === 'N:1' ? from : to;
    const oneSide = manySide === from ? to : from;
    const order = directed ? [[manySide, oneSide]] : [[to, from], [from, to]];
    let join = null;
    for (const [child, parent] of order) {
      join = findJoin(child, parent);
      if (join) break;
    }
    const keysBetween = (child, parent) => child.columns.filter((column) => validFk(child, column, parent.id));
    if (!join && directed && from !== to && keysBetween(oneSide, manySide).length) {
      const column = keysBetween(oneSide, manySide)[0];
      problems.push(problem('erd/cardinality-contradicts-fk',
        `Relationship ${rel.id ? `"${rel.id}" ` : ''}says "${rel.from}" ${rel.cardinality} "${rel.to}", so "${manySide.id}" is the many side and should hold the key, but the key is ${oneSide.id}.${column.name} -> ${manySide.id}.${column.fk.column}. Swap from and to, or change the cardinality.`,
        `/relationships/${index}/cardinality`, { from: rel.from, to: rel.to, cardinality: rel.cardinality, key: `${oneSide.id}.${column.name}` }));
      continue;
    }
    if (!join && (keysBetween(from, to).length || keysBetween(to, from).length)) {
      // The pair has keys, all taken by earlier relationships: this one would
      // be drawn as a second line over a key that already has one.
      problems.push(problem('erd/relationship-without-key',
        `Relationship ${rel.id ? `"${rel.id}" ` : ''}"${rel.from}" -> "${rel.to}" has no foreign key left to stand for: every key between these tables already belongs to an earlier relationship. Add the key column, or remove the duplicate relationship.`,
        `/relationships/${index}`, { from: rel.from, to: rel.to }));
      continue;
    }
    // A self reference whose FK points at its own row has nowhere distinct to
    // attach the parent end; fall back to the header for that end.
    if (join && join.child === join.parent && join.childRow === join.parentRow) join.parentRow = -1;
    // Which end of the relationship holds the key. For a self reference both
    // ends are the same table, so the cardinality decides: in "1:N manages"
    // the `from` end is the one manager (the referenced row) and the `to` end
    // the many reports (the FK row).
    const childEnd = !join ? null
      : join.child !== join.parent ? (join.child === rel.from ? 'from' : 'to')
        : rel.cardinality === 'N:1' ? 'from' : 'to';
    const notation = endNotations(rel.cardinality, join && { ...join, childIsFrom: childEnd === 'from' });
    const fromRow = !join ? -1 : childEnd === 'from' ? join.childRow : join.parentRow;
    const toRow = !join ? -1 : childEnd === 'to' ? join.childRow : join.parentRow;
    // Layering direction: referenced -> referencing. Without a key, the "1"
    // side of the cardinality leads.
    const parent = join ? join.parent : rel.cardinality === 'N:1' ? rel.to : rel.from;
    const child = parent === rel.from ? rel.to : rel.from;
    relationships.push({
      rel, index, from: rel.from, to: rel.to, fromRow, toRow, parent, child,
      fromEnd: notation.from, toEnd: notation.to,
      identifying: Boolean(join && byId.get(join.child).columns[join.childRow]?.pk),
    });
  }

  return { entities, byId, relationships, problems };
}

function measureEntity(entity) {
  const gutter = Math.max(0, ...entity.columns.map((column) => column.badges.length));
  const gutterW = gutter ? gutter * M.badgeW + (gutter - 1) * M.badgeGap + 6 : 0;
  /** @type {number} */
  let width = M.minCardW;
  width = Math.max(width, Math.ceil(M.padX + erdTextWidth(entity.label, M.labelFont) + 8 + M.sigilRoom + M.padX));
  for (const column of entity.columns) {
    const typeText = `${column.type}${column.nullable ? '?' : ''}`;
    width = Math.max(width, Math.ceil(M.padX + gutterW + erdTextWidth(column.name, M.nameFont)
      + M.nameTypeGap + erdTextWidth(typeText, M.typeFont) + M.padX));
  }
  const height = M.headerH + (entity.columns.length ? entity.columns.length * M.rowH + M.bodyPadBottom : M.emptyBodyH);
  return { width, height, gutterW };
}

/** Longest-path layering over the referenced -> referencing direction. */
function assignLayers(entities, edges) {
  const ids = entities.map((entity) => entity.id);
  const out = new Map(ids.map((id) => [id, []]));
  for (const [parent, child] of edges) {
    if (parent !== child && out.has(parent) && out.has(child) && !out.get(parent).includes(child)) out.get(parent).push(child);
  }
  // Cycle breaking: DFS in declaration order; an edge to a vertex still on
  // the stack is a back edge and does not constrain layering. A schema with
  // a cycle (users.team_id -> teams, teams.owner_id -> users) is ordinary,
  // and refusing it would refuse real databases.
  const state = new Map();
  const kept = new Map(ids.map((id) => [id, []]));
  const order = [];
  const visit = (id) => {
    state.set(id, 'open');
    for (const next of out.get(id)) {
      if (state.get(next) === 'open') continue;
      kept.get(id).push(next);
      if (!state.has(next)) visit(next);
    }
    state.set(id, 'done');
    order.push(id);
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  const topo = order.reverse();
  const incoming = new Map(ids.map((id) => [id, []]));
  for (const [id, nexts] of kept) for (const next of nexts) incoming.get(next).push(id);
  const layer = new Map();
  for (const id of topo) {
    const preds = incoming.get(id);
    layer.set(id, preds.length ? Math.max(...preds.map((pred) => layer.get(pred))) + 1 : 0);
  }
  // Pull each source right, to just before its nearest child: a lookup table
  // used only by a table in layer 3 belongs in layer 2, not layer 0.
  for (const id of [...topo].reverse()) {
    if (incoming.get(id).length || !kept.get(id).length) continue;
    layer.set(id, Math.max(0, Math.min(...kept.get(id).map((next) => layer.get(next))) - 1));
  }
  // An entity with no relationship at all joins the shortest layer later;
  // mark it rather than dumping every orphan into layer 0.
  const connected = new Set();
  for (const [parent, child] of edges) {
    if (parent === child) continue;
    connected.add(parent);
    connected.add(child);
  }
  return { layer, connected };
}

/**
 * Lay out an ERD document: the model, the cards (x, y, width, height, rows),
 * the routes keyed by relationship index, and the canvas size.
 *
 * @param {any} document
 * @returns {{model: ReturnType<typeof erdModel>, cards: Map<string, any>, routes: Map<number, any>, layers: string[][], width: number, height: number, contentBottom: number, labels: Map<number, any>, unplaced: number[]}}
 */
export function layoutErd(document, { legendHeight = 0 } = {}) {
  const model = erdModel(document);
  const { entities, relationships } = model;
  // Cards and route items gain fields as the passes below run (x, y, lanes,
  // corridors); typed loosely on purpose.
  /** @type {Map<string, any>} */
  const cards = new Map(entities.map((entity) => [entity.id, { ...entity, ...measureEntity(entity) }]));

  // Layering edges: drawn relationships plus every valid FK, so a key with no
  // line drawn for it still orders the tables the way the schema does.
  const layerEdges = relationships.map((r) => [r.parent, r.child]);
  for (const entity of entities) {
    for (const column of entity.columns) {
      if (column.fk && cards.has(column.fk.entity)) layerEdges.push([column.fk.entity, entity.id]);
    }
  }
  const { layer, connected } = assignLayers(entities, layerEdges);
  let layerCount = Math.max(1, ...entities.filter((e) => connected.has(e.id)).map((e) => layer.get(e.id) + 1));
  const layers = Array.from({ length: layerCount }, () => []);
  for (const entity of entities) if (connected.has(entity.id)) layers[layer.get(entity.id)].push(entity.id);

  // Barycentre ordering over adjacent layers, using drawn relationships.
  const neighbours = new Map(entities.map((e) => [e.id, new Set()]));
  for (const [a, b] of layerEdges) {
    if (a === b || !neighbours.has(a) || !neighbours.has(b)) continue;
    neighbours.get(a).add(b);
    neighbours.get(b).add(a);
  }
  const positionIn = (ids) => new Map(ids.map((id, index) => [id, index]));
  const sweep = (target, reference) => {
    const refPos = positionIn(layers[reference]);
    const current = positionIn(layers[target]);
    const keyed = layers[target].map((id) => {
      const near = [...neighbours.get(id)].filter((n) => refPos.has(n)).map((n) => refPos.get(n));
      const bary = near.length ? near.reduce((sum, value) => sum + value, 0) / near.length : current.get(id);
      return { id, bary, index: current.get(id) };
    });
    keyed.sort((a, b) => a.bary - b.bary || a.index - b.index);
    layers[target] = keyed.map((entry) => entry.id);
  };
  for (let pass = 0; pass < 4; pass += 1) {
    for (let c = 1; c < layers.length; c += 1) sweep(c, c - 1);
    for (let c = layers.length - 2; c >= 0; c -= 1) sweep(c, c + 1);
  }

  // Orphans fill the shortest layer, in declaration order.
  const layerHeight = (ids) => ids.reduce((sum, id) => sum + cards.get(id).height + M.rowGap, 0);
  for (const entity of entities) {
    if (connected.has(entity.id)) continue;
    let best = 0;
    for (let c = 1; c < layers.length; c += 1) if (layerHeight(layers[c]) < layerHeight(layers[best])) best = c;
    layers[best].push(entity.id);
    layer.set(entity.id, best);
  }
  layerCount = layers.length;

  // Uniform width per layer: the cards in a column read as a column, and a
  // stub from a narrow card never has to cross a wider neighbour's edge.
  const layerWidth = layers.map((ids) => Math.max(M.minCardW, ...ids.map((id) => cards.get(id).width)));
  for (const [c, ids] of layers.entries()) for (const id of ids) cards.get(id).width = layerWidth[c];

  // Route topology, before geometry: which channel each vertical run uses.
  // Channel c is the gap to the right of layer c.
  /** @type {any[]} */
  const items = relationships.map((r) => {
    const fromLayer = layer.get(r.from);
    const toLayer = layer.get(r.to);
    const leftIsFrom = fromLayer <= toLayer;
    const left = leftIsFrom ? r.from : r.to;
    const right = leftIsFrom ? r.to : r.from;
    const lc = Math.min(fromLayer, toLayer);
    const rc = Math.max(fromLayer, toLayer);
    let kind;
    if (r.from === r.to) kind = 'self';
    else if (lc === rc) kind = 'same';
    else if (rc === lc + 1) kind = 'adjacent';
    else kind = 'long';
    return { r, kind, left, right, lc, rc, leftIsFrom };
  });
  const channelItems = Array.from({ length: layerCount }, () => []);
  for (const item of items) {
    if (item.kind === 'long') {
      channelItems[item.lc].push({ item, part: 'out' });
      channelItems[item.rc - 1].push({ item, part: 'in' });
    } else {
      channelItems[item.lc].push({ item, part: 'all' });
    }
  }
  const labelled = (item) => item.r.rel.label ? erdLabelSize(item.r.rel.label).width : 0;
  const channelWidth = channelItems.map((list) => {
    if (!list.length) return 0;
    const lanes = (list.length - 1) * M.laneGap;
    // Room for the widest label on a straight run between the layers, with
    // a glyph's reach kept clear at each end: the label placer will not
    // cover a crow's foot, so the layout must leave it somewhere to go.
    const widest = Math.max(0, ...list.map((entry) => labelled(entry.item)));
    return Math.max(M.minChannel, 2 * M.markerRun + lanes, widest ? widest + lanes + 2 * (GLYPH_REACH + 4) : 0);
  });
  // The last layer only needs a channel if something loops back on it.
  const layerX = [];
  let cursor = M.marginX;
  for (let c = 0; c < layerCount; c += 1) {
    layerX.push(cursor);
    cursor += layerWidth[c] + (c < layerCount - 1 ? Math.max(M.minChannel, channelWidth[c]) : channelWidth[c]);
  }
  const contentRight = cursor;
  for (const [c, ids] of layers.entries()) for (const id of ids) cards.get(id).x = layerX[c];

  const rowY = (card, row) => (row >= 0 && row < card.columns.length
    ? card.y + M.headerH + row * M.rowH + M.rowH / 2
    : card.y + M.headerH / 2);

  // Vertical placement: line each card's join row up with the row it joins on
  // the left (the average, when there are several), keeping order and gaps.
  for (const [c, ids] of layers.entries()) {
    let floor = M.marginTop;
    for (const id of ids) {
      const card = cards.get(id);
      const wants = [];
      for (const item of items) {
        if (item.kind !== 'adjacent' && item.kind !== 'long') continue;
        const mine = item.right === id ? 'right' : item.left === id ? 'left' : null;
        if (!mine) continue;
        const otherId = mine === 'right' ? item.left : item.right;
        const other = cards.get(otherId);
        if (layer.get(otherId) >= c || other.y === undefined) continue;
        const myRow = item.r.from === id ? item.r.fromRow : item.r.toRow;
        const otherRow = item.r.from === otherId ? item.r.fromRow : item.r.toRow;
        const offset = myRow >= 0 && myRow < card.columns.length ? M.headerH + myRow * M.rowH + M.rowH / 2 : M.headerH / 2;
        wants.push(rowY(other, otherRow) - offset);
      }
      const ideal = wants.length ? wants.reduce((sum, value) => sum + value, 0) / wants.length : floor;
      card.y = Math.round(Math.max(floor, ideal));
      floor = card.y + card.height + M.rowGap;
    }
  }

  // Attach points. Several routes leaving the same row on the same side fan
  // out a few px apart so their notation glyphs do not print over each other.
  const attach = new Map();
  const ends = [];
  for (const item of items) {
    const fromCard = cards.get(item.r.from);
    const toCard = cards.get(item.r.to);
    let fromSide;
    let toSide;
    if (item.kind === 'self' || item.kind === 'same') {
      fromSide = 'right';
      toSide = 'right';
    } else {
      fromSide = item.leftIsFrom ? 'right' : 'left';
      toSide = item.leftIsFrom ? 'left' : 'right';
    }
    item.fromSide = fromSide;
    item.toSide = toSide;
    for (const [end, card, row, side] of [['from', fromCard, item.r.fromRow, fromSide], ['to', toCard, item.r.toRow, toSide]]) {
      const key = `${card.id}\u0000${row}\u0000${side}`;
      if (!attach.has(key)) attach.set(key, []);
      attach.get(key).push({ item, end });
      ends.push(key);
    }
  }
  for (const list of attach.values()) {
    // Routes that end on the same row with the same notation share one
    // glyph, as a bus; only differing notations need separating.
    const notations = [...new Set(list.map(({ item, end }) => item.r[`${end}End`]))];
    const g = notations.length;
    const spacing = g > 1 ? Math.min(10, (M.rowH - 3) / (g - 1)) : 0;
    list.forEach(({ item, end }) => {
      const k = notations.indexOf(item.r[`${end}End`]);
      // A fanned glyph is drawn a little shorter so neighbours do not touch.
      item.r[`${end}Fanned`] = g > 1;
      const card = cards.get(item.r[end]);
      const row = end === 'from' ? item.r.fromRow : item.r.toRow;
      const side = end === 'from' ? item.fromSide : item.toSide;
      const y = rowY(card, row) + (k - (g - 1) / 2) * spacing;
      const x = side === 'right' ? card.x + card.width : card.x;
      item[`${end}Point`] = [x, Math.round(y * 10) / 10];
    });
  }

  // Corridors for routes that skip a layer: a horizontal run at a y that no
  // card in any skipped layer occupies.
  const corridorUse = new Map();
  for (const item of items) {
    if (item.kind !== 'long') continue;
    const leftPoint = item.leftIsFrom ? item.fromPoint : item.toPoint;
    const rightPoint = item.leftIsFrom ? item.toPoint : item.fromPoint;
    const target = (leftPoint[1] + rightPoint[1]) / 2;
    const blocked = [];
    for (let c = item.lc + 1; c < item.rc; c += 1) {
      for (const id of layers[c]) {
        const card = cards.get(id);
        blocked.push([card.y - M.corridorClear, card.y + card.height + M.corridorClear]);
      }
    }
    blocked.sort((a, b) => a[0] - b[0]);
    const free = [];
    let start = -Infinity;
    for (const [lo, hi] of blocked) {
      if (lo > start) free.push([start, lo]);
      start = Math.max(start, hi);
    }
    free.push([start, Infinity]);
    // Candidate ys inside each free interval, nearest the route's own
    // midpoint first; a y another corridor already took is skipped.
    let chosen = null;
    const candidates = [];
    for (const [lo, hi] of free) {
      const clamp = Math.min(Math.max(target, lo + M.corridorGap), hi - M.corridorGap);
      if (clamp < lo + M.corridorGap - 0.001 && Number.isFinite(lo)) continue;
      candidates.push(Math.round(clamp));
    }
    candidates.sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b);
    for (const base of candidates) {
      for (let k = 0; k < 12 && chosen === null; k += 1) {
        for (const y of k === 0 ? [base] : [base + k * M.corridorGap, base - k * M.corridorGap]) {
          const inside = free.some(([lo, hi]) => y >= lo + M.corridorGap - 0.001 && y <= hi - M.corridorGap + 0.001);
          const taken = [...corridorUse.keys()].some((used) => Math.abs(used - y) < M.corridorGap);
          if (inside && !taken) {
            chosen = y;
            break;
          }
        }
      }
      if (chosen !== null) break;
    }
    if (chosen === null) chosen = Math.round(Math.max(...blocked.map(([, hi]) => hi), target) + M.corridorGap);
    corridorUse.set(chosen, item);
    item.corridorY = chosen;
  }

  // Lanes. Within a channel each run gets its own x. Runs heading down are
  // ordered lowest-start first and runs heading up highest-start first, which
  // is the order in which two parallel doglegs do not cross.
  for (const [c, list] of channelItems.entries()) {
    if (!list.length) continue;
    const x0 = layerX[c] + layerWidth[c];
    const width = c < layerCount - 1 ? layerX[c + 1] - x0 : channelWidth[c];
    const keyed = list.map((entry, order) => {
      const { item, part } = entry;
      const leftPoint = item.leftIsFrom ? item.fromPoint : item.toPoint;
      const rightPoint = item.leftIsFrom ? item.toPoint : item.fromPoint;
      let ya;
      let yb;
      let group;
      if (part === 'all' && (item.kind === 'self' || item.kind === 'same')) {
        ya = Math.min(leftPoint[1], rightPoint[1]);
        yb = Math.max(leftPoint[1], rightPoint[1]);
        group = 0;
      } else {
        ya = part === 'in' ? item.corridorY : leftPoint[1];
        yb = part === 'out' ? item.corridorY : rightPoint[1];
        group = yb >= ya ? 1 : 2;
      }
      return { entry, ya, yb, group, order };
    });
    keyed.sort((a, b) => {
      if (a.group !== b.group) return a.group - b.group;
      if (a.group === 0) return (a.yb - a.ya) - (b.yb - b.ya) || a.order - b.order;
      if (a.group === 1) return b.ya - a.ya || b.yb - a.yb || a.order - b.order;
      return a.ya - b.ya || a.yb - b.yb || a.order - b.order;
    });
    const n = keyed.length;
    const span = (n - 1) * M.laneGap;
    const center = x0 + width / 2;
    keyed.forEach(({ entry }, k) => {
      const x = Math.round(center - span / 2 + k * M.laneGap);
      entry.item[entry.part === 'in' ? 'laneIn' : 'laneOut'] = x;
    });
  }

  // Assemble points, left to right, then flip to from -> to.
  const routes = new Map();
  for (const item of items) {
    const leftPoint = item.leftIsFrom ? item.fromPoint : item.toPoint;
    const rightPoint = item.leftIsFrom ? item.toPoint : item.fromPoint;
    let points;
    const labelSegment = 1;
    if (item.kind === 'self' || item.kind === 'same') {
      const x = item.laneOut;
      points = [item.fromPoint, [x, item.fromPoint[1]], [x, item.toPoint[1]], item.toPoint];
    } else if (item.kind === 'adjacent') {
      const x = item.laneOut;
      points = leftPoint[1] === rightPoint[1]
        ? [leftPoint, rightPoint]
        : [leftPoint, [x, leftPoint[1]], [x, rightPoint[1]], rightPoint];
      if (!item.leftIsFrom) points.reverse();
    } else {
      const y = item.corridorY;
      points = [leftPoint, [item.laneOut, leftPoint[1]], [item.laneOut, y], [item.laneIn, y], [item.laneIn, rightPoint[1]], rightPoint];
      if (!item.leftIsFrom) points.reverse();
    }
    routes.set(item.r.index, { points: dedupe(points), fromSide: item.fromSide, toSide: item.toSide, labelSegment, kind: item.kind });
  }

  // Corridors above the first card push everything down; keep the top margin.
  const allYs = [
    ...[...cards.values()].map((card) => card.y),
    ...[...routes.values()].flatMap((route) => route.points.map((point) => point[1] - M.corridorGap)),
  ];
  const shift = Math.max(0, M.marginTop - Math.min(M.marginTop, ...allYs));
  if (shift) {
    for (const card of cards.values()) card.y += shift;
    for (const route of routes.values()) route.points = route.points.map(([x, y]) => [x, y + shift]);
  }

  for (const card of cards.values()) {
    card.cx = card.x + card.width / 2;
    card.cy = card.y + card.height / 2;
    card.rowY = (row) => rowY(card, row);
  }

  const bottom = Math.max(...[...cards.values()].map((card) => card.y + card.height),
    ...[...routes.values()].flatMap((route) => route.points.map((point) => point[1] + M.corridorGap)));
  const width = Math.max(560, Math.ceil(contentRight + M.marginX));
  const height = Math.ceil(bottom + M.marginBottom + legendHeight);
  const { labels, unplaced } = placeLabels(model, cards, routes, width, Math.ceil(bottom));
  return { model, cards, routes, layers, width, height, contentBottom: Math.ceil(bottom), labels, unplaced };
}

/** How far a crow's-foot glyph reaches out from the card edge, and how tall it is. */
export const GLYPH_REACH = 22;
const GLYPH_HALF = 7;

/** The box each end glyph occupies, for labels and for the gate that checks them. */
export function erdGlyphBoxes(routes) {
  const boxes = [];
  for (const [index, route] of routes) {
    const ends = [[route.points[0], route.fromSide], [route.points[route.points.length - 1], route.toSide]];
    for (const [[x, y], side] of ends) {
      boxes.push({ index, x: side === 'right' ? x : x - GLYPH_REACH, y: y - GLYPH_HALF, width: GLYPH_REACH, height: 2 * GLYPH_HALF });
    }
  }
  return boxes;
}

const overlaps = (a, b, gap = 0) => a.x < b.x + b.width + gap && b.x < a.x + a.width + gap
  && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

function segmentHitsRect([x1, y1], [x2, y2], r) {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  return maxX >= r.x && minX <= r.x + r.width && maxY >= r.y && minY <= r.y + r.height;
}

/**
 * Where each relationship label goes.
 *
 * Labels are placed here rather than by the shared solver because an ERD has
 * two things the solver does not know about: the notation glyphs at each end,
 * which a label's mask would erase (the reading of the whole line), and the
 * fact that the route is derived, so there is no author to ask. Candidates
 * run along the route itself -- on it, then beside it -- never within a
 * glyph's reach of either end, nearest the middle first. A candidate may not
 * touch a card, any glyph, or a label already placed, and one that crosses
 * no other route beats one that does. A label with no free candidate is
 * returned in `unplaced` for the renderer to report, not dropped or stacked.
 */
function placeLabels(model, cards, routes, width, bottom) {
  const labels = new Map();
  const unplaced = [];
  const glyphs = erdGlyphBoxes(routes);
  const cardList = [...cards.values()];
  const placed = [];
  for (const r of model.relationships) {
    const label = r.rel.label;
    if (!label) continue;
    const route = routes.get(r.index);
    const { width: w, height: h } = erdLabelSize(label);
    const points = route.points;
    const total = points.slice(1).reduce((sum, point, k) => sum + Math.abs(point[0] - points[k][0]) + Math.abs(point[1] - points[k][1]), 0);
    const candidates = [];
    let walked = 0;
    for (let k = 0; k < points.length - 1; k += 1) {
      const [a, b] = [points[k], points[k + 1]];
      const length = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
      const vertical = a[0] === b[0];
      const step = vertical ? 8 : 10;
      const stops = [];
      for (let t = 0; t <= length; t += step) stops.push(t);
      stops.push(length / 2);
      for (const t of stops) {
        const along = walked + t;
        // Keep a glyph's length (plus the label's own half-extent along the
        // line) clear of both ends.
        const half = vertical ? h / 2 : w / 2;
        if (along < GLYPH_REACH + half + 2 || total - along < GLYPH_REACH + half + 2) continue;
        const dir = vertical ? Math.sign(b[1] - a[1]) : Math.sign(b[0] - a[0]);
        const x = vertical ? a[0] : a[0] + dir * t;
        const y = vertical ? a[1] + dir * t : a[1];
        const distance = Math.abs(along - total / 2);
        const shapes = vertical
          ? [[x - w / 2, y - h / 2, 0], [x + 3, y - h / 2, 1], [x - w - 3, y - h / 2, 1]]
          : [[x - w / 2, y - h / 2, 0], [x - w / 2, y - h - 2, 1], [x - w / 2, y + 2, 1]];
        for (const [rx, ry, beside] of shapes) candidates.push({ x: rx, y: ry, width: w, height: h, distance, beside });
      }
      walked += length;
    }
    let best = null;
    for (const c of candidates) {
      if (c.x < 4 || c.y < 4 || c.x + c.width > width - 4 || c.y + c.height > bottom) continue;
      if (cardList.some((card) => overlaps(c, card, 2))) continue;
      if (glyphs.some((g) => overlaps(c, g, 1))) continue;
      if (placed.some((other) => overlaps(c, other, 2))) continue;
      let crossings = 0;
      for (const [index, other] of routes) {
        if (index === r.index) continue;
        for (let k = 0; k < other.points.length - 1; k += 1) {
          if (segmentHitsRect(other.points[k], other.points[k + 1], c)) crossings += 1;
        }
      }
      const score = crossings * 10000 + c.beside * 40 + c.distance;
      if (!best || score < best.score) best = { ...c, score };
    }
    if (!best) {
      unplaced.push(r.index);
      continue;
    }
    const rect = { x: best.x, y: best.y, width: w, height: h };
    placed.push(rect);
    // lx/ly are the text anchor the renderer writes: centre, baseline.
    labels.set(r.index, { ...rect, lx: rect.x + w / 2, ly: rect.y + 11 });
  }
  return { labels, unplaced };
}

function dedupe(points) {
  const out = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (last && last[0] === point[0] && last[1] === point[1]) continue;
    out.push(point);
  }
  return out;
}
