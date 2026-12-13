// Timeline validation and layout, as one pure function of the document.
//
// Kept apart from render-timeline.mjs because renderers are CLI scripts that
// run on import; this half is what the tests drive directly, with documents
// built in the test, so the collision and tick rules are asserted on numbers
// rather than read off an SVG.
//
// Nothing here reads the clock, the time zone or the environment. Every date
// is parsed and formatted in UTC, and Intl.DateTimeFormat is always given
// `timeZone: 'UTC'`, so the same document lays out identically on every
// machine -- which is what lets the golden digests pin it.
import { textUnits } from '../shared/utils.mjs';
import { roundedPath } from '../shared/geometry.mjs';

export const EVENT_KINDS = Object.freeze(['milestone', 'release', 'incident', 'change', 'note']);
export const SPAN_KINDS = Object.freeze(['phase', ...EVENT_KINDS]);

const asArray = (value) => (Array.isArray(value) ? value : []);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const GEOMETRY = Object.freeze({
  laneLabelWidth: 112,
  top: 18,
  labelHeight: 29,
  // Distance from a lane's marker line to its first label tier, and from one
  // tier to the next. The first is just clear of the tallest marker (the
  // incident triangle reaches 8.5px), so a tier-one label never covers one.
  firstLead: 14,
  tier: 35,
  spanHeight: 16,
  spanRow: 24,
  // How much axis a break takes, whatever span of time it removes.
  breakWidth: 40,
  // Space kept clear between neighbouring labels in one tier.
  labelGap: 8,
  tickGap: 14,
  minLaneHeight: 56,
  // Events in one lane whose markers land this close share one marker and
  // one label box (a cluster), listed row by row, rather than stacking a
  // tier per event: forty events on one day were twenty tiers of leaders.
  clusterPx: 6,
  clusterRow: 13,
  clusterRowsPerColumn: 8,
  clusterHeader: 18,
});

// Glyph advance per text unit, per px of font size. The same factor the
// shared text-fit uses, so a label box here agrees with every other renderer
// about how wide a word is.
const ADVANCE = 0.6;
const LABEL_SIZE = 10;
const DATE_SIZE = 8.5;
const CLUSTER_SIZE = 9.5;
export const CLUSTER_GEOMETRY = Object.freeze({ row: GEOMETRY.clusterRow, header: GEOMETRY.clusterHeader, size: CLUSTER_SIZE });

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * An ISO 8601 date or date-time, as epoch milliseconds, or null when it is not
 * a real instant.
 *
 * `Date.parse` is not used: it accepts 2024-02-30 and rolls it into March, so
 * an impossible date would be drawn on a day nobody wrote. Each field is
 * range-checked instead. A date-time without an offset is read as UTC -- the
 * alternative, the local zone, would make the drawing depend on the machine.
 *
 * @param {unknown} value
 * @returns {{ms: number, hasTime: boolean} | null}
 */
export function parseInstant(value) {
  if (typeof value !== 'string') return null;
  const match = ISO.exec(value);
  if (!match) return null;
  const [, ys, mos, ds, hs, mis, ss, mss, offset] = match;
  const year = Number(ys);
  const month = Number(mos);
  const day = Number(ds);
  const hour = Number(hs ?? 0);
  const minute = Number(mis ?? 0);
  const second = Number(ss ?? 0);
  const milli = mss ? Number(mss.padEnd(3, '0')) : 0;
  if (month < 1 || month > 12) return null;
  const daysInMonth = new Date(Date.UTC(2000, month, 0)).getUTCDate() - (month === 2 && !isLeap(year) ? 1 : 0);
  if (day < 1 || day > daysInMonth) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  let shift = 0;
  if (offset && offset !== 'Z') {
    const sign = offset[0] === '-' ? -1 : 1;
    const oh = Number(offset.slice(1, 3));
    const om = Number(offset.slice(4, 6));
    if (oh > 14 || om > 59) return null;
    shift = sign * (oh * 60 + om) * MINUTE;
  }
  const date = new Date(Date.UTC(2000, month - 1, day, hour, minute, second, milli));
  // Date.UTC maps years 0..99 onto 1900..1999; set the year explicitly.
  date.setUTCFullYear(year);
  return { ms: date.getTime() - shift, hasTime: hs !== undefined };
}

function isLeap(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const formatters = new Map();
function formatter(locale, options) {
  const key = `${locale}|${JSON.stringify(options)}`;
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options }));
  return formatters.get(key);
}

