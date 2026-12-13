// Class-diagram layout, shared by the class renderer and the exporters.
//
// WHY A SHARED MODULE. As with the ERD (shared/erd-layout.mjs), nobody should
// have to place forty classes by hand, and a class model already says where
// things go: a supertype belongs above its subtypes. The renderer, the
// draw.io/Excalidraw exporters and the PowerPoint deck must all draw the SAME
// derived geometry, and renderers are CLI scripts, not importable modules.
// Hence this file: pure, no I/O, no process state.
//
// WHAT IT DECIDES, IN ORDER.
//   1. The model: classes, their compartments, and each relation resolved to
//      two declared classes. A relation naming an undeclared class, a class
//      declared twice, or an inheritance cycle is a PROBLEM returned to the
//      caller as a diagnostic, never a silently dropped or reversed edge.
//   2. Layers: longest path over inheritance (extends, implements) so every
//      supertype sits above its subtypes. Composition, aggregation,
//      association and dependency also pull their target below their source,
//      but only where that does not contradict inheritance or close a cycle:
//      they are preferences, inheritance is the rule.
//   3. Order within a layer by barycentre sweeps, then layers wider than a
//      row are wrapped into several rows (a layer's members have no
//      inheritance between them, so wrapping never puts a child above its
//      parent).
//   4. Orthogonal routes, the ERD's scheme turned on its side: every
//      horizontal run lives in a channel BETWEEN rows, and a route that skips
//      a row crosses it through a vertical corridor no card occupies.
//
// Determinism: every sort has a total tie-break on declaration index, and
// nothing reads the clock, the locale or object key order of user input.

import { textUnits } from './utils.mjs';

/** Geometry constants, px. Exported so tests and exporters read the same numbers. */
export const CLASS_METRICS = Object.freeze({
  marginX: 48,
  marginTop: 40,
  marginBottom: 32,
  nameH: 30,
  stereotypeH: 12,
  memberH: 17,
  compartmentPad: 8,
  emptyCompartmentH: 10,
  padX: 10,
  minCardW: 150,
  labelFont: 11.5,
  stereotypeFont: 8.5,
  memberFont: 9,
  sigilRoom: 22,
  // Advance width per text unit per px of font size: the template's diagram
  // face is a monospace stack (0.6em); 0.62 leaves a hair of slack.
  advance: 0.62,
  colGap: 44,
  // Straight run each route keeps at each end before its first bend: the end
  // glyph and any multiplicity are drawn on it.
  markerRun: 36,
  laneGap: 12,
  minChannel: 80,
  corridorGap: 12,
  corridorClear: 10,
  rowMaxWidth: 1600,
  relationLabelFont: 8,
  cardinalityFont: 8,
});

const M = CLASS_METRICS;
const asArray = (value) => (Array.isArray(value) ? value : []);

/** Relation kinds that are inheritance: the supertype is `to`, drawn above. */
export const INHERITANCE = Object.freeze(new Set(['extends', 'implements']));

/** The palette role (a componentType token) each class kind is drawn in. */
export const CLASS_KIND_ROLE = Object.freeze({
  class: 'backend',
  interface: 'cloud',
  abstract: 'module',
  enum: 'database',
  external: 'external',
});

/** The stereotype a kind implies; a plain class implies none. */
export const KIND_STEREOTYPE = Object.freeze({ interface: 'interface', abstract: 'abstract', enum: 'enumeration' });

/**
 * Which end of a relation carries a glyph, and which glyph.
 * extends/implements: hollow triangle at the supertype (`to`).
 * composition/aggregation: filled/hollow diamond at the whole (`from`).
 * dependency/association: open arrow at the target (`to`).
 */
export const RELATION_ENDS = Object.freeze({
  extends: { from: 'none', to: 'triangle', dashed: false },
  implements: { from: 'none', to: 'triangle', dashed: true },
  composition: { from: 'filled-diamond', to: 'none', dashed: false },
  aggregation: { from: 'hollow-diamond', to: 'none', dashed: false },
  association: { from: 'none', to: 'open-arrow', dashed: false },
  dependency: { from: 'none', to: 'open-arrow', dashed: true },
});

