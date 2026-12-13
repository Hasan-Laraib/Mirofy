// The tree diagram's structure and geometry, as pure functions.
//
// WHY A MODULE AND NOT THE RENDERER. Renderers are CLI scripts: importing one
// runs it against process.argv. The exporters (draw.io, Excalidraw, Mermaid,
// PowerPoint) and the model's id assignment need the same two answers the
// renderer does -- "which node is whose parent" and "where does each card
// sit" -- and a second copy of either would be a second opinion. An export
// whose boxes sit somewhere other than the rendered ones is a fork nobody asked
// for, so both read this file.
//
// THE RELATIONSHIPS ARE THE PARENT POINTERS. A tree has exactly one
// relationship per non-root node, and it is already written down: `parent`.
// Asking an author to repeat it as an `edges` array would let the two
// disagree, so the registry names `nodes` as both the node and the
// relationship collection, and treeEdges() below derives the edges in node
// order. That order is the edge key the viewer and the evidence resolver use.

import { textUnits } from '../shared/utils.mjs';

const asArray = (value) => (Array.isArray(value) ? value : []);

/**
 * Card and spacing constants per orientation.
 *
 * Top-down rows are uniform in height and cards vary in width, so the tidy
 * layout separates cards along x by their real widths. Left-right columns are
 * uniform in height per card, and each column is as wide as its widest card,
 * so a long directory name widens one column instead of every card.
 */
export const TREE_METRICS = Object.freeze({
  'top-down': Object.freeze({ cardH: 54, levelGap: 58, siblingGap: 16, cousinGap: 28 }),
  'left-right': Object.freeze({ cardH: 46, levelGap: 64, siblingGap: 10, cousinGap: 20 }),
  margin: 40,
  top: 40,
  minCardW: 112,
  maxCardW: 280,
  labelPreferred: 10,
  labelMinimum: 8,
  detailPreferred: 7.5,
  detailMinimum: 6,
  badgeFont: 7,
});

/**
 * Past this many px of top-down breadth, `auto` lays the tree out left to
 * right instead.
 *
 * 1440 is about nine default cards side by side: the widest row a 1440px
 * desktop viewport shows at 1:1 without horizontal scrolling. Beyond it a
 * top-down tree must be zoomed out until its labels are unreadable, while a
 * left-right one grows downwards, which the page scrolls naturally. Org charts
 * and file trees -- the shapes that get wide -- also read well sideways.
 */
export const AUTO_LEFT_RIGHT_BREADTH = 1440;

const ADVANCE = 0.6;
// The shortest bend worth drawing: the composition gates' interior-segment
// floor under the showcase profile.
const MIN_JOG = 16;
const CYCLE_IDS_SHOWN = 8;
const SIGIL_ROOM = 20;

/** The width of a node's badge pill, 0 when it has none. */
export function badgeWidth(badge) {
  return badge ? Math.ceil(textUnits(badge) * TREE_METRICS.badgeFont * ADVANCE + 10) : 0;
}

/**
 * How wide a card has to be for its own text, at the preferred size when that
 * fits under the cap and at the legible minimum otherwise.
 *
 * The box is the tool's to choose, so it grows to fit the words rather than
 * asking the author to shorten them (text-fit.mjs makes the same argument).
 * Only a label that does not fit even at the cap and the minimum size is an
 * error, and validateTree reports it.
 */
export function cardWidth(node) {
  const badge = badgeWidth(node.badge);
  // The label is centred, so whatever the corners hold is reserved on both
  // sides: the sigil on the left, the badge on the right.
  const reserve = 2 * Math.max(SIGIL_ROOM, badge + 6) + 8;
  const labelAt = (size) => textUnits(node.label) * size * ADVANCE + reserve;
  const detailAt = (size) => (node.detail ? textUnits(node.detail) * size * ADVANCE + 16 : 0);
  const preferred = Math.max(labelAt(TREE_METRICS.labelPreferred), detailAt(TREE_METRICS.detailPreferred));
  if (preferred <= TREE_METRICS.maxCardW) return Math.max(TREE_METRICS.minCardW, Math.ceil(preferred));
  return TREE_METRICS.maxCardW;
}

/** The width a card's text needs at its legible minimum, for validation. */
export function minimumCardWidth(node) {
  const badge = badgeWidth(node.badge);
  const reserve = 2 * Math.max(SIGIL_ROOM, badge + 6) + 8;
  return Math.ceil(Math.max(
    textUnits(node.label) * TREE_METRICS.labelMinimum * ADVANCE + reserve,
    node.detail ? textUnits(node.detail) * TREE_METRICS.detailMinimum * ADVANCE + 16 : 0,
  ));
}

