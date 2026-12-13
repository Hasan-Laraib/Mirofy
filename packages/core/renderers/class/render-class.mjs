import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, renderDefinitions, renderSemanticSigil } from '../shared/utils.mjs';
import { animateAttr, focusEdgeAttrs, focusNodeAttrs, focusNodeTitle, loadDiagram, writeDiagram, svgAccessibleText, svgRootAttrs } from '../shared/cli.mjs';
import { resolveProvenance } from '../shared/evidence-provenance.mjs';
import { throwDiagnosticError, throwDiagnosticProblems } from '../shared/diagnostics.mjs';
import { legendFootprint, relationshipLegendObstacles, resolveLegend, renderLegend as renderResolvedLegend } from '../shared/legend.mjs';
import { fittedNodeFontSize } from '../shared/text-fit.mjs';
import { translateCount, translateMessage as i18nText } from '../shared/i18n.mjs';
import { CLASS_KIND_ROLE, CLASS_METRICS as M, classGlyphBoxes, layoutClass, memberText } from '../shared/class-layout.mjs';
import {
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

// The class-diagram renderer. Like the ERD there is no authored geometry:
// classes carry members, not coordinates, and shared/class-layout.mjs derives
// the picture (supertypes above subtypes, rows, channels, corridors). This
// file draws UML boxes and end notation on it and runs the same composition
// gates every renderer runs against the derived routes.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { diagram: doc, template, outPath, sourceEvidence } = loadDiagram({
  rendererDir: __dirname,
  diagramType: 'class',
  defaultExample: 'payments-domain.class.json',
});

const locale = doc.meta?.locale;

// Bad references and inheritance cycles are reported before anything is
// measured: a layout drawn around them would be a picture of a model that
// does not exist.
const laid = layoutClass(doc);
if (laid.model.problems.length) {
  throwDiagnosticError(
    `Class diagram validation failed:\n- ${laid.model.problems.map((p) => p.message).join('\n- ')}`,
    laid.model.problems,
  );
}
const { model, cards, routes, contentBottom, labels, cardinalities, unplaced } = laid;

const KINDS = ['class', 'interface', 'abstract', 'enum', 'external'];
const NOTATIONS = ['extends', 'implements', 'composition', 'aggregation', 'association', 'dependency'];
const ROLE_OF = CLASS_KIND_ROLE;
// Legend entries are keyed by palette role, the value each card's
// data-node-kind carries, so the viewer's legend filter finds the cards.
const LEGEND_CATALOG = [
  ...KINDS.map((kind) => ({ kind: ROLE_OF[kind], label: i18nText(locale, `legend.class.${kind}`) })),
  // Notation entries explain the line ends; there is nothing to filter by them.
  ...NOTATIONS.map((kind) => ({ kind, label: i18nText(locale, `legend.class.${kind}`), interactive: false, swatchWidth: 30 })),
];

const kindOf = (card) => (card.external ? 'external' : card.kind);
const presentKinds = new Set([...[...cards.values()].map((card) => card.role), ...model.relations.map((r) => r.kind)]);
const legendEntries = resolveLegend(doc.meta?.legend, LEGEND_CATALOG, presentKinds);
const width = Math.max(laid.width, 560);
const legendWidth = width - 80;
const legendRows = legendEntries.length ? legendFootprint(legendEntries, { width: legendWidth }).rowCount : 0;
const legendBand = legendRows ? 40 + legendRows * 22 : 0;
const height = Math.ceil(contentBottom + M.marginBottom + legendBand);

const relations = Array.isArray(doc.relations) ? doc.relations : [];
const pathFor = (relation) => routes.get(relations.indexOf(relation)) ?? null;

function labelRects() {
  return [...labels.entries()].map(([index, rect]) => ({
    ...rect, relation: relations[index], relationIndex: index, label: relations[index].label,
  }));
}