const TIME = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

// The tick units, finest first. The first one whose labels fit is used, so a
// postmortem gets minutes and a five-year history gets years without anybody
// choosing.
/** @type {ReadonlyArray<[string, number]>} */
const STEPS = Object.freeze([
  ['minute', 1], ['minute', 5], ['minute', 10], ['minute', 15], ['minute', 30],
  ['hour', 1], ['hour', 2], ['hour', 3], ['hour', 6], ['hour', 12],
  ['day', 1], ['day', 2], ['week', 1], ['week', 2],
  ['month', 1], ['quarter', 1], ['month', 6],
  ['year', 1], ['year', 2], ['year', 5], ['year', 10], ['year', 25], ['year', 50], ['year', 100],
]);
const APPROX = { minute: MINUTE, hour: HOUR, day: DAY, week: 7 * DAY, month: 30.4 * DAY, quarter: 91.3 * DAY, year: 365.25 * DAY };

function floorTo(ms, unit, n) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = d.getUTCMonth();
  switch (unit) {
    case 'minute': return Math.floor(ms / (n * MINUTE)) * n * MINUTE;
    case 'hour': return Math.floor(ms / (n * HOUR)) * n * HOUR;
    case 'day': return Math.floor(ms / (n * DAY)) * n * DAY;
    case 'week': {
      const midnight = Math.floor(ms / DAY) * DAY;
      // Weeks start on Monday (ISO 8601), whatever the locale's convention.
      return midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * DAY;
    }
    case 'month': return Date.UTC(y, mo - (mo % n), 1);
    case 'quarter': return Date.UTC(y, mo - (mo % 3), 1);
    case 'year': return utcYear(y - (((y % n) + n) % n));
    default: return ms;
  }
}

function utcYear(year) {
  const date = new Date(Date.UTC(2000, 0, 1));
  date.setUTCFullYear(year);
  return date.getTime();
}

function nextTick(ms, unit, n) {
  const d = new Date(ms);
  switch (unit) {
    case 'minute': return ms + n * MINUTE;
    case 'hour': return ms + n * HOUR;
    case 'day': return ms + n * DAY;
    case 'week': return ms + n * 7 * DAY;
    case 'month': return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1);
    case 'quarter': return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 3, 1);
    case 'year': return utcYear(d.getUTCFullYear() + n);
    default: return ms + DAY;
  }
}

/** Pixel width of a single line of text, by the shared advance factor. */
function textWidth(value, size) {
  return textUnits(value) * size * ADVANCE;
}

/**
 * The x scale: linear in time, except across a break.
 *
 * A break cuts a long quiet stretch out of the axis and gives it a fixed,
 * marked width. It is only taken when the stretch is BOTH a large share of
 * the whole range and far longer than the typical gap -- a timeline that is
 * simply sparse everywhere has nothing to cut, and cutting it would hide the
 * one thing a timeline is for, which is how far apart things were.
 */
function buildScale(values, mode, left, right) {
  const uniq = [...new Set(values)].sort((a, b) => a - b);
  let min = uniq[0];
  let max = uniq[uniq.length - 1];
  if (min === max) {
    const pad = mode === 'order' ? 1 : values.hasTime ? HOUR : 3 * DAY;
    min -= pad;
    max += pad;
  }
  const breaks = [];
  if (mode === 'date' && uniq.length >= 4) {
    const total = max - min;
    const gaps = uniq.slice(1).map((value, index) => ({ a: uniq[index], b: value, size: value - uniq[index] }));
    const sorted = gaps.map((gap) => gap.size).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const candidates = gaps
      .filter((gap) => gap.size > 0.3 * total && gap.size > 8 * Math.max(median, 1))
      .sort((a, b) => b.size - a.size)
      .slice(0, 2)
      .sort((a, b) => a.a - b.a);
    breaks.push(...candidates);
  }
  const removed = breaks.reduce((sum, gap) => sum + gap.size, 0);
  const kept = Math.max(1, max - min - removed);
  const avail = right - left - breaks.length * GEOMETRY.breakWidth;
  const x = (t) => {
    let at = left;
    let cursor = min;
    for (const gap of breaks) {
      if (t <= gap.a) return at + ((t - cursor) / kept) * avail;
      if (t < gap.b) return at + ((gap.a - cursor) / kept) * avail + GEOMETRY.breakWidth * ((t - gap.a) / gap.size);
      at += ((gap.a - cursor) / kept) * avail + GEOMETRY.breakWidth;
      cursor = gap.b;
    }
    return at + ((t - cursor) / kept) * avail;
  };
  return {
    x,
    min,
    max,
    breaks: breaks.map((gap) => ({ from: gap.a, to: gap.b, x: x(gap.a) + GEOMETRY.breakWidth / 2 })),
    inBreak: (t) => breaks.some((gap) => t > gap.a && t < gap.b),
  };
}