/**
 * A label shortened, in the middle, until its card fits at the legible
 * minimum beside this node's own badge and detail.
 *
 * For generated documents only: an author's label is theirs to shorten, and
 * validation tells them so. A directory name is not something the reader of
 * `mirofy tree` can change, so refusing it would be an error nobody could act
 * on. Measured the way the card is measured -- in text units, after the
 * badge's reserve -- because a cap in characters is wrong twice: a CJK name is
 * twice as wide per character, and a wide badge takes room from the label.
 * Code points, not UTF-16 units, so a surrogate pair is never split.
 *
 * @param {{label: string, badge?: string, detail?: string}} node
 * @returns {string}
 */
export function fitLabel(node) {
  const fits = (label) => minimumCardWidth({ ...node, label }) <= TREE_METRICS.maxCardW;
  if (fits(node.label)) return node.label;
  const chars = Array.from(node.label);
  for (let keep = chars.length - 1; keep > 1; keep -= 1) {
    const head = Math.ceil(keep / 2);
    const label = `${chars.slice(0, head).join('')}…${chars.slice(chars.length - (keep - head)).join('')}`;
    if (fits(label)) return label;
  }
  return chars[0] + '…';
}

/**
 * The structural problems that make a document not a tree, as messages.
 *
 * Every one is reported, not the first: an author who fixes the duplicate id
 * and re-runs only to learn about the cycle has been made to run twice for
 * one answer. An empty list means: ids unique, every parent known, exactly one
 * root, and every node reachable from it (which rules out cycles).
 *
 * @param {Array<{id: string, parent?: string}>} nodes
 * @returns {string[]}
 */
export function treeStructureProblems(nodes) {
  const list = asArray(nodes);
  const problems = [];
  const byId = new Map();
  for (const node of list) {
    if (byId.has(node.id)) problems.push(`Node id "${node.id}" is used more than once — every node needs its own id.`);
    else byId.set(node.id, node);
  }
  const roots = list.filter((node) => node.parent === undefined);
  if (list.length > 0 && roots.length === 0) {
    problems.push('The tree has no root — exactly one node must omit "parent".');
  }
  if (roots.length > 1) {
    problems.push(`The tree has ${roots.length} roots (${roots.map((node) => `"${node.id}"`).join(', ')}) — exactly one node may omit "parent"; give the others a parent.`);
  }
  for (const node of list) {
    if (node.parent === undefined) continue;
    if (node.parent === node.id) problems.push(`Node "${node.id}" names itself as its parent.`);
    else if (!byId.has(node.parent)) problems.push(`Node "${node.id}" names unknown parent "${node.parent}".`);
  }

  // A node with a known parent that is still unreachable from the root is on,
  // or hangs below, a cycle. Name the cycle itself, once, in the order the
  // parent pointers walk it, so the author sees which pointer to break.
  if (roots.length === 1) {
    const reached = reachable(list, roots[0].id);
    const reported = new Set();
    for (const node of list) {
      if (reached.has(node.id) || reported.has(node.id)) continue;
      const walk = [];
      const seen = new Map();
      let cursor = node;
      while (cursor && !seen.has(cursor.id) && cursor.parent !== undefined && cursor.parent !== cursor.id) {
        seen.set(cursor.id, walk.length);
        walk.push(cursor.id);
        cursor = byId.get(cursor.parent);
      }
      for (const id of walk) reported.add(id);
      if (cursor && seen.has(cursor.id)) {
        const cycle = walk.slice(seen.get(cursor.id));
        if (!cycle.some((id) => reported.has(`cycle:${id}`))) {
          for (const id of cycle) reported.add(`cycle:${id}`);
          // Named in full only while that stays readable: a cycle through a
          // thousand nodes is one problem, not a thousand-id sentence.
          const shown = cycle.length <= CYCLE_IDS_SHOWN
            ? [...cycle, cycle[0]].map((id) => `"${id}"`).join(' → ')
            : `${cycle.slice(0, CYCLE_IDS_SHOWN).map((id) => `"${id}"`).join(' → ')} → … (${cycle.length} nodes in all)`;
          problems.push(`The parent pointers form a cycle: ${shown} — a tree cannot contain a cycle; point one of these at a node outside it.`);
        }
      }
    }
  }
  return problems;
}

function reachable(list, rootId) {
  const children = childrenIndex(list);
  const seen = new Set([rootId]);
  const stack = [rootId];
  while (stack.length) {
    for (const child of children.get(stack.pop()) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      stack.push(child.id);
    }
  }
  return seen;
}

function childrenIndex(list) {
  const children = new Map();
  for (const node of list) {
    if (node.parent === undefined || node.parent === node.id) continue;
    if (!children.has(node.parent)) children.set(node.parent, []);
    children.get(node.parent).push(node);
  }
  return children;
}

/**
 * One edge per non-root node, parent to child, in node order. `key` is the
 * node's index in `nodes`: the relationship collection IS `nodes`, so this is
 * the index every other type's edge key is.
 *
 * @param {Array<{id: string, parent?: string}>} nodes
 */