function validate() {
  const problems = [];
  const endpointIds = new Set(cards.keys());
  for (const card of cards.values()) {
    if (!isFinitePoint(card.x, card.y, card.width, card.height)) problems.push(`Class "${card.id}" produced non-finite geometry.`);
  }
  const sideOf = (relation, end) => pathFor(relation)?.[end === 'from' ? 'fromSide' : 'toSide'];
  const common = { relations, endpointIds, pathFor, diagramType: 'class', relationCollection: 'relations', profile: doc.meta?.quality_profile };
  problems.push(...cleanEndpointSideProblems({
    ...common,
    fromSideFor: (relation) => sideOf(relation, 'from'),
    toSideFor: (relation) => sideOf(relation, 'to'),
    routeHint: 'this route is derived, so this is a layout defect: report it with the document',
  }));
  problems.push(...cleanFlowProblems({
    ...common,
    obstacles: cards.values(),
    obstacleKind: 'class',
    routeHint: 'class routes are derived from the model, so this is a layout defect: report it with the document',
  }));
  problems.push(...cleanCrossingProblems({
    ...common, routeHint: 'reorder the classes or relations, or drop quality_profile "showcase" for a model this dense',
  }));
  problems.push(...cleanAmbiguousCorridorProblems({
    ...common, routeHint: 'reorder the classes or relations so unrelated routes take separate channels',
  }));
  // Class boxes are endpoints, not containers: no frame for a route to run along.
  problems.push(...cleanBorderRunProblems({ ...common, frames: [] }));
  problems.push(...cleanRouteRhythmProblems(common));
  if (unplaced.length) {
    const names = unplaced.map(({ index, text }) => `"${text}" (${relations[index].id})`).join(', ');
    problems.push(`[class/label-no-room] ${unplaced.length} relation label(s) or multiplicities have no clear spot beside their route: ${names}. `
      + `This model has ${cards.size} classes; drop labels whose meaning the end notation already says, or split the model into several diagrams.`);
  }
  const rects = labelRects();
  const texts = [...rects, ...cardinalities.map((c) => ({ ...c, label: c.text, relationIndex: c.index }))];
  // A label's mask must never erase an end glyph: the triangle or diamond IS
  // the relation's meaning, and the label only names it.
  for (const glyph of classGlyphBoxes(routes)) {
    for (const rect of texts) {
      if (rectsOverlap(rect, glyph, 0)) {
        problems.push(`[class/label-covers-notation] Label "${rect.label}" covers the end notation of relation "${relations[glyph.index].id}" — this is a layout defect: report it with the document.`);
      }
    }
  }
  for (const rect of texts) {
    const points = routes.get(rect.relationIndex).points;
    const near = points.slice(1).some((point, k) => segmentIntersectsRect({ start: points[k], end: point }, rect, 3));
    if (!near) problems.push(`[class/label-detached] Label "${rect.label}" is not beside its own route — this is a layout defect: report it with the document.`);
    for (const card of cards.values()) {
      if (rectsOverlap(rect, card, -2)) problems.push(`Label "${rect.label}" overlaps class "${card.id}" — shorten the label.`);
    }
  }
  for (let i = 0; i < texts.length; i += 1) {
    for (let j = i + 1; j < texts.length; j += 1) {
      if (rectsOverlap(texts[i], texts[j], -2)) problems.push(`Labels "${texts[i].label}" and "${texts[j].label}" overlap — shorten one of them.`);
    }
  }
  problems.push(...cleanLabelRouteClearanceProblems({
    ...common,
    labels: rects.map((rect) => ({ ...rect, relation: relations[rect.relationIndex] })),
  }));
  if (problems.length) throwDiagnosticProblems('Class diagram layout validation failed', problems, { subject: { diagramType: 'class' } });
}

// ---- drawing --------------------------------------------------------------

