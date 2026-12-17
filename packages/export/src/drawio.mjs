// draw.io and Excalidraw export (row 6.25) — the escape hatch.
//
// Every diagram tool eventually asks its users to trust that it will still be
// here next year. The honest answer is to make leaving cheap: a diagram that
// can only be edited in the tool that made it is a diagram held hostage.
//
// So this converts a validated document into two formats people already own
// editors for. draw.io (`.drawio`, mxGraph XML) opens in the desktop app, the
// VS Code extension and diagrams.net. Excalidraw (`.excalidraw`, JSON) opens
// in the browser app and its VS Code extension.
//
// The conversion is deliberately LOSSY and says so. What survives is what
// those formats can represent: nodes, edges, labels, positions, and the
// semantic colour of each component. What does not survive is everything this
// project adds -- evidence citations, provenance, guided views, gaps. Those
// have no counterpart in either format, and inventing one would produce a file
// that looks complete and quietly is not.
//
// The receipt names what was dropped, per document, every time. A user who
// exports and then edits elsewhere has forked their diagram, and they should
// learn that from the tool rather than from a surprise three weeks later.

import { diagramType as describeType } from '../../core/renderers/shared/diagram-types.mjs';
import { layoutTree, treeEdges, treeStructureProblems } from '../../core/renderers/tree/tree-layout.mjs';
import { ERD_METRICS, layoutErd } from '../../core/renderers/shared/erd-layout.mjs';
import { CLASS_METRICS, layoutClass, memberText } from '../../core/renderers/shared/class-layout.mjs';
import { layoutTimeline } from '../../core/renderers/timeline/layout.mjs';
import { resolveLocale, translateMessage } from '../../core/renderers/shared/i18n.mjs';
import { criticalPath, spanKind, waterfallBars } from '../../core/renderers/waterfall/waterfall-model.mjs';

const asArray = (value) => (Array.isArray(value) ? value : []);

const DEFAULT_SIZE = [180, 60];

/** Fills borrowed from the shipped palette, so an export still reads as itself. */
const KIND_COLOUR = {
  frontend: { fill: '#dbeafe', stroke: '#0757ba' },
  backend: { fill: '#dcfce7', stroke: '#166b2e' },
  database: { fill: '#ede9fe', stroke: '#6b3fbe' },
  cloud: { fill: '#fef3c7', stroke: '#7d5400' },
  security: { fill: '#fee2e2', stroke: '#ab1c26' },
  messagebus: { fill: '#ffedd5', stroke: '#9c3f00' },
  external: { fill: '#f1f5f9', stroke: '#5c6672' },
  // The viewer's solid slate (c-module): the external colours without the
  // claim that the thing is outside the system.
  module: { fill: '#f1f5f9', stroke: '#5c6672' },
};

const colourFor = (kind) => KIND_COLOUR[kind] ?? KIND_COLOUR.external;

/** XML text escaping. mxGraph attribute values carry user labels verbatim. */
export function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/**
 * What a document carries that neither target format can hold.
 *
 * Computed from the document rather than hard-coded, so the receipt reports
 * what THIS export actually dropped instead of a generic disclaimer.
 *
 * `carried` names what a richer target does hold, so its receipt does not
 * claim a loss that did not happen: a deck carries citations in its speaker
 * notes and guided views as slides. A false loss line is noise of the same
 * kind as a missing one -- it teaches the reader to skip the report.
 *
 * @param {object} document
 * @param {object[]} relationships
 * @param {{citations?: boolean, views?: boolean, repository?: boolean, layout?: boolean, timeAxis?: boolean, critical?: boolean}} [carried]
 *   `layout: false` says the target lays the diagram out itself (Mermaid), so
 *   there is no drawing whose parts could be listed as lost.
 */
