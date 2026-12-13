// The timeline renderer: dated (or ordered) events and spans on a horizontal
// time axis, one band per lane.
//
// Everything here is DERIVED from the document. There is no authored
// geometry: an author says when a thing happened and what kind of thing it
// was, and the renderer decides where it goes. That is the whole point of the
// type -- a timeline whose author has to place every label by hand is a
// drawing, and it goes stale the first time an event is added.
//
// So the layout's job is to stay readable without help from 5 events to 60:
//   - the canvas widens with the number of events;
//   - the tick unit (minutes .. decades) is chosen from the range and the
//     room the tick labels need, never fixed;
//   - labels alternate above and below their marker, then stack outward, and
//     a stacked label is tied back to its marker by a leader line that no
//     other label covers;
//   - a long quiet stretch is cut out of the axis and marked as a break,
//     instead of squeezing everything else into a corner.
//
// Dates are formatted with Intl.DateTimeFormat in the document's locale and
// ALWAYS in UTC. A render that read the machine's time zone would draw a
// 23:30Z incident on a different day in Berlin than in CI, and the golden
// digests would be a function of where the build ran.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, renderDefinitions, textUnits } from '../shared/utils.mjs';
import { animateAttr, focusEdgeAttrs, focusNodeAttrs, focusNodeTitle, loadDiagram, writeDiagram, svgAccessibleText, svgRootAttrs } from '../shared/cli.mjs';
import { resolveProvenance } from '../shared/evidence-provenance.mjs';
import { throwDiagnosticError } from '../shared/diagnostics.mjs';
import { legendFootprint, resolveLegend, renderLegend as renderResolvedLegend } from '../shared/legend.mjs';
import { fittedNodeFontSize } from '../shared/text-fit.mjs';
import { resolveLocale, translateMessage as i18nText } from '../shared/i18n.mjs';
import { arrowClassMap, variantAccent } from '../shared/geometry.mjs';
import { layoutTimeline, EVENT_KINDS, CLUSTER_GEOMETRY } from './layout.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { diagram: timeline, template, outPath, sourceEvidence } = loadDiagram({
  rendererDir: __dirname,
  diagramType: 'timeline',
  defaultExample: 'product-releases.timeline.json',
});

const locale = resolveLocale(timeline.meta?.locale);
const text = (key, values) => i18nText(locale, key, values);

// Validation and layout live in layout.mjs so they can be tested as a pure
// function; this file only turns the result into SVG.
const LEGEND_CATALOG = [...EVENT_KINDS, 'phase']
  .map((kind) => ({ kind, label: text(`legend.timeline.${kind}`) }));

function legendEntries() {
  const present = new Set([
    ...(Array.isArray(timeline.events) ? timeline.events : []).map((event) => event.kind),
    ...(Array.isArray(timeline.spans) ? timeline.spans : []).map((span) => span.kind ?? 'phase'),
  ]);
  return resolveLegend(timeline.meta?.legend, LEGEND_CATALOG, present);
}

// The canvas reserves exactly the rows the legend will take, measured by the
// same footprint the legend renderer uses, so the two cannot disagree.
const result = layoutTimeline(timeline, {
  locale,
  text,
  legendHeight: (width) => {
    const entries = legendEntries();
    return entries.length ? 60 + legendFootprint(entries, { width: width - 80 }).extraHeight : 16;
  },
});
if (result.problems.length) {
  throwDiagnosticError(`Timeline validation failed:\n- ${result.problems.map((problem) => problem.message).join('\n- ')}`,
    result.problems.map((problem) => ({
      code: problem.code,
      severity: 'error',
      message: problem.message,
      subject: { diagramType: 'timeline', path: problem.path },
      evidence: problem.evidence ?? {},
      supportedFixes: problem.fixes ?? [],
    })));
}
const layout = result.layout;

