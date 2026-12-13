// Mermaid export (row 6.26) -- the inverse of the Mermaid importer (row 1.13).
//
// Mermaid is the one diagram format that renders where people already write:
// GitHub and GitLab markdown, Notion, Obsidian, most wikis. Exporting to it is
// the cheapest way out of this tool, and, because the importer reads it, the
// cheapest way back in. That second half is the design constraint: what this
// writes is the syntax `packages/import/src/mermaid.mjs` reads, so a flowchart
// that leaves comes back with the same ids, types and edges. A Mermaid file
// that renders but does not come back is a one-way door.
//
// Mapping, the importer's read backwards:
//
//   architecture / workflow / dataflow  -> flowchart LR
//       Component type is carried by node SHAPE, using the importer's own
//       shape table inverted, so `database` leaves as a cylinder and comes
//       back as `database`. Boundaries become subgraphs, which the importer
//       reads back as boundaries (kind `region`: Mermaid has no kinds).
//
//   sequence   -> sequenceDiagram  (messages in `y` order: order is meaning)
//   lifecycle  -> stateDiagram-v2
//   timeline   -> timeline  (one time period per distinct date, in time order;
//                 a span becomes a period of its own, "from to to")
//   erd        -> erDiagram  (export only: the importer does not read it yet,
//                              so the test checks the grammar's shape instead)
//   waterfall  -> gantt, dateFormat x (Mermaid has no trace grammar; a gantt
//       is time on one axis and a row per task, which is the closest thing).
//       One way only: the importer does not read gantt.
//   class      -> classDiagram  (export only, for the same reason)
//
// Like the draw.io and Excalidraw exporters this is LOSSY and says so, from
// the document, every time. Mermaid lays a diagram out itself and has no
// lanes, no citations and no provenance; an export that stayed quiet about
// that would hand someone a file that looks complete and is not.

import { toGraph, lossReport } from './drawio.mjs';
import { diagramType as describeType } from '../../core/renderers/shared/diagram-types.mjs';
import { layoutTree, treeStructureProblems } from '../../core/renderers/tree/tree-layout.mjs';
import { parseInstant } from '../../core/renderers/timeline/layout.mjs';
import { erdModel } from '../../core/renderers/shared/erd-layout.mjs';
import { criticalPath } from '../../core/renderers/waterfall/waterfall-model.mjs';
import { classModel, stereotypeText } from '../../core/renderers/shared/class-layout.mjs';

const asArray = (value) => (Array.isArray(value) ? value : []);

const ENTITY = {
  '#': '#35;', '&': '#amp;', '"': '#quot;', '[': '#91;', ']': '#93;', '|': '#124;', '<': '#lt;', '>': '#gt;', ';': '#59;',
};

/**
 * Mermaid entity codes for the characters that end a label, a statement or an
 * edge. One pass, because every code written ends in `;` and starts with `#`,
 * both of which are themselves escaped: a second pass would escape the codes.
 * A newline would end the statement, so whitespace runs become one space.
 */