export function lossReport(document, relationships, carried = {}) {
  const dropped = [];
  // A timeline keeps its cited subjects under `events`, a tree under `nodes`.
  const components = [
    ...asArray(document.components),
    ...asArray(document.events),
    ...(document.diagram_type === 'tree' ? asArray(document.nodes) : []),
  ];

  const cited = carried.citations ? 0 : components.filter((c) => asArray(c.sources).length > 0).length;
  const subject = document.diagram_type === 'timeline' ? 'event(s)' : (document.diagram_type === 'tree' ? 'node(s)' : 'component(s)');
  if (cited > 0) dropped.push(`${cited} ${subject} carry source citations; the exported format cannot hold them`);
  // ERD entities cite the migration or model file that declares them.
  const citedEntities = carried.citations ? 0 : asArray(document.entities).filter((e) => asArray(e?.sources).length > 0).length;
  if (citedEntities > 0) dropped.push(`${citedEntities} entity/entities carry source citations; the exported format cannot hold them`);
  const citedSpans = carried.citations || document.diagram_type !== 'waterfall' ? 0
    : asArray(document.spans).filter((s) => asArray(s.sources).length > 0).length;
  if (citedSpans > 0) dropped.push(`${citedSpans} span(s) carry source citations; the exported format cannot hold them`);
  // Classes read from code cite their declaration line.
  const citedClasses = carried.citations ? 0 : (document.diagram_type === 'class' ? asArray(document.classes) : []).filter((c) => asArray(c?.sources).length > 0).length;
  if (citedClasses > 0) dropped.push(`${citedClasses} class(es) carry source citations; the exported format cannot hold them`);
  // Columns read from a schema cite the line that last shaped them.
  const citedColumns = carried.citations ? 0 : asArray(document.entities).flatMap((e) => asArray(e?.columns)).filter((c) => asArray(c?.sources).length > 0).length;
  if (citedColumns > 0) dropped.push(`${citedColumns} column(s) carry source citations; the exported format cannot hold them`);
  // A class or ERD document's gaps say what was not read; no target has a place for them.
  const gaps = document.diagram_type === 'class' || document.diagram_type === 'erd' ? asArray(document.gaps).length : 0;
  if (gaps > 0) dropped.push(`${gaps} recorded gap(s) (what was not read) are not carried`);

  // Citations sit on relationships too (a connection, message, flow or
  // transition can cite the line that established it), and were not counted
  // here: an export that drops them silently is the failure this report exists for.
  const citedRelationships = carried.citations ? 0 : relationships.filter((r) => asArray(r.sources).length > 0).length;
  if (citedRelationships > 0) {
    dropped.push(`${citedRelationships} relationship(s) carry source citations; the exported format cannot hold them`);
  }

  // A waterfall leaves as boxes on a time grid. What made it a waterfall
  // beyond that -- the axis, the critical path, the marks -- stays behind,
  // unless the target has a counterpart (`carried.timeAxis`: a gantt chart
  // has an axis and a `crit` tag).
  if (document.diagram_type === 'waterfall') {
    const spans = asArray(document.spans);
    if (!carried.timeAxis) {
      dropped.push('the time axis, duration labels, nesting guides and overrun marks are not carried: each span is a box at its start and length, one row per span in parent order');
    }
    const critical = carried.critical ? 0 : criticalPath(document).length;
    if (critical > 0) dropped.push(`the critical path (${critical} span(s)) is not marked`);
    const errors = spans.filter((span) => span.status === 'error').length;
    if (errors > 0) dropped.push(`${errors} error span(s) keep a ⚠ prefix on their label in place of the error outline`);
    const services = spans.filter((span) => span.service !== undefined).length;
    if (services > 0) {
      dropped.push(carried.timeAxis
        ? `${services} span(s) name a service, which a gantt task cannot hold`
        : `${services} span(s) name a service: it survives only as the box colour, not as text`);
    }
  }

  // A tree card's second line and corner badge are text a reader relies on;
  // every target here writes the label alone.
  if (document.diagram_type === 'tree') {
    const annotated = asArray(document.nodes).filter((node) => node.detail || node.badge).length;
    if (annotated > 0) dropped.push(`${annotated} tree node(s) carry a detail or badge; only the label is exported`);
  }

  const boundaries = asArray(document.boundaries).length;
  if (boundaries > 0) dropped.push(`${boundaries} boundary/boundaries become plain groups with no membership rules`);

  const views = carried.views ? 0 : asArray(document.meta?.views).length;
  if (views > 0) dropped.push(`${views} guided view(s) have no counterpart`);

  const routed = relationships.filter((r) => r.via || r.route || r.channelX !== undefined).length;
  if (routed > 0) dropped.push(`${routed} authored route(s) are exported as straight edges`);

  // Timeline specifics. Commit evidence lives in a field of its own, so it is
  // counted separately from `sources`; the axis and the marker shapes are
  // drawing, and the exported formats get the drawing as plain shapes.
  const committed = asArray(document.events).filter((event) => event.commit).length;
  if (committed > 0) dropped.push(`${committed} event(s) cite a commit; the exported format cannot hold the sha as evidence`);
  if (carried.layout !== false && document.diagram_type !== 'waterfall' && (asArray(document.events).length > 0 || asArray(document.spans).length > 0)) {
    dropped.push('the time axis, its ticks and the lane bands are not exported; events and spans keep their positions on it');
    dropped.push('event markers (diamond, tag, warning, dot, note) are exported as rectangles coloured by kind');
    dropped.push('event dates and span ranges are not written as text; only position along the axis says when');
  }

  if (document.meta?.repository || document.meta?.repositories) {
    dropped.push(carried.repository
      ? 'revision-verified links are not represented: the repository and revision are written as text in the speaker notes'
      : 'repository pinning and revision-verified links are not represented');
  }
  return dropped;
}

/**
 * The structure a type draws around its nodes -- lanes, stages, phases,
 * groups, sequence segments and activations, annotation cards, a workflow's
 * main path -- that `target` has no counterpart for.
 *
 * Counted per kind, so a receipt says what THIS document lost. `skip` names
 * kinds the caller reports in its own words (the deck's "lane(s) are not
 * drawn"), so no loss is reported twice.
 *
 * @param {object} document
 * @param {string} target the format, as the receipt names it
 * @param {string[]} [skip]
 */