// In a class diagram the dash IS the notation: dashed means implements or
// dependency, or an external class. The viewer's provenance rule
// ([data-provenance="statically-derived"] { stroke-dasharray: 7 3 }) would
// dash every line and card read from code and erase that difference, so
// class elements set their dash inline, which outranks the stylesheet.
// Provenance still reaches the reader: data-provenance and the passport.
const dashStyle = (pattern) => `stroke-dasharray: ${pattern ?? 'none'}`;

/** What a screen reader says for one member row: glyphs spelled out. */
function memberName(member) {
  const words = [i18nText(locale, `node.class.${member.kind}`, {
    visibility: i18nText(locale, `node.class.visibility.${member.visibility}`),
    name: member.name,
  })];
  if (member.type) words.push(i18nText(locale, 'node.class.type', { type: member.type }));
  if (member.static) words.push(i18nText(locale, 'node.class.static'));
  if (member.abstract) words.push(i18nText(locale, 'node.class.abstract'));
  return words.join(', ');
}

function renderMember(card, member, top, row) {
  const text = memberText(member);
  const font = fittedNodeFontSize(text, card.width - 2 * M.padX + 8, M.memberFont, 7);
  const baseline = top + row * M.memberH + M.compartmentPad / 2 + 12;
  const style = [
    member.static ? ' text-decoration="underline"' : '',
    member.abstract ? ' font-style="italic"' : '',
  ].join('');
  return `<g data-class-member="${esc(member.kind)}" data-class-visibility="${esc(member.visibility)}">
            <title>${esc(memberName(member))}</title>
            <text x="${card.x + M.padX}" y="${baseline}" class="t-primary" font-size="${font}"${style}>${esc(text)}</text>
          </g>`;
}

function renderClass(card) {
  const role = card.role;
  const memberCount = card.fields.length + card.methods.length;
  const passport = {
    kind: role,
    sublabel: card.external ? i18nText(locale, 'node.class.external') : translateCount(locale, 'node.class.members', memberCount),
    context: i18nText(locale, 'node.context.class'),
    tag: card.stereotypeLine || undefined,
    provenance: resolveProvenance(card.raw),
  };
  const { x, y, width: w, height: h, headerH, fieldsH } = card;
  const labelFont = fittedNodeFontSize(card.label, w - 2 * M.padX - M.sigilRoom + 8, M.labelFont, 8);
  const centre = x + (w - M.sigilRoom + M.padX) / 2;
  const nameY = y + headerH - 11;
  const dashed = ` style="${dashStyle(card.external ? '5 3' : null)}"`;
  const parts = [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" class="c-mask"/>`,
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" class="c-${esc(role)}"${animateAttr(doc.meta, 'node', 0)} stroke-width="1.5"${dashed}/>`,
    renderSemanticSigil(role, { x: x + w - 19, y: y + 6 }),
  ];
  if (card.stereotypeLine) {
    parts.push(`<text x="${centre}" y="${y + 14}" class="t-muted" font-size="${M.stereotypeFont}" text-anchor="middle">${esc(card.stereotypeLine)}</text>`);
  }
  parts.push(`<text data-node-label="" x="${centre}" y="${nameY}" class="t-primary" font-size="${labelFont}" font-weight="700" text-anchor="middle"${card.kind === 'abstract' ? ' font-style="italic"' : ''}>${esc(card.label)}</text>`);
  if (!card.external) {
    const fieldsTop = y + headerH;
    const methodsTop = fieldsTop + fieldsH;
    parts.push(`<path d="M ${x} ${fieldsTop} L ${x + w} ${fieldsTop}" class="c-${esc(role)}" stroke-width="1"/>`);
    parts.push(`<path d="M ${x} ${methodsTop} L ${x + w} ${methodsTop}" class="c-${esc(role)}" stroke-width="1"/>`);
    parts.push(`<g data-class-compartment="fields">${card.fields.map((m, k) => renderMember(card, m, fieldsTop, k)).join('')}</g>`);
    parts.push(`<g data-class-compartment="methods">${card.methods.map((m, k) => renderMember(card, m, methodsTop, k)).join('')}</g>`);
  }
  return `        <g ${focusNodeAttrs(card.id, card.label, passport, locale)} data-class-kind="${esc(kindOf(card))}" style="${dashStyle(null)}">
          ${focusNodeTitle(card.label, passport)}
          ${parts.join('\n          ')}
        </g>`;
}

