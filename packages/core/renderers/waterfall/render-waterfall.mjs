import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, renderDefinitions, textUnits } from '../shared/utils.mjs';
import { animateAttr, focusEdgeAttrs, focusNodeAttrs, focusNodeTitle, loadDiagramWithBrandMarks, writeDiagram, svgAccessibleText, svgRootAttrs } from '../shared/cli.mjs';
import { resolveProvenance } from '../shared/evidence-provenance.mjs';
import { throwDiagnosticProblems } from '../shared/diagnostics.mjs';
import { legendFootprint, resolveLegend, renderLegend as renderResolvedLegend } from '../shared/legend.mjs';
import { componentFill, routePointsValue, asArray } from '../shared/geometry.mjs';
import { translateMessage as i18nText } from '../shared/i18n.mjs';
import {
  axisTicks,
  criticalPath,
  formatDuration,
  formatTick,
  overruns,
  spanKind,
  waterfallProblems,
  waterfallRows,
} from './waterfall-model.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { diagram: waterfall, template, outPath, sourceEvidence } = await loadDiagramWithBrandMarks({
  rendererDir: __dirname,
  diagramType: 'waterfall',
  defaultExample: 'checkout-request.waterfall.json',
});

const locale = waterfall.meta?.locale;
const unit = waterfall.unit;

// Refuse before measuring anything: every number below assumes a drawable
// trace (finite times, a parent for every `parent`, no loops).
const semanticProblems = waterfallProblems(waterfall);
if (semanticProblems.length) {
  throwDiagnosticProblems('Waterfall validation failed', semanticProblems, {
    subject: { diagramType: 'waterfall' },
  });
}

const services = new Map(asArray(waterfall.services).map((service) => [service.id, service]));
const rows = waterfallRows(waterfall);
const critical = new Set(criticalPath(waterfall));
const overrun = overruns(waterfall);
const spanCount = rows.length;

// Density steps rather than a formula. A 3-span trace with 12px rows looks
// like a table of crumbs, and a 200-span one with 30px rows is six screens
// tall; three fixed densities each keep a bar tall enough to hold its own
// duration label at the size it is drawn in.
const density = spanCount <= 40
  ? { rowH: 28, barH: 16, font: 11, durationFont: 9 }
  : spanCount <= 100
    ? { rowH: 22, barH: 12, font: 10, durationFont: 8 }
    : { rowH: 18, barH: 10, font: 9, durationFont: 8 };

const authoredViewBox = waterfall.meta?.viewBox || [960, 480];
const width = authoredViewBox[0];
const MARGIN_X = 32;
// Glyph advance per text unit per px of font. The shared text-fit factor, so a
// label measured here is measured the way every other renderer measures one.
const ADVANCE = 0.6;
const textWidth = (text, fontSize) => textUnits(text) * fontSize * ADVANCE;
const MIN_LABEL_FONT = 8;

// Indentation per depth, shrunk for deep traces so a 20-level call stack does
// not push its labels off the label column.
const maxDepth = rows.reduce((deepest, row) => Math.max(deepest, row.depth), 0);
const INDENT = maxDepth > 0 ? Math.max(6, Math.min(14, Math.floor(120 / maxDepth))) : 14;
const DOT = 8;
const DOT_GAP = 6;
// The status column between the labels and the timeline, where an error
// glyph sits so errors scan as one vertical column.
const STATUS_W = 16;

const labelStart = (depth) => MARGIN_X + depth * INDENT + DOT + DOT_GAP;
const labelColumnMax = Math.floor(width * 0.42);
const labelColumnMin = Math.min(180, labelColumnMax);
const requiredLabelColumn = rows.reduce((widest, row) => Math.max(
  widest,
  Math.ceil(labelStart(row.depth) - MARGIN_X + textWidth(row.span.label, density.font) + STATUS_W),
), 0);
const labelColumn = Math.max(labelColumnMin, Math.min(labelColumnMax, requiredLabelColumn));

/**
 * A label's font size: the density's size when it fits, shrunk toward the
 * legible minimum when it does not. Labels are the author's words and are
 * never truncated; one that cannot fit at the minimum is refused below.
 */
function labelFontSize(row) {
  const available = MARGIN_X + labelColumn - STATUS_W - labelStart(row.depth);
  const units = Math.max(1, textUnits(row.span.label));
  const fitted = Math.floor((available / (units * ADVANCE)) * 10) / 10;
  return Math.max(MIN_LABEL_FONT, Math.min(density.font, fitted));
}

