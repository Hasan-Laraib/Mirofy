import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, renderDefinitions, renderSemanticSigil } from '../shared/utils.mjs';
import { animateAttr, focusEdgeAttrs, focusNodeAttrs, focusNodeTitle, loadDiagram, writeDiagram, svgAccessibleText, svgRootAttrs } from '../shared/cli.mjs';
import { resolveProvenance } from '../shared/evidence-provenance.mjs';
import { throwDiagnosticError, throwDiagnosticProblems } from '../shared/diagnostics.mjs';
import { applyLabelPlacements } from '../shared/label-placement.mjs';
import { legendFootprint, relationshipLegendObstacles, resolveLegend, renderLegend as renderResolvedLegend } from '../shared/legend.mjs';
import { fittedNodeFontSize } from '../shared/text-fit.mjs';
import { translateCount, translateMessage as i18nText } from '../shared/i18n.mjs';
import { ERD_METRICS as M, erdLabelSize, erdTextWidth, layoutErd } from '../shared/erd-layout.mjs';
import {
  asArray,
  isFinitePoint,
  rectsOverlap,
  cleanEndpointSideProblems,
  cleanFlowProblems,
  cleanCrossingProblems,
  cleanAmbiguousCorridorProblems,
  cleanBorderRunProblems,
  cleanRouteRhythmProblems,
  cleanLabelRouteClearanceProblems,
  roundedPath,
  routePointsValue,
  labelPoint,
} from '../shared/geometry.mjs';

// The ERD renderer. Unlike the other five types there is no authored
// geometry to honour: entities carry columns, not coordinates, and
// shared/erd-layout.mjs derives the whole picture (layers by foreign-key
// direction, rows, channels, corridors). This file draws it and runs the same
// composition gates every renderer runs against the derived routes.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { diagram: erd, template, outPath, sourceEvidence } = loadDiagram({
  rendererDir: __dirname,
  diagramType: 'erd',
  defaultExample: 'saas-billing.erd.json',
});

const locale = erd.meta?.locale;

// A bad reference is reported before anything is measured: a layout drawn
// around a key that points nowhere would be a picture of a schema that does
// not exist.
const preflight = layoutErd(erd);
if (preflight.model.problems.length) {
  throwDiagnosticError(
    `ERD validation failed:\n- ${preflight.model.problems.map((p) => p.message).join('\n- ')}`,
    preflight.model.problems,
  );
}
const { model, cards, routes, contentBottom } = preflight;

const KINDS = ['frontend', 'backend', 'database', 'cloud', 'security', 'messagebus', 'module', 'external'];
const NOTATIONS = ['one', 'zero-or-one', 'zero-or-many'];
const LEGEND_CATALOG = [
  ...KINDS.map((kind) => ({ kind, label: i18nText(locale, `legend.architecture.${kind}`) })),
  // Notation entries explain the glyphs; there is nothing to filter by them,
  // so they are not interactive.
  ...NOTATIONS.map((kind) => ({ kind, label: i18nText(locale, `legend.erd.${kind}`), interactive: false, swatchWidth: 30 })),
];

const presentKinds = new Set([
  ...[...cards.values()].map((card) => card.kind),
  ...model.relationships.flatMap((r) => [r.fromEnd, r.toEnd]),
]);
const legendEntries = resolveLegend(erd.meta?.legend, LEGEND_CATALOG, presentKinds);
const width = Math.max(preflight.width, 560);
const legendWidth = width - 80;
const legendRows = legendEntries.length ? legendFootprint(legendEntries, { width: legendWidth }).rowCount : 0;
// Title (20) + rows (22 each) + breathing room; nothing when there is no legend.
const legendBand = legendRows ? 40 + legendRows * 22 : 0;
const height = Math.ceil(contentBottom + M.marginBottom + legendBand);