export function escapeMermaid(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[#&"[\]|<>;]/g, (character) => ENTITY[character]);
}

/** The importer's shape table, inverted: type -> [open, close]. */
const SHAPE = {
  database: ['[(', ')]'],
  external: ['((', '))'],
  messagebus: ['{{', '}}'],
  backend: ['[', ']'],
  frontend: ['(', ')'],
  security: ['{', '}'],
};

// Words each grammar reads as syntax before it reads them as an id. Mermaid's
// own documentation warns about `end` in flowcharts; the rest are the
// statement keywords of each grammar, which a node of that name would collide
// with at the start of a line.
const RESERVED = {
  flowchart: new Set(['end', 'subgraph', 'graph', 'flowchart', 'style', 'linkStyle', 'classDef', 'class', 'click', 'direction',
    'default']),
  sequence: new Set(['participant', 'actor', 'as', 'loop', 'alt', 'else', 'opt', 'par', 'and', 'rect', 'end', 'note', 'over',
    'left', 'right', 'of', 'critical', 'break', 'option', 'activate', 'deactivate', 'autonumber', 'title', 'box', 'create',
    'destroy', 'link', 'links', 'properties', 'details']),
  state: new Set(['state', 'end', 'note', 'direction', 'classDef', 'class', 'style']),
  er: new Set(['erDiagram', 'title', 'direction', 'style', 'classDef', 'class', 'accTitle', 'accDescr']),
  // Gantt reads these as task tags or directives when they stand where an id goes.
  gantt: new Set(['crit', 'done', 'active', 'milestone', 'after', 'until', 'section', 'title', 'dateFormat', 'axisFormat',
    'tickInterval', 'excludes', 'includes', 'todayMarker', 'weekday']),
  class: new Set(['classDiagram', 'class', 'direction', 'note', 'namespace', 'style', 'classDef', 'cssClass', 'callback', 'link', 'click', 'end', 'title', 'accTitle', 'accDescr']),
};

// What each grammar cannot hold inside an id. A flowchart reads `--` as the
// start of an arrow; a sequence diagram reads `-x` as a cross arrow; a state
// diagram reads any hyphen as part of `-->`. And a keyword followed by a
// hyphen (`end-user`) can lex as the keyword with the rest left over, so a
// keyword prefix is renamed too.
const UNSAFE = {
  flowchart: /--|-$|^(end|graph|style|class|click|default|subgraph|linkStyle|classDef|direction|flowchart)-/,
  sequence: /--|-x|-$|^(loop|alt|opt|par|note|end|rect|critical|break|activate|deactivate|participant|actor|autonumber)-/,
  state: /-/,
  // Entity names take letters, digits, `_` and `-`, which every schema id
  // already is; only the keywords above need renaming.
  er: /^$/,
  gantt: /-$/,
  // Class names take letters, digits and `_`; a hyphen reads as part of an arrow.
  class: /-/,
};

/**
 * Give every node an id this grammar can hold, keeping the original where it
 * already can. A rename breaks the round trip for that node, so it is reported.
 */
function mermaidIds(nodes, grammar) {
  const taken = new Set(nodes.map((node) => node.id));
  const ids = new Map();
  const renamed = [];
  for (const node of nodes) {
    const id = String(node.id);
    if (!RESERVED[grammar].has(id) && !UNSAFE[grammar].test(id)) {
      ids.set(id, id);
      continue;
    }
    let base = id.replace(/-+/g, '_');
    if (RESERVED[grammar].has(base) || base === id) base = `${base}_`;
    let candidate = base;
    for (let n = 2; taken.has(candidate); n += 1) candidate = `${base}${n}`;
    taken.add(candidate);
    ids.set(id, candidate);
    renamed.push(`${id} → ${candidate}`);
  }
  return { ids, renamed };
}

/** The node collection each type keeps its own fields on (toGraph flattens them). */
function rawNodes(document, diagramType) {
  const key = describeType(diagramType)?.nodes ?? 'nodes';
  return asArray(document[key]).length > 0 ? asArray(document[key]) : asArray(document.components);
}

/**
 * Boundaries as a containment tree. A boundary whose members are all inside
 * another nests inside it; a node lives in the deepest boundary holding it.
 * Mermaid gives a node exactly one subgraph, so a node in two boundaries that
 * do not nest is placed in one and counted.
 */
function boundaryTree(document, known) {
  const boundaries = asArray(document.boundaries).map((boundary, index) => ({
    index,
    label: boundary.label ?? boundary.kind ?? `boundary ${index}`,
    wraps: new Set(asArray(boundary.wraps).filter((id) => known.has(id))),
    parent: null,
    depth: 0,
  }));
  const empty = boundaries.filter((b) => b.wraps.size === 0).length;
  const live = boundaries.filter((b) => b.wraps.size > 0)
    .sort((a, b) => b.wraps.size - a.wraps.size || a.index - b.index);

  const contains = (outer, inner) => [...inner.wraps].every((id) => outer.wraps.has(id));
  for (const [position, boundary] of live.entries()) {
    // The tightest earlier boundary that holds all of this one.
    const holders = live.slice(0, position).filter((outer) => contains(outer, boundary));
    const parent = holders.sort((a, b) => b.depth - a.depth)[0] ?? null;
    boundary.parent = parent;
    boundary.depth = parent ? parent.depth + 1 : 0;
  }

  const home = new Map();
  let overlapping = 0;
  for (const id of known) {
    const holders = live.filter((boundary) => boundary.wraps.has(id));
    if (holders.length === 0) continue;
    const deepest = holders.reduce((best, b) => (b.depth > best.depth ? b : best));
    const ancestors = new Set();
    for (let b = deepest; b; b = b.parent) ancestors.add(b);
    if (holders.some((b) => !ancestors.has(b))) overlapping += 1;
    home.set(id, deepest);
  }
  return { live, home, empty, overlapping };
}

const ARROW = { dashed: '-.->', emphasis: '==>' };

function treeDirection(document) {
  const list = asArray(document.nodes);
  if (!list.length || treeStructureProblems(list).length) return 'TD';
  return layoutTree(list, { orientation: document.meta?.orientation }).orientation === 'left-right' ? 'LR' : 'TD';
}

function flowchart(document, diagramType, nodes, edges, losses) {
  const { ids, renamed } = mermaidIds(nodes, 'flowchart');
  const raw = new Map(rawNodes(document, diagramType).map((node) => [node.id, node]));
  const { live, home, empty, overlapping } = diagramType === 'architecture'
    ? boundaryTree(document, new Set(ids.keys()))
    : { live: [], home: new Map(), empty: 0, overlapping: 0 };

  const nodeLine = (node) => {
    // The document's own type, not toGraph's `external` default for a node
    // with none: drawing an untyped node as a circle would read back as an
    // outside actor, a type nobody wrote.
    const [open, close] = SHAPE[node.rawType] ?? SHAPE.backend;
    return `${ids.get(node.id)}${open}"${escapeMermaid(node.label)}"${close}`;
  };

  // A subgraph id shares the namespace of node ids; a clash would merge them.
  let prefix = 'boundary_';
  while ([...ids.values()].some((id) => id.startsWith(prefix))) prefix = `_${prefix}`;

  // Mermaid has no tree grammar, so a tree is a flowchart whose direction
  // is the tree's own: top-down reads as TD, left-right as LR.
  const lines = [diagramType === 'tree' ? `flowchart ${treeDirection(document)}` : 'flowchart LR'];
  const emit = (boundary, indent) => {
    const pad = '  '.repeat(indent);
    for (const node of nodes) {
      if ((home.get(node.id) ?? null) === boundary) lines.push(`${pad}${nodeLine(node)}`);
    }
    for (const child of live.filter((b) => b.parent === boundary)) {
      lines.push(`${pad}subgraph ${prefix}${child.index}["${escapeMermaid(child.label)}"]`);
      emit(child, indent + 1);
      lines.push(`${pad}end`);
    }
  };
  emit(null, 1);

  for (const edge of edges) {
    const arrow = ARROW[edge.variant] ?? '-->';
    const label = edge.label ? `|"${escapeMermaid(edge.label)}"|` : '';
    lines.push(`  ${ids.get(edge.from)} ${arrow}${label} ${ids.get(edge.to)}`);
  }

  if (renamed.length) losses.push(`${renamed.length} id(s) renamed to be valid Mermaid, so they will not round-trip: ${renamed.join(', ')}`);
  if (overlapping) losses.push(`${overlapping} component(s) sit in more than one boundary; Mermaid puts each in one subgraph`);
  if (empty) losses.push(`${empty} boundary/boundaries wrap no component that is there and were left out`);
  const untyped = nodes.filter((node) => !SHAPE[node.rawType]).map((node) => node.rawType ?? '(none)');
  if (untyped.length) {
    losses.push(`${untyped.length} node(s) of type ${[...new Set(untyped)].join(', ')} have no Mermaid shape and are drawn as rectangles (read back as backend)`);
  }
  const sublabels = nodes.filter((node) => raw.get(node.id)?.sublabel).length;
  if (sublabels) losses.push(`${sublabels} sublabel(s) are not carried`);
  return lines;
}

function sequenceDiagram(document, nodes, edges, losses) {
  const { ids, renamed } = mermaidIds(nodes, 'sequence');
  const lines = ['sequenceDiagram'];
  for (const node of nodes) lines.push(`  participant ${ids.get(node.id)} as ${escapeMermaid(node.label)}`);
  // Stable sort by `y`: in a sequence diagram order IS the meaning.
  const ordered = edges.map((edge, index) => ({ edge, index }))
    .sort((a, b) => (a.edge.y ?? a.index) - (b.edge.y ?? b.index) || a.index - b.index);
  for (const { edge } of ordered) {
    const arrow = edge.variant === 'dashed' || edge.variant === 'return' ? '-->>' : '->>';
    lines.push(`  ${ids.get(edge.from)} ${arrow} ${ids.get(edge.to)}: ${escapeMermaid(edge.label)}`);
  }
  if (renamed.length) losses.push(`${renamed.length} id(s) renamed to be valid Mermaid, so they will not round-trip: ${renamed.join(', ')}`);
  const notes = edges.filter((edge) => edge.note).length;
  if (notes) losses.push(`${notes} message note(s) are not carried`);
  const typed = nodes.filter((node) => node.typed).length;
  if (typed) losses.push(`${typed} participant type(s) have no counterpart in a sequence diagram`);
  return lines;
}

function stateDiagram(document, nodes, edges, losses) {
  const { ids, renamed } = mermaidIds(nodes, 'state');
  const lines = ['stateDiagram-v2'];
  // `id : label` rather than `state "label" as id`: both are Mermaid, and this
  // one is the form the importer reads.
  for (const node of nodes) lines.push(`  ${ids.get(node.id)} : ${escapeMermaid(node.label)}`);
  for (const edge of edges) {
    const label = edge.label ? ` : ${escapeMermaid(edge.label)}` : '';
    lines.push(`  ${ids.get(edge.from)} --> ${ids.get(edge.to)}${label}`);
  }
  if (renamed.length) losses.push(`${renamed.length} id(s) renamed to be valid Mermaid, so they will not round-trip: ${renamed.join(', ')}`);
  // State types are not written as `[*]`. The importer reads `[*]` as new
  // states of its own (`start`, `done`), so a round trip would invent two
  // states rather than type the existing ones, and `[*]` cannot tell success
  // from failure anyway. `active` is what the importer gives every state, so
  // it is the one type that survives.
  const other = nodes.filter((node) => node.rawType && node.rawType !== 'active');
  if (other.length) {
    losses.push(`${other.length} state type(s) (${[...new Set(other.map((node) => node.rawType))].join(', ')}) have no counterpart in a state diagram`);
  }
  return lines;
}

/** Milliseconds per unit of a waterfall's `unit`. */
const MS_PER = { us: 0.001, ms: 1, s: 1000 };

function ganttChart(document, nodes, edges, losses) {
  const { ids, renamed } = mermaidIds(nodes, 'gantt');
  const perMs = MS_PER[document.unit] ?? 1;
  const spans = nodes.map((node) => node.raw);
  const origin = Math.min(...spans.map((span) => span.start));
  const extentMs = (Math.max(...spans.map((span) => span.end)) - origin) * perMs;
  // dateFormat x reads each time as a millisecond epoch, so the trace is
  // shifted to start at 0 and the axis printed as elapsed time.
  const axisFormat = extentMs < 1000 ? '%L ms' : extentMs < 60000 ? '%S.%L s' : '%M:%S';
  const critical = new Set(criticalPath(document));
  const lines = ['gantt', '  dateFormat x', `  axisFormat ${axisFormat}`];
  let rounded = 0;
  for (const node of nodes) {
    const span = node.raw;
    const exactStart = (span.start - origin) * perMs;
    const exactEnd = (span.end - origin) * perMs;
    const start = Math.round(exactStart);
    const end = Math.round(exactEnd);
    if (start !== exactStart || end !== exactEnd) rounded += 1;
    // A colon ends a gantt task's name; everything after it is read as data.
    const name = escapeMermaid(node.label).replace(/:/g, '#58;');
    const tag = critical.has(span.id) ? 'crit, ' : '';
    lines.push(`  ${name} :${tag}${ids.get(node.id)}, ${start}, ${end}`);
  }
  if (renamed.length) losses.push(`${renamed.length} id(s) renamed to be valid Mermaid, so they will not round-trip: ${renamed.join(', ')}`);
  // Mermaid formats the axis as a clock time in the viewer's time zone, not
  // as elapsed time. Milliseconds and seconds never wrap or shift within a
  // minute-long trace; past a minute the axis reads minutes, which wrap every
  // hour and shift by half an hour in a time zone with a half-hour offset.
  if (extentMs >= 60000) {
    losses.push(`the axis prints elapsed time as minutes:seconds of a clock, which wraps every 60 minutes and shifts in time zones `
      + `with a half-hour offset; this trace runs ${Math.round(extentMs / 1000)} s, so read long offsets from the task times`);
  }
  if (rounded) losses.push(`${rounded} span(s) had start or end times finer than a millisecond, rounded to whole milliseconds`);
  losses.push('parent/child nesting is carried by row order only: gantt has no indentation');
  if (edges.length) losses.push(`${edges.length} span link(s) have no counterpart in a gantt chart`);
  const detailed = spans.filter((span) => span.detail).length;
  if (detailed) losses.push(`${detailed} span detail(s) are not carried`);
  losses.push('a gantt chart does not come back through `mirofy import mermaid`');
  return lines;
}

/**
 * Mermaid's `timeline` grammar: `period : event : event`, one period per line.
 *
 * It has no lanes, kinds, spans or arrows, so what survives is the order of
 * things and their names. Periods are written in time order whatever order
 * the document listed them in -- Mermaid draws periods in the order it reads
 * them, and a timeline drawn out of order says something false. A colon in a
 * label or a date-time would start a new event, so it is entity-escaped like
 * the other statement-ending characters.
 */
function timelineDiagram(document, losses) {
  const text = (value) => escapeMermaid(value).replaceAll(':', '#58;');
  // The renderer's own parser, not Date.parse: Date.parse reads a date-time
  // with no offset in the exporting machine's zone and rolls 2024-02-30 into
  // March, so the order would depend on where the export ran.
  let unreadable = 0;
  const dated = (value) => {
    if (typeof value === 'number') return value;
    const instant = parseInstant(value);
    if (instant) return instant.ms;
    unreadable += 1;
    return Number.POSITIVE_INFINITY;
  };
  const periods = new Map();
  const add = (key, sortKey, label) => {
    if (!periods.has(key)) periods.set(key, { sortKey, labels: [] });
    periods.get(key).labels.push(label);
  };
  for (const event of asArray(document.events)) {
    const at = event.at ?? event.order;
    add(String(at), dated(at), event.label);
  }
  for (const span of asArray(document.spans)) {
    add(`${span.from} to ${span.to}`, dated(span.from), span.label);
  }
  const lines = ['timeline'];
  if (document.meta?.title) lines.push(`  title ${text(document.meta.title)}`);
  const ordered = [...periods.entries()].sort((a, b) => (a[1].sortKey === b[1].sortKey ? 0
    : a[1].sortKey < b[1].sortKey ? -1 : 1));
  if (unreadable) losses.push(`${unreadable} date(s) could not be read as an ISO date and were placed last`);
  for (const [period, { labels }] of ordered) lines.push(`  ${text(period)} : ${labels.map(text).join(' : ')}`);

  const kinds = asArray(document.events).length;
  if (kinds) losses.push(`${kinds} event(s) lose their kind (milestone, release, incident, change, note): a Mermaid timeline has none`);
  const spans = asArray(document.spans).length;
  if (spans) losses.push(`${spans} span(s) become periods of their own; their extent is written as text, not drawn`);
  const relationships = asArray(document.relationships).length;
  if (relationships) losses.push(`${relationships} relationship(s) have no counterpart in a Mermaid timeline and were left out`);
  const details = asArray(document.events).filter((event) => event.detail).length;
  if (details) losses.push(`${details} event detail(s) are not carried`);
  if (kinds || spans) losses.push('dates are written as the document\'s ISO values, not as the localized dates the diagram shows');
  return lines;
}

// Crow's-foot ends in Mermaid's ER grammar, written on the left and on the
// right of the line.
const ER_LEFT = { one: '||', 'zero-or-one': '|o', 'zero-or-many': '}o' };
const ER_RIGHT = { one: '||', 'zero-or-one': 'o|', 'zero-or-many': 'o{' };
// What an attribute's type and name may hold. Anything else is replaced and
// the replacement reported.
const ER_TOKEN = /^[A-Za-z_*][A-Za-z0-9_\-[\]()]*$/;
const erToken = (value) => {
  const raw = String(value ?? '');
  if (ER_TOKEN.test(raw)) return { token: raw, changed: false };
  let token = raw.replace(/[^A-Za-z0-9_\-[\]()]+/g, '_');
  if (!/^[A-Za-z_*]/.test(token)) token = `_${token}`;
  return { token, changed: true };
};

function erDiagram(document, nodes, losses) {
  const model = erdModel(document);
  const { ids, renamed } = mermaidIds(nodes, 'er');
  const lines = ['erDiagram'];
  let rewritten = 0;
  for (const entity of model.entities) {
    if (!ids.has(entity.id)) continue;
    if (!entity.columns.length) {
      lines.push(`  ${ids.get(entity.id)} {`, '  }');
      continue;
    }
    lines.push(`  ${ids.get(entity.id)} {`);
    for (const column of entity.columns) {
      const type = erToken(column.type);
      const name = erToken(column.name);
      if (type.changed || name.changed) rewritten += 1;
      const keys = column.badges.map((badge) => (badge === 'UQ' ? 'UK' : badge));
      // Mermaid has no nullability; the attribute comment carries it.
      const comment = column.nullable ? ' "nullable"' : '';
      lines.push(`    ${type.token} ${name.token}${keys.length ? ` ${keys.join(', ')}` : ''}${comment}`);
    }
    lines.push('  }');
  }
  for (const r of model.relationships) {
    // `--` is identifying (the key is part of the child's primary key),
    // `..` is not: Mermaid's own distinction, and the schema says which.
    const line = r.identifying ? '--' : '..';
    lines.push(`  ${ids.get(r.from)} ${ER_LEFT[r.fromEnd]}${line}${ER_RIGHT[r.toEnd]} ${ids.get(r.to)} : "${escapeMermaid(r.rel.label ?? '')}"`);
  }
  if (renamed.length) losses.push(`${renamed.length} id(s) renamed to be valid Mermaid: ${renamed.join(', ')}`);
  if (rewritten) losses.push(`${rewritten} column name(s) or type(s) held characters Mermaid's ER grammar cannot, and were rewritten with _`);
  const relabelled = model.entities.filter((entity) => entity.label !== entity.id).length;
  if (relabelled) losses.push(`${relabelled} entity label(s) differ from the id; Mermaid shows the id`);
  const fkTargets = model.entities.flatMap((entity) => entity.columns.filter((column) => column.fk)).length;
  if (fkTargets) losses.push(`${fkTargets} foreign key target(s) (which column a key references) are not carried; the FK marker and the relationship line are`);
  return lines;
}

// Each relation kind as Mermaid writes it, read left to right: the arrow
// head or diamond sits on the side it points at, so inheritance is written
// supertype first and the whole of a composition first.
const CLASS_ARROW = {
  extends: { left: 'to', arrow: '<|--' },
  implements: { left: 'to', arrow: '<|..' },
  composition: { left: 'from', arrow: '*--' },
  aggregation: { left: 'from', arrow: 'o--' },
  association: { left: 'from', arrow: '-->' },
  dependency: { left: 'from', arrow: '..>' },
};

// Generics are written with tildes in Mermaid's class grammar.
// Mermaid does not accept a comma inside `~...~`, so a generic's commas
// become a single low quotation mark (U+201A), which reads as one and is
// counted in the loss report.
const classType = (value) => String(value ?? '').replaceAll('<', '~').replaceAll('>', '~').replace(/\s*,\s*/g, '\u201a').replace(/[{}"\n\r]/g, ' ');

function classDiagram(document, nodes, losses) {
  const model = classModel(document);
  const { ids, renamed } = mermaidIds(nodes, 'class');
  const lines = ['classDiagram'];
  for (const entry of model.classes) {
    const id = ids.get(entry.id);
    const head = entry.label !== entry.id ? `${id}["${escapeMermaid(entry.label)}"]` : id;
    const stereotype = stereotypeText(entry).replace(/^«|»$/g, '');
    const members = [...entry.fields, ...entry.methods];
    if (!members.length && !stereotype) {
      lines.push(`  class ${head}`);
      continue;
    }
    lines.push(`  class ${head} {`);
    if (stereotype) lines.push(`    <<${stereotype}>>`);
    for (const member of members) {
      const marker = member.abstract ? '*' : member.static ? '$' : '';
      const name = classType(member.name);
      if (member.kind === 'method') {
        const call = name.includes('(') ? name : `${name}()`;
        lines.push(`    ${member.visibility}${call}${marker}${member.type ? ` ${classType(member.type)}` : ''}`);
      } else {
        lines.push(`    ${member.visibility}${member.type ? `${classType(member.type)} ` : ''}${name}${marker}`);
      }
    }
    lines.push('  }');
  }
  for (const r of model.relations) {
    const shape = CLASS_ARROW[r.kind];
    const left = shape.left === 'from' ? r.from : r.to;
    const right = shape.left === 'from' ? r.to : r.from;
    const leftCard = r.rel[`${shape.left === 'from' ? 'from' : 'to'}Cardinality`];
    const rightCard = r.rel[`${shape.left === 'from' ? 'to' : 'from'}Cardinality`];
    const label = r.rel.label ? ` : ${escapeMermaid(r.rel.label)}` : '';
    lines.push(`  ${ids.get(left)}${leftCard ? ` "${escapeMermaid(leftCard)}"` : ''} ${shape.arrow}${rightCard ? ` "${escapeMermaid(rightCard)}"` : ''} ${ids.get(right)}${label}`);
  }
  if (renamed.length) losses.push(`${renamed.length} id(s) renamed to be valid Mermaid: ${renamed.join(', ')}`);
  const commas = model.classes.flatMap((entry) => [...entry.fields, ...entry.methods]).filter((m) => `${m.name}${m.type ?? ''}`.includes(',')).length;
  if (commas) losses.push(`${commas} member(s) have a comma in a name or generic type, written as ‚ (U+201A): Mermaid's class grammar does not accept commas there`);
  const external = model.classes.filter((entry) => entry.external).length;
  if (external) losses.push(`${external} external class(es) are marked only by an <<external>> annotation; Mermaid does not draw them dashed`);
  const both = model.classes.filter((entry) => stereotypeText(entry).includes(',')).length;
  if (both) losses.push(`${both} class(es) carry more than one stereotype, written as one comma-separated annotation`);
  return lines;
}

/** What Mermaid in particular cannot hold, beyond what every export loses. */
function structureLosses(document) {
  const losses = [];
  const count = (key, noun) => {
    const n = asArray(document[key]).length;
    if (n) losses.push(`${n} ${noun} have no counterpart in Mermaid`);
  };
  count('lanes', 'lane(s)');
  count('stages', 'stage(s)');
  count('phases', 'phase(s)');
  count('groups', 'group(s)');
  count('segments', 'segment(s)');
  count('activations', 'activation(s)');
  count('cards', 'card(s)');
  return losses;
}

/**
 * Convert to Mermaid text.
 *
 * @returns {{content: string, extension: string, dropped: string[]}}
 */
export function toMermaid(document, diagramType) {
  const graph = toGraph(document, diagramType);
  const raw = new Map(rawNodes(document, diagramType).map((node) => [node.id, node]));
  const nodes = graph.nodes.map((node) => {
    const rawType = raw.get(node.id)?.type ?? raw.get(node.id)?.kind;
    return { ...node, rawType, typed: Boolean(rawType) };
  });
  const known = new Set(nodes.map((node) => node.id));

  // An edge to a node that is not there would make Mermaid draw the missing
  // end as a node of its own: an invented component. It is left out instead.
  const edges = [];
  let dangling = 0;
  for (const [index, relationship] of graph.relationships.entries()) {
    if (!known.has(relationship.from) || !known.has(relationship.to)) {
      dangling += 1;
      continue;
    }
    edges.push({ ...graph.edges[index], variant: relationship.variant, y: relationship.y, note: relationship.note });
  }

  const losses = [];
  // The grammar is the registry's `mermaid` field; an unregistered type is
  // written as a flowchart, as it always was.
  const grammar = describeType(diagramType)?.mermaid ?? 'flowchart';
  const body = grammar === 'timeline' ? timelineDiagram(document, losses)
    : grammar === 'sequence' ? sequenceDiagram(document, nodes, edges, losses)
    : grammar === 'state' ? stateDiagram(document, nodes, edges, losses)
    : grammar === 'er' ? erDiagram(document, nodes, losses)
    : grammar === 'gantt' ? ganttChart(document, nodes, edges, losses)
    : grammar === 'class' ? classDiagram(document, nodes, losses)
      : flowchart(document, diagramType, nodes, edges, losses);

  if (dangling && grammar !== 'timeline') losses.push(`${dangling} relationship(s) point at a node that is not there and were left out`);
  if (rawNodes(document, diagramType).some((node) => Array.isArray(node.pos))) {
    losses.push('authored positions are not carried; Mermaid lays the diagram out itself');
  }

  // The title rides in a comment: Mermaid's own title syntax is front matter,
  // which the importer would read as an unknown diagram kind.
  // A leading `{` is escaped too: `%%{` opens a Mermaid directive, and a
  // title must never be read as configuration.
  const title = escapeMermaid(document.meta?.title ?? '').replace(/^\{/, '#123;');
  const content = `${title ? `%% ${title}\n` : ''}${body.join('\n')}\n`;
  return {
    content,
    extension: '.mmd',
    // A gantt chart has a time axis and a `crit` tag, so those are carried.
    dropped: [
      ...lossReport(document, graph.relationships, grammar === 'gantt' ? { layout: false, timeAxis: true, critical: true } : { layout: false }),
      ...structureLosses(document),
      ...losses,
    ],
  };
}