const timelineX0 = MARGIN_X + labelColumn + 10;
const timelineX1 = width - MARGIN_X;
const timelineW = timelineX1 - timelineX0;

const spans = rows.map((row) => row.span);
const traceStart = Math.min(...spans.map((span) => span.start));
const traceEnd = Math.max(...spans.map((span) => span.end));
const axis = axisTicks(traceEnd - traceStart, Math.max(2, Math.min(10, Math.floor(timelineW / 90))));
const timeX = (value) => timelineX0 + ((value - traceStart) / axis.end) * timelineW;

const AXIS_LABEL_Y = 36;
const AXIS_Y = 46;
const ROWS_TOP = AXIS_Y + 8;
const rowTop = (rowIndex) => ROWS_TOP + rowIndex * density.rowH;
const rowsBottom = rowTop(spanCount);

const layoutProblems = [];
if (timelineW < 160) {
  layoutProblems.push(`The timeline is ${Math.round(timelineW)}px wide after the ${labelColumn}px label column — set meta.viewBox[0] to at least ${Math.ceil(width + 160 - timelineW)}.`);
}
for (const row of rows) {
  const available = MARGIN_X + labelColumn - STATUS_W - labelStart(row.depth);
  const needed = textWidth(row.span.label, MIN_LABEL_FONT);
  if (needed > available) {
    layoutProblems.push(`Span "${row.span.id}" label needs ~${Math.ceil(needed)}px at the ${MIN_LABEL_FONT}px legible minimum, but its row provides ${Math.floor(available)}px — shorten the label or widen meta.viewBox[0].`);
  }
}
if (layoutProblems.length) {
  throwDiagnosticProblems('Waterfall layout validation failed', layoutProblems, {
    subject: { diagramType: 'waterfall' },
  });
}

const rowIndexById = new Map(rows.map((row, rowIndex) => [row.span.id, rowIndex]));

function barGeometry(row, rowIndex) {
  const x = timeX(row.span.start);
  // A zero-length span (an instant event) still gets a visible mark.
  const barW = Math.max(2, timeX(row.span.end) - x);
  const top = rowTop(rowIndex);
  const y = top + (density.rowH - density.barH) / 2;
  return { x, y, width: barW, height: density.barH, midY: top + density.rowH / 2 };
}

/**
 * Where the duration label goes: inside the bar when it fits with padding,
 * else just right of the bar, else just left of it. Right before left because
 * the eye reads the bar first, then its number.
 */
function durationPlacement(bar, text) {
  const textW = textWidth(text, density.durationFont);
  if (textW + 10 <= bar.width) {
    return { x: bar.x + bar.width / 2, anchor: 'middle', inside: true };
  }
  if (bar.x + bar.width + 5 + textW <= width - 6) {
    return { x: bar.x + bar.width + 5, anchor: 'start', inside: false };
  }
  return { x: bar.x - 5, anchor: 'end', inside: false };
}

function spanTag(span) {
  const tags = [];
  if (critical.has(span.id)) tags.push(i18nText(locale, 'waterfall.span.critical'));
  if (span.status === 'error') tags.push(i18nText(locale, 'waterfall.span.error'));
  if (overrun.has(span.id)) {
    tags.push(i18nText(locale, 'waterfall.span.overrun', { overrun: formatDuration(span.end - overrun.get(span.id), unit) }));
  }
  return tags.join(' · ') || undefined;
}

function errorGlyph(cx, cy) {
  // A warning triangle: error is marked by SHAPE as well as colour, so it
  // survives greyscale print and every colour-vision type.
  const half = 5.5;
  return `<g data-waterfall-error="">
            <path d="M ${cx} ${cy - half} L ${cx + half} ${cy + half - 1} L ${cx - half} ${cy + half - 1} Z" class="t-security"/>
            <text x="${cx}" y="${cy + half - 2.2}" class="c-mask" font-size="7.5" font-weight="700" text-anchor="middle">!</text>
          </g>`;
}

function renderTreeGuides() {
  // Elbows from each parent's marker down to each child's, in the label
  // column, so nesting reads as structure and not only as indentation.
  const parts = [];
  for (const [rowIndex, row] of rows.entries()) {
    if (row.span.parent === undefined || !rowIndexById.has(row.span.parent)) continue;
    const parentRow = rowIndexById.get(row.span.parent);
    const parentDepth = rows[parentRow].depth;
    const x = MARGIN_X + parentDepth * INDENT + DOT / 2;
    const fromY = rowTop(parentRow) + density.rowH / 2 + DOT / 2;
    const toY = rowTop(rowIndex) + density.rowH / 2;
    const toX = MARGIN_X + row.depth * INDENT;
    parts.push(`        <path d="M ${x} ${fromY} L ${x} ${toY} L ${toX} ${toY}" class="a-default" stroke-width="0.8" fill="none"/>`);
  }
  return parts.join('\n');
}

