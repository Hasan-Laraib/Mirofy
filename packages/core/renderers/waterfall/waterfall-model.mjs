// The waterfall's semantics, kept apart from its drawing.
//
// The renderer is a CLI script (importing it renders), so everything a test
// needs to hold to a specification -- row order, the critical path, the axis
// ticks, the problems a document is refused for -- lives here as plain
// functions over the authored document. The renderer only turns their answers
// into geometry.

const asArray = (value) => (Array.isArray(value) ? value : []);

/**
 * Time units, smallest first, each as a multiple of the one before. Durations
 * are shown in the largest unit that keeps the number at or above 1, so a
 * 1500 ms span reads "1.5 s" and a 0.4 ms one "400 µs", whatever unit the
 * document was written in.
 */
const UNITS = Object.freeze([
  { id: 'us', label: 'µs', perSecond: 1e6 },
  { id: 'ms', label: 'ms', perSecond: 1e3 },
  { id: 's', label: 's', perSecond: 1 },
]);

function unitOf(id) {
  return UNITS.find((unit) => unit.id === id) ?? UNITS[1];
}

/** Trim a fixed-point number's trailing zeros: 12.50 -> 12.5, 3.00 -> 3. */
function trimFixed(value, digits) {
  const text = value.toFixed(digits);
  return digits > 0 ? text.replace(/\.?0+$/, '') : text;
}

/** Three significant figures at most, never scientific notation. */
function shortNumber(value) {
  const magnitude = Math.abs(value);
  if (magnitude >= 100) return String(Math.round(value));
  if (magnitude >= 10) return trimFixed(value, 1);
  return trimFixed(value, 2);
}

/**
 * A duration written in `unit`, in the unit that reads best.
 *
 * @param {number} value
 * @param {'us'|'ms'|'s'} unit
 * @returns {string}
 */
export function formatDuration(value, unit) {
  const seconds = value / unitOf(unit).perSecond;
  if (seconds === 0) return `0 ${unitOf(unit).label}`;
  // Largest unit in which the value is still >= 1; the smallest otherwise.
  let chosen = UNITS[0];
  for (const candidate of UNITS) {
    if (Math.abs(seconds * candidate.perSecond) >= 1) chosen = candidate;
  }
  // A value that would round up to 1000 belongs to the next unit: "1000 ms"
  // is a second written the long way.
  const scaled = seconds * chosen.perSecond;
  const next = UNITS[UNITS.indexOf(chosen) + 1];
  if (next && Math.abs(Math.round(scaled)) >= 1000) {
    return `${shortNumber(seconds * next.perSecond)} ${next.label}`;
  }
  return `${shortNumber(scaled)} ${chosen.label}`;
}

/**
 * The 1/2/5 x 10^n step nearest above `raw`. Axes read in these steps because
 * they are the ones people count in; a step of 37 makes every tick a sum.
 *
 * @param {number} raw
 * @returns {number}
 */
export function niceStep(raw) {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const exponent = Math.floor(Math.log10(raw));
  const base = 10 ** exponent;
  for (const factor of [1, 2, 5, 10]) {
    // The epsilon keeps 0.30000000000000004 from skipping past 0.3's step.
    if (factor * base >= raw * (1 - 1e-9)) return factor * base;
  }
  return 10 * base;
}

/**
 * Axis ticks for a trace of `extent` (in the document's unit), measured from
 * the trace start: every multiple of a 1/2/5 step up to the extent, at most
 * about `maxTicks` of them.
 *
 * The axis ends at the trace's end, not at the next round tick. Rounding the
 * end up would spend up to a fifth of the timeline on time in which nothing
 * happened, and squeeze every bar to pay for it.
 *
 * @param {number} extent  trace duration, >= 0
 * @param {number} maxTicks
 * @returns {{step: number, end: number, ticks: number[]}}
 */
export function axisTicks(extent, maxTicks = 8) {
  // A trace of nothing but instants still needs an axis with a length.
  const end = extent > 0 ? extent : 1;
  const step = niceStep(end / Math.max(1, maxTicks));
  const ticks = [];
  for (let index = 0; index * step <= end * (1 + 1e-9); index += 1) {
    // Multiply, never accumulate: summing 0.1 ten times is not 1.
    ticks.push(Number((index * step).toPrecision(12)));
  }
  return { step, end, ticks };
}

/**
 * Tick label for a value in the document's unit, written in one display unit
 * for the whole axis so the labels can be compared at a glance.
 */
export function formatTick(value, unit, axisEnd) {
  const seconds = axisEnd / unitOf(unit).perSecond;
  let chosen = UNITS[0];
  for (const candidate of UNITS) {
    if (seconds * candidate.perSecond >= 1) chosen = candidate;
  }
  const scaled = (value / unitOf(unit).perSecond) * chosen.perSecond;
  return `${Number(scaled.toPrecision(10))} ${chosen.label}`;
}

/**
 * Children of each span, and the roots, in drawing order: by start time, then
 * by document order. A trace export lists spans in whatever order the
 * collector flushed them, so document order alone would draw a retry above
 * the call it retried.
 */