export function treeEdges(nodes) {
  return asArray(nodes)
    .map((node, index) => (node.parent === undefined
      ? null
      : { key: index, from: node.parent, to: node.id, node }))
    .filter(Boolean);
}

/**
 * The orientation a document is drawn in. `auto` (or nothing) is top-down
 * until the top-down layout would be wider than AUTO_LEFT_RIGHT_BREADTH.
 */
export function resolveOrientation(requested, topDownBreadth) {
  if (requested === 'top-down' || requested === 'left-right') return requested;
  return topDownBreadth > AUTO_LEFT_RIGHT_BREADTH ? 'left-right' : 'top-down';
}

/**
 * Tidy layout of a single-rooted tree (Reingold–Tilford with contours).
 *
 * Each subtree is laid out on its own, then its siblings are pushed apart
 * until their contours -- the leftmost and rightmost extent at every depth --
 * clear by a gap, and the parent is centred over its first and last child.
 * That gives the three properties a reader relies on: a parent sits above the
 * middle of its children, identical subtrees are drawn identically, and no
 * two cards overlap at any depth. Children keep the order they are declared
 * in, so the layout is a pure function of the document.
 *
 * Throws when called on something that is not a tree; validate first.
 *
 * @param {Array<object>} nodes
 * @param {{orientation?: string}} [options]
 * @returns {{orientation: string, cards: Map<string, {x:number,y:number,width:number,height:number,depth:number,node:object}>, width:number, height:number}}
 */
export function layoutTree(nodes, options = {}) {
  const list = asArray(nodes);
  const topDown = place(list, 'top-down');
  const orientation = resolveOrientation(options.orientation, topDown.breadth);
  return orientation === 'top-down' ? topDown.result : place(list, 'left-right').result;
}

function place(list, orientation) {
  const metrics = TREE_METRICS[orientation];
  const root = list.find((node) => node.parent === undefined);
  if (!root) throw new Error('layoutTree: no root');
  const children = childrenIndex(list);
  const widths = new Map(list.map((node) => [node.id, cardWidth(node)]));
  const breadthOf = (node) => (orientation === 'top-down' ? widths.get(node.id) : metrics.cardH);

  // Relative offsets of each child from its parent's centre, along the
  // breadth axis (x top-down, y left-right).
  const offset = new Map();
  const depthOf = new Map();

  // Post-order without recursion: a chain of a few thousand nodes -- a
  // generated document, or one that skipped schema validation's 400-node cap
  // on its way to an exporter -- would otherwise overflow the call stack.
  // Breadth-first order reversed visits every child before its parent.
  const bfs = [root];
  depthOf.set(root.id, 0);
  for (let index = 0; index < bfs.length; index += 1) {
    for (const kid of children.get(bfs[index].id) ?? []) {
      depthOf.set(kid.id, depthOf.get(bfs[index].id) + 1);
      bfs.push(kid);
    }
  }
  /** each subtree's contour, relative to its root's centre; dropped once its parent has read it */
  const contours = new Map();
  for (let index = bfs.length - 1; index >= 0; index -= 1) {
    const node = bfs[index];
    const half = breadthOf(node) / 2;
    const kids = children.get(node.id) ?? [];
    if (!kids.length) {
      contours.set(node.id, [{ min: -half, max: half }]);
      continue;
    }
    const placed = [];
    let merged = null;
    for (const kid of kids) {
      const contour = contours.get(kid.id);
      contours.delete(kid.id);
      let shift = 0;
      if (merged) {
        shift = -Infinity;
        for (let level = 0; level < Math.min(merged.length, contour.length); level += 1) {
          const gap = level === 0 ? metrics.siblingGap : metrics.cousinGap;
          shift = Math.max(shift, merged[level].max - contour[level].min + gap);
        }
      }
      placed.push({ kid, shift });
      if (!merged) {
        merged = contour.map((band) => ({ ...band }));
      } else {
        for (let level = 0; level < contour.length; level += 1) {
          const band = { min: contour[level].min + shift, max: contour[level].max + shift };
          if (level < merged.length) {
            merged[level] = { min: Math.min(merged[level].min, band.min), max: Math.max(merged[level].max, band.max) };
          } else {
            merged.push(band);
          }
        }
      }
    }
    const centre = (placed[0].shift + placed[placed.length - 1].shift) / 2;
    for (const { kid, shift } of placed) offset.set(kid.id, shift - centre);
    contours.set(node.id, [{ min: -half, max: half }, ...merged.map((band) => ({ min: band.min - centre, max: band.max - centre }))]);
  }

  const contour = contours.get(root.id);
  const minBreadth = contour.reduce((low, band) => Math.min(low, band.min), Infinity);
  const maxBreadth = contour.reduce((high, band) => Math.max(high, band.max), -Infinity);

  // Absolute centres along the breadth axis, root first.
  const centre = new Map([[root.id, -minBreadth]]);
  const order = [root];
  for (let index = 0; index < order.length; index += 1) {
    for (const kid of children.get(order[index].id) ?? []) {
      centre.set(kid.id, centre.get(order[index].id) + offset.get(kid.id));
      order.push(kid);
    }
  }

  let depthCount = 0;
  for (const depth of depthOf.values()) depthCount = Math.max(depthCount, depth + 1);
  // Left-right columns are as wide as their widest card; cards are left
  // aligned in the column, the way a file tree reads.
  const columnWidth = Array.from({ length: depthCount }, () => 0);
  for (const node of order) {
    const depth = depthOf.get(node.id);
    columnWidth[depth] = Math.max(columnWidth[depth], widths.get(node.id));
  }
  const columnX = [];
  let cursor = TREE_METRICS.margin;
  for (let depth = 0; depth < depthCount; depth += 1) {
    columnX.push(cursor);
    cursor += columnWidth[depth] + metrics.levelGap;
  }

  const cards = new Map();
  for (const node of order) {
    const depth = depthOf.get(node.id);
    const width = widths.get(node.id);
    const along = centre.get(node.id);
    const card = orientation === 'top-down'
      ? {
        x: round(TREE_METRICS.margin + along - width / 2),
        y: TREE_METRICS.top + depth * (metrics.cardH + metrics.levelGap),
      }
      : {
        x: columnX[depth],
        y: round(TREE_METRICS.top + along - metrics.cardH / 2),
      };
    cards.set(node.id, { ...card, width, height: metrics.cardH, depth, node });
  }

  const breadth = maxBreadth - minBreadth;
  // Both extents carry a margin on both sides, so the canvas is symmetric and
  // an exporter that reads width/height frames the tree the way it renders.
  const result = orientation === 'top-down'
    ? {
      orientation,
      cards,
      width: Math.ceil(breadth + 2 * TREE_METRICS.margin),
      height: Math.ceil(TREE_METRICS.top + depthCount * metrics.cardH + (depthCount - 1) * metrics.levelGap + TREE_METRICS.margin),
      columnX,
      columnWidth,
    }
    : {
      orientation,
      cards,
      width: Math.ceil(cursor - metrics.levelGap + TREE_METRICS.margin),
      height: Math.ceil(TREE_METRICS.top + breadth + TREE_METRICS.margin),
      columnX,
      columnWidth,
    };
  return { breadth, result };
}