// Kind -> the palette's semantic classes. Colour says what a thing IS (the
// README's design rule), so each kind borrows the node kind whose meaning it
// shares: an incident is the security/failure red, a release is the
// shipped-and-running green, a milestone the terminal-success violet, a change
// the start cyan. A note is the neutral slate -- and deliberately the SOLID
// one (c-module), because the dashed c-external stroke already means "outside
// the system" everywhere else.
const FILL = {
  milestone: 'c-database',
  release: 'c-backend',
  incident: 'c-security',
  change: 'c-frontend',
  note: 'c-module',
  phase: 'c-module',
};
const LEADER = {
  milestone: 't-database',
  release: 't-backend',
  incident: 't-security',
  change: 't-frontend',
  note: 't-module',
  phase: 't-module',
};

const r = (value) => Math.round(value * 10) / 10;

/**
 * A kind's marker, centred on (cx, cy). The shape carries the kind as well as
 * the colour does, so the okabe-ito preset, a greyscale print and a reader who
 * cannot tell red from green all still read it.
 */
function markerShape(kind, cx, cy, scale = 1, extra = '') {
  const s = (value) => r(value * scale);
  const cls = FILL[kind] ?? FILL.note;
  switch (kind) {
    case 'milestone': {
      const d = `M ${r(cx)} ${r(cy - s(8))} L ${r(cx + s(8))} ${r(cy)} L ${r(cx)} ${r(cy + s(8))} L ${r(cx - s(8))} ${r(cy)} Z`;
      return `<path d="${d}" class="c-mask"/><path d="${d}" class="${cls}" stroke-width="1.6"${extra}/>`;
    }
    case 'release': {
      // A luggage tag pointing back along the axis: "this version, from here".
      const d = `M ${r(cx - s(8))} ${r(cy)} L ${r(cx - s(3))} ${r(cy - s(6))} L ${r(cx + s(7))} ${r(cy - s(6))} `
        + `L ${r(cx + s(7))} ${r(cy + s(6))} L ${r(cx - s(3))} ${r(cy + s(6))} Z`;
      return `<path d="${d}" class="c-mask"/><path d="${d}" class="${cls}" stroke-width="1.6" stroke-linejoin="round"${extra}/>`
        + `<circle cx="${r(cx - s(2))}" cy="${r(cy)}" r="${s(1.6)}" class="t-backend"/>`;
    }
    case 'incident': {
      const d = `M ${r(cx)} ${r(cy - s(8.5))} L ${r(cx + s(9))} ${r(cy + s(7))} L ${r(cx - s(9))} ${r(cy + s(7))} Z`;
      return `<path d="${d}" class="c-mask"/><path d="${d}" class="${cls}" stroke-width="1.6" stroke-linejoin="round"${extra}/>`
        + `<rect x="${r(cx - s(0.9))}" y="${r(cy - s(3.6))}" width="${s(1.8)}" height="${s(5.6)}" rx="${s(0.9)}" class="t-security"/>`
        + `<circle cx="${r(cx)}" cy="${r(cy + s(4.4))}" r="${s(1)}" class="t-security"/>`;
    }
    case 'change':
      return `<circle cx="${r(cx)}" cy="${r(cy)}" r="${s(6)}" class="c-mask"/><circle cx="${r(cx)}" cy="${r(cy)}" r="${s(6)}" class="${cls}" stroke-width="1.6"${extra}/>`
        + `<circle cx="${r(cx)}" cy="${r(cy)}" r="${s(2)}" class="t-frontend"/>`;
    case 'phase': {
      const w = s(14);
      const h = s(8);
      return `<rect x="${r(cx - w / 2)}" y="${r(cy - h / 2)}" width="${w}" height="${h}" rx="${r(h / 2)}" class="${cls}" stroke-width="1.2"${extra}/>`;
    }
    case 'note':
    default: {
      // A page with its corner folded: an annotation, not an occurrence.
      const d = `M ${r(cx - s(6))} ${r(cy - s(7))} L ${r(cx + s(2.5))} ${r(cy - s(7))} L ${r(cx + s(6))} ${r(cy - s(3.5))} `
        + `L ${r(cx + s(6))} ${r(cy + s(7))} L ${r(cx - s(6))} ${r(cy + s(7))} Z`;
      return `<path d="${d}" class="c-mask"/><path d="${d}" class="${cls}" stroke-width="1.5" stroke-linejoin="round"${extra}/>`
        + `<path d="M ${r(cx - s(3))} ${r(cy)} L ${r(cx + s(3))} ${r(cy)} M ${r(cx - s(3))} ${r(cy + s(3))} L ${r(cx + s(1.5))} ${r(cy + s(3))}" class="a-default" stroke-width="${s(1.1)}"/>`;
    }
  }
}