/**
 * The glyph at one end. `x, y` is where the route meets the card; `dir` is +1
 * when the route leaves downward (the end is on a card's bottom edge).
 */
function glyph(kind, x, y, dir) {
  const at = (d, dx = 0) => `${x + dx} ${y + dir * d}`;
  switch (kind) {
    case 'triangle':
      return `<path d="M ${at(0)} L ${at(14, -8)} L ${at(14, 8)} Z" class="c-mask"/><path d="M ${at(0)} L ${at(14, -8)} L ${at(14, 8)} Z" class="a-default" fill="none" stroke-width="1.3"/>`;
    case 'filled-diamond':
      return `<path d="M ${at(0)} L ${at(9, -6)} L ${at(18)} L ${at(9, 6)} Z" class="a-default" stroke-width="1.3" style="fill: var(--arrow)"/>`;
    case 'hollow-diamond':
      return `<path d="M ${at(0)} L ${at(9, -6)} L ${at(18)} L ${at(9, 6)} Z" class="c-mask"/><path d="M ${at(0)} L ${at(9, -6)} L ${at(18)} L ${at(9, 6)} Z" class="a-default" fill="none" stroke-width="1.3"/>`;
    case 'open-arrow':
      return `<path d="M ${at(11, -6)} L ${at(0)} L ${at(11, 6)}" class="a-default" fill="none" stroke-width="1.3"/>`;
    default:
      return '';
  }
}

function describe(r) {
  const from = cards.get(r.from);
  const to = cards.get(r.to);
  const parts = [i18nText(locale, `edge.class.${r.kind}`, { from: from.label, to: to.label })];
  if (r.rel.fromCardinality || r.rel.toCardinality) {
    parts.push(i18nText(locale, 'edge.class.multiplicity', { from: r.rel.fromCardinality ?? '—', to: r.rel.toCardinality ?? '—' }));
  }
  if (r.rel.label) parts.push(r.rel.label);
  return parts.join(' · ');
}

function renderRelation(r) {
  const route = routes.get(r.index);
  const rel = r.rel;
  const attrs = focusEdgeAttrs(rel.from, rel.to, rel.label, r.index, rel.id, resolveProvenance(rel));
  const points = route.points;
  const start = points[0];
  const end = points[points.length - 1];
  const spoken = esc(describe(r));
  const dash = ` style="${dashStyle(r.dashed ? '6 4' : null)}"`;
  return {
    path: `        <path ${attrs} data-composition-points="${routePointsValue(points)}" d="${roundedPath(points, 6)}" class="a-default" fill="none"${animateAttr(doc.meta, 'edge', r.index)} stroke-width="1.3"${dash}><title>${spoken}</title></path>`,
    ends: `        <g ${attrs} data-class-relation="${esc(r.kind)}" data-class-from-end="${r.fromEnd}" data-class-to-end="${r.toEnd}" style="${dashStyle(null)}">
          <title>${spoken}</title>
          ${glyph(r.fromEnd, start[0], start[1], route.fromSide === 'bottom' ? 1 : -1)}
          ${glyph(r.toEnd, end[0], end[1], route.toSide === 'bottom' ? 1 : -1)}
        </g>`,
  };
}