function renderAxis() {
  const parts = [];
  for (const tick of axis.ticks) {
    const x = Math.round((timelineX0 + (tick / axis.end) * timelineW) * 100) / 100;
    parts.push(`        <path d="M ${x} ${AXIS_Y} L ${x} ${rowsBottom}" class="c-grid" stroke-width="0.8"/>`);
    // A label centred on the first or last tick would hang off the axis.
    const anchor = x - timelineX0 < 24 ? 'start' : timelineX1 - x < 24 ? 'end' : 'middle';
    parts.push(`        <text data-waterfall-tick="${tick}" x="${x}" y="${AXIS_LABEL_Y}" class="t-muted" font-size="9" text-anchor="${anchor}">${esc(formatTick(tick, unit, axis.end))}</text>`);
  }
  parts.push(`        <path d="M ${timelineX0} ${AXIS_Y} L ${timelineX1} ${AXIS_Y}" class="a-default" stroke-width="1"/>`);
  return parts.join('\n');
}

function renderSpan(row, rowIndex) {
  const { span } = row;
  const kind = spanKind(span, services);
  const fill = componentFill[kind] || 'c-external';
  const bar = barGeometry(row, rowIndex);
  const duration = formatDuration(span.end - span.start, unit);
  const offset = formatDuration(span.start - traceStart, unit);
  const isCritical = critical.has(span.id);
  const isError = span.status === 'error';
  const service = services.get(span.service);
  const passport = {
    kind,
    sublabel: i18nText(locale, 'waterfall.span.timing', { duration, offset }),
    context: service ? service.label : i18nText(locale, 'node.context.waterfall'),
    tag: spanTag(span),
    provenance: resolveProvenance(span),
  };
  const labelX = labelStart(row.depth);
  const labelY = bar.midY + density.font * 0.36;
  const dotX = MARGIN_X + row.depth * INDENT;
  const placement = durationPlacement(bar, duration);
  const parts = [
    `        <g ${focusNodeAttrs(span.id, span.label, passport, locale)}>`,
    `          ${focusNodeTitle(span.label, { ...passport, sublabel: duration, tag: [passport.tag, span.detail].filter(Boolean).join(' · ') || undefined })}`,
    `          <rect x="${dotX}" y="${bar.midY - DOT / 2}" width="${DOT}" height="${DOT}" rx="2" class="${fill}" stroke-width="1.2"/>`,
    `          <text data-node-label="" x="${labelX}" y="${labelY}" class="${isError ? 't-security' : 't-primary'}" font-size="${labelFontSize(row)}" font-weight="${isCritical ? 700 : 500}">${esc(span.label)}</text>`,
  ];
  if (isError) parts.push(`          ${errorGlyph(timelineX0 - STATUS_W / 2 - 2, bar.midY)}`);
  parts.push(
    `          <rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" rx="3" class="c-mask"/>`,
    `          <rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" rx="3" class="${fill}"${animateAttr(waterfall.meta, 'node', rowIndex)} stroke-width="1.2"/>`,
  );
  if (isError) {
    // A dashed outline in the security role over the service colour: the bar
    // keeps saying WHICH service failed while the outline says THAT it failed.
    parts.push(`          <rect data-waterfall-error-outline="" x="${bar.x - 1.5}" y="${bar.y - 1.5}" width="${bar.width + 3}" height="${bar.height + 3}" rx="4" class="a-security" stroke-width="1.4"/>`);
  }
  if (overrun.has(span.id)) {
    // The part of the bar after the parent's end gets a dotted outline, and
    // when the bar crosses that end a tick marks where the parent returned.
    // Shape, not colour: the bar keeps its service colour.
    const parentEndX = timeX(overrun.get(span.id));
    const tailX = Math.max(bar.x, parentEndX);
    const tailW = Math.max(2, bar.x + bar.width - tailX);
    parts.push(`          <rect data-waterfall-overrun="" x="${tailX - 2}" y="${bar.y - 2.5}" width="${tailW + 4}" height="${bar.height + 5}" rx="4" class="a-default" stroke-width="1.2" stroke-dasharray="1.5,2"/>`);
    if (parentEndX > bar.x) {
      // Above and below the bar, never across it: the duration label may sit there.
      parts.push(`          <path d="M ${parentEndX} ${bar.y - 5} L ${parentEndX} ${bar.y} M ${parentEndX} ${bar.y + bar.height} L ${parentEndX} ${bar.y + bar.height + 5}" class="a-default" stroke-width="1.4"/>`);
    }
  }
  if (isCritical) {
    parts.push(`          <path data-waterfall-critical="" d="M ${bar.x} ${bar.y + bar.height + 2.5} L ${bar.x + bar.width} ${bar.y + bar.height + 2.5}" class="a-emphasis" stroke-width="2.4" stroke-linecap="round"/>`);
  }
  parts.push(`          <text data-detail="context" data-waterfall-duration="${placement.inside ? 'inside' : 'beside'}" x="${placement.x}" y="${bar.midY + density.durationFont * 0.35}" class="${placement.inside ? 't-primary' : 't-muted'}" font-size="${density.durationFont}" text-anchor="${placement.anchor}">${esc(duration)}</text>`);
  parts.push('        </g>');
  return parts.join('\n');
}