export function structureLoss(document, target, skip = []) {
  const losses = [];
  const count = (key, noun) => {
    if (skip.includes(key)) return;
    const n = asArray(document[key]).length;
    if (n) losses.push(`${n} ${noun} have no counterpart in ${target}`);
  };
  count('lanes', 'lane(s)');
  count('stages', 'stage(s)');
  count('phases', 'phase(s)');
  count('groups', 'group(s)');
  count('segments', 'segment(s)');
  count('activations', 'activation(s)');
  count('cards', 'card(s)');
  const main = skip.includes('mainPath') ? 0 : asArray(document.mainPath).length;
  if (main) losses.push(`the main path (${main} node(s)) is not marked in ${target}`);
  return losses;
}

// A timeline kind, as the palette colour it is drawn in (render-timeline.mjs's
// FILL table, read back to component kinds).
const TIMELINE_KIND = { milestone: 'database', release: 'backend', incident: 'security', change: 'frontend', note: 'module', phase: 'module' };

/**
 * A timeline has no authored coordinates, and a grid would throw away the one
 * thing it says -- when. So it is laid out by the renderer's own layout and
 * each event leaves as its label box (marker included), each span as its bar.
 * Returns null when the document does not lay out; the caller then falls
 * back to the generic grid rather than exporting nothing.
 */
function timelineGraph(document) {
  const locale = resolveLocale(document.meta?.locale);
  let result;
  try {
    result = layoutTimeline(document, { locale, text: (key, values) => translateMessage(locale, key, values) });
  } catch {
    return null;
  }
  if (!result.layout) return null;
  const { events, spans } = result.layout;
  const nodes = [
    ...events.map((event) => {
      const top = Math.min(event.box.y, event.markerY - 9);
      const bottom = Math.max(event.box.y + event.box.height, event.markerY + 9);
      return {
        id: event.id, label: event.label, kind: TIMELINE_KIND[event.kind] ?? 'module',
        x: Math.round(event.box.x), y: Math.round(top), width: Math.round(event.box.width), height: Math.round(bottom - top),
        raw: asArray(document.events)[event.index],
      };
    }),
    ...spans.map((span) => ({
      id: span.id, label: span.label, kind: TIMELINE_KIND[span.kind] ?? 'module',
      x: Math.round(span.x0), y: Math.round(span.y), width: Math.max(24, Math.round(span.x1 - span.x0)), height: span.height,
      raw: asArray(document.spans)[span.index],
    })),
  ];
  const relationships = asArray(document.relationships);
  return {
    nodes,
    relationships,
    edges: relationships.map((relationship, index) => ({
      id: relationship.id ?? `edge-${index}`, from: relationship.from, to: relationship.to, label: relationship.label ?? '', raw: relationship,
    })),
  };
}