function dateTicks(scale, locale, text, anyTime) {
  for (const [unit, n] of STEPS) {
    // A document that dates nothing finer than a day has no business showing
    // clock times: "12:00" would claim a precision nobody wrote.
    if (!anyTime && (unit === 'minute' || unit === 'hour')) continue;
    if ((scale.max - scale.min) / (APPROX[unit] * n) > 120) continue;
    const ticks = [];
    let previousKey = null;
    let afterBreak = false;
    for (let t = floorTo(scale.min, unit, n); t <= scale.max; t = nextTick(t, unit, n)) {
      if (t < scale.min) continue;
      if (scale.inBreak(t)) { afterBreak = true; continue; }
      const x = scale.x(t);
      if (scale.breaks.some((gap) => Math.abs(gap.x - x) < GEOMETRY.breakWidth / 2 + 6)) { afterBreak = true; continue; }
      const date = new Date(t);
      let label;
      let key = null;
      let context = null;
      if (unit === 'minute' || unit === 'hour') {
        label = formatter(locale, TIME).format(date);
        key = Math.floor(t / DAY);
        context = formatter(locale, { month: 'short', day: 'numeric' }).format(date);
      } else if (unit === 'day' || unit === 'week') {
        label = formatter(locale, { month: 'short', day: 'numeric' }).format(date);
        key = date.getUTCFullYear();
        context = formatter(locale, { year: 'numeric' }).format(date);
      } else if (unit === 'month') {
        label = formatter(locale, { month: 'short' }).format(date);
        key = date.getUTCFullYear();
        context = formatter(locale, { year: 'numeric' }).format(date);
      } else if (unit === 'quarter') {
        label = text('timeline.axis.quarter', { quarter: Math.floor(date.getUTCMonth() / 3) + 1 });
        key = date.getUTCFullYear();
        context = formatter(locale, { year: 'numeric' }).format(date);
      } else {
        label = formatter(locale, { year: 'numeric' }).format(date);
      }
      const showContext = key !== null && (key !== previousKey || afterBreak);
      previousKey = key;
      afterBreak = false;
      ticks.push({ t, x, label, context: showContext ? context : null });
    }
    if (ticksFit(ticks)) return { unit: n === 1 ? unit : `${n}-${unit}`, ticks };
  }
  return { unit: 'none', ticks: [] };
}

function orderTicks(scale, text) {
  for (const n of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]) {
    const ticks = [];
    for (let k = Math.ceil(scale.min / n) * n; k <= scale.max; k += n) {
      if (k < 0) continue;
      ticks.push({ t: k, x: scale.x(k), label: text('timeline.axis.step', { n: k }), context: null });
    }
    if (ticksFit(ticks)) return { unit: n === 1 ? 'step' : `${n}-step`, ticks };
  }
  return { unit: 'none', ticks: [] };
}

/** Whether neighbouring tick labels (and their context lines) clear each other. */
function ticksFit(ticks) {
  for (let i = 1; i < ticks.length; i += 1) {
    const a = ticks[i - 1];
    const b = ticks[i];
    const need = Math.max(
      (textWidth(a.label, 9.5) + textWidth(b.label, 9.5)) / 2,
      a.context && b.context ? (textWidth(a.context, 9) + textWidth(b.context, 9)) / 2 : 0,
      a.context ? (textWidth(a.context, 9) + textWidth(b.label, 9.5)) / 2 - 6 : 0,
    ) + GEOMETRY.tickGap;
    if (b.x - a.x < need) return false;
  }
  return true;
}

const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;

/**
 * Place one lane's labels: alternate above and below, then stack outward.
 *
 * Greedy, in time order. Each label tries tier 1 on its preferred side, then
 * tier 1 on the other, then tier 2 on each, and so on, taking the first slot
 * where it (a) overlaps no label already in that tier, (b) would not have its
 * leader line run through a label in a nearer tier, and (c) would not sit on
 * top of an earlier label's leader passing through this tier. (b) and (c)
 * together are what make the leaders honest: a leader that disappears under
 * another label points at the wrong marker.
 */