function treeRelationships() {
  // Parent -> child, as focusable relationships: focusing a span lights its
  // parent and its children. Keyed by neither index nor id, because they are
  // not entries of the `links` array evidence is keyed to.
  const parts = [];
  for (const [rowIndex, row] of rows.entries()) {
    if (row.span.parent === undefined || !rowIndexById.has(row.span.parent)) continue;
    const parentRow = rowIndexById.get(row.span.parent);
    const parentBar = barGeometry(rows[parentRow], parentRow);
    const childBar = barGeometry(row, rowIndex);
    const x = Math.max(parentBar.x, childBar.x);
    parts.push(`        <g ${focusEdgeAttrs(row.span.parent, row.span.id, '', undefined, undefined, resolveProvenance(row.span))}>
          <path d="M ${x} ${parentBar.y + parentBar.height} L ${x} ${childBar.y}" class="c-grid" stroke-width="1" stroke-dasharray="1,2"/>
        </g>`);
  }
  return parts.join('\n');
}

function linkRoute(link) {
  const fromRow = rowIndexById.get(link.from);
  const toRow = rowIndexById.get(link.to);
  const from = barGeometry(rows[fromRow], fromRow);
  const to = barGeometry(rows[toRow], toRow);
  // Out of the source bar's END, from its bottom or top edge rather than its
  // side: the side is where the source's duration label sits.
  const startX = Math.round((from.x + from.width - 1) * 100) / 100;
  const down = toRow > fromRow;
  const startY = down ? from.y + from.height : from.y;
  const endX = to.x;
  // Orthogonal, like every relationship Mirofy draws: down (or up) to the
  // target's row, then into the target's start.
  if (endX - startX >= 12) {
    return [[startX, startY], [startX, to.midY], [endX, to.midY]];
  }
  // The target starts before (or barely after) the source ends: turn along
  // the row boundary next to the target and enter it from 10px to its left.
  const boundaryY = down ? rowTop(toRow) : rowTop(toRow + 1);
  const inX = Math.round((endX - 10) * 100) / 100;
  return [[startX, startY], [startX, boundaryY], [inX, boundaryY], [inX, to.midY], [endX, to.midY]];
}

function renderLink(link, index) {
  const points = linkRoute(link);
  const d = points.map(([x, y], pointIndex) => `${pointIndex === 0 ? 'M' : 'L'} ${x} ${y}`).join(' ');
  // The label is carried on the relationship (focus, passport, tooltip),
  // not drawn: between two rows of bars there is no gap a label fits in
  // without sitting on a duration.
  return `        <g ${focusEdgeAttrs(link.from, link.to, link.label, index, link.id, resolveProvenance(link))}>
          <path data-composition-edge-from="${esc(link.from)}" data-composition-edge-to="${esc(link.to)}"${link.id ? ` data-composition-edge-id="${esc(link.id)}"` : ''} data-composition-points="${routePointsValue(points)}" d="${d}" class="a-default"${animateAttr(waterfall.meta, 'edge', index)} stroke-width="1.2" stroke-dasharray="3,3" marker-end="url(#arrowhead)"/>
        </g>`;
}

const legendCatalog = [
  ...asArray(waterfall.services).map((service) => ({
    kind: `service-${service.id}`,
    service,
    swatchWidth: 14,
    swatchGap: 7,
    interactive: false,
    label: service.label,
  })),
  { kind: 'critical', swatchWidth: 24, swatchGap: 8, interactive: false, label: i18nText(locale, 'legend.waterfall.critical') },
  { kind: 'error', swatchWidth: 14, swatchGap: 7, interactive: false, label: i18nText(locale, 'legend.waterfall.error') },
  { kind: 'overrun', swatchWidth: 16, swatchGap: 7, interactive: false, label: i18nText(locale, 'legend.waterfall.overrun') },
  { kind: 'link', swatchWidth: 28, swatchGap: 8, interactive: false, label: i18nText(locale, 'legend.waterfall.link') },
];