function round(value) {
  return Math.round(value * 10) / 10;
}

/**
 * The orthogonal elbow from a parent card to a child card.
 *
 * The bend sits halfway across the gap between the two levels, so every
 * sibling's connector shares one bus line and the eye reads them as one
 * family. Top-down that is the gap below the parent's row; left-right it is
 * the gap right of the parent's COLUMN (not of the parent card, which may be
 * narrower than the column), so a family's bus is one straight line.
 *
 * @returns {Array<[number, number]>}
 */
export function elbowPoints(layout, parentId, childId) {
  const parent = layout.cards.get(parentId);
  const child = layout.cards.get(childId);
  const metrics = TREE_METRICS[layout.orientation];
  if (layout.orientation === 'top-down') {
    const px = round(parent.x + parent.width / 2);
    const cx = round(child.x + child.width / 2);
    const from = /** @type {[number, number]} */ ([px, parent.y + parent.height]);
    const to = /** @type {[number, number]} */ ([cx, child.y]);
    if (px === cx) return [from, to];
    // A jog shorter than a readable segment reads as a rendering glitch, not
    // a bend. When the parent's centre line still lands on the child's top
    // edge, keep the line straight and enter the child off-centre: the
    // connector then continues the family's trunk instead of forking from it.
    if (Math.abs(px - cx) < MIN_JOG && px > child.x + 8 && px < child.x + child.width - 8) {
      return [from, [px, child.y]];
    }
    const bend = round(parent.y + parent.height + metrics.levelGap / 2);
    return [from, [px, bend], [cx, bend], to];
  }
  const py = round(parent.y + parent.height / 2);
  const cy = round(child.y + child.height / 2);
  const from = /** @type {[number, number]} */ ([parent.x + parent.width, py]);
  const to = /** @type {[number, number]} */ ([child.x, cy]);
  const bend = round(layout.columnX[parent.depth] + layout.columnWidth[parent.depth] + metrics.levelGap / 2);
  if (py === cy) return [from, to];
  if (Math.abs(py - cy) < MIN_JOG && py > child.y + 8 && py < child.y + child.height - 8) {
    return [from, [child.x, py]];
  }
  return [from, [bend, py], [bend, cy], to];
}