function renderLanes() {
  const parts = [];
  for (const [index, lane] of layout.lanes.entries()) {
    if (index > 0) {
      parts.push(`        <path d="M 24 ${r(lane.top)} L ${r(layout.width - 24)} ${r(lane.top)}" class="a-default" stroke-width="0.8" stroke-dasharray="3,8"/>`);
    }
    if (lane.label) {
      const size = fittedNodeFontSize(lane.label, layout.laneLabelWidth, 11, 8);
      parts.push(`        <text x="32" y="${r(lane.markerY + 4)}" class="t-muted" font-size="${size}" font-weight="650">${esc(lane.label)}</text>`);
    }
    // The lane's own axis: where its markers sit.
    parts.push(`        <path d="M ${r(layout.plotLeft)} ${r(lane.markerY)} L ${r(layout.plotRight)} ${r(lane.markerY)}" class="a-default" stroke-width="0.9" stroke-dasharray="1,5" stroke-linecap="round"/>`);
  }
  return parts.join('\n');
}

function renderGrid() {
  const top = layout.lanes[0]?.top ?? layout.axisY;
  const parts = layout.ticks.map((tick) => (
    `        <path d="M ${r(tick.x)} ${r(top + 6)} L ${r(tick.x)} ${r(layout.axisY)}" class="c-grid" stroke-width="1"/>`
  ));
  for (const gap of layout.breaks) {
    parts.push(`        <path d="M ${r(gap.x)} ${r(top + 6)} L ${r(gap.x)} ${r(layout.axisY - 8)}" class="a-default" stroke-width="0.8" stroke-dasharray="2,4"/>`);
  }
  return parts.join('\n');
}

function renderAxis() {
  const y = r(layout.axisY);
  const parts = [];
  // The axis line, cut where a break removes a quiet stretch.
  let from = layout.plotLeft;
  for (const gap of layout.breaks) {
    parts.push(`        <path d="M ${r(from)} ${y} L ${r(gap.x - 7)} ${y}" class="a-default" stroke-width="1.2"/>`);
    from = gap.x + 7;
  }
  parts.push(`        <path d="M ${r(from)} ${y} L ${r(layout.plotRight)} ${y}" class="a-default" stroke-width="1.2"/>`);
  for (const gap of layout.breaks) {
    parts.push(`        <g aria-hidden="true">`
      + `<path d="M ${r(gap.x - 9)} ${r(layout.axisY + 6)} L ${r(gap.x - 3)} ${r(layout.axisY - 6)} M ${r(gap.x + 3)} ${r(layout.axisY + 6)} L ${r(gap.x + 9)} ${r(layout.axisY - 6)}" class="a-default" stroke-width="1.4"/>`
      + `</g>`);
  }
  for (const tick of layout.ticks) {
    parts.push(`        <path d="M ${r(tick.x)} ${y} L ${r(tick.x)} ${r(layout.axisY + 5)}" class="a-default" stroke-width="1.2"/>`);
    parts.push(`        <text x="${r(tick.x)}" y="${r(layout.axisY + 18)}" class="t-muted" font-size="9.5" text-anchor="middle">${esc(tick.label)}</text>`);
    if (tick.context) {
      parts.push(`        <text x="${r(tick.x)}" y="${r(layout.axisY + 31)}" class="t-muted" font-size="9" font-weight="650" text-anchor="middle">${esc(tick.context)}</text>`);
    }
  }
  if (layout.empty) {
    const cx = r((layout.plotLeft + layout.plotRight) / 2);
    parts.push(`        <text x="${cx}" y="${r((layout.lanes[0]?.markerY ?? layout.axisY) - 14)}" class="t-muted" font-size="11" text-anchor="middle">${esc(text('timeline.empty'))}</text>`);
  }
  return parts.join('\n');
}