/** How far an end glyph reaches from the card edge along its route, and its half-width. */
export const GLYPH_REACH = 20;
const GLYPH_HALF = 9;

/** Width of `text` at `font` px in the diagram face. */
export function classTextWidth(text, font) {
  return textUnits(text) * font * M.advance;
}

/** The relation label box, shared by layout and renderer. */
export function classLabelSize(label) {
  return { width: Math.max(32, textUnits(label) * 4.9 + 12), height: 16 };
}

/** The text a member row shows: visibility, name, and type. */
export function memberText(member) {
  const name = member.kind === 'method' && !member.name.includes('(') ? `${member.name}()` : member.name;
  return `${member.visibility} ${name}${member.type ? `: ${member.type}` : ''}`;
}

/** The stereotype line a class shows, or '' for none. */
export function stereotypeText(entry) {
  const words = [];
  if (entry.external) words.push('external');
  if (KIND_STEREOTYPE[entry.kind]) words.push(KIND_STEREOTYPE[entry.kind]);
  if (entry.stereotype) words.push(entry.stereotype);
  return words.length ? `«${words.join(', ')}»` : '';
}

function problem(code, message, path, evidence = {}) {
  return { code, severity: 'error', message, subject: { diagramType: 'class', path }, evidence, supportedFixes: [] };
}

/**
 * Read a document into classes and resolved relations.
 *
 * Never throws on bad input: it returns problems, so the renderer can report
 * every one at once and an exporter can still draw what is well-formed.
 */
export function classModel(document) {
  const problems = [];
  const classes = [];
  const byId = new Map();
  for (const [index, raw] of asArray(document?.classes).entries()) {
    if (!raw || typeof raw.id !== 'string') continue;
    if (byId.has(raw.id)) {
      problems.push(problem('class/duplicate-class', `Class id "${raw.id}" is declared twice.`, `/classes/${index}/id`, { id: raw.id }));
      continue;
    }
    const members = raw.external ? [] : asArray(raw.members).filter((m) => m && typeof m.name === 'string');
    const entry = {
      id: raw.id,
      label: raw.label ?? raw.id,
      kind: raw.kind ?? 'class',
      stereotype: raw.stereotype,
      external: Boolean(raw.external),
      index,
      raw,
      role: raw.external ? CLASS_KIND_ROLE.external : (CLASS_KIND_ROLE[raw.kind] ?? CLASS_KIND_ROLE.class),
      fields: members.filter((m) => m.kind === 'field'),
      methods: members.filter((m) => m.kind === 'method'),
    };
    entry.stereotypeLine = stereotypeText(entry);
    classes.push(entry);
    byId.set(entry.id, entry);
  }

  const relations = [];
  for (const [index, rel] of asArray(document?.relations).entries()) {
    if (!rel) continue;
    let missing = false;
    for (const end of ['from', 'to']) {
      if (!byId.has(rel[end])) {
        missing = true;
        problems.push(problem('class/relation-unknown-class',
          `Relation ${rel.id ? `"${rel.id}" ` : ''}"${rel.from}" ${rel.kind} "${rel.to}" names class "${rel[end]}" as its ${end}, which this document does not declare.`,
          `/relations/${index}/${end}`, { [end]: rel[end] }));
      }
    }
    if (missing) continue;
    const ends = RELATION_ENDS[rel.kind] ?? RELATION_ENDS.association;
    relations.push({ rel, index, from: rel.from, to: rel.to, kind: rel.kind, fromEnd: ends.from, toEnd: ends.to, dashed: ends.dashed });
  }

  // Inheritance must be acyclic: a class that is its own ancestor is not a
  // model anything compiles, and drawing it would mean drawing one parent
  // below its child. Iterative DFS, so a 5,000-deep chain cannot overflow.
  const parents = new Map(classes.map((c) => [c.id, []]));
  for (const r of relations) if (INHERITANCE.has(r.kind)) parents.get(r.from).push(r.to);
  const state = new Map();
  const reported = new Set();
  for (const start of classes.map((c) => c.id)) {
    if (state.has(start)) continue;
    const stack = [[start, 0]];
    const path = [];
    state.set(start, 'open');
    path.push(start);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [id, k] = top;
      const nexts = parents.get(id);
      if (k >= nexts.length) {
        state.set(id, 'done');
        stack.pop();
        path.pop();
        continue;
      }
      top[1] += 1;
      const next = nexts[k];
      if (state.get(next) === 'open') {
        const cycle = path.slice(path.indexOf(next));
        const key = [...cycle].sort().join('\u0000');
        if (!reported.has(key)) {
          reported.add(key);
          const named = cycle.slice(0, 8).map((c) => `"${c}"`).join(' -> ');
          problems.push(problem('class/inheritance-cycle',
            `Inheritance cycle: ${named}${cycle.length > 8 ? ` and ${cycle.length - 8} more` : ''} -> "${next}". A class cannot be its own ancestor; remove one extends or implements relation.`,
            '/relations', { cycle: cycle.slice(0, 8) }));
        }
        continue;
      }
      if (state.has(next)) continue;
      state.set(next, 'open');
      path.push(next);
      stack.push([next, 0]);
    }
  }

  return { classes, byId, relations, problems };
}

