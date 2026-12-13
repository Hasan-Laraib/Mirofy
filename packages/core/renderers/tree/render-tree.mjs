import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, renderDefinitions, renderSemanticSigil } from '../shared/utils.mjs';
import { animateAttr, focusEdgeAttrs, focusNodeAttrs, focusNodeTitle, loadDiagram, writeDiagram, svgAccessibleText, svgRootAttrs } from '../shared/cli.mjs';
import { resolveProvenance } from '../shared/evidence-provenance.mjs';
import { throwDiagnosticProblems } from '../shared/diagnostics.mjs';
import { legendFootprint, resolveLegend, renderLegend as renderResolvedLegend } from '../shared/legend.mjs';
import { fittedNodeFontSize } from '../shared/text-fit.mjs';
import {
  cleanAmbiguousCorridorProblems,
  cleanBorderRunProblems,
  cleanCrossingProblems,
  cleanEndpointSideProblems,
  cleanFlowProblems,
  cleanLabelRouteClearanceProblems,
  cleanRouteRhythmProblems,
  roundedPath,
  routePointsValue,
} from '../shared/geometry.mjs';
import { translateMessage as i18nText } from '../shared/i18n.mjs';
import {
  TREE_METRICS,
  badgeWidth,
  elbowPoints,
  layoutTree,
  minimumCardWidth,
  treeEdges,
  treeStructureProblems,
} from './tree-layout.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Plain loadDiagram, not the brand-mark wrapper: tree nodes carry no brand
// field, so there is nothing to capture.
const { diagram: tree, template, outPath, sourceEvidence } = loadDiagram({
  rendererDir: __dirname,
  diagramType: 'tree',
  defaultExample: 'service-org.tree.json',
});

const nodes = Array.isArray(tree.nodes) ? tree.nodes : [];
const locale = tree.meta?.locale;

// The same palette every other type uses, keyed by the same component kinds:
// colour says what a node IS, so a database in an org chart is the database
// colour it is in the architecture view of the same system.
const KINDS = ['frontend', 'backend', 'database', 'cloud', 'security', 'messagebus', 'module', 'external'];
const kindOf = (node) => (KINDS.includes(node.kind) ? node.kind : 'module');

function validateTree() {
  const problems = [];
  if (tree.schema_version !== 1) problems.push('Tree files must set "schema_version": 1.');
  if (tree.diagram_type !== 'tree') problems.push('Tree files must set "diagram_type": "tree".');
  if (!tree.meta?.title) problems.push('Tree files must include meta.title.');
  if (!nodes.length) problems.push('A tree needs at least one node.');
  problems.push(...treeStructureProblems(nodes));
  for (const node of nodes) {
    // Cards grow to fit their text up to the cap; only text that does not fit
    // even there, at the legible minimum, is the author's to shorten.
    const needed = minimumCardWidth(node);
    if (needed > TREE_METRICS.maxCardW) {
      problems.push(`Node "${node.id}" needs ~${needed}px for its label${node.detail ? ' and detail' : ''} at the legible minimum, but a card is at most ${TREE_METRICS.maxCardW}px wide — shorten the label${node.detail ? ' or the detail' : ''}.`);
    }
  }
  if (problems.length) {
    throwDiagnosticProblems('Tree validation failed', problems, {
      code: 'tree/structure',
      subject: { diagramType: 'tree' },
    });
  }
}

validateTree();

const layout = layoutTree(nodes, { orientation: tree.meta?.orientation });
const edges = treeEdges(nodes);