function spanPassport(span) {
  return {
    kind: span.kind,
    kindName: text(`viewer.kind.${span.kind}`),
    sublabel: span.rangeText,
    context: span.laneLabel || text('node.context.timeline.span'),
    tag: span.detail,
    provenance: resolveProvenance(span),
  };
}

// A span's kind is told by a glyph beside its name as well as by colour: two
// bars a red/green-blind reader cannot tell apart are an outage and a release
// window. A phase -- the plain, default span -- has none.
function spanGlyph(span, cx, cy) {
  return span.kind === 'phase' ? '' : `<g aria-hidden="true">${markerShape(span.kind, cx, cy, 0.58)}</g>`;
}

function renderSpan(span, index) {
  const passport = spanPassport(span);
  const fill = FILL[span.kind] ?? FILL.phase;
  const labelClass = 't-primary';
  const glyph = span.kind === 'phase' ? 0 : 12;
  const baseline = r(span.y + span.height / 2 + 3.4);
  const mid = span.y + span.height / 2;
  let label;
  if (span.labelInside) {
    label = spanGlyph(span, span.x0 + 10, mid)
      + `<text x="${r(span.x0 + 8 + glyph)}" y="${baseline}" class="${labelClass}" font-size="9.5" font-weight="600" data-node-label="">${esc(span.label)}</text>`;
  } else {
    const left = span.labelAnchor === 'start' ? span.labelX : span.labelX - span.labelWidth;
    label = `<rect x="${r(left - 2)}" y="${r(span.y + 1)}" width="${r(span.labelWidth + 4)}" height="${span.height - 2}" rx="3" class="c-mask"/>`
      + spanGlyph(span, left + 5, mid)
      + `<text x="${r(left + glyph)}" y="${baseline}" class="${labelClass}" font-size="9.5" font-weight="600" data-node-label="">${esc(span.label)}</text>`;
  }
  return `        <g ${focusNodeAttrs(span.id, span.label, passport, locale)}>
          ${focusNodeTitle(span.label, passport)}
          <rect x="${r(span.x0)}" y="${r(span.y)}" width="${r(span.x1 - span.x0)}" height="${span.height}" rx="${span.height / 2}" class="c-mask"/>
          <rect x="${r(span.x0)}" y="${r(span.y)}" width="${r(span.x1 - span.x0)}" height="${span.height}" rx="${span.height / 2}" class="${fill}" stroke-width="1.3"${animateAttr(timeline.meta, 'node', index)}/>
          ${label}
        </g>`;
}

function eventPassport(event) {
  const tag = [event.detail, event.commit ? text('timeline.commit', { sha: event.commit.slice(0, 7) }) : null]
    .filter(Boolean).join(' · ');
  return {
    kind: event.kind,
    kindName: text(`viewer.kind.${event.kind}`),
    citation: event.commit ? text('timeline.commit', { sha: event.commit.slice(0, 7) }) : undefined,
    sublabel: event.dateText,
    context: event.laneLabel || text('node.context.timeline'),
    tag: tag || undefined,
    provenance: resolveProvenance(event),
  };
}

// Leaders get a layer of their own, under every label. Inside each event's
// group they were painted over the labels of events drawn before it, striking
// through their text wherever a dense cluster forced a leader past a
// neighbour.
function renderLeader(event) {
  if (event.cluster && event.cluster.index > 0) return '';
  const { box } = event;
  const up = box.side === 'up';
  const from = up ? event.markerY - 9 : event.markerY + 9;
  const to = up ? box.y + box.height : box.y;
  return `        <path d="M ${r(event.x)} ${r(from)} L ${r(event.x)} ${r(to)}" class="a-default" stroke-width="0.9"/>`;
}