/** The nodes and edges both exporters work from. */
export function toGraph(document, diagramType, { grid = false } = {}) {
  if (diagramType === 'tree') return treeGraph(document);
  if (diagramType === 'timeline' && !grid) {
    const graph = timelineGraph(document);
    if (graph) return graph;
    // Not laid out (an invalid document): exported on the generic grid, where
    // position says nothing about time -- which is a loss, so it is reported.
    return {
      ...toGraph(document, diagramType, { grid: true }),
      layout: false,
      dropped: ['the timeline could not be laid out, so it is exported on a plain grid: positions do not say when anything happened'],
    };
  }
  // Where a type keeps its nodes and relationships is the registry's to say.
  // Dataflow keeps its nodes under `nodes`, as workflow does; reading
  // `components` for it once exported every schema-valid dataflow as an empty
  // canvas. The fallback below still accepts a document written that way.
  const entry = describeType(diagramType);
  const nodeKey = entry?.nodes ?? 'components';
  const nodes = asArray(document[nodeKey]).length > 0
    ? asArray(document[nodeKey])
    : asArray(document.components);

  const relationships = asArray((entry ? document[entry.relationships] : undefined) ?? document.connections);

  // An ERD has no authored positions: the renderer derives them, and an
  // export laid out on a different grid would be a different diagram. So the
  // exporters take the renderer's own layout, card sizes included.
  // A class diagram, likewise: the exporters draw the renderer's own layout.
  const uml = diagramType === 'class' ? layoutClass(document) : null;
  if (uml) {
    return {
      nodes: nodes.map((node, index) => {
        const card = uml.cards.get(node.id);
        return {
          id: node.id ?? `node-${index}`,
          label: node.label ?? node.id ?? `node-${index}`,
          kind: card?.role ?? 'backend',
          x: card?.x ?? 80 + (index % 4) * 240,
          y: card?.y ?? 80 + Math.floor(index / 4) * 140,
          width: card?.width ?? DEFAULT_SIZE[0],
          height: card?.height ?? DEFAULT_SIZE[1],
          raw: node,
          card,
        };
      }),
      relationships,
      edges: relationships.map((relationship, index) => ({
        id: relationship.id ?? `edge-${index}`,
        from: relationship.from,
        to: relationship.to,
        label: relationship.label ?? '',
        raw: relationship,
        resolved: uml.model.relations.find((r) => r.index === index),
      })),
    };
  }
  const erd = diagramType === 'erd' ? layoutErd(document) : null;
  if (erd) {
    return {
      nodes: nodes.map((node, index) => {
        const card = erd.cards.get(node.id);
        return {
          id: node.id ?? `node-${index}`,
          label: node.label ?? node.id ?? `node-${index}`,
          kind: node.kind ?? 'database',
          x: card?.x ?? 80 + (index % 4) * 240,
          y: card?.y ?? 80 + Math.floor(index / 4) * 140,
          width: card?.width ?? DEFAULT_SIZE[0],
          height: card?.height ?? DEFAULT_SIZE[1],
          raw: node,
          card,
        };
      }),
      relationships,
      edges: relationships.map((relationship, index) => ({
        id: relationship.id ?? `edge-${index}`,
        from: relationship.from,
        to: relationship.to,
        label: relationship.label ?? '',
        raw: relationship,
        resolved: erd.model.relationships.find((r) => r.index === index),
      })),
    };
  }
  if (diagramType === 'waterfall') return waterfallGraph(document, nodes, relationships);

  return {
    nodes: nodes.map((node, index) => ({
      id: node.id ?? `node-${index}`,
      label: node.label ?? node.id ?? `node-${index}`,
      kind: node.type ?? node.kind ?? 'external',
      // A document may be authored without coordinates (grid mode, or a fresh
      // Mermaid import). Both formats need a position, so lay out a readable
      // grid rather than stacking everything at the origin.
      x: Array.isArray(node.pos) ? node.pos[0] : 80 + (index % 4) * 240,
      y: Array.isArray(node.pos) ? node.pos[1] : 80 + Math.floor(index / 4) * 140,
      width: Array.isArray(node.size) ? node.size[0] : DEFAULT_SIZE[0],
      height: Array.isArray(node.size) ? node.size[1] : DEFAULT_SIZE[1],
      // The authored node itself, for an exporter that carries more than
      // geometry (the deck writes its citations into speaker notes).
      raw: node,
      /** @type {any} */
      card: undefined,
    })),
    relationships,
    edges: relationships.map((relationship, index) => ({
      id: relationship.id ?? `edge-${index}`,
      from: relationship.from,
      to: relationship.to,
      label: relationship.label ?? '',
      raw: relationship,
      /** @type {any} */
      resolved: undefined,
    })),
  };
}

/**
 * A waterfall's spans as boxes on a time grid, in row order. Coloured by the
 * same palette role the renderer gives them (the span's kind, else its
 * service's), so an exported trace still reads by service. An error span's
 * label carries a ⚠ prefix: error is never marked by colour alone, and these
 * formats have no dashed error outline to borrow.
 */
function waterfallGraph(document, spans, relationships) {
  const bars = waterfallBars(document);
  const services = new Map(asArray(document.services).map((service) => [service.id, service]));
  const ordered = [...spans].sort((a, b) => (bars.get(a.id)?.y ?? 0) - (bars.get(b.id)?.y ?? 0));
  return {
    nodes: ordered.map((span, index) => {
      const bar = bars.get(span.id) ?? { x: 40, y: 40 + index * 40, width: 12, height: 28 };
      return {
        id: span.id ?? `node-${index}`,
        label: `${span.status === 'error' ? '⚠ ' : ''}${span.label ?? span.id}`,
        kind: spanKind(span, services),
        x: bar.x,
        y: bar.y,
        width: bar.width,
        height: bar.height,
        raw: span,
      };
    }),
    relationships,
    edges: relationships.map((relationship, index) => ({
      id: relationship.id ?? `edge-${index}`,
      from: relationship.from,
      to: relationship.to,
      label: relationship.label ?? '',
      raw: relationship,
    })),
  };
}

/**
 * A tree's graph: cards where the renderer puts them, one edge per parent
 * pointer.
 *
 * The positions come from the renderer's own layout (tree-layout.mjs), so an
 * exported tree opens looking like the one that was rendered rather than as
 * the generic grid. Edges carry no `sources`: in a tree the citations sit on
 * the nodes, and lossReport counts them there -- counting them again on the
 * derived edges would report one loss twice.
 */
