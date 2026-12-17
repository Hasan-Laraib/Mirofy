import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, renderDefinitions, renderSemanticSigil } from '../shared/utils.mjs';
import { animateAttr, focusEdgeAttrs, focusNodeAttrs, focusNodeTitle, loadDiagram, writeDiagram, svgAccessibleText, svgRootAttrs } from '../shared/cli.mjs';
import { resolveProvenance } from '../shared/evidence-provenance.mjs';
import { throwDiagnosticError, throwDiagnosticProblems } from '../shared/diagnostics.mjs';
import { legendFootprint, relationshipLegendObstacles, resolveLegend, renderLegend as renderResolvedLegend } from '../shared/legend.mjs';
import { fittedNodeFontSize } from '../shared/text-fit.mjs';
import { translateCount, translateMessage as i18nText } from '../shared/i18n.mjs';
import { ERD_METRICS as M, erdGlyphBoxes, erdTextWidth, layoutErd } from '../shared/erd-layout.mjs';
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
  segmentIntersectsRect,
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
const { model, cards, routes, contentBottom, labels, unplaced } = preflight;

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

function pathFor(relation) {
  const index = relations.indexOf(relation);
  return routes.get(index) ?? null;
}

/** The label boxes the layout placed, in the shape the shared gates read. */
function labelRects() {
  return [...labels.entries()].map(([index, rect]) => ({
    ...rect, relation: relations[index], relationIndex: index, label: relations[index].label,
  }));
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
  if (unplaced.length) {
    // The layout already tried every spot along each route; what remains is
    // a schema too dense for every label to have one. Say what to do.
    const names = unplaced.map((index) => `"${relations[index].label}" (${relations[index].id})`).join(', ');
    problems.push(`[erd/label-no-room] ${unplaced.length} relationship label(s) have no clear spot on their route: ${names}. `
      + `This schema has ${cards.size} entities and ${labels.size + unplaced.length} labelled relationships; `
      + 'drop the label from relationships whose meaning the key already says, or split the schema into several diagrams.');
  }
  const rects = labelRects();
  // A label's mask must never erase a crow's foot: the glyph IS the
  // relationship's meaning, and the label only names it.
  for (const glyph of erdGlyphBoxes(routes)) {
    for (const rect of rects) {
      if (rectsOverlap(rect, glyph, 0)) {
        problems.push(`[erd/label-covers-notation] Label "${rect.label}" covers the cardinality glyph of relationship "${relations[glyph.index].id}" — this is a layout defect: report it with the document.`);
      }
    }
  }
  // And it must sit on, or right beside, its own route.
  for (const rect of rects) {
    const points = routes.get(rect.relationIndex).points;
    const near = points.slice(1).some((point, k) => segmentIntersectsRect({ start: points[k], end: point }, rect, 3));
    if (!near) problems.push(`[erd/label-detached] Label "${rect.label}" is not beside its own route — this is a layout defect: report it with the document.`);
  }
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

/**
 * What a screen reader says for one row: the badges are drawn as two-letter
 * abbreviations, which read aloud as noise, so they are spelled out here.
 */
function rowName(column) {
  const facts = [column.name, column.type];
  if (column.pk) facts.push(i18nText(locale, 'node.erd.row.primaryKey'));
  if (column.fk) facts.push(i18nText(locale, 'node.erd.row.references', { target: `${column.fk.entity}.${column.fk.column}` }));
  if (column.unique) facts.push(i18nText(locale, 'node.erd.row.unique'));
  if (column.nullable) facts.push(i18nText(locale, 'node.erd.row.nullable'));
  return facts.join(', ');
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
            <title>${esc(rowName(column))}</title>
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
  // Spoken and hovered: the same notation words the legend uses, in the
  // document's language, with the joining columns named.
  const describe = i18nText(locale, 'edge.erd.describe', {
    from: `${from.label}${fromColumn ? `.${fromColumn}` : ''}`,
    fromEnd: i18nText(locale, `legend.erd.${r.fromEnd}`),
    to: `${to.label}${toColumn ? `.${toColumn}` : ''}`,
    toEnd: i18nText(locale, `legend.erd.${r.toEnd}`),
  }) + (rel.label ? ` · ${rel.label}` : '');
  const rows = [
    r.fromRow >= 0 ? ` data-erd-from-row="${r.fromRow}"` : '',
    r.toRow >= 0 ? ` data-erd-to-row="${r.toRow}"` : '',
  ].join('');
  return {
    path: `        <path ${attrs} data-composition-points="${routePointsValue(points)}" d="${roundedPath(points, 6)}" class="a-default"${animateAttr(erd.meta, 'edge', r.index)} stroke-width="1.3"><title>${esc(describe)}</title></path>`,
    ends: `        <g ${attrs} data-erd-from-end="${r.fromEnd}" data-erd-to-end="${r.toEnd}"${rows}>
          <title>${esc(describe)}</title>
          ${glyph(r.fromEnd, start[0], start[1], fromDir, r.fromFanned ? 4 : 5)}
          ${glyph(r.toEnd, end[0], end[1], toDir, r.toFanned ? 4 : 5)}
        </g>`,
  };
}

function renderLabel(r) {
  const rel = r.rel;
  const rect = labels.get(r.index);
  if (!rel.label || !rect) return '';
  return `        <g data-detail="context" ${focusEdgeAttrs(rel.from, rel.to, rel.label, r.index, rel.id, resolveProvenance(rel))}>
          <rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="4" class="c-mask"/>
          <text x="${rect.lx}" y="${rect.ly}" class="t-muted" font-size="${M.relationLabelFont}" text-anchor="middle">${esc(rel.label)}</text>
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
      // A stub of route meeting the corner of a card, glyph on it: the
      // notation as it appears in the diagram. The card is a filled block,
      // not a line, so "exactly one" still reads as two bars, not three.
      const edgeX = entry.x + 26;
      const y = entry.baseline - 3.5;
      return `<path d="M ${entry.x} ${y} L ${edgeX} ${y}" class="a-default" stroke-width="1.3"/><rect x="${edgeX}" y="${y - 7}" width="6" height="14" rx="1.5" class="c-database" stroke-width="1"/>${glyph(entry.kind, edgeX, y, -1)}`;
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

// The document's gaps, shown beside the diagram: a schema reader records
// what it could not read, and a gap only the JSON holds is a gap only a tool
// would find.
const GAP_ITEMS_SHOWN = 12;
function gapCards() {
  const gaps = asArray(erd.gaps);
  if (!gaps.length) return [];
  const items = gaps.slice(0, GAP_ITEMS_SHOWN).map((gap) => `${gap.path} — ${gap.detail}`);
  if (gaps.length > GAP_ITEMS_SHOWN) items.push(i18nText(locale, 'tree.gaps.more', { count: gaps.length - GAP_ITEMS_SHOWN }));
  return [{ dot: 'amber', title: i18nText(locale, 'erd.gaps.title'), items }];
}

validate();
writeDiagram({
  outPath,
  template,
  diagramType: 'erd',
  meta: erd.meta,
  svg: renderSvg(),
  cards: [...asArray(erd.cards), ...gapCards()],
  sourceEvidence,
});