// Events whose markers would land on top of each other share one marker, with
// a count, and one box listing them row by row. Each event is still its own
// focusable node -- its row -- so search, tracing, views and evidence reach it.
function renderClusterFrame(event) {
  const { box, cluster } = event;
  const up = box.side === 'up';
  const labels = cluster.members.map((member) => member.label);
  const name = text('timeline.cluster', { count: cluster.count, date: event.dateText, labels: labels.join('; ') });
  const badgeX = event.x + 12;
  const badgeY = event.markerY - 7;
  return `        <g aria-hidden="true">
          <rect x="${r(box.x)}" y="${r(box.y)}" width="${r(box.width)}" height="${r(box.height)}" rx="4" class="c-mask"/>
          <rect x="${r(box.x)}" y="${r(up ? box.y + box.height - 2 : box.y)}" width="${r(box.width)}" height="2" rx="1" class="${LEADER[event.kind] ?? LEADER.note}"/>
          <text data-detail="context" x="${r(box.x + 8)}" y="${r(box.y + (up ? 12 : 14))}" class="t-muted" font-size="8.5">${esc(event.dateText)}</text>
        </g>
        <g role="img" aria-label="${esc(name)}">
          <title>${esc(name)}</title>
          <g${animateAttr(timeline.meta, 'node', event.step)}>${markerShape(event.kind, event.x, event.markerY)}</g>
          <circle cx="${r(badgeX)}" cy="${r(badgeY)}" r="6.5" class="c-mask"/>
          <circle cx="${r(badgeX)}" cy="${r(badgeY)}" r="6.5" class="${FILL[event.kind] ?? FILL.note}" stroke-width="1.2"/>
          <text x="${r(badgeX)}" y="${r(badgeY + 3)}" class="t-primary" font-size="8" font-weight="700" text-anchor="middle">${cluster.count}</text>
        </g>`;
}

function renderClusterRow(event) {
  const passport = eventPassport(event);
  const { box, cluster } = event;
  const column = Math.floor(cluster.index / cluster.rows);
  const row = cluster.index % cluster.rows;
  const left = box.x + 6 + column * cluster.columnWidth;
  const top = box.y + CLUSTER_GEOMETRY.header + row * CLUSTER_GEOMETRY.row;
  const frame = cluster.index === 0 ? `${renderClusterFrame(event)}
` : '';
  return `${frame}        <g ${focusNodeAttrs(event.id, event.label, passport, locale)}>
          ${focusNodeTitle(event.label, passport)}
          <rect x="${r(left - 2)}" y="${r(top - 1)}" width="${r(cluster.columnWidth - 4)}" height="${CLUSTER_GEOMETRY.row}" rx="2" class="c-mask"/>
          <g aria-hidden="true">${markerShape(event.kind, left + 5, top + CLUSTER_GEOMETRY.row / 2 - 0.5, 0.5)}</g>
          <text x="${r(left + 13)}" y="${r(top + 9.5)}" class="t-primary" font-size="${CLUSTER_GEOMETRY.size}" font-weight="600" data-node-label="">${esc(event.label)}</text>
        </g>`;
}