function treeGraph(document) {
  const list = asArray(document.nodes);
  const laidOut = list.length && treeStructureProblems(list).length === 0
    ? layoutTree(list, { orientation: document.meta?.orientation })
    : null;
  const nodes = list.map((node, index) => {
    const card = laidOut?.cards.get(node.id);
    return {
      id: node.id ?? `node-${index}`,
      label: node.label ?? node.id ?? `node-${index}`,
      kind: node.kind ?? 'module',
      x: card ? card.x : 80 + (index % 4) * 240,
      y: card ? card.y : 80 + Math.floor(index / 4) * 140,
      width: card ? card.width : DEFAULT_SIZE[0],
      height: card ? card.height : DEFAULT_SIZE[1],
      raw: node,
    };
  });
  const relationships = treeEdges(list).map((edge) => ({ from: edge.from, to: edge.to }));
  return {
    nodes,
    relationships,
    edges: relationships.map((relationship, index) => ({
      id: `edge-${index}`,
      from: relationship.from,
      to: relationship.to,
      label: '',
      raw: relationship,
    })),
  };
}

/**
 * Convert to draw.io (mxGraph) XML.
 *
 * @returns {{content: string, extension: string, dropped: string[]}}
 */
export function toDrawio(document, diagramType) {
  const graph = toGraph(document, diagramType);
  const { nodes, edges, relationships } = graph;
  const title = escapeXml(document.meta?.title ?? diagramType);

  const cells = [];
  if (diagramType === 'class') {
    cells.push(...classCells(nodes, edges));
    return { content: mxfile(title, cells), extension: '.drawio', dropped: [...lossReport(document, relationships, { layout: graph.layout }), ...(graph.dropped ?? []), ...structureLoss(document, 'draw.io')] };
  }
  if (diagramType === 'erd') {
    cells.push(...erdCells(nodes, edges));
    return { content: mxfile(title, cells), extension: '.drawio', dropped: [...lossReport(document, relationships, { layout: graph.layout }), ...(graph.dropped ?? []), ...structureLoss(document, 'draw.io')] };
  }
  for (const node of nodes) {
    const { fill, stroke } = colourFor(node.kind);
    const style = `rounded=1;whiteSpace=wrap;html=0;fillColor=${fill};strokeColor=${stroke};strokeWidth=2;`;
    cells.push(
      `        <mxCell id="${escapeXml(node.id)}" value="${escapeXml(node.label)}" style="${style}" vertex="1" parent="1">`
      + `\n          <mxGeometry x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" as="geometry" />`
      + '\n        </mxCell>',
    );
  }
  for (const edge of edges) {
    const style = 'edgeStyle=orthogonalEdgeStyle;rounded=0;html=0;strokeColor=#5c6672;strokeWidth=2;';
    cells.push(
      `        <mxCell id="${escapeXml(edge.id)}" value="${escapeXml(edge.label)}" style="${style}" edge="1" parent="1"`
      + ` source="${escapeXml(edge.from)}" target="${escapeXml(edge.to)}">`
      + '\n          <mxGeometry relative="1" as="geometry" />'
      + '\n        </mxCell>',
    );
  }

  return { content: mxfile(title, cells), extension: '.drawio', dropped: [...lossReport(document, relationships, { layout: graph.layout }), ...(graph.dropped ?? []), ...structureLoss(document, 'draw.io')] };
}

function mxfile(title, cells) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="mirofy">
  <diagram name="${title}">
    <mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" page="1" pageWidth="1600" pageHeight="1200">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