function childrenIndex(spans, known) {
  const children = new Map(spans.map((span) => [span.id, []]));
  const roots = [];
  for (const span of spans) {
    if (span.parent !== undefined && known.has(span.parent)) children.get(span.parent).push(span);
    else roots.push(span);
  }
  const byStart = (a, b) => a.start - b.start || a.index - b.index;
  for (const list of children.values()) list.sort(byStart);
  roots.sort(byStart);
  return { children, roots };
}

/**
 * Every problem that makes a waterfall undrawable, as plain sentences. An
 * empty list means the document is drawable.
 *
 * Refused: a span that ends before it starts, an unknown parent or service, a
 * parent chain that loops, and a child that STARTS before its parent. A child
 * that ENDS after its parent is allowed -- fire-and-forget work really does
 * outlive the request that spawned it -- and is drawn as an overrun instead.
 *
 * @param {object} document
 * @returns {string[]}
 */
export function waterfallProblems(document) {
  const problems = [];
  const spans = asArray(document?.spans);
  const services = asArray(document?.services);
  if (spans.length === 0) problems.push('Waterfall diagrams need at least one span.');

  const serviceIds = new Set();
  for (const service of services) {
    if (serviceIds.has(service.id)) problems.push(`Service id "${service.id}" is used twice — service ids must be unique.`);
    serviceIds.add(service.id);
  }

  const byId = new Map();
  for (const span of spans) {
    if (byId.has(span.id)) problems.push(`Span id "${span.id}" is used twice — span ids must be unique.`);
    else byId.set(span.id, span);
  }

  for (const span of spans) {
    if (!Number.isFinite(span.start) || !Number.isFinite(span.end)) {
      problems.push(`Span "${span.id}" needs a numeric start and end.`);
      continue;
    }
    if (span.end < span.start) {
      problems.push(`Span "${span.id}" ends (${span.end}) before it starts (${span.start}) — end must be at or after start.`);
    }
    if (span.service !== undefined && !serviceIds.has(span.service)) {
      problems.push(`Span "${span.id}" names unknown service "${span.service}" — declare it under "services".`);
    }
    if (span.parent !== undefined) {
      const parent = byId.get(span.parent);
      if (span.parent === span.id) {
        problems.push(`Span "${span.id}" names itself as its parent.`);
      } else if (!parent) {
        problems.push(`Span "${span.id}" names unknown parent "${span.parent}".`);
      } else if (Number.isFinite(parent.start) && span.start < parent.start) {
        problems.push(`Span "${span.id}" starts (${span.start}) before its parent "${parent.id}" (${parent.start}) — a child cannot begin before the work that caused it.`);
      }
    }
  }

  // A loop longer than one span (a -> b -> a) has no root, so no row order.
  const reported = new Set();
  for (const span of spans) {
    const seen = new Set();
    let cursor = span;
    while (cursor?.parent !== undefined && cursor.parent !== cursor.id) {
      if (seen.has(cursor.id)) {
        const loop = [...seen].sort().join(', ');
        if (!reported.has(loop)) problems.push(`Spans ${loop} form a parent loop — one of them must be the root.`);
        reported.add(loop);
        break;
      }
      seen.add(cursor.id);
      cursor = byId.get(cursor.parent);
    }
  }

  for (const [index, link] of asArray(document?.links).entries()) {
    if (!byId.has(link.from)) problems.push(`Link ${index} starts at unknown span "${link.from}".`);
    if (!byId.has(link.to)) problems.push(`Link ${index} ends at unknown span "${link.to}".`);
    if (link.from === link.to) problems.push(`Link ${index} links span "${link.from}" to itself.`);
  }
  return problems;
}

/**
 * The critical path: the spans the end of the trace waited on.
 *
 * Algorithm: a backward walk, after the one trace viewers such as Jaeger use.
 * Start at the root that ends last (ties: the longer root, then document
 * order), with a cursor at its end. Repeatedly take the child that ends LAST
 * AMONG THE CHILDREN THAT END AT OR BEFORE THE CURSOR (ties: the longer child,
 * then the earlier row), put it on the path, walk into it the same way, then
 * move the cursor to that child's START and look again. A span with no child
 * left before the cursor ends its branch.
 *
 * Read top-down, every step goes from a span to a child that ends at or
 * before it does; read left to right, the chosen children run one after
 * another. So the path is a GREEDY LATEST-FINISHING CHAIN of waits, not the
 * longest one: at each step it takes the child that finished last, which is
 * what the parent was waiting on at that moment, even when an earlier,
 * longer chain exists. For example, under a root r[0,100] with children
 * a[0,45], c[50,90] and b[30,95], the walk takes b (it finished last) and
 * then nothing before 30, although a then c would cover more time. Sequential
 * calls are all on it; of parallel calls only the one that finished last is.
 *
 * Two deliberate differences from Jaeger's walk:
 *
 * 1. A child that ends after its parent (an overrun) is never on the path.
 *    Jaeger clips such a child to its parent's end and may still walk into
 *    it. Here the parent returned without it, so the trace's end did not wait
 *    for it; putting it on the path would claim a wait that never happened.
 * 2. A child is eligible when it ends AT OR BEFORE the cursor (`<=`), where
 *    Jaeger requires strictly before (`<`). Back-to-back sequential calls
 *    share an instant (one ends at 30, the next starts at 30), and with `<`
 *    the earlier one would drop off the path.
 *
 * What this does not claim: that every instant of a critical span was spent
 * waiting. A parent's own work between its children is on the path too; the
 * path names spans, not the self-time inside them.
 *
 * Linear-ish in the span count (each child list is sorted once), which keeps
 * a 200-span trace instant.
 *
 * @param {object} document
 * @returns {string[]} span ids, in the order the walk reached them
 */