function renderEvent(event) {
  if (event.cluster) return renderClusterRow(event);
  const passport = eventPassport(event);
  const { box } = event;
  const up = box.side === 'up';
  return `        <g ${focusNodeAttrs(event.id, event.label, passport, locale)}>
          ${focusNodeTitle(event.label, passport)}
          <rect x="${r(box.x)}" y="${r(box.y)}" width="${r(box.width)}" height="${box.height}" rx="4" class="c-mask"/>
          <rect x="${r(box.x)}" y="${r(up ? box.y + box.height - 2 : box.y)}" width="${r(box.width)}" height="2" rx="1" class="${LEADER[event.kind] ?? LEADER.note}"/>
          <text x="${r(box.x + box.width / 2)}" y="${r(box.y + 13)}" class="t-primary" font-size="${event.labelSize}" font-weight="600" text-anchor="middle" data-node-label="">${esc(event.label)}</text>
          <text data-detail="context" x="${r(box.x + box.width / 2)}" y="${r(box.y + 24)}" class="t-muted" font-size="8.5" text-anchor="middle">${esc(event.dateText)}</text>
          <g${animateAttr(timeline.meta, 'node', event.step)}>${markerShape(event.kind, event.x, event.markerY)}</g>
        </g>`;
}

function renderRelationship(relationship) {
  const [cls, marker] = arrowClassMap[relationship.variant || 'default'] || arrowClassMap.default;
  return `        <path ${focusEdgeAttrs(relationship.from, relationship.to, relationship.label, relationship.index, relationship.id, resolveProvenance(relationship))} data-composition-points="${relationship.points.map(([x, y]) => `${r(x)},${r(y)}`).join(' ')}" d="${relationship.d}" class="${cls}"${animateAttr(timeline.meta, 'edge', relationship.index)} stroke-width="1.3" marker-end="url(#${marker})"/>`;
}

function renderRelationshipLabel(relationship) {
  if (!relationship.label || !relationship.labelBox) return '';
  const box = relationship.labelBox;
  return `        <g data-detail="context" ${focusEdgeAttrs(relationship.from, relationship.to, relationship.label, relationship.index, relationship.id, resolveProvenance(relationship))}>
          <rect x="${r(box.x)}" y="${r(box.y)}" width="${r(box.width)}" height="${box.height}" rx="4" class="c-mask"/>
          <text x="${r(box.x + box.width / 2)}" y="${r(box.y + 10.5)}" class="${variantAccent(relationship.variant)}" font-size="8" text-anchor="middle">${esc(relationship.label)}</text>
        </g>`;
}

function renderLegend() {
  const entries = legendEntries();
  return renderResolvedLegend({
    entries,
    locale: timeline.meta?.locale,
    layout: {
      x: 40,
      baselineY: layout.height - 22,
      width: layout.width - 80,
      minTitleY: layout.axisBottom + 6,
      unfit: timeline.meta?.legend === undefined ? 'hide' : 'error',
      diagramType: 'timeline',
    },
    renderSwatch: (entry) => markerShape(entry.kind, entry.x + 7, entry.baseline - 4, 0.72),
  });
}

function renderSvg() {
  return `      <svg viewBox="0 0 ${layout.width} ${layout.height}" ${svgRootAttrs(timeline.meta, 'timeline diagram')}>
${svgAccessibleText(timeline.meta, 'timeline')}
${renderDefinitions()}

        <!-- Background Grid -->
        <rect width="100%" height="100%" fill="url(#grid)" />

        <!-- Time grid -->
${renderGrid()}

        <!-- Lanes -->
${renderLanes()}

        <!-- Time axis -->
${renderAxis()}

        <!-- Relationships -->
${layout.relationships.map(renderRelationship).join('\n')}

        <!-- Spans: after the relationships, so a line passing a bar goes under it, never through its name -->
${layout.spans.map(renderSpan).join('\n')}

        <!-- Label leaders -->
        <g aria-hidden="true">
${layout.events.map(renderLeader).filter(Boolean).join('\n')}
        </g>

        <!-- Events -->
${layout.events.map(renderEvent).join('\n\n')}

        <!-- Relationship labels -->
${layout.relationships.map(renderRelationshipLabel).filter(Boolean).join('\n')}

        <!-- Legend -->
${renderLegend()}
      </svg>`;
}

writeDiagram({
  outPath,
  template,
  diagramType: 'timeline',
  meta: timeline.meta,
  svg: renderSvg(),
  cards: timeline.cards,
  sourceEvidence,
});