/**
 * Group a lane's time-sorted events whose markers are within clusterPx of the
 * group's first marker. Returns label items: a lone event is its own item; a
 * cluster is one item whose box lists its members, so it is placed once.
 */
function clusterEvents(events) {
  /** @type {any[]} */
  const items = [];
  for (const event of events) {
    const last = items[items.length - 1];
    if (last && Math.abs(event.x - last.x) <= GEOMETRY.clusterPx) last.members.push(event);
    else items.push({ x: event.x, members: [event] });
  }
  for (const item of items) {
    const [first] = item.members;
    if (item.members.length === 1) {
      item.labelWidth = first.labelWidth;
      item.height = GEOMETRY.labelHeight;
      continue;
    }
    const count = item.members.length;
    const perColumn = GEOMETRY.clusterRowsPerColumn;
    const columns = Math.ceil(count / perColumn);
    const rows = Math.min(count, perColumn);
    // A row is a small kind glyph, then the label.
    const columnWidth = Math.ceil(Math.max(...item.members.map((member) => textWidth(member.label, CLUSTER_SIZE))) + 22);
    item.labelWidth = Math.max(columns * columnWidth + 10, Math.ceil(textWidth(first.dateText, DATE_SIZE) + 40));
    item.height = GEOMETRY.clusterHeader + rows * GEOMETRY.clusterRow + 4;
    item.cluster = { count, columns, rows, columnWidth };
  }
  return items;
}

function placeLabels(events, minX, maxX) {
  const tiers = { up: [], down: [] };
  const leaders = [];
  events.forEach((event, index) => {
    const width = event.labelWidth;
    // A box taller than one label occupies as many tiers as it reaches into.
    const reachTiers = 1 + Math.max(0, Math.ceil((event.height - GEOMETRY.labelHeight) / GEOMETRY.tier));
    const x = Math.min(Math.max(event.x - width / 2, minX), maxX - width);
    const first = index % 2 === 0 ? 'up' : 'down';
    const second = first === 'up' ? 'down' : 'up';
    // Strict first: no overlap and honest leaders, within a bounded depth.
    // A dense cluster (a dozen tags in one afternoon) can have no such slot:
    // every nearer tier holds a neighbour's label over this marker. Then the
    // leader rules are dropped and only the no-overlap rule kept -- a leader
    // that runs behind a neighbour is a lesser fault than two labels printed
    // on top of each other, which is unreadable.
    const fits = (side, tier, strict) => {
      const rows = tiers[side];
      for (let reach = tier; reach < tier + reachTiers; reach += 1) {
        if ((rows[reach] ?? []).some(([a, b]) => overlaps(x - GEOMETRY.labelGap, x + width + GEOMETRY.labelGap, a, b))) return false;
      }
      if (!strict) return true;
      for (let nearer = 1; nearer < tier; nearer += 1) {
        if ((rows[nearer] ?? []).some(([a, b]) => event.x > a - 3 && event.x < b + 3)) return false;
      }
      return !leaders.some((leader) => leader.side === side && leader.tier > tier && leader.x > x - 3 && leader.x < x + width + 3);
    };
    let placed = null;
    /** @type {Array<[boolean, number]>} */
    const passes = [[true, 8], [false, 200]];
    for (const [strict, depth] of passes) {
      for (let tier = 1; tier <= depth && !placed; tier += 1) {
        for (const side of [first, second]) {
          if (fits(side, tier, strict)) { placed = { side, tier, strict }; break; }
        }
      }
      if (placed) break;
    }
    // 200 tiers a side outnumber the schema's 200 events, so this is reached
    // only by a document the schema refused; it keeps the loop finite.
    placed ??= { side: first, tier: 201, strict: false };
    for (let reach = placed.tier; reach < placed.tier + reachTiers; reach += 1) {
      (tiers[placed.side][reach] ??= []).push([x, x + width]);
    }
    leaders.push({ x: event.x, side: placed.side, tier: placed.tier });
    event.box = { x, width, height: event.height, side: placed.side, tier: placed.tier, strict: placed.strict };
  });
  const depth = (side) => tiers[side].reduce((max, row, tier) => (row?.length ? Math.max(max, tier) : max), 0);
  return { up: depth('up'), down: depth('down') };
}