${cells.join('\n')}
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
`;
}

/** draw.io's UML line ends for each relation kind. */
const DRAWIO_UML_EDGE = {
  extends: 'endArrow=block;endFill=0;endSize=14;',
  implements: 'endArrow=block;endFill=0;endSize=14;dashed=1;',
  composition: 'startArrow=diamondThin;startFill=1;startSize=16;endArrow=none;',
  aggregation: 'startArrow=diamondThin;startFill=0;startSize=16;endArrow=none;',
  association: 'endArrow=open;endFill=0;endSize=10;',
  dependency: 'endArrow=open;endFill=0;endSize=10;dashed=1;',
};

/**
 * A class diagram as draw.io UML boxes: a swimlane per class whose header is
 * the stereotype and name, with a text row per member and a divider between
 * the field and method compartments -- the shape draw.io's own UML palette
 * draws. Plain text (html=0), so `Map<String, List<Foo>>` survives as typed.
 */
function classCells(nodes, edges) {
  const cells = [];
  for (const node of nodes) {
    const { fill, stroke } = colourFor(node.kind);
    const card = node.card;
    const header = card?.stereotypeLine ? `${card.stereotypeLine}\n${node.label}` : node.label;
    const italic = card?.kind === 'abstract' ? 3 : 1;
    const dashed = card?.external ? 'dashed=1;' : '';
    const style = `swimlane;fontStyle=${italic};align=center;childLayout=stackLayout;horizontal=1;startSize=${card?.headerH ?? CLASS_METRICS.nameH};horizontalStack=0;`
      + `resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=0;marginBottom=0;html=0;whiteSpace=wrap;${dashed}`
      + `fillColor=${fill};strokeColor=${stroke};strokeWidth=2;`;
    cells.push(
      `        <mxCell id="${escapeXml(node.id)}" value="${escapeXml(header).replaceAll('\n', '&#xa;')}" style="${style}" vertex="1" parent="1">`
      + `\n          <mxGeometry x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" as="geometry" />`
      + '\n        </mxCell>',
    );
    if (!card || card.external) continue;
    let y = card.headerH;
    const row = (id, value, member) => {
      const font = (member.static ? 4 : 0) + (member.abstract ? 2 : 0);
      const rowStyle = 'text;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;spacingLeft=8;spacingRight=8;'
        + `overflow=hidden;rotatable=0;html=0;${font ? `fontStyle=${font};` : ''}`;
      cells.push(
        `        <mxCell id="${escapeXml(id)}" value="${escapeXml(value)}" style="${rowStyle}" vertex="1" parent="${escapeXml(node.id)}">`
        + `\n          <mxGeometry y="${y}" width="${node.width}" height="${CLASS_METRICS.memberH}" as="geometry" />`
        + '\n        </mxCell>',
      );
      y += CLASS_METRICS.memberH;
    };
    card.fields.forEach((member, k) => row(`${node.id}__field${k}`, memberText(member), member));
    y = card.headerH + card.fieldsH - 4;
    cells.push(
      `        <mxCell id="${escapeXml(`${node.id}__divider`)}" value="" style="line;strokeWidth=1;fillColor=none;align=left;verticalAlign=middle;spacingTop=-1;spacingLeft=3;spacingRight=3;rotatable=0;labelPosition=right;points=[];portConstraint=eastwest;strokeColor=inherit;" vertex="1" parent="${escapeXml(node.id)}">`
      + `\n          <mxGeometry y="${y}" width="${node.width}" height="8" as="geometry" />`
      + '\n        </mxCell>',
    );
    y = card.headerH + card.fieldsH;
    card.methods.forEach((member, k) => row(`${node.id}__method${k}`, memberText(member), member));
  }
  for (const edge of edges) {
    const r = edge.resolved;
    if (!r) continue;
    const style = `edgeStyle=orthogonalEdgeStyle;html=0;strokeColor=#5c6672;strokeWidth=1.5;${DRAWIO_UML_EDGE[r.kind]}`;
    cells.push(
      `        <mxCell id="${escapeXml(edge.id)}" value="${escapeXml(edge.label)}" style="${style}" edge="1" parent="1"`
      + ` source="${escapeXml(edge.from)}" target="${escapeXml(edge.to)}">`
      + '\n          <mxGeometry relative="1" as="geometry" />'
      + '\n        </mxCell>',
    );
    // Multiplicities as draw.io's own end labels, pinned to each end.
    for (const [end, x, align] of [['from', -1, 'left'], ['to', 1, 'right']]) {
      const text = edge.raw[`${end}Cardinality`];
      if (!text) continue;
      cells.push(
        `        <mxCell id="${escapeXml(`${edge.id}__${end}`)}" value="${escapeXml(text)}" style="edgeLabel;resizable=0;html=0;align=${align};verticalAlign=top;" vertex="1" connectable="0" parent="${escapeXml(edge.id)}">`
        + `\n          <mxGeometry x="${x}" relative="1" as="geometry" />`
        + '\n        </mxCell>',
      );
    }
  }
  return cells;
}

/** draw.io's own ER arrow for each end notation. */
const DRAWIO_ER_END = { one: 'ERmandOne', 'zero-or-one': 'ERzeroToOne', 'zero-or-many': 'ERzeroToMany' };

/**
 * An ERD as draw.io tables: one container per entity with a child cell per
 * column row, the shape draw.io's own "Entity Relation" palette draws. Each
 * edge binds to the ROW cells it joins, so a table moved in draw.io keeps its
 * lines on the key column, and the crow's-foot ends are draw.io's ER arrows.
 */