const relations = asArray(erd.relationships);
// The label solver writes its choice onto the relation it is given. Hand it a
// copy so the document itself is never edited by drawing it.
const labelState = new Map(model.relationships.map((r) => [r.index, {
  ...r.rel,
  labelSegment: routes.get(r.index).labelSegment,
}]));

function pathFor(relation) {
  const index = relations.indexOf(relation);
  return routes.get(index) ?? null;
}

function labelRects() {
  const rects = [];
  for (const r of model.relationships) {
    if (!r.rel.label) continue;
    const route = routes.get(r.index);
    const state = labelState.get(r.index);
    const [lx, ly] = labelPoint(state, route.points);
    const { width: w, height: h } = erdLabelSize(r.rel.label);
    rects.push({ relation: state, relationIndex: r.index, label: r.rel.label, x: lx - w / 2, y: ly - 11, width: w, height: h, lx, ly });
  }
  return rects;
}

function solveLabels() {
  const routesForSolver = model.relationships.map((r) => ({ key: String(r.index), points: routes.get(r.index).points }));
  applyLabelPlacements(labelRects(), cards.values(), { width, height }, routesForSolver);
}

function validate() {
  const problems = [];
  const endpointIds = new Set(cards.keys());
  for (const card of cards.values()) {
    if (!isFinitePoint(card.x, card.y, card.width, card.height)) {
      problems.push(`Entity "${card.id}" produced non-finite geometry.`);
    }
  }
  const sideOf = (relation, end) => pathFor(relation)?.[end === 'from' ? 'fromSide' : 'toSide'];
  problems.push(...cleanEndpointSideProblems({
    relations,
    endpointIds,
    pathFor,
    diagramType: 'erd',
    relationCollection: 'relationships',
    fromSideFor: (relation) => sideOf(relation, 'from'),
    toSideFor: (relation) => sideOf(relation, 'to'),
    routeHint: 'this route is derived, so this is a layout defect: report it with the document',
  }));
  problems.push(...cleanFlowProblems({
    relations,
    obstacles: cards.values(),
    pathFor,
    diagramType: 'erd',
    relationCollection: 'relationships',
    obstacleKind: 'entity',
    profile: erd.meta?.quality_profile,
    routeHint: 'ERD routes are derived from the schema, so this is a layout defect: report it with the document',
  }));
  problems.push(...cleanCrossingProblems({
    relations, endpointIds, pathFor, diagramType: 'erd', relationCollection: 'relationships', profile: erd.meta?.quality_profile,
    routeHint: 'reorder the entities or relationships, or drop quality_profile "showcase" for a schema this dense',
  }));
  problems.push(...cleanAmbiguousCorridorProblems({
    relations, endpointIds, pathFor, diagramType: 'erd', relationCollection: 'relationships', profile: erd.meta?.quality_profile,
    routeHint: 'reorder the entities or relationships so unrelated routes take separate channels',
  }));
  // Entity cards are endpoints, not containers: nothing here is a frame a
  // route could run along. The empty set keeps the gate wired for the day
  // ERD grows schema groupings.
  problems.push(...cleanBorderRunProblems({
    relations, endpointIds, frames: [], pathFor, diagramType: 'erd', relationCollection: 'relationships', profile: erd.meta?.quality_profile,
  }));
  problems.push(...cleanRouteRhythmProblems({
    relations, endpointIds, pathFor, diagramType: 'erd', relationCollection: 'relationships', profile: erd.meta?.quality_profile,
  }));
  const rects = labelRects();
  for (const rect of rects) {
    for (const card of cards.values()) {
      if (rectsOverlap(rect, card, -2)) problems.push(`Label "${rect.label}" overlaps entity "${card.id}" — shorten the label.`);
    }
  }
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      if (rectsOverlap(rects[i], rects[j], -2)) problems.push(`Labels "${rects[i].label}" and "${rects[j].label}" overlap — shorten one of them.`);
    }
  }
  problems.push(...cleanLabelRouteClearanceProblems({
    relations,
    labels: rects.map((rect) => ({ ...rect, relation: relations[rect.relationIndex] })),
    endpointIds,
    pathFor,
    diagramType: 'erd',
    relationCollection: 'relationships',
    profile: erd.meta?.quality_profile,
  }));
  if (problems.length) {
    throwDiagnosticProblems('ERD layout validation failed', problems, { subject: { diagramType: 'erd' } });
  }
}