/** Pack a lane's spans into rows, each span with its label inside or beside it. */
function placeSpans(spans, minX, maxX) {
  const rows = [];
  for (const span of spans) {
    // A non-phase span shows its kind's glyph before its name (12px).
    const labelWidth = textWidth(span.label, 9.5) + 4 + (span.kind === 'phase' ? 0 : 12);
    span.labelWidth = labelWidth;
    let occupied;
    if (labelWidth + 16 <= span.x1 - span.x0) {
      span.labelInside = true;
      occupied = [span.x0, span.x1];
    } else if (span.x1 + 6 + labelWidth <= maxX) {
      span.labelX = span.x1 + 6;
      span.labelAnchor = 'start';
      occupied = [span.x0, span.x1 + 6 + labelWidth];
    } else {
      span.labelX = span.x0 - 6;
      span.labelAnchor = 'end';
      occupied = [Math.max(minX, span.x0 - 6 - labelWidth), span.x1];
    }
    let row = rows.findIndex((intervals) => !intervals.some(([a, b]) => overlaps(occupied[0] - 10, occupied[1] + 10, a, b)));
    if (row === -1) {
      rows.push([]);
      row = rows.length - 1;
    }
    rows[row].push(occupied);
    span.row = row;
  }
  return rows.length;
}

/**
 * Validate and lay out a timeline document.
 *
 * Returns every problem found, not the first: an author fixing a timeline
 * with three bad dates should hear about all three at once.
 *
 * @param {any} doc
 * @param {{locale: string, text: (key: string, values?: object) => string, legendHeight?: (width: number) => number}} options
 */