function erdCells(nodes, edges) {
  const cells = [];
  const rowId = (entityId, row) => `${entityId}__row${row}`;
  for (const node of nodes) {
    const { fill, stroke } = colourFor(node.kind);
    const card = node.card;
    const style = `swimlane;fontStyle=1;childLayout=stackLayout;horizontal=1;startSize=${ERD_METRICS.headerH};horizontalStack=0;`
      + `resizeParent=1;resizeParentMax=0;resizeLast=0;collapsible=1;marginBottom=0;html=0;rounded=1;arcSize=6;`
      + `fillColor=${fill};strokeColor=${stroke};strokeWidth=2;`;
    cells.push(
      `        <mxCell id="${escapeXml(node.id)}" value="${escapeXml(node.label)}" style="${style}" vertex="1" parent="1">`
      + `\n          <mxGeometry x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" as="geometry" />`
      + '\n        </mxCell>',
    );
    for (const column of card?.columns ?? []) {
      const keys = column.badges.length ? `${column.badges.join(',')} ` : '';
      const value = `${keys}${column.name}: ${column.type}${column.nullable ? '?' : ''}`;
      const rowStyle = `text;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;spacingLeft=8;spacingRight=8;`
        + `overflow=hidden;rotatable=0;points=[[0,0.5],[1,0.5]];portConstraint=eastwest;html=0;${column.pk ? 'fontStyle=1;' : ''}`;
      cells.push(
        `        <mxCell id="${escapeXml(rowId(node.id, column.row))}" value="${escapeXml(value)}" style="${rowStyle}" vertex="1" parent="${escapeXml(node.id)}">`
        + `\n          <mxGeometry y="${ERD_METRICS.headerH + column.row * ERD_METRICS.rowH}" width="${node.width}" height="${ERD_METRICS.rowH}" as="geometry" />`
        + '\n        </mxCell>',
      );
    }
  }
  for (const edge of edges) {
    const r = edge.resolved;
    if (!r) continue;
    const source = r.fromRow >= 0 ? rowId(edge.from, r.fromRow) : edge.from;
    const target = r.toRow >= 0 ? rowId(edge.to, r.toRow) : edge.to;
    const style = `edgeStyle=entityRelationEdgeStyle;html=0;strokeColor=#5c6672;strokeWidth=1.5;endFill=0;startFill=0;`
      + `startArrow=${DRAWIO_ER_END[r.fromEnd]};endArrow=${DRAWIO_ER_END[r.toEnd]};startSize=10;endSize=10;`;
    cells.push(
      `        <mxCell id="${escapeXml(edge.id)}" value="${escapeXml(edge.label)}" style="${style}" edge="1" parent="1"`
      + ` source="${escapeXml(source)}" target="${escapeXml(target)}">`
      + '\n          <mxGeometry relative="1" as="geometry" />'
      + '\n        </mxCell>',
    );
  }
  return cells;
}

/**
 * Convert to Excalidraw JSON.
 *
 * @returns {{content: string, extension: string, dropped: string[]}}
 */