// ---- drawing --------------------------------------------------------------

function headerPath(card) {
  const { x, y, width: w } = card;
  const r = 6;
  const h = M.headerH;
  return `M ${x} ${y + h} L ${x} ${y + r} Q ${x} ${y} ${x + r} ${y} L ${x + w - r} ${y} Q ${x + w} ${y} ${x + w} ${y + r} L ${x + w} ${y + h} Z`;
}

function columnTitle(card) {
  const lines = card.columns.map((column) => {
    const keys = column.badges.join(' ');
    const target = column.fk ? ` → ${column.fk.entity}.${column.fk.column}` : '';
    return `${column.name} ${column.type}${column.nullable ? '?' : ''}${keys ? ` ${keys}` : ''}${target}`;
  });
  return lines.join(', ');
}

function renderBadge(card, x, y, text) {
  return `<rect x="${x}" y="${y}" width="${M.badgeW}" height="${M.badgeH}" rx="2.5" class="c-${esc(card.kind)}" stroke-width="0.8"/>
            <text x="${x + M.badgeW / 2}" y="${y + 8.2}" class="t-${esc(card.kind)}" font-size="${M.badgeFont}" font-weight="700" text-anchor="middle">${text}</text>`;
}

function renderColumn(card, column) {
  const top = card.y + M.headerH + column.row * M.rowH;
  const baseline = top + M.rowH / 2 + 3.4;
  const parts = [];
  if (column.row > 0) {
    parts.push(`<path d="M ${card.x + 6} ${top} L ${card.x + card.width - 6} ${top}" class="c-grid" stroke-width="0.6"/>`);
  }
  column.badges.forEach((badge, k) => {
    parts.push(renderBadge(card, card.x + M.padX + k * (M.badgeW + M.badgeGap), top + (M.rowH - M.badgeH) / 2, badge));
  });
  const nameX = card.x + M.padX + card.gutterW;
  const typeText = `${column.type}${column.nullable ? '?' : ''}`;
  // The card was sized to fit at these sizes; the fit call is the backstop
  // for a face wider than the one measured, not the normal path.
  const nameRoom = card.width - 2 * M.padX - card.gutterW - M.nameTypeGap - erdTextWidth(typeText, M.typeFont);
  const nameFont = fittedNodeFontSize(column.name, nameRoom + 8, M.nameFont, 7);
  parts.push(`<text x="${nameX}" y="${baseline}" class="t-primary" font-size="${nameFont}"${column.pk ? ' font-weight="650"' : ''}>${esc(column.name)}</text>`);
  // Nullable is said quietly: italic and a trailing "?", in the muted text
  // colour, which still clears AA on every preset's card fill.
  parts.push(`<text x="${card.x + card.width - M.padX}" y="${baseline}" class="t-muted" font-size="${M.typeFont}" text-anchor="end"${column.nullable ? ' font-style="italic"' : ''}>${esc(typeText)}</text>`);
  return `<g data-erd-column="${esc(column.name)}" data-erd-row="${column.row}">
            ${parts.join('\n            ')}
          </g>`;
}