const usedServices = new Set(spans.map((span) => span.service).filter(Boolean));
const presentKinds = new Set([
  ...[...usedServices].map((id) => `service-${id}`),
  ...(critical.size ? ['critical'] : []),
  ...(spans.some((span) => span.status === 'error') ? ['error'] : []),
  ...(overrun.size ? ['overrun'] : []),
  ...(asArray(waterfall.links).length ? ['link'] : []),
]);
const legendEntries = resolveLegend(waterfall.meta?.legend, legendCatalog, presentKinds);
const legendWidth = width - MARGIN_X * 2;
// The shared legend measures labels at 8px but draws them at 10px, which the
// 22px gap between entries absorbs for short labels. Service names are the
// author's and can be long, so the gap grows with the longest label instead
// of letting one entry's text run into the next entry's swatch.
const legendItemGap = Math.max(22, 8 + Math.ceil(legendEntries.reduce((longest, entry) => Math.max(longest, textUnits(entry.label)), 0) * 1.1));
const legendRows = legendFootprint(legendEntries, { width: legendWidth, itemGap: legendItemGap });
const legendBaseline = rowsBottom + 50 + legendRows.extraHeight;
// 56px under the legend, as the sequence renderer leaves: the viewer's
// navigation dock floats over the bottom of the stage, and in a right-to-left
// locale it sits on the legend's side.
const height = Math.max(authoredViewBox[1], legendEntries.length ? legendBaseline + 56 : rowsBottom + 40);

function legendSwatch(entry) {
  const y = entry.baseline;
  if (entry.service) {
    const fill = componentFill[entry.service.kind ?? 'external'] || 'c-external';
    return `<rect x="${entry.x}" y="${y - 9}" width="14" height="9" rx="2" class="${fill}" stroke-width="1.2"/>`;
  }
  if (entry.kind === 'critical') {
    return `<path d="M ${entry.x} ${y - 3} L ${entry.x + 24} ${y - 3}" class="a-emphasis" stroke-width="2.4" stroke-linecap="round"/>`;
  }
  if (entry.kind === 'error') {
    return errorGlyph(entry.x + 7, y - 4.5);
  }
  if (entry.kind === 'overrun') {
    return `<rect x="${entry.x + 2}" y="${y - 8}" width="12" height="6" rx="2" class="c-external" stroke-width="1"/><rect x="${entry.x}" y="${y - 10.5}" width="16" height="11" rx="3" class="a-default" stroke-width="1.2" stroke-dasharray="1.5,2"/>`;
  }
  return `<path d="M ${entry.x} ${y - 4} L ${entry.x + 26} ${y - 4}" class="a-default" stroke-width="1.2" stroke-dasharray="3,3"/>`;
}

function renderLegend() {
  return renderResolvedLegend({
    entries: legendEntries,
    locale,
    layout: {
      x: MARGIN_X,
      baselineY: legendBaseline,
      width: legendWidth,
      itemGap: legendItemGap,
      minTitleY: rowsBottom + 8,
      unfit: waterfall.meta?.legend === undefined ? 'hide' : 'error',
      diagramType: 'waterfall',
    },
    renderSwatch: legendSwatch,
  });
}

function renderSvg() {
  return `      <svg viewBox="0 0 ${width} ${height}" ${svgRootAttrs(waterfall.meta, 'waterfall diagram')}>
${svgAccessibleText(waterfall.meta, 'waterfall')}
${renderDefinitions()}

        <!-- Background Grid -->
        <rect width="100%" height="100%" fill="url(#grid)" />

        <!-- Time Axis -->
${renderAxis()}

        <!-- Nesting -->
${renderTreeGuides()}
${treeRelationships()}

        <!-- Spans -->
${rows.map(renderSpan).join('\n\n')}

        <!-- Links -->
${asArray(waterfall.links).map(renderLink).join('\n\n')}

        <!-- Legend -->
${renderLegend()}
      </svg>`;
}

writeDiagram({
  outPath,
  template,
  diagramType: 'waterfall',
  meta: waterfall.meta,
  svg: renderSvg(),
  cards: waterfall.cards,
  sourceEvidence,
});