function renderLabel(r) {
  const rel = r.rel;
  const rect = labels.get(r.index);
  if (!rel.label || !rect) return '';
  return `        <g data-detail="context" ${focusEdgeAttrs(rel.from, rel.to, rel.label, r.index, rel.id, resolveProvenance(rel))} style="${dashStyle(null)}">
          <rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="4" class="c-mask"/>
          <text x="${rect.lx}" y="${rect.ly}" class="t-muted" font-size="${M.relationLabelFont}" text-anchor="middle">${esc(rel.label)}</text>
        </g>`;
}

function renderCardinality(c) {
  return `        <text data-class-multiplicity="${c.end}" x="${c.lx}" y="${c.ly}" class="t-muted" font-size="${M.cardinalityFont}" text-anchor="middle">${esc(c.text)}</text>`;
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
      unfit: doc.meta?.legend === undefined ? 'hide' : 'error',
      diagramType: 'class',
    },
    renderSwatch: (entry) => {
      if (!NOTATIONS.includes(entry.kind)) {
        const dashed = entry.kind === 'external' ? ' stroke-dasharray="3 2"' : '';
        return `<rect x="${entry.x}" y="${entry.baseline - 8}" width="14" height="9" rx="2" class="c-${entry.kind}" stroke-width="1"${dashed}/>`;
      }
      // A stub of line meeting a card edge, end glyph on it, drawn sideways.
      const edgeX = entry.x + 26;
      const y = entry.baseline - 3.5;
      const ends = { extends: 'triangle', implements: 'triangle', composition: 'filled-diamond', aggregation: 'hollow-diamond', association: 'open-arrow', dependency: 'open-arrow' };
      const dashed = entry.kind === 'implements' || entry.kind === 'dependency' ? ' stroke-dasharray="4 3"' : '';
      const g = glyph(ends[entry.kind], 0, 0, 1);
      return `<path d="M ${entry.x} ${y} L ${edgeX} ${y}" class="a-default" stroke-width="1.3"${dashed}/><rect x="${edgeX}" y="${y - 7}" width="6" height="14" rx="1.5" class="c-backend" stroke-width="1"/><g transform="translate(${edgeX} ${y}) rotate(90)">${g}</g>`;
    },
  });
}

function renderSvg() {
  const drawn = model.relations.map(renderRelation);
  return `      <svg viewBox="0 0 ${width} ${height}" ${svgRootAttrs(doc.meta, 'class diagram')}>
${svgAccessibleText(doc.meta, 'class')}
${renderDefinitions()}

        <!-- Background Grid -->
        <rect width="100%" height="100%" fill="url(#grid)" />

        <!-- Relation routes -->
${drawn.map((d) => d.path).join('\n')}

        <!-- Classes -->
${[...cards.values()].map(renderClass).join('\n\n')}

        <!-- End notation -->
${drawn.map((d) => d.ends).join('\n')}

        <!-- Relation labels and multiplicities -->
${model.relations.map(renderLabel).filter(Boolean).join('\n')}
${cardinalities.map(renderCardinality).join('\n')}

        <!-- Legend -->
${renderLegend()}
      </svg>`;
}

// The document's gaps, shown beside the diagram: a gap only the JSON records
// is a gap only a tool would find.
const GAP_ITEMS_SHOWN = 12;
function gapCards() {
  const gaps = Array.isArray(doc.gaps) ? doc.gaps : [];
  if (!gaps.length) return [];
  const items = gaps.slice(0, GAP_ITEMS_SHOWN).map((gap) => `${gap.path} — ${gap.detail}`);
  if (gaps.length > GAP_ITEMS_SHOWN) items.push(i18nText(locale, 'tree.gaps.more', { count: gaps.length - GAP_ITEMS_SHOWN }));
  return [{ dot: 'amber', title: i18nText(locale, 'class.gaps.title'), items }];
}

validate();
writeDiagram({
  outPath,
  template,
  diagramType: 'class',
  meta: doc.meta,
  svg: renderSvg(),
  cards: [...(Array.isArray(doc.cards) ? doc.cards : []), ...gapCards()],
  sourceEvidence,
});