function compartmentHeight(members) {
  return members.length ? members.length * M.memberH + M.compartmentPad : M.emptyCompartmentH;
}

/** A card's size and compartment offsets. */
export function measureClass(entry) {
  const headerH = M.nameH + (entry.stereotypeLine ? M.stereotypeH : 0);
  const fieldsH = entry.external ? 0 : compartmentHeight(entry.fields);
  const methodsH = entry.external ? 0 : compartmentHeight(entry.methods);
  /** @type {number} */
  let width = M.minCardW;
  width = Math.max(width, Math.ceil(2 * M.padX + classTextWidth(entry.label, M.labelFont) + 8 + M.sigilRoom));
  if (entry.stereotypeLine) width = Math.max(width, Math.ceil(2 * M.padX + classTextWidth(entry.stereotypeLine, M.stereotypeFont) + 8));
  for (const member of [...entry.fields, ...entry.methods]) {
    width = Math.max(width, Math.ceil(2 * M.padX + classTextWidth(memberText(member), M.memberFont) + 4));
  }
  return { width, height: headerH + fieldsH + methodsH, headerH, fieldsH, methodsH };
}

/** Whether `target` is reachable from `source` over `out`. */
function reaches(out, source, target) {
  if (source === target) return true;
  const seen = new Set([source]);
  const stack = [source];
  while (stack.length) {
    const id = stack.pop();
    for (const next of out.get(id)) {
      if (next === target) return true;
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return false;
}

/**
 * Layers: inheritance first (always kept; the model refused cycles), then the
 * other relations in declaration order where they close no cycle.
 */
function assignLayers(classes, relations) {
  const ids = classes.map((c) => c.id);
  const out = new Map(ids.map((id) => [id, []]));
  const add = (parent, child) => {
    if (parent === child || out.get(parent).includes(child)) return;
    if (reaches(out, child, parent)) return;
    out.get(parent).push(child);
  };
  for (const r of relations) if (INHERITANCE.has(r.kind)) add(r.to, r.from);
  for (const r of relations) if (!INHERITANCE.has(r.kind)) add(r.from, r.to);
  const indegree = new Map(ids.map((id) => [id, 0]));
  for (const nexts of out.values()) for (const next of nexts) indegree.set(next, indegree.get(next) + 1);
  const incoming = new Map(ids.map((id) => [id, []]));
  for (const [id, nexts] of out) for (const next of nexts) incoming.get(next).push(id);
  // Kahn in declaration order: deterministic.
  const queue = ids.filter((id) => indegree.get(id) === 0);
  const topo = [];
  for (let k = 0; k < queue.length; k += 1) {
    const id = queue[k];
    topo.push(id);
    for (const next of out.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  const layer = new Map();
  for (const id of topo) {
    const preds = incoming.get(id);
    layer.set(id, preds.length ? Math.max(...preds.map((p) => layer.get(p))) + 1 : 0);
  }
  // Pull each source down to just above its nearest child, so a lone
  // interface implemented only in layer 3 is drawn in layer 2.
  for (const id of [...topo].reverse()) {
    if (incoming.get(id).length || !out.get(id).length) continue;
    layer.set(id, Math.max(0, Math.min(...out.get(id).map((next) => layer.get(next))) - 1));
  }
  const connected = new Set();
  for (const r of relations) {
    if (r.from === r.to) continue;
    connected.add(r.from);
    connected.add(r.to);
  }
  return { layer, connected };
}

/**
 * Lay out a class document: the model, the cards, the routes keyed by
 * relation index, the label boxes and the canvas size.
 *
 * @param {any} document
 * @returns {{model: ReturnType<typeof classModel>, cards: Map<string, any>, routes: Map<number, any>, rows: string[][], width: number, height: number, contentBottom: number, labels: Map<number, any>, cardinalities: any[], unplaced: Array<{index: number, text: string}>}}
 */
export function layoutClass(document) {
  const model = classModel(document);
  const { classes } = model;
  // A cycle leaves nothing sensible to lay out; the caller reports problems.
  const relations = model.problems.some((p) => p.code === 'class/inheritance-cycle') ? [] : model.relations;
  /** @type {Map<string, any>} */
  const cards = new Map(classes.map((entry) => [entry.id, { ...entry, ...measureClass(entry) }]));

  const { layer, connected } = assignLayers(classes, relations);
  const layerCount = Math.max(0, ...classes.filter((c) => connected.has(c.id)).map((c) => layer.get(c.id) + 1));
  const layers = Array.from({ length: layerCount }, () => []);
  for (const entry of classes) if (connected.has(entry.id)) layers[layer.get(entry.id)].push(entry.id);

  // Barycentre ordering over adjacent layers.
  const neighbours = new Map(classes.map((c) => [c.id, new Set()]));
  for (const r of relations) {
    if (r.from === r.to) continue;
    neighbours.get(r.from).add(r.to);
    neighbours.get(r.to).add(r.from);
  }
  const positionIn = (list) => new Map(list.map((id, index) => [id, index]));
  const sweep = (target, reference) => {
    const refPos = positionIn(layers[reference]);
    const current = positionIn(layers[target]);
    const keyed = layers[target].map((id) => {
      const near = [...neighbours.get(id)].filter((n) => refPos.has(n)).map((n) => refPos.get(n));
      const bary = near.length ? near.reduce((sum, v) => sum + v, 0) / near.length : current.get(id);
      return { id, bary, index: current.get(id) };
    });
    keyed.sort((a, b) => a.bary - b.bary || a.index - b.index);
    layers[target] = keyed.map((e) => e.id);
  };
  for (let pass = 0; pass < 4; pass += 1) {
    for (let c = 1; c < layers.length; c += 1) sweep(c, c - 1);
    for (let c = layers.length - 2; c >= 0; c -= 1) sweep(c, c + 1);
  }

  // Classes with no relation to another class are packed after the layers.
  const loose = classes.filter((c) => !connected.has(c.id)).map((c) => c.id);
  if (loose.length) layers.push(loose);

  // Wrap: a layer wider than a row becomes several consecutive rows.
  const rowCap = Math.max(M.rowMaxWidth, ...classes.map((c) => cards.get(c.id).width));
  /** @type {string[][]} */
  const rows = [];
  for (const list of layers) {
    let current = [];
    let used = 0;
    for (const id of list) {
      const w = cards.get(id).width + (current.length ? M.colGap : 0);
      if (current.length && used + w > rowCap) {
        rows.push(current);
        current = [];
        used = 0;
      }
      used += cards.get(id).width + (current.length ? M.colGap : 0);
      current.push(id);
    }
    if (current.length) rows.push(current);
  }
  const rowOf = new Map();
  rows.forEach((list, r) => list.forEach((id) => rowOf.set(id, r)));

  // Horizontal placement, top row first: each card centres under the cards it
  // relates to in earlier rows where it can, keeping order and gaps.
  for (const [r, list] of rows.entries()) {
    let floor = M.marginX;
    for (const id of list) {
      const card = cards.get(id);
      const above = [...neighbours.get(id)].filter((n) => rowOf.get(n) < r).map((n) => cards.get(n));
      const ideal = above.length ? above.reduce((sum, c) => sum + c.x + c.width / 2, 0) / above.length - card.width / 2 : floor;
      card.x = Math.round(Math.max(floor, ideal));
      floor = card.x + card.width + M.colGap;
    }
  }

  // Route topology. Row index increases downward; `upper` is the end in the
  // smaller row.
  /** @type {any[]} */
  const items = relations.map((r) => {
    const fr = rowOf.get(r.from);
    const tr = rowOf.get(r.to);
    const upperIsFrom = fr <= tr;
    let kind;
    if (r.from === r.to) kind = 'self';
    else if (fr === tr) kind = 'same';
    else if (Math.abs(fr - tr) === 1) kind = 'adjacent';
    else kind = 'long';
    return { r, kind, upperIsFrom, lr: Math.min(fr, tr), hr: Math.max(fr, tr) };
  });
  const rowCount = rows.length;
  const channelItems = Array.from({ length: rowCount }, () => []);
  for (const item of items) {
    if (item.kind === 'long') {
      channelItems[item.lr].push({ item, part: 'out' });
      channelItems[item.hr - 1].push({ item, part: 'in' });
    } else {
      channelItems[item.lr].push({ item, part: 'all' });
    }
  }
  const labelled = (item) => (item.r.rel.label ? classLabelSize(item.r.rel.label).height : 0);
  const channelHeight = channelItems.map((list) => {
    if (!list.length) return 0;
    const lanes = (list.length - 1) * M.laneGap;
    const tallest = Math.max(0, ...list.map((entry) => labelled(entry.item)));
    return Math.max(M.minChannel, 2 * M.markerRun + lanes, tallest ? tallest + lanes + 2 * (GLYPH_REACH + 4) : 0);
  });
  const rowHeight = rows.map((list) => Math.max(...list.map((id) => cards.get(id).height)));
  const rowY = [];
  let cursor = M.marginTop;
  for (let r = 0; r < rowCount; r += 1) {
    rowY.push(cursor);
    cursor += rowHeight[r] + (r < rowCount - 1 ? Math.max(M.minChannel, channelHeight[r]) : channelHeight[r]);
  }
  for (const [r, list] of rows.entries()) for (const id of list) cards.get(id).y = rowY[r];

  // Attach points. Ends on the same side of a card with the same kind of end
  // share one point, so the children of one supertype meet at one triangle,
  // UML's shared-target style. An end with a multiplicity gets its own point
  // so its number has somewhere to sit.
  const groups = new Map();
  for (const item of items) {
    const { r } = item;
    let fromSide;
    let toSide;
    if (item.kind === 'self' || item.kind === 'same') {
      fromSide = 'bottom';
      toSide = 'bottom';
    } else {
      fromSide = item.upperIsFrom ? 'bottom' : 'top';
      toSide = item.upperIsFrom ? 'top' : 'bottom';
    }
    item.fromSide = fromSide;
    item.toSide = toSide;
    for (const [end, side] of [['from', fromSide], ['to', toSide]]) {
      const card = cards.get(r[end]);
      const own = r.rel[`${end}Cardinality`] || item.kind === 'self' ? `#${r.index}` : '';
      const key = `${card.id}\u0000${side}`;
      const group = `${r.kind}\u0000${end}${own}`;
      if (!groups.has(key)) groups.set(key, new Map());
      const map = groups.get(key);
      if (!map.has(group)) map.set(group, []);
      map.get(group).push({ item, end });
    }
  }
  for (const [key, map] of groups) {
    const card = cards.get(key.slice(0, key.indexOf('\u0000')));
    // Order the groups by where their other ends are, so routes fan out
    // without crossing at the card.
    const keyed = [...map.values()].map((list, order) => {
      const xs = list.map(({ item, end }) => {
        const other = cards.get(item.r[end === 'from' ? 'to' : 'from']);
        return other === card ? card.x + card.width : other.x + other.width / 2;
      });
      return { list, mean: xs.reduce((s, v) => s + v, 0) / xs.length, order };
    });
    keyed.sort((a, b) => a.mean - b.mean || a.order - b.order);
    const g = keyed.length;
    keyed.forEach(({ list }, k) => {
      const x = Math.round(card.x + (card.width * (k + 1)) / (g + 1));
      for (const { item, end } of list) {
        const side = item[`${end}Side`];
        item[`${end}Point`] = [x, side === 'bottom' ? card.y + card.height : card.y];
      }
    });
  }

  // Corridors for routes that skip a row: a vertical run at an x no card in
  // any skipped row occupies.
  const corridorUse = [];
  for (const item of items) {
    if (item.kind !== 'long') continue;
    const upperPoint = item.upperIsFrom ? item.fromPoint : item.toPoint;
    const lowerPoint = item.upperIsFrom ? item.toPoint : item.fromPoint;
    const target = (upperPoint[0] + lowerPoint[0]) / 2;
    const blocked = [];
    for (let r = item.lr + 1; r < item.hr; r += 1) {
      for (const id of rows[r]) {
        const card = cards.get(id);
        blocked.push([card.x - M.corridorClear, card.x + card.width + M.corridorClear]);
      }
    }
    blocked.sort((a, b) => a[0] - b[0]);
    const free = [];
    /** @type {number} */
    let start = M.corridorGap;
    for (const [lo, hi] of blocked) {
      if (lo > start) free.push([start, lo]);
      start = Math.max(start, hi);
    }
    free.push([start, Infinity]);
    const candidates = [];
    for (const [lo, hi] of free) {
      const clamp = Math.min(Math.max(target, lo + M.corridorGap), hi - M.corridorGap);
      if (clamp < lo + M.corridorGap - 0.001) continue;
      candidates.push(Math.round(clamp));
    }
    candidates.sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b);
    const inside = (x) => free.some(([lo, hi]) => x >= lo + M.corridorGap - 0.001 && x <= hi - M.corridorGap + 0.001);
    const taken = (x) => corridorUse.some((used) => Math.abs(used - x) < M.corridorGap);
    let chosen = null;
    for (const base of candidates) {
      for (let k = 0; k < 40 && chosen === null; k += 1) {
        for (const x of k === 0 ? [base] : [base + k * M.corridorGap, base - k * M.corridorGap]) {
          if (inside(x) && !taken(x)) {
            chosen = x;
            break;
          }
        }
      }
      if (chosen !== null) break;
    }
    if (chosen === null) {
      // Past everything: the free interval to the right always has room.
      chosen = Math.round(Math.max(start, ...corridorUse) + M.corridorGap);
    }
    corridorUse.push(chosen);
    item.corridorX = chosen;
  }

  // Lanes: within a channel each horizontal run gets its own y. U-shapes
  // nearest the row above, shortest first; then rightward runs, rightmost
  // start first; then leftward runs, leftmost start first: the orders in
  // which parallel doglegs do not cross.
  for (const [r, list] of channelItems.entries()) {
    if (!list.length) continue;
    const y0 = rowY[r] + rowHeight[r];
    const keyed = list.map((entry, order) => {
      const { item, part } = entry;
      const upperPoint = item.upperIsFrom ? item.fromPoint : item.toPoint;
      const lowerPoint = item.upperIsFrom ? item.toPoint : item.fromPoint;
      let xa;
      let xb;
      let group;
      if (item.kind === 'self' || item.kind === 'same') {
        xa = Math.min(item.fromPoint[0], item.toPoint[0]);
        xb = Math.max(item.fromPoint[0], item.toPoint[0]);
        group = 0;
      } else {
        xa = part === 'in' ? item.corridorX : upperPoint[0];
        xb = part === 'out' ? item.corridorX : lowerPoint[0];
        group = xb >= xa ? 1 : 2;
      }
      return { entry, xa, xb, group, order };
    });
    keyed.sort((a, b) => {
      if (a.group !== b.group) return a.group - b.group;
      if (a.group === 0) return (a.xb - a.xa) - (b.xb - b.xa) || a.order - b.order;
      if (a.group === 1) return b.xa - a.xa || b.xb - a.xb || a.order - b.order;
      return a.xa - b.xa || a.xb - b.xb || a.order - b.order;
    });
    const n = keyed.length;
    const height = r < rowCount - 1 ? rowY[r + 1] - y0 : channelHeight[r];
    const span = (n - 1) * M.laneGap;
    const center = y0 + height / 2;
    keyed.forEach(({ entry }, k) => {
      const y = Math.round(center - span / 2 + k * M.laneGap);
      entry.item[entry.part === 'in' ? 'laneIn' : 'laneOut'] = y;
    });
  }

  const routes = new Map();
  for (const item of items) {
    const upperPoint = item.upperIsFrom ? item.fromPoint : item.toPoint;
    const lowerPoint = item.upperIsFrom ? item.toPoint : item.fromPoint;
    let points;
    if (item.kind === 'self' || item.kind === 'same') {
      const y = item.laneOut;
      points = [item.fromPoint, [item.fromPoint[0], y], [item.toPoint[0], y], item.toPoint];
    } else if (item.kind === 'adjacent') {
      const y = item.laneOut;
      points = upperPoint[0] === lowerPoint[0]
        ? [upperPoint, lowerPoint]
        : [upperPoint, [upperPoint[0], y], [lowerPoint[0], y], lowerPoint];
      if (!item.upperIsFrom) points.reverse();
    } else {
      const x = item.corridorX;
      points = [upperPoint, [upperPoint[0], item.laneOut], [x, item.laneOut], [x, item.laneIn], [lowerPoint[0], item.laneIn], lowerPoint];
      if (!item.upperIsFrom) points.reverse();
    }
    routes.set(item.r.index, { points: dedupe(points), fromSide: item.fromSide, toSide: item.toSide, kind: item.kind });
  }

  for (const card of cards.values()) {
    card.cx = card.x + card.width / 2;
    card.cy = card.y + card.height / 2;
  }

  const cardList = [...cards.values()];
  const right = Math.max(M.marginX, ...cardList.map((card) => card.x + card.width),
    ...[...routes.values()].flatMap((route) => route.points.map((p) => p[0] + M.corridorGap)));
  const bottom = Math.max(M.marginTop, ...cardList.map((card) => card.y + card.height),
    ...[...routes.values()].flatMap((route) => route.points.map((p) => p[1] + M.corridorGap)));
  const width = Math.max(560, Math.ceil(right + M.marginX));
  const height = Math.ceil(bottom + M.marginBottom);
  const placed = placeLabels(model, relations, cards, routes, width, Math.ceil(bottom));
  return { model, cards, routes, rows, width, height, contentBottom: Math.ceil(bottom), ...placed };
}

/** The box each route end's glyph occupies, for labels and for the gate that checks them. */
export function classGlyphBoxes(routes) {
  const boxes = [];
  for (const [index, route] of routes) {
    const ends = [[route.points[0], route.fromSide], [route.points[route.points.length - 1], route.toSide]];
    for (const [[x, y], side] of ends) {
      boxes.push({ index, x: x - GLYPH_HALF, y: side === 'bottom' ? y : y - GLYPH_REACH, width: 2 * GLYPH_HALF, height: GLYPH_REACH });
    }
  }
  return boxes;
}

const overlaps = (a, b, gap = 0) => a.x < b.x + b.width + gap && b.x < a.x + a.width + gap
  && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

function segmentHitsRect([x1, y1], [x2, y2], r) {
  return Math.max(x1, x2) >= r.x && Math.min(x1, x2) <= r.x + r.width
    && Math.max(y1, y2) >= r.y && Math.min(y1, y2) <= r.y + r.height;
}

/**
 * Where each relation label and multiplicity goes.
 *
 * Placed here, as the ERD does, because the shared solver does not know about
 * end glyphs, which a label's mask would erase. A label runs along its own
 * route, never within a glyph's reach of either end; a multiplicity sits
 * beside its end's straight run, just past the glyph. Neither may touch a
 * card, a glyph or another label. One with no free spot is returned in
 * `unplaced` for the renderer to report, never dropped or stacked.
 */
function placeLabels(model, relations, cards, routes, width, bottom) {
  const labels = new Map();
  const cardinalities = [];
  const unplaced = [];
  const glyphs = classGlyphBoxes(routes);
  const cardList = [...cards.values()];
  const placed = [];
  const free = (c) => c.x >= 4 && c.y >= 4 && c.x + c.width <= width - 4 && c.y + c.height <= bottom
    && !cardList.some((card) => overlaps(c, card, 2))
    && !glyphs.some((g) => overlaps(c, g, 1))
    && !placed.some((other) => overlaps(c, other, 2));

  // Multiplicities first: they have exactly two spots each.
  for (const r of relations) {
    const route = routes.get(r.index);
    for (const end of ['from', 'to']) {
      const text = r.rel[`${end}Cardinality`];
      if (!text) continue;
      const point = end === 'from' ? route.points[0] : route.points[route.points.length - 1];
      const side = end === 'from' ? route.fromSide : route.toSide;
      const w = Math.ceil(classTextWidth(text, M.cardinalityFont) + 6);
      const h = 12;
      const y = side === 'bottom' ? point[1] + GLYPH_REACH + 1 : point[1] - GLYPH_REACH - 1 - h;
      const spot = [{ x: point[0] + 3, y, width: w, height: h }, { x: point[0] - 3 - w, y, width: w, height: h }].find(free);
      if (!spot) {
        unplaced.push({ index: r.index, text });
        continue;
      }
      placed.push(spot);
      cardinalities.push({ ...spot, index: r.index, end, text, lx: spot.x + w / 2, ly: spot.y + 9 });
    }
  }

  for (const r of relations) {
    const label = r.rel.label;
    if (!label) continue;
    const route = routes.get(r.index);
    const { width: w, height: h } = classLabelSize(label);
    const points = route.points;
    const total = points.slice(1).reduce((sum, p, k) => sum + Math.abs(p[0] - points[k][0]) + Math.abs(p[1] - points[k][1]), 0);
    const candidates = [];
    let walked = 0;
    for (let k = 0; k < points.length - 1; k += 1) {
      const [a, b] = [points[k], points[k + 1]];
      const length = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
      const vertical = a[0] === b[0];
      const step = vertical ? 8 : 10;
      const stops = [length / 2];
      for (let t = 0; t <= length; t += step) stops.push(t);
      for (const t of stops) {
        const along = walked + t;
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
      if (!free(c)) continue;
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
      unplaced.push({ index: r.index, text: label });
      continue;
    }
    const rect = { x: best.x, y: best.y, width: w, height: h };
    placed.push(rect);
    labels.set(r.index, { ...rect, lx: rect.x + w / 2, ly: rect.y + 11 });
  }
  return { labels, cardinalities, unplaced };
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