function renderEntity(card) {
  const passport = {
    kind: card.kind,
    sublabel: translateCount(locale, 'node.erd.columns', card.columns.length),
    context: i18nText(locale, 'node.context.erd'),
    provenance: resolveProvenance(card.raw),
  };
  const labelRoom = card.width - 2 * M.padX - M.sigilRoom;
  const labelFont = fittedNodeFontSize(card.label, labelRoom + 8, M.labelFont, 8);
  const step = [...model.relationships].filter((r) => r.to === card.id).length;
  return `        <g ${focusNodeAttrs(card.id, card.label, passport, locale)}>
          ${focusNodeTitle(card.label, { ...passport, tag: columnTitle(card) })}
          <rect x="${card.x}" y="${card.y}" width="${card.width}" height="${card.height}" rx="6" class="c-mask"/>
          <rect x="${card.x}" y="${card.y}" width="${card.width}" height="${card.height}" rx="6" class="c-${esc(card.kind)}"${animateAttr(erd.meta, 'node', step)} stroke-width="1.5"/>
          <path d="${headerPath(card)}" class="c-${esc(card.kind)}" stroke-width="1.1"/>
          ${renderSemanticSigil(card.kind, { x: card.x + card.width - 19, y: card.y + (M.headerH - 11) / 2 })}
          <text data-node-label="" x="${card.x + M.padX}" y="${card.y + M.headerH / 2 + 4}" class="t-primary" font-size="${labelFont}" font-weight="700">${esc(card.label)}</text>
          ${card.columns.map((column) => renderColumn(card, column)).join('\n          ')}
        </g>`;
}

/**
 * Crow's-foot glyph at one end of a route.
 *
 * `x0, y` is where the route meets the card; `dir` is +1 when the route
 * leaves rightwards. Drawn from the card outward: the "many" foot or the
 * "one" bar sits against the card, the optionality mark (a circle, or a
 * second bar for "exactly one") further out -- the conventional reading
 * order, entity first.
 */
function glyph(notation, x0, y, dir, h = 5) {
  const parts = [];
  const bar = (dx) => `<path d="M ${x0 + dir * dx} ${y - h} L ${x0 + dir * dx} ${y + h}" class="a-default" stroke-width="1.3"/>`;
  const ring = (dx) => `<circle cx="${x0 + dir * dx}" cy="${y}" r="3.6" class="c-mask"/><circle cx="${x0 + dir * dx}" cy="${y}" r="3.6" class="a-default" stroke-width="1.2"/>`;
  if (notation === 'one') {
    parts.push(bar(7), bar(12));
  } else if (notation === 'zero-or-one') {
    parts.push(bar(7), ring(17));
  } else {
    parts.push(`<path d="M ${x0} ${y - h - 0.5} L ${x0 + dir * 11} ${y} L ${x0} ${y + h + 0.5}" class="a-default" stroke-width="1.3"/>`, ring(17));
  }
  return parts.join('');
}

const NOTATION_TEXT = { one: '1', 'zero-or-one': '0..1', 'zero-or-many': '0..N' };

function renderRelationship(r) {
  const route = routes.get(r.index);
  const rel = r.rel;
  const attrs = focusEdgeAttrs(rel.from, rel.to, rel.label, r.index, rel.id, resolveProvenance(rel));
  const points = route.points;
  const start = points[0];
  const end = points[points.length - 1];
  const fromDir = route.fromSide === 'right' ? 1 : -1;
  const toDir = route.toSide === 'right' ? 1 : -1;
  const from = cards.get(rel.from);
  const to = cards.get(rel.to);
  const fromColumn = from.columns[r.fromRow]?.name;
  const toColumn = to.columns[r.toRow]?.name;
  const describe = `${from.label}${fromColumn ? `.${fromColumn}` : ''} (${NOTATION_TEXT[r.fromEnd]}) — ${to.label}${toColumn ? `.${toColumn}` : ''} (${NOTATION_TEXT[r.toEnd]})${rel.label ? `: ${rel.label}` : ''}`;
  const rows = [
    r.fromRow >= 0 ? ` data-erd-from-row="${r.fromRow}"` : '',
    r.toRow >= 0 ? ` data-erd-to-row="${r.toRow}"` : '',
  ].join('');
  return {
    path: `        <path ${attrs} data-composition-points="${routePointsValue(points)}" d="${roundedPath(points, 6)}" class="a-default"${animateAttr(erd.meta, 'edge', r.index)} stroke-width="1.3"/>`,
    ends: `        <g ${attrs} data-erd-from-end="${r.fromEnd}" data-erd-to-end="${r.toEnd}"${rows}>
          <title>${esc(describe)}</title>
          ${glyph(r.fromEnd, start[0], start[1], fromDir, r.fromFanned ? 4 : 5)}
          ${glyph(r.toEnd, end[0], end[1], toDir, r.toFanned ? 4 : 5)}
        </g>`,
  };
}