// The shared composition gates, run on the connectors the layout produced.
// The layout is the tool's, not the author's, so a gate that fires here is a
// layout bug rather than an authoring mistake -- which is exactly why they
// run: the tidy layout's guarantees are claims, and these check them.
function compositionProblems() {
  const relations = edges.map((edge) => ({ from: edge.from, to: edge.to, node: edge.node }));
  const cards = new Map([...layout.cards].map(([id, card]) => [id, { id, ...card }]));
  const endpointIds = new Set(cards.keys());
  const pathFor = (relation) => ({ points: elbowPoints(layout, relation.from, relation.to) });
  const fromSide = layout.orientation === 'top-down' ? 'bottom' : 'right';
  const toSide = layout.orientation === 'top-down' ? 'top' : 'left';
  const common = { relations, endpointIds, pathFor, diagramType: 'tree', relationCollection: 'nodes', profile: tree.meta?.quality_profile };
  return [
    ...cleanEndpointSideProblems({ ...common, fromSideFor: () => fromSide, toSideFor: () => toSide, routeHint: 'this is a tree layout defect; report it' }),
    ...cleanFlowProblems({ ...common, obstacles: cards.values(), obstacleKind: 'node', routeHint: 'this is a tree layout defect; report it' }),
    ...cleanCrossingProblems({ ...common, routeHint: 'this is a tree layout defect; report it' }),
    ...cleanAmbiguousCorridorProblems({ ...common, routeHint: 'this is a tree layout defect; report it' }),
    // A tree draws no containers, so there is no frame a connector could run along.
    ...cleanBorderRunProblems({ ...common, frames: [] }),
    ...cleanRouteRhythmProblems({ ...common, routeHint: 'this is a tree layout defect; report it' }),
    // Tree connectors carry no labels; the gate still runs, over none.
    ...cleanLabelRouteClearanceProblems({ ...common, labels: [] }),
  ];
}

const composition = compositionProblems();
if (composition.length) {
  throwDiagnosticProblems('Tree layout validation failed', composition, { subject: { diagramType: 'tree' } });
}

const LEGEND_CATALOG = KINDS.map((kind) => ({ kind, label: i18nText(locale, `legend.architecture.${kind}`) }));
const legendEntries = resolveLegend(tree.meta?.legend, LEGEND_CATALOG, new Set(nodes.map(kindOf)));

// The canvas: the tree's own extent, at least wide enough for the legend's
// longest entry, with the legend's rows reserved below the deepest card so it
// can never be drawn over one.
// The layout's own extent already ends a margin below the deepest card; the
// legend's rows go below that.
const LEGEND_BAND = 44;
const canvasWidth = Math.max(560, layout.width);
const legendRows = legendFootprint(legendEntries, { width: canvasWidth - 80 });
const viewBox = [
  canvasWidth,
  Math.ceil(layout.height + (legendEntries.length ? LEGEND_BAND + legendRows.extraHeight : 0)),
];

function renderCard(card) {
  const { node } = card;
  const kind = kindOf(node);
  const hasDetail = Boolean(node.detail);
  const cx = Math.round((card.x + card.width / 2) * 10) / 10;
  const labelY = hasDetail ? card.y + card.height / 2 - 3 : card.y + card.height / 2 + 4;
  const labelFont = fittedNodeFontSize(node.label, card.width - 2 * Math.max(20, badgeWidth(node.badge) + 6),
    TREE_METRICS.labelPreferred, TREE_METRICS.labelMinimum);
  const detail = hasDetail
    ? `\n          <text data-detail="context" x="${cx}" y="${labelY + 14}" class="t-muted" font-size="${fittedNodeFontSize(node.detail, card.width - 8, TREE_METRICS.detailPreferred, TREE_METRICS.detailMinimum)}" text-anchor="middle">${esc(node.detail)}</text>`
    : '';
  const badge = node.badge ? renderBadge(node.badge, card, kind) : '';
  const passport = {
    kind,
    sublabel: node.detail,
    tag: node.badge,
    context: i18nText(locale, 'node.context.tree'),
    provenance: resolveProvenance(node),
  };
  // The parent pointer is the viewer's whole collapse contract: it derives
  // every card's descendants from it and draws its own toggles, so the
  // controls exist only where there is script to drive them -- a static
  // export or a print carries the tree, not dead buttons.
  const treeAttrs = `${node.parent !== undefined ? ` data-tree-parent="${esc(node.parent)}"` : ''}`;
  return `        <g ${focusNodeAttrs(node.id, node.label, passport, locale)}${treeAttrs}>
          ${focusNodeTitle(node.label, passport)}
          <rect x="${card.x}" y="${card.y}" width="${card.width}" height="${card.height}" rx="7" class="c-mask"/>
          <rect x="${card.x}" y="${card.y}" width="${card.width}" height="${card.height}" rx="7" class="c-${kind}"${animateAttr(tree.meta, 'node', card.depth)} stroke-width="1.5"/>
          ${renderSemanticSigil(kind, { x: card.x + 6, y: card.y + 6 })}${badge}
          <text data-node-label=""${hasDetail ? ' data-detail-anchor=""' : ''} x="${cx}" y="${labelY}" class="t-primary" font-size="${labelFont}" font-weight="600" text-anchor="middle">${esc(node.label)}</text>${detail}
        </g>`;
}