export function layoutTimeline(doc, { locale, text, legendHeight = () => 56 }) {
  /** @type {Array<{code: string, message: string, path: string, fixes?: string[], evidence?: object}>} */
  const problems = [];
  const problem = (code, message, pointer, fixes = []) => problems.push({ code, message, path: pointer, fixes });

  const declaredLanes = asArray(doc.lanes);
  const events = asArray(doc.events);
  const spans = asArray(doc.spans);
  const relationships = asArray(doc.relationships);

  const laneIds = declaredLanes.map((lane) => lane?.id);
  if (new Set(laneIds).size !== laneIds.length) {
    problem('timeline/duplicate-lane', 'Lane ids must be unique.', '/lanes', ['rename one of the lanes that share an id']);
  }

  // Events and spans are both focusable in the viewer (id="node-<id>"), so they
  // share one id space.
  const seen = new Set();
  /** @type {Array<[string, any[]]>} */
  const collections = [['events', events], ['spans', spans]];
  for (const [collection, items] of collections) {
    items.forEach((item, index) => {
      if (seen.has(item?.id)) {
        problem('timeline/duplicate-id', `${collection.slice(0, -1)} id "${item?.id}" is already used by another event or span.`,
          `/${collection}/${index}/id`, ['give every event and span its own id']);
      }
      seen.add(item?.id);
    });
  }

  // Which axis this document is on. Dates and `order` steps cannot share one:
  // there is no honest x for "step 3" on a calendar.
  const dated = [];
  const ordered = [];
  events.forEach((event, index) => {
    const hasAt = event?.at !== undefined;
    const hasOrder = event?.order !== undefined;
    if (hasAt && hasOrder) {
      problem('timeline/mixed-axis', `Event "${event.id}" sets both "at" and "order"; use one.`, `/events/${index}`,
        ['keep "at" for a dated timeline or "order" for an undated sequence']);
    }
    if (hasAt) dated.push(`/events/${index}/at`);
    if (hasOrder) ordered.push(`/events/${index}/order`);
    if (!hasAt && !hasOrder) {
      problem('timeline/missing-time', `Event "${event?.id}" has neither "at" nor "order".`, `/events/${index}`,
        ['add an ISO date as "at", or an integer "order"']);
    }
  });
  spans.forEach((span, index) => {
    for (const end of ['from', 'to']) {
      if (typeof span?.[end] === 'string') dated.push(`/spans/${index}/${end}`);
      else if (typeof span?.[end] === 'number') ordered.push(`/spans/${index}/${end}`);
    }
  });
  if (dated.length && ordered.length) {
    problem('timeline/mixed-axis',
      `This timeline mixes dates (first at ${dated[0]}) with "order" steps (first at ${ordered[0]}); one document uses one or the other.`,
      ordered[0], ['date every event and span, or give every one an integer "order" instead']);
  }
  const mode = ordered.length && !dated.length ? 'order' : 'date';

  let anyTime = false;
  const valueOf = (raw, pointer) => {
    if (mode === 'order') return Number.isInteger(raw) ? raw : null;
    if (typeof raw !== 'string') return null;
    const parsed = parseInstant(raw);
    if (!parsed) {
      problem('timeline/invalid-date', `${pointer} "${raw}" is not a real date or date-time.`, pointer,
        ['write an ISO 8601 date such as 2024-03-14, or a date-time such as 2024-03-14T09:05Z']);
      return null;
    }
    anyTime ||= parsed.hasTime;
    return parsed.ms;
  };

  const lanes = declaredLanes.length
    ? declaredLanes.map((lane) => ({ id: lane.id, label: lane.label }))
    : [{ id: null, label: '' }];
  const laneIndexOf = (laneId, pointer) => {
    if (laneId === undefined) return 0;
    const index = declaredLanes.findIndex((lane) => lane.id === laneId);
    if (index === -1) {
      problem('timeline/unknown-lane', declaredLanes.length
        ? `${pointer} uses unknown lane "${laneId}". Declared lanes: ${laneIds.join(', ')}.`
        : `${pointer} uses lane "${laneId}", but this timeline declares no lanes.`,
      pointer, ['declare the lane under "lanes", or use one that is declared']);
      return null;
    }
    return index;
  };

  const eventModels = events.map((event, index) => ({
    ...event,
    index,
    t: valueOf(mode === 'order' ? event.order : event.at, `/events/${index}/${mode === 'order' ? 'order' : 'at'}`),
    hasTime: mode === 'date' && typeof event.at === 'string' && event.at.includes('T'),
    laneIndex: laneIndexOf(event.lane, `/events/${index}/lane`),
  }));
  const spanModels = spans.map((span, index) => {
    const t0 = valueOf(span.from, `/spans/${index}/from`);
    const t1 = valueOf(span.to, `/spans/${index}/to`);
    if (t0 !== null && t1 !== null && t1 < t0) {
      problem('timeline/span-reversed', `Span "${span.id}" ends (${span.to}) before it starts (${span.from}).`, `/spans/${index}`,
        ['swap "from" and "to", or correct the end']);
    }
    return { ...span, index, kind: span.kind ?? 'phase', t0, t1, laneIndex: laneIndexOf(span.lane, `/spans/${index}/lane`) };
  });

  const endpoints = new Map([...eventModels, ...spanModels].map((item) => [item.id, item]));
  relationships.forEach((relationship, index) => {
    for (const end of ['from', 'to']) {
      if (!endpoints.has(relationship?.[end])) {
        problem('timeline/unknown-endpoint', `Relationship ${index} points ${end} "${relationship?.[end]}", which is no event or span.`,
          `/relationships/${index}/${end}`, ['point it at an event or span id']);
      }
    }
    if (relationship?.from !== undefined && relationship.from === relationship.to) {
      problem('timeline/self-relationship', `Relationship ${index} goes from "${relationship.from}" to itself.`, `/relationships/${index}`);
    }
  });

  if (problems.length) return { problems, layout: null };

  // ---- Layout ---------------------------------------------------------------

  const values = [...eventModels.map((event) => event.t), ...spanModels.flatMap((span) => [span.t0, span.t1])];
  const empty = values.length === 0;
  const width = Math.round(doc.meta?.width ?? Math.min(2600, Math.max(980, 260 + events.length * 34 + spans.length * 8)));
  const hasLaneLabels = declaredLanes.length > 0;
  const plotLeft = hasLaneLabels ? 32 + GEOMETRY.laneLabelWidth + 20 : 48;
  const plotRight = width - 48;
  // Markers sit inside the plot, never on its edge, so the first and last
  // labels have room either side.
  const inner = [plotLeft + 18, plotRight - 18];

  const valueList = Object.assign(empty ? [0] : values, { hasTime: anyTime });
  const scale = buildScale(valueList, mode, inner[0], inner[1]);
  const { unit, ticks } = empty ? { unit: 'none', ticks: [] } : mode === 'order' ? orderTicks(scale, text) : dateTicks(scale, locale, text, anyTime);

  const sameDay = mode === 'date' && !empty && Math.floor(Math.min(...values) / DAY) === Math.floor(Math.max(...values) / DAY);
  const dateText = (raw, ms, hasTime) => {
    if (mode === 'order') return text('timeline.axis.step', { n: raw });
    const date = new Date(ms);
    if (!hasTime) return formatter(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
    if (sameDay) return `${formatter(locale, TIME).format(date)} UTC`;
    return `${formatter(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(date)} ${formatter(locale, TIME).format(date)} UTC`;
  };

  // Animation order is time order, so a trace plays the history forwards.
  const timeRank = new Map([...eventModels].sort((a, b) => a.t - b.t || a.index - b.index).map((event, rank) => [event, rank]));

  for (const event of eventModels) {
    event.x = scale.x(event.t);
    event.dateText = dateText(event.order, event.t, event.hasTime);
    event.labelSize = LABEL_SIZE;
    event.labelWidth = Math.ceil(Math.max(textWidth(event.label, LABEL_SIZE), textWidth(event.dateText, DATE_SIZE)) + 14);
    event.laneLabel = lanes[event.laneIndex].label;
    event.step = timeRank.get(event);
  }
  for (const span of spanModels) {
    span.x0 = scale.x(span.t0);
    span.x1 = Math.max(scale.x(span.t1), span.x0 + 8);
    span.height = GEOMETRY.spanHeight;
    span.laneLabel = lanes[span.laneIndex].label;
    const from = dateText(span.from, span.t0, typeof span.from === 'string' && span.from.includes('T'));
    const to = dateText(span.to, span.t1, typeof span.to === 'string' && span.to.includes('T'));
    span.rangeText = text('timeline.span.range', { from, to });
  }

  const minX = plotLeft - 6;
  const maxX = width - 16;
  let cursor = Number(GEOMETRY.top);
  const laneModels = lanes.map((lane, laneIndex) => {
    const laneEvents = eventModels.filter((event) => event.laneIndex === laneIndex)
      .sort((a, b) => a.t - b.t || a.index - b.index);
    const laneSpans = spanModels.filter((span) => span.laneIndex === laneIndex)
      .sort((a, b) => a.t0 - b.t0 || a.index - b.index);
    const items = clusterEvents(laneEvents);
    const depth = placeLabels(items, minX, maxX);
    // Every member of a cluster shares its box; each keeps its own row.
    items.forEach((item, clusterIndex) => {
      item.members.forEach((member, row) => {
        member.box = item.box;
        if (item.cluster) {
          member.cluster = {
            ...item.cluster, id: `${lane.id}-${clusterIndex}`, index: row, lead: item.members[0],
            members: item.members,
          };
        }
      });
    });
    const rows = placeSpans(laneSpans, minX, maxX);
    const reach = (tiers) => (tiers ? GEOMETRY.firstLead + (tiers - 1) * GEOMETRY.tier + GEOMETRY.labelHeight : 14);
    const top = cursor;
    const markerY = top + 10 + reach(depth.up);
    const spansTop = markerY + reach(depth.down) + (rows ? 8 : 0);
    let bottom = spansTop + rows * GEOMETRY.spanRow + 8;
    bottom = Math.max(bottom, top + GEOMETRY.minLaneHeight);
    for (const item of items) {
      const offset = GEOMETRY.firstLead + (item.box.tier - 1) * GEOMETRY.tier;
      item.box.y = item.box.side === 'up' ? markerY - offset - item.box.height : markerY + offset;
    }
    for (const event of laneEvents) event.markerY = markerY;
    for (const span of laneSpans) span.y = spansTop + span.row * GEOMETRY.spanRow;
    cursor = bottom;
    return { id: lane.id, label: lane.label, top, markerY, bottom };
  });

  // ---- Relationships ----------------------------------------------------------

  const labelBoxes = eventModels.map((event) => ({ x: event.box.x, y: event.box.y, width: event.box.width, height: event.box.height }));
  // Spans and their outside labels are obstacles too: a relationship label
  // dropped on a bar reads as the bar's own name.
  const spanBoxes = spanModels.map((span) => {
    const labelLeft = span.labelInside ? span.x0 : span.labelAnchor === 'end' ? span.labelX - span.labelWidth : span.labelX;
    const x = Math.min(span.x0, labelLeft);
    const right = span.labelInside ? span.x1 : Math.max(span.x1, labelLeft + span.labelWidth);
    return { x, y: span.y, width: right - x, height: span.height };
  });
  const markerBoxes = eventModels.map((event) => ({ x: event.x - 9, y: event.markerY - 9, width: 18, height: 18 }));
  const placedRelationshipLabels = [];
  const relationshipModels = relationships.map((relationship, index) => {
    const from = endpoints.get(relationship.from);
    const to = endpoints.get(relationship.to);
    // A span leaves from its end and is arrived at from its start: "the
    // outage ended, then the fix shipped" reads in the direction of time.
    const anchor = (item, role) => (item.x0 !== undefined
      ? { x: role === 'source' ? item.x1 : item.x0, y: item.y + item.height / 2, radius: 2 }
      : { x: item.x, y: item.markerY, radius: 9 });
    const a = anchor(from, 'source');
    const b = anchor(to, 'target');
    // Orthogonal, like every other relationship Mirofy draws: out of the
    // marker vertically, along a corridor, and down (or up) into the target.
    // The corridor is the edge of the TARGET's lane facing the source -- the
    // strip between lane separator and first label tier, which no label
    // occupies -- or, inside one lane, the strip above its top tier.
    const r1 = (value) => Math.round(value * 10) / 10;
    let raw;
    if (Math.abs(a.y - b.y) < 1) {
      const corridor = laneModels[from.laneIndex].top + 6;
      raw = [[a.x, a.y - a.radius], [a.x, corridor], [b.x, corridor], [b.x, b.y - b.radius - 1]];
    } else {
      const v = b.y > a.y ? 1 : -1;
      const lane = laneModels[to.laneIndex];
      const corridor = v > 0 ? lane.top + 5 : lane.bottom - 5;
      raw = Math.abs(b.x - a.x) < 1
        ? [[a.x, a.y + v * a.radius], [b.x, b.y - v * (b.radius + 1)]]
        : [[a.x, a.y + v * a.radius], [a.x, corridor], [b.x, corridor], [b.x, b.y - v * (b.radius + 1)]];
    }
    // A route that leaves or reaches a marker through that event's own label
    // stops at the label's edge instead: the label is drawn over the route, so
    // an arrowhead under it would be hidden, and the arrow would read as
    // pointing at nothing.
    const clipAtLabel = (item, point, towards) => {
      if (!item.box) return point;
      const { box } = item;
      const goingUp = towards[1] < point[1];
      // The edge facing the corridor, where the route first meets the label.
      if (goingUp && box.side === 'up') return [point[0], box.y - 2];
      if (!goingUp && box.side === 'down') return [point[0], box.y + box.height + 2];
      return point;
    };
    if (raw.length > 1) {
      raw[0] = clipAtLabel(from, raw[0], raw[1]);
      raw[raw.length - 1] = clipAtLabel(to, raw[raw.length - 1], raw[raw.length - 2]);
    }
    const points = raw.map(([x, y]) => [r1(x), r1(y)]);
    const d = roundedPath(points, 8);
    // Where a label may sit: along the corridor run, nearest its middle first.
    const along = points.length === 4
      ? (t) => [points[1][0] + (points[2][0] - points[1][0]) * t, points[1][1]]
      : (t) => [points[0][0], points[0][1] + (points[1][1] - points[0][1]) * t];

    let labelBox = null;
    if (relationship.label) {
      const boxWidth = textWidth(relationship.label, 8) + 12;
      const overlapArea = (box) => [...labelBoxes, ...markerBoxes, ...spanBoxes, ...placedRelationshipLabels].reduce((sum, other) => {
        const ox = Math.min(box.x + box.width, other.x + other.width) - Math.max(box.x, other.x);
        const oy = Math.min(box.y + box.height, other.y + other.height) - Math.max(box.y, other.y);
        return sum + (ox > 0 && oy > 0 ? ox * oy : 0);
      }, 0);
      let best = null;
      for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
        const [cx, cy] = along(t);
        const box = { x: cx - boxWidth / 2, y: cy - 7, width: boxWidth, height: 14 };
        const area = overlapArea(box);
        if (!best || area < best.area) best = { box, area };
        if (area === 0) break;
      }
      labelBox = best.box;
      placedRelationshipLabels.push(labelBox);
    }
    return { ...relationship, index, d, points, labelBox };
  });

  const lastBottom = laneModels[laneModels.length - 1].bottom;
  const axisY = lastBottom + 10;
  const axisBottom = axisY + (ticks.some((tick) => tick.context) ? 36 : 24);
  const height = Math.ceil(axisBottom + legendHeight(width));

  return {
    problems,
    layout: {
      mode,
      empty,
      width,
      height,
      plotLeft,
      plotRight,
      laneLabelWidth: GEOMETRY.laneLabelWidth,
      unit,
      ticks,
      breaks: scale.breaks,
      axisY,
      axisBottom,
      lanes: laneModels,
      events: eventModels,
      spans: spanModels,
      relationships: relationshipModels,
    },
  };
}