export function criticalPath(document) {
  const spans = asArray(document?.spans)
    .map((span, index) => ({ ...span, index }))
    .filter((span) => Number.isFinite(span.start) && Number.isFinite(span.end));
  const known = new Set(spans.map((span) => span.id));
  const { children, roots } = childrenIndex(spans, known);
  const better = (a, b) => (a.end - b.end) || ((a.end - a.start) - (b.end - b.start)) || (b.index - a.index);
  const latest = (candidates) => candidates.reduce((best, candidate) => (best === null || better(candidate, best) > 0 ? candidate : best), null);

  const path = [];
  const visited = new Set();
  const walk = (span) => {
    if (visited.has(span.id)) return;
    visited.add(span.id);
    path.push(span.id);
    let cursor = span.end;
    const pending = [...asArray(children.get(span.id))];
    for (;;) {
      const next = latest(pending.filter((child) => child.end <= cursor && !visited.has(child.id)));
      if (!next) break;
      walk(next);
      cursor = next.start;
    }
  };
  const root = latest(roots);
  if (root) walk(root);
  return path;
}

/**
 * Rows in depth-first parent order: each span directly under its parent,
 * siblings by start time. Spans no root reaches (only possible in a document
 * the problems above refuse) are appended so nothing is silently dropped.
 *
 * @param {object} document
 * @returns {Array<{span: object, index: number, depth: number}>}
 */
export function waterfallRows(document) {
  const spans = asArray(document?.spans).map((span, index) => ({ ...span, index }));
  const known = new Set(spans.map((span) => span.id));
  const { children, roots } = childrenIndex(spans, known);
  const rows = [];
  const placed = new Set();
  const visit = (span, depth) => {
    if (placed.has(span.id)) return;
    placed.add(span.id);
    rows.push({ span, index: span.index, depth });
    for (const child of children.get(span.id) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  for (const span of spans) visit(span, 0);
  return rows;
}

/**
 * Spans that end after their parent ends, with the parent's end. Allowed, but
 * drawn so the overrun cannot be mistaken for ordinary nesting.
 *
 * @param {object} document
 * @returns {Map<string, number>} span id -> parent end
 */
export function overruns(document) {
  const spans = asArray(document?.spans);
  const byId = new Map(spans.map((span) => [span.id, span]));
  const out = new Map();
  for (const span of spans) {
    const parent = span.parent !== undefined ? byId.get(span.parent) : undefined;
    if (parent && span.end > parent.end) out.set(span.id, parent.end);
  }
  return out;
}

/**
 * The palette role a span is drawn in: its own kind, else its service's, else
 * external. A trace with no services at all is drawn in one neutral role
 * rather than in colours that would mean nothing.
 */
export function spanKind(span, servicesById) {
  return span.kind ?? servicesById.get(span.service)?.kind ?? 'external';
}

/**
 * Each span as a box on a plain time grid, for the exporters: the bar's start
 * and length in px, one row per span in drawing order. Editors that know
 * nothing of time (draw.io, Excalidraw, PowerPoint) still get a waterfall a
 * person can read and move things in, rather than a grid of equal boxes.
 *
 * The geometry is the exporters' own and deliberately roomier than the
 * renderer's: an exported box has to hold its label at the editor's default
 * font size.
 *
 * @param {object} document
 * @param {{x?: number, y?: number, width?: number, rowPitch?: number, barHeight?: number, minWidth?: number}} [options]
 * @returns {Map<string, {x: number, y: number, width: number, height: number, depth: number}>}
 */
export function waterfallBars(document, {
  x = 40, y = 40, width = 1200, rowPitch = 40, barHeight = 28, minWidth = 12,
} = {}) {
  const rows = waterfallRows(document).filter((row) => Number.isFinite(row.span.start) && Number.isFinite(row.span.end));
  const out = new Map();
  if (rows.length === 0) return out;
  const start = Math.min(...rows.map((row) => row.span.start));
  const end = Math.max(...rows.map((row) => row.span.end));
  const extent = end > start ? end - start : 1;
  const round = (value) => Math.round(value * 100) / 100;
  rows.forEach((row, rowIndex) => {
    out.set(row.span.id, {
      x: round(x + ((row.span.start - start) / extent) * width),
      y: y + rowIndex * rowPitch,
      width: round(Math.max(minWidth, ((row.span.end - row.span.start) / extent) * width)),
      height: barHeight,
      depth: row.depth,
    });
  });
  return out;
}