export function toExcalidraw(document, diagramType) {
  const graph = toGraph(document, diagramType);
  const { nodes, edges, relationships } = graph;
  const byId = new Map(nodes.map((node) => /** @type {[string, typeof node]} */ ([node.id, node])));
  const elements = [];

  const base = (id, extra) => ({
    id,
    angle: 0,
    strokeWidth: 2,
    strokeStyle: 'solid',
    fillStyle: 'solid',
    roughness: 0,
    opacity: 100,
    seed: 1,
    version: 1,
    versionNonce: 1,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    groupIds: [],
    frameId: null,
    roundness: null,
    ...extra,
  });

  const erd = diagramType === 'erd';
  const extraLoss = [];
  for (const node of nodes) {
    const { fill, stroke } = colourFor(node.kind);
    if (erd) {
      // A table is a rectangle, a header line and one text per column row,
      // grouped, so it moves as one table and each row stays editable text.
      const group = [`${node.id}-table`];
      elements.push(base(node.id, {
        type: 'rectangle', x: node.x, y: node.y, width: node.width, height: node.height,
        strokeColor: stroke, backgroundColor: fill, roundness: { type: 3 }, groupIds: group,
      }));
      elements.push(base(`${node.id}-header`, {
        type: 'line', x: node.x, y: node.y + ERD_METRICS.headerH, width: node.width, height: 0,
        strokeColor: stroke, backgroundColor: 'transparent', strokeWidth: 1, groupIds: group,
        points: [[0, 0], [node.width, 0]], startArrowhead: null, endArrowhead: null,
      }));
      const rows = [{ id: `${node.id}-label`, text: node.label, y: node.y + 8, size: 16 },
        ...(node.card?.columns ?? []).map((column) => ({
          id: `${node.id}-row${column.row}`,
          text: `${column.badges.length ? `${column.badges.join(',')} ` : ''}${column.name}: ${column.type}${column.nullable ? '?' : ''}`,
          y: node.y + ERD_METRICS.headerH + column.row * ERD_METRICS.rowH + 3,
          size: 12,
        }))];
      for (const row of rows) {
        elements.push(base(row.id, {
          type: 'text', x: node.x + 10, y: row.y, width: node.width - 20, height: row.size * 1.25,
          strokeColor: '#1b1f24', backgroundColor: 'transparent', text: row.text, originalText: row.text,
          fontSize: row.size, fontFamily: 3, textAlign: 'left', verticalAlign: 'top', containerId: null,
          lineHeight: 1.25, groupIds: group,
        }));
      }
      continue;
    }
    elements.push(base(node.id, {
      type: 'rectangle',
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      strokeColor: stroke,
      backgroundColor: fill,
      roundness: { type: 3 },
      // An external class is drawn dashed here as in the artifact.
      ...(node.card?.external ? { strokeStyle: 'dashed' } : {}),
    }));
    // A class's stereotype line («interface», «external», ...) rides above
    // its name, as in draw.io: the box alone cannot say what kind it is.
    const nodeText = diagramType === 'class' && node.card?.stereotypeLine ? `${node.card.stereotypeLine}\n${node.label}` : node.label;
    elements.push(base(`${node.id}-label`, {
      type: 'text',
      x: node.x + 12,
      y: node.y + node.height / 2 - 10,
      width: node.width - 24,
      height: nodeText.includes('\n') ? 40 : 20,
      strokeColor: '#1b1f24',
      backgroundColor: 'transparent',
      text: nodeText,
      originalText: nodeText,
      fontSize: 16,
      fontFamily: 1,
      textAlign: 'center',
      verticalAlign: 'middle',
      containerId: node.id,
      lineHeight: 1.25,
    }));
  }

  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;
    if (erd && edge.resolved) {
      // Start and end on the joined rows, with the cardinality in the text:
      // Excalidraw's arrowheads have no crow's foot every version reads.
      const r = edge.resolved;
      const rowY = (node, row) => (row >= 0 ? node.y + ERD_METRICS.headerH + row * ERD_METRICS.rowH + ERD_METRICS.rowH / 2 : node.y + ERD_METRICS.headerH / 2);
      const sx = from.x + (to.x >= from.x + from.width ? from.width : 0);
      const ex = to.x + (to.x >= from.x + from.width ? 0 : to.width);
      const sy = rowY(from, r.fromRow);
      const ey = rowY(to, r.toRow);
      const label = `${edge.label ? `${edge.label} ` : ''}(${edge.raw.cardinality})`;
      elements.push(base(edge.id, {
        type: 'arrow', x: sx, y: sy, width: ex - sx, height: ey - sy,
        strokeColor: '#5c6672', backgroundColor: 'transparent', strokeWidth: 1.5,
        points: [[0, 0], [ex - sx, ey - sy]], startBinding: null, endBinding: null,
        startArrowhead: null, endArrowhead: null,
      }));
      elements.push(base(`${edge.id}-label`, {
        type: 'text', x: (sx + ex) / 2 - label.length * 3.5, y: (sy + ey) / 2 - 18, width: label.length * 7, height: 15,
        strokeColor: '#5c6672', backgroundColor: 'transparent', text: label, originalText: label,
        fontSize: 12, fontFamily: 3, textAlign: 'center', verticalAlign: 'top', containerId: null, lineHeight: 1.25,
      }));
      continue;
    }
    const startX = from.x + from.width / 2;
    const startY = from.y + from.height / 2;
    elements.push(base(edge.id, {
      type: 'arrow',
      x: startX,
      y: startY,
      width: (to.x + to.width / 2) - startX,
      height: (to.y + to.height / 2) - startY,
      strokeColor: '#5c6672',
      backgroundColor: 'transparent',
      points: [[0, 0], [(to.x + to.width / 2) - startX, (to.y + to.height / 2) - startY]],
      startBinding: { elementId: from.id, focus: 0, gap: 4 },
      endBinding: { elementId: to.id, focus: 0, gap: 4 },
      startArrowhead: null,
      endArrowhead: 'arrow',
      ...(diagramType === 'class' && (edge.raw.kind === 'implements' || edge.raw.kind === 'dependency') ? { strokeStyle: 'dashed' } : {}),
    }));
    if (diagramType === 'class') {
      // The relation kind, and any multiplicity, as text: the arrowhead alone
      // cannot say extends from composition.
      const cards = edge.raw.fromCardinality || edge.raw.toCardinality ? ` [${edge.raw.fromCardinality ?? ''}] — [${edge.raw.toCardinality ?? ''}]` : '';
      const label = `${edge.raw.kind}${edge.label ? `: ${edge.label}` : ''}${cards}`;
      const mx = (startX + to.x + to.width / 2) / 2;
      const my = (startY + to.y + to.height / 2) / 2;
      elements.push(base(`${edge.id}-label`, {
        type: 'text', x: mx - label.length * 3.5, y: my - 8, width: label.length * 7, height: 15,
        strokeColor: '#5c6672', backgroundColor: 'transparent', text: label, originalText: label,
        fontSize: 12, fontFamily: 3, textAlign: 'center', verticalAlign: 'top', containerId: null, lineHeight: 1.25,
      }));
    }
  }

  const content = `${JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'mirofy',
    elements,
    appState: { viewBackgroundColor: '#ffffff', gridSize: null },
    files: {},
  }, null, 2)}\n`;

  if (diagramType === 'class') {
    const members = nodes.reduce((sum, node) => sum + (node.card ? node.card.fields.length + node.card.methods.length : 0), 0);
    if (members) extraLoss.push(`${members} member(s) (fields and methods) are not drawn: each class is a box with its name`);
    if (edges.length) extraLoss.push(`UML end notation is not drawn: Excalidraw has no hollow triangle or diamond, so each of ${edges.length} relation(s) carries its kind in its label instead`);
  }
  if (erd && edges.length) {
    extraLoss.push(`crow's-foot notation is not drawn: Excalidraw has no such arrowhead, so each of ${edges.length} relationship(s) carries its cardinality in its label instead`);
  }
  return { content, extension: '.excalidraw', dropped: [...lossReport(document, relationships, { layout: graph.layout }), ...(graph.dropped ?? []), ...extraLoss, ...structureLoss(document, 'Excalidraw')] };
}
