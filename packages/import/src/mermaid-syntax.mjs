// The Mermaid text rules both directions share: how a string is escaped to sit
// inside a label, which words and spellings an id may not use in each grammar,
// and the shape each component type is drawn with. They live in the import
// package because it ships and export does not: `mirofy verify` redraws a
// diagram with them, and a label from a repository must be escaped the same
// way wherever Mermaid is written.

const ENTITY = {
  '#': '#35;', '&': '#amp;', '"': '#quot;', '[': '#91;', ']': '#93;', '|': '#124;', '<': '#lt;', '>': '#gt;', ';': '#59;', '%': '#37;',
};

/**
 * Mermaid entity codes for the characters that end a label, a statement or an
 * edge. One pass, because every code written ends in `;` and starts with `#`,
 * both of which are themselves escaped: a second pass would escape the codes.
 * A newline would end the statement, so whitespace runs become one space.
 * `%` is escaped because `%%` opens a comment or a `%%{init}%%` directive
 * anywhere on a line, and a repository label must not configure the renderer.
 */
export function escapeMermaid(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[#&"[\]|<>;%]/g, (character) => ENTITY[character]);
}

/** The importer's shape table, inverted: type -> [open, close]. */
export const SHAPE = {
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
export const RESERVED = {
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
export const UNSAFE = {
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
export function mermaidIds(nodes, grammar) {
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