function renderBadge(text, card, kind) {
  const width = badgeWidth(text);
  const x = card.x + card.width - width - 5;
  const y = card.y + 5;
  return `\n          <g data-detail="context">
            <rect x="${x}" y="${y}" width="${width}" height="12" rx="6" class="c-mask"/>
            <text x="${x + width / 2}" y="${y + 9}" class="t-${kind}" font-size="${TREE_METRICS.badgeFont}" font-weight="700" text-anchor="middle">${esc(text)}</text>
          </g>`;
}

function renderConnector(edge) {
  const points = elbowPoints(layout, edge.from, edge.to);
  const depth = layout.cards.get(edge.to).depth;
  // No arrowhead: a tree edge is containment, read downward or rightward by
  // position alone, and a hundred arrowheads converging on a bus line are
  // noise. The connector still carries the same focus contract as every
  // other relationship, so the finder, focus and exports treat it as one.
  return `        <path ${focusEdgeAttrs(edge.from, edge.to, undefined, edge.key, undefined, resolveProvenance(edge.node))} data-composition-points="${routePointsValue(points)}" d="${roundedPath(points, 6)}" class="a-default"${animateAttr(tree.meta, 'edge', depth)} stroke-width="1.2" fill="none"/>`;
}

function renderLegend() {
  return renderResolvedLegend({
    entries: legendEntries,
    locale,
    layout: {
      x: 40,
      baselineY: viewBox[1] - 20,
      width: viewBox[0] - 80,
      minTitleY: layout.height - TREE_METRICS.margin + 8,
      unfit: tree.meta?.legend === undefined ? 'hide' : 'error',
      diagramType: 'tree',
    },
    renderSwatch: (entry) => `<rect x="${entry.x}" y="${entry.baseline - 8}" width="14" height="9" rx="2" class="c-${entry.kind}" stroke-width="1"/>`,
  });
}

function renderSvg() {
  const cards = [...layout.cards.values()];
  return `      <svg viewBox="0 0 ${viewBox[0]} ${viewBox[1]}" ${svgRootAttrs(tree.meta, 'tree diagram')} data-tree-orientation="${layout.orientation}">
${svgAccessibleText(tree.meta, 'tree')}
${renderDefinitions()}

        <!-- Background Grid -->
        <rect width="100%" height="100%" fill="url(#grid)" />

        <!-- Connectors -->
${edges.map(renderConnector).join('\n')}

        <!-- Nodes -->
${cards.map(renderCard).join('\n\n')}

        <!-- Legend -->
${renderLegend()}
      </svg>`;
}

// The document's gaps, shown in the artifact beside the diagram. A gap the
// JSON records and the page does not show is a gap only a tool would find.
const GAP_ITEMS_SHOWN = 12;
function gapCards() {
  const gaps = Array.isArray(tree.gaps) ? tree.gaps : [];
  if (!gaps.length) return [];
  const items = gaps.slice(0, GAP_ITEMS_SHOWN).map((gap) => `${gap.path} — ${gap.detail}`);
  if (gaps.length > GAP_ITEMS_SHOWN) items.push(i18nText(locale, 'tree.gaps.more', { count: gaps.length - GAP_ITEMS_SHOWN }));
  return [{ dot: 'amber', title: i18nText(locale, 'tree.gaps.title'), items }];
}

writeDiagram({
  outPath,
  template,
  diagramType: 'tree',
  meta: tree.meta,
  svg: renderSvg(),
  cards: [...(Array.isArray(tree.cards) ? tree.cards : []), ...gapCards()],
  sourceEvidence,
});