function renderLabel(r) {
  const rel = r.rel;
  if (!rel.label) return '';
  const route = routes.get(r.index);
  const [lx, ly] = labelPoint(labelState.get(r.index), route.points);
  const { width: w, height: h } = erdLabelSize(rel.label);
  return `        <g data-detail="context" ${focusEdgeAttrs(rel.from, rel.to, rel.label, r.index, rel.id, resolveProvenance(rel))}>
          <rect x="${lx - w / 2}" y="${ly - 11}" width="${w}" height="${h}" rx="4" class="c-mask"/>
          <text x="${lx}" y="${ly}" class="t-muted" font-size="${M.relationLabelFont}" text-anchor="middle">${esc(rel.label)}</text>
        </g>`;
}

function renderLegend() {
  if (!legendEntries.length) return '';
  return renderResolvedLegend({
    entries: legendEntries,
    locale,
    layout: {
      x: 40,
      baselineY: height - 20,
      width: legendWidth,
      minTitleY: contentBottom + 8,
      obstacles: relationshipLegendObstacles(relations, { pointsFor: (relation) => pathFor(relation)?.points ?? [] }),
      unfit: erd.meta?.legend === undefined ? 'hide' : 'error',
      diagramType: 'erd',
    },
    renderSwatch: (entry) => {
      if (!NOTATIONS.includes(entry.kind)) {
        return `<rect x="${entry.x}" y="${entry.baseline - 8}" width="14" height="9" rx="2" class="c-${entry.kind}" stroke-width="1"/>`;
      }
      // A stub of route meeting a card edge, glyph on it: the notation as it
      // appears in the diagram, not a re-drawing of it.
      const edgeX = entry.x + 26;
      const y = entry.baseline - 3.5;
      return `<path d="M ${entry.x} ${y} L ${edgeX} ${y}" class="a-default" stroke-width="1.3"/><path d="M ${edgeX} ${y - 7} L ${edgeX} ${y + 7}" class="c-database" stroke-width="1.5"/>${glyph(entry.kind, edgeX, y, -1)}`;
    },
  });
}

function renderSvg() {
  const drawn = model.relationships.map(renderRelationship);
  return `      <svg viewBox="0 0 ${width} ${height}" ${svgRootAttrs(erd.meta, 'erd diagram')}>
${svgAccessibleText(erd.meta, 'erd')}
${renderDefinitions()}

        <!-- Background Grid -->
        <rect width="100%" height="100%" fill="url(#grid)" />

        <!-- Relationship routes -->
${drawn.map((d) => d.path).join('\n')}

        <!-- Entities -->
${[...cards.values()].map(renderEntity).join('\n\n')}

        <!-- Cardinality (crow's foot) -->
${drawn.map((d) => d.ends).join('\n')}

        <!-- Relationship labels -->
${model.relationships.map(renderLabel).filter(Boolean).join('\n')}

        <!-- Legend -->
${renderLegend()}
      </svg>`;
}

solveLabels();
validate();
writeDiagram({
  outPath,
  template,
  diagramType: 'erd',
  meta: erd.meta,
  svg: renderSvg(),
  cards: erd.cards,
  sourceEvidence,
});
