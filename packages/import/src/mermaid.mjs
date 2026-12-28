// Mermaid import (row 1.13): pasted Mermaid becomes a typed document the
// renderers already accept.
//
// Hand-written, because row 6.9 forbids runtime dependencies. That is a real
// constraint on how much syntax this understands, and the honest response is
// the scanner rule, applied here unchanged:
//
//   NEVER guess. A line the reader does not understand becomes a Gap naming
//   the line number and its text -- never a silently dropped node, never an
//   invented edge.
//
// An importer that quietly discards what it cannot parse produces a diagram
// that is confidently wrong about the very thing it was asked to convert,
// and the person who pasted the Mermaid has no way to notice.
//
// Mapping, and why each target guesses least:
//
//   flowchart / graph  -> architecture
//       A flowchart is boxes and arrows. Architecture is the only type that
//       requires neither lanes nor positions, so it invents nothing.
//       Subgraphs become boundaries, all of kind `region`.
//
//   sequenceDiagram    -> sequence
//       Direct. `y` is required by the schema and derived from message ORDER,
//       which the source genuinely carries: it is sequence, not layout.
//
//   stateDiagram(-v2)  -> lifecycle
//       Direct, except lifecycle requires a lane and a state diagram has
//       none. ONE lane, explicitly named, rather than several invented ones --
//       the absence of lane information made visible instead of fabricated
//       into domain structure.

const SUPPORTED = ['flowchart', 'graph', 'sequenceDiagram', 'stateDiagram', 'stateDiagram-v2'];

/** Mermaid node shapes, and the component type each reads as. */
const SHAPES = [
  { open: '[(', close: ')]', type: 'database' },   // cylinder: storage
  { open: '((', close: '))', type: 'external' },   // circle: an outside actor
  { open: '{{', close: '}}', type: 'messagebus' }, // hexagon: a bus
  { open: '[', close: ']', type: 'backend' },      // rectangle: a service
  { open: '(', close: ')', type: 'frontend' },     // rounded: a surface
  { open: '{', close: '}', type: 'security' },     // diamond: a decision/gate
];

// Mermaid's entity codes: `#quot;`, `#amp;`, `#lt;`, `#gt;` and decimal
// `#NN;`. Mermaid renders them as the character, so the document carries the
// character; leaving them encoded would put `#quot;` on the canvas. One pass,
// left to right, so `#35;quot;` is `#quot;` and not a second decode of it.
const NAMED = { quot: '"', amp: '&', lt: '<', gt: '>' };
export function decodeEntities(value) {
  return String(value ?? '').replace(/#(quot|amp|lt|gt|\d+);/g, (match, code) => {
    if (NAMED[code]) return NAMED[code];
    const point = Number(code);
    return point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
}

const clean = (value) => decodeEntities(String(value ?? '').trim().replace(/^["']|["']$/g, ''));

/** Read one endpoint token without touching any state: `{id, type, label}`, or null. */
function readNode(token) {
  const raw = token.trim();
  if (!raw) return null;
  for (const shape of SHAPES) {
    const start = raw.indexOf(shape.open);
    if (start <= 0 || !raw.endsWith(shape.close)) continue;
    const id = raw.slice(0, start).trim();
    const label = clean(raw.slice(start + shape.open.length, raw.length - shape.close.length));
    if (!id) continue;
    // `evil stuff["y"]` is no node Mermaid draws: an id holds no space, as `a b --> c` is no edge.
    if (/\s/.test(id)) return null;
    return { id, type: shape.type, label };
  }
  // A bare id with no shape: legitimate Mermaid, and the node may have been
  // (or may later be) declared with a shape elsewhere. Anything after the id
  // is text this reader does not understand, so it is not an id.
  if (!/^[A-Za-z_][\w-]*$/.test(raw)) return null;
  return { id: raw, type: 'backend', label: '' };
}

function parseNode(token, nodes, order, lines, line) {
  const read = readNode(token);
  return read ? recordNode(read, nodes, order, lines, line) : null;
}

function recordNode(read, nodes, order, lines, line) {
  if (!nodes.has(read.id)) {
    nodes.set(read.id, { id: read.id, type: read.type, label: read.label || read.id });
    order.push(read.id);
    lines.set(read.id, line);
  } else if (read.label) {
    nodes.get(read.id).label = read.label;
  }
  return read.id;
}

// Link families, tried longest first at each position outside quotes and node
// shapes. One regular expression over a whole line cannot do this: it splits at
// the first arrow it meets, so a chain loses every end but two and an arrow
// inside a quoted label cuts the label in half.
// The labelled forms carry their text between an opener and a closing arrow.
// The closers of a line are found once, by one global scan, and consumed in
// order, so a line of thousands of `-- ` openers costs one pass and not one
// pass per opener.
const LABELLED = [
  { opener: /-- +(?=\S)/y, closer: /-{2,}>/g, link: () => '-->' },
  { opener: /-\. +(?=\S)/y, closer: /\.+->/g, link: (arrow) => `-${arrow}` },
  { opener: /== +(?=\S)/y, closer: /={2,}>/g, link: (arrow) => arrow },
];
const PLAIN = [/<-{2,}>/y, /<-\.+->/y, /<={2,}>/y, /-{2,}>/y, /={2,}>/y, /-\.+->/y, /-{3,}/y, /={3,}/y, /-\.+-/y, /~{3,}/y];

const linkKind = (link) => (link.startsWith('<') ? 'bidirectional' : link.endsWith('>') ? 'directed' : 'undirected');

/** `|text|` after a link, or null. Linear: one walk, quotes skipped as a unit. */
function pipeLabel(text, from) {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (text[i] !== '|') return null;
  const start = i + 1;
  for (let j = start; j < text.length; j += 1) {
    if (text[j] === '"') {
      const close = text.indexOf('"', j + 1);
      if (close !== -1) j = close;
    } else if (text[j] === '|') {
      return { label: clean(text.slice(start, j)), end: j + 1 };
    }
  }
  return null;
}

function closersOf(text, ctx, index) {
  if (!ctx.closers[index]) {
    const list = [];
    // The arrow alone is matched; one space before it is required, and the
    // label ends where that run of spaces begins (walked back, once per arrow).
    for (const m of text.matchAll(LABELLED[index].closer)) {
      if (text[m.index - 1] !== ' ') continue;
      let at = m.index - 1;
      while (at > 0 && text[at - 1] === ' ') at -= 1;
      list.push({ at, end: m.index + m[0].length, arrow: m[0] });
    }
    ctx.closers[index] = { list, next: 0 };
  }
  return ctx.closers[index];
}

function matchLink(text, at, ctx) {
  for (let index = 0; index < LABELLED.length; index += 1) {
    const { opener, link } = LABELLED[index];
    opener.lastIndex = at;
    if (!opener.test(text)) continue;
    const start = opener.lastIndex;
    const closers = closersOf(text, ctx, index);
    // Openers arrive left to right, so closers behind this one are spent.
    while (closers.next < closers.list.length && closers.list[closers.next].at < start + 1) closers.next += 1;
    const close = closers.list[closers.next];
    if (close) return { end: close.end, link: link(close.arrow), label: clean(text.slice(start, close.at)) };
  }
  for (const re of PLAIN) {
    re.lastIndex = at;
    const m = re.exec(text);
    if (!m) continue;
    let end = re.lastIndex;
    // `--x` and `--o` (and `---x`) end in a cross or circle this reader does
    // not carry. Only a link with no arrowhead can: `a-->x` is a node `x`.
    if (!m[0].endsWith('>') && /[xo]/.test(text[end] ?? '') && (end + 1 >= text.length || /\s/.test(text[end + 1]))) {
      return { unreadable: true };
    }
    const pipe = pipeLabel(text, end);
    let label = '';
    if (pipe) {
      label = pipe.label;
      end = pipe.end;
    }
    return { end, link: m[0], label };
  }
  return null;
}

/**
 * Split one line into endpoint groups and the links between them, or null
 * when the line holds no link or one this reader cannot read. Text inside
 * `"..."` and inside a node's shape brackets is never searched for a link.
 * Each group is split on `&` the same way.
 */
function scanLinks(text) {
  const groups = [[]];
  const links = [];
  const ctx = { closers: [] };
  let quoted = false;
  let depth = 0;
  let piece = 0;
  const flush = (to) => {
    groups[groups.length - 1].push(text.slice(piece, to));
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted) {
      if ('[({'.includes(ch)) depth += 1;
      else if ('])}'.includes(ch)) depth = Math.max(0, depth - 1);
      else if (depth === 0 && ch === '&') {
        flush(i);
        piece = i + 1;
      } else if (depth === 0 && '-=~<'.includes(ch)) {
        const found = matchLink(text, i, ctx);
        if (found?.unreadable) return null;
        if (found) {
          flush(i);
          links.push(found);
          groups.push([]);
          i = found.end;
          piece = i;
          continue;
        }
      }
    }
    i += 1;
  }
  flush(text.length);
  if (!links.length) return null;
  return { groups: groups.map((g) => g.map((t) => t.trim())), links };
}

/**
 * A statement with its one trailing `;` removed, as Mermaid ends a statement
 * (`graph TD;`, `A-->B;`). Only a `;` outside quotes and node shapes, found
 * by one walk of the line.
 */
function withoutStatementEnd(text) {
  if (!text.endsWith(';')) return text;
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < text.length - 1; i += 1) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && '[({'.includes(ch)) depth += 1;
    else if (!quoted && '])}'.includes(ch)) depth = Math.max(0, depth - 1);
  }
  return quoted || depth > 0 ? text : text.slice(0, -1).trimEnd();
}

/**
 * Whether a node line's quotes read as Mermaid reads them: an even number of
 * `"`, and a label that is one quoted string or holds no quote at all. Text
 * that pairs its quotes otherwise (`x["a\"q"] --> y["b"]`) can hide a link
 * inside what looks like one label.
 */
function quotesRead(text) {
  let count = 0;
  for (const ch of text) if (ch === '"') count += 1;
  if (count === 0) return true;
  if (count % 2 === 1) return false;
  const open = text.search(/[[({]/);
  const inner = text.slice(open).replace(/^[[({]+/, '').replace(/[\])}]+$/, '').trim();
  return /^"[^"]*"$/.test(inner);
}

/** The most links one line may draw: `&` groups multiply, and a pasted line must not run the reader out of memory. */
export const MAX_LINE_LINKS = 1000;

/** The most links one diagram is read for; every link line past them is a gap. */
export const MAX_DIAGRAM_LINKS = 20000;

const GRID_COLS = 3;

/** What a gap says of a line that goes on after an accDescr block closes: never display, though it starts with accDescr. */
export const AFTER_DESCRIPTION = 'holds text after the accDescr block closes';

// The opener of an accessibility description block: `accDescr {` or `accDescr{`.
const ACC_DESCR_BLOCK = /^accDescr\s*\{/;

// `subgraph id[label]`, `subgraph id [label]`, `subgraph "label"`, `subgraph id`.
const SUBGRAPH_RE = /^subgraph\s+(?:([A-Za-z_][\w-]*)\s*(?:\[(.*)\])?|"(.*)")\s*$/;

function parseFlowchart(lines, gaps, direction) {
  const nodes = new Map();
  const order = [];
  const nodeLines = new Map();
  const connections = [];
  const edges = [];
  const subgraphs = [];
  // Subgraphs are read as boundaries. `kind` is required by the schema and
  // Mermaid has no counterpart, so every one is a `region`: the general
  // grouping, rather than `security-group`, which would claim a rule the
  // source never stated. Open subgraphs form a stack; a node mentioned inside
  // one is a member of it and of every subgraph around it.
  const open = [];
  const boundaries = [];
  const mention = (id) => {
    for (const subgraph of open) subgraph.wraps.add(id);
    if (open.length) open[open.length - 1].direct.add(id);
    return id;
  };
  const openSubgraph = (line, label) => {
    const parent = open.length ? open[open.length - 1].index : null;
    const entry = { line, label, wraps: new Set(), direct: new Set(), index: subgraphs.length };
    subgraphs.push({ label, line, parent, nodes: entry.direct });
    open.push(entry);
  };

  // A multi-line accessibility description, `accDescr {` ... `}`, is prose
  // for screen readers: its lines are display text, never nodes. Each opener
  // is matched to the first later line holding `}`, found by one backward
  // pass; an opener with no closer is read as any other line, as before.
  const display = [];
  const nextClose = new Array(lines.length).fill(-1);
  for (let i = lines.length - 1, close = -1; i >= 0; i -= 1) {
    nextClose[i] = close;
    if (lines[i].text.includes('}')) close = i;
  }
  // Text after the `}` that closes a block is not the description; this
  // reader does not read it, so its line is a gap, never silently display.
  const trailing = (text, from, line) => {
    const after = text.slice(text.indexOf('}', from) + 1).trim();
    if (after === '') return false;
    gaps.push({ line, text, reason: `line ${line} ${AFTER_DESCRIPTION}, which this reader does not read: ${JSON.stringify(after)}` });
    return true;
  };
  let describedUntil = -1;
  let full = false;
  for (const [position, { text: raw, line }] of lines.entries()) {
    if (position <= describedUntil) {
      if (position === describedUntil && trailing(raw, 0, line)) continue;
      display.push(line);
      continue;
    }
    const described = ACC_DESCR_BLOCK.exec(raw);
    if (described) {
      const end = raw.slice(described[0].length).includes('}') ? position : nextClose[position];
      if (end !== -1) {
        describedUntil = end;
        if (end === position && trailing(raw, described[0].length, line)) continue;
        display.push(line);
        continue;
      }
    }
    const text = withoutStatementEnd(raw);
    // Structure lines first: a subgraph title may hold `-->`, and an `end`
    // read as a bare id was once a component called `end`.
    if (/^subgraph(\s|$)/.test(text)) {
      const subgraph = SUBGRAPH_RE.exec(text);
      if (!subgraph) {
        gaps.push({ line, text, reason: `line ${line} opens a subgraph this reader cannot name: ${JSON.stringify(text)}` });
        // Still opened, so its `end` closes it rather than reading as a stray.
        openSubgraph(line, null);
        continue;
      }
      const label = clean(subgraph[2] ?? subgraph[3] ?? '') || subgraph[1];
      openSubgraph(line, label);
      continue;
    }
    if (text === 'end') {
      const closed = open.pop();
      if (!closed) {
        gaps.push({ line, text, reason: `line ${line} closes a subgraph that was never opened` });
      } else if (closed.label !== null && closed.wraps.size === 0) {
        gaps.push({ line: closed.line, text, reason: `the subgraph opened at line ${closed.line} holds no node, and a boundary must wrap one` });
      } else if (closed.label !== null) {
        boundaries.push({ kind: 'region', label: closed.label, wraps: [...closed.wraps] });
      }
      continue;
    }
    // Layout direction inside a subgraph: a rendering hint, like the
    // header's own `LR`/`TD`, which the importer does not carry either.
    if (/^direction\s+(TB|TD|BT|RL|LR)$/.test(text)) continue;

    const scanned = scanLinks(text);
    if (!scanned) {
      // A standalone node declaration is fine; anything else is a Gap.
      if (/^[A-Za-z_][\w-]*\s*[[({]/.test(text) || /^[A-Za-z_][\w-]*$/.test(text)) {
        const id = quotesRead(text) ? parseNode(text, nodes, order, nodeLines, line) : null;
        if (id) {
          mention(id);
        } else {
          gaps.push({ line, text, reason: `line ${line} is not a node or edge this reader understands: ${JSON.stringify(text)}` });
        }
        continue;
      }
      gaps.push({ line, text, reason: `line ${line} is not a node or edge this reader understands: ${JSON.stringify(text)}` });
      continue;
    }
    // Every endpoint is read before any is recorded, so a line that turns out
    // to be a gap leaves no half-read node behind.
    // Counted before any endpoint is read: `&` groups multiply, so a line is
    // weighed by the links it would draw, never by drawing them.
    let drawn = 0;
    for (let index = 0; index < scanned.links.length; index += 1) drawn += scanned.groups[index].length * scanned.groups[index + 1].length;
    if (drawn > MAX_LINE_LINKS) {
      gaps.push({ line, text, reason: `line ${line} draws ${drawn} links through & groups, over the 1,000 one line is read for; it was not read` });
      continue;
    }
    if (full || edges.length + drawn > MAX_DIAGRAM_LINKS) {
      full = true;
      gaps.push({ line, text, reason: `line ${line} would take this diagram past 20,000 links, the most one diagram is read for; it was not read` });
      continue;
    }
    const reads = scanned.groups.map((group) => group.map((token) => readNode(token)));
    if (reads.some((group) => group.some((read) => !read))) {
      gaps.push({ line, text, reason: `line ${line} has an edge whose endpoints could not be read: ${JSON.stringify(text)}` });
      continue;
    }
    const groups = reads.map((group) => group.map((read) => mention(recordNode(read, nodes, order, nodeLines, line))));
    scanned.links.forEach((link, index) => {
      for (const from of groups[index]) {
        for (const to of groups[index + 1]) {
          connections.push({ from, to, ...(link.label ? { label: link.label } : {}) });
          edges.push({ from, to, label: link.label || null, line, link: link.link, kind: linkKind(link.link) });
        }
      }
    });
  }
  for (const unclosed of open) {
    gaps.push({ line: unclosed.line, text: 'subgraph', reason: `the subgraph opened at line ${unclosed.line} is never closed, so it was not read as a boundary` });
  }

  const flow = {
    direction,
    nodes: order.map((id) => ({ ...nodes.get(id), line: nodeLines.get(id) })),
    edges,
    subgraphs: subgraphs.map((sub) => ({ ...sub, nodes: [...sub.nodes] })),
    // The lines of `accDescr { ... }` blocks: read, and neither a node nor a gap.
    display,
  };

  return {
    flow,
    document: {
      schema_version: 1,
      diagram_type: 'architecture',
      meta: { title: 'Imported from Mermaid' },
      // The layout validator requires a position per component UNLESS the
      // document declares a layout mode. `grid` is the honest declaration
      // for an import: the source carried no coordinates, so the renderer
      // places them rather than the importer inventing a arrangement and
      // presenting it as authored intent.
      layout: { mode: 'grid' },
      // Grid mode still needs an index per component. `row`/`col` are grid
      // COORDINATES, not pixels -- the same category as lifecycle's lane/col
      // -- so assigning them from import order places nothing: it says "these
      // came in this order" and leaves the geometry to the renderer.
      components: order.map((id, index) => ({
        ...nodes.get(id),
        row: Math.floor(index / GRID_COLS),
        col: index % GRID_COLS,
      })),
      ...(boundaries.length ? { boundaries } : {}),
      connections,
    },
    diagramType: 'architecture',
  };
}

const PARTICIPANT_RE = /^(?:participant|actor)\s+([A-Za-z_][\w-]*)(?:\s+as\s+(.+))?$/i;
// Longest arrow forms first, and a LAZY id, because `[\w-]*` is greedy
// enough to eat the arrow's own first hyphen: `S-->>U` parsed as a
// participant called "S-" before this was pinned down.
const MESSAGE_RE = /^([A-Za-z_][\w-]*?)\s*(-->>|--\)|->>|-->|->|-x|--x)\s*([A-Za-z_][\w-]*?)\s*:\s*(.*)$/;

function parseSequence(lines, gaps) {
  const participants = new Map();
  const order = [];
  const messages = [];
  const MESSAGE_SPACING = 60;
  const FIRST_MESSAGE_Y = 185;

  const ensure = (id, label) => {
    if (!participants.has(id)) {
      participants.set(id, { id, type: 'backend', label: label || id });
      order.push(id);
    } else if (label) {
      participants.get(id).label = label;
    }
  };

  for (const { text, line } of lines) {
    const participant = PARTICIPANT_RE.exec(text);
    if (participant) {
      ensure(participant[1], clean(participant[2] ?? ''));
      continue;
    }
    const message = MESSAGE_RE.exec(text);
    if (message) {
      ensure(message[1]);
      ensure(message[3]);
      messages.push({
        from: message[1],
        to: message[3],
        y: FIRST_MESSAGE_Y + messages.length * MESSAGE_SPACING,
        label: clean(message[4]) || 'message',
        ...(message[2].startsWith('--') ? { variant: 'dashed' } : {}),
      });
      continue;
    }
    gaps.push({ line, text, reason: `line ${line} is not a participant or message this reader understands: ${JSON.stringify(text)}` });
  }

  return {
    document: {
      schema_version: 1,
      diagram_type: 'sequence',
      meta: { title: 'Imported from Mermaid' },
      participants: order.map((id) => participants.get(id)),
      messages,
    },
    diagramType: 'sequence',
  };
}

const STATE_EDGE_RE = /^(\[\*\]|[A-Za-z_][\w-]*)\s*-->\s*(\[\*\]|[A-Za-z_][\w-]*)\s*(?::\s*(.*))?$/;

function parseStateDiagram(lines, gaps) {
  const states = new Map();
  const order = [];
  const transitions = [];
  // A state diagram carries no lanes. One explicit lane says so; several
  // invented ones would be inventing domain structure the source never had.
  //
  // State TYPES come from lifecycle's fixed vocabulary (start, active,
  // waiting, decision, success, failure, neutral, external). An ordinary
  // state is `active`; Mermaid's terminal [*] is `success`, which is the
  // closest honest reading of "the machine finished" -- Mermaid does not
  // distinguish a successful end from a failed one, so claiming `failure`
  // would be inventing an outcome.
  // `main` is reserved and required: it is lifecycle's phase rail, and a
  // diagram without it fails layout validation. A state diagram is a single
  // progression, so the rail is exactly where its states belong.
  const LANE = 'main';

  const ensure = (id, type) => {
    if (!states.has(id)) {
      states.set(id, { id, type, label: id, lane: LANE, col: order.length });
      order.push(id);
    }
    return id;
  };

  for (const { text, line } of lines) {
    const match = STATE_EDGE_RE.exec(text);
    if (!match) {
      if (/^state\s+/i.test(text) || /^[A-Za-z_][\w-]*\s*:\s*.+$/.test(text)) {
        const named = /^([A-Za-z_][\w-]*)\s*:\s*(.+)$/.exec(text);
        if (named) {
          ensure(named[1], 'active');
          states.get(named[1]).label = clean(named[2]);
          continue;
        }
      }
      gaps.push({ line, text, reason: `line ${line} is not a state or transition this reader understands: ${JSON.stringify(text)}` });
      continue;
    }
    // `[*]` is Mermaid's start/end marker, not a state named "[*]". Carrying
    // it through literally would put a box called `[*]` on the canvas.
    const from = match[1] === '[*]' ? ensure('start', 'start') : ensure(match[1], 'active');
    const to = match[2] === '[*]' ? ensure('done', 'success') : ensure(match[2], 'active');
    if (match[1] === '[*]') states.get('start').label = 'Start';
    if (match[2] === '[*]') states.get('done').label = 'Done';
    const label = clean(match[3] ?? '');
    transitions.push({ from, to, ...(label ? { label } : {}) });
  }

  return {
    document: {
      schema_version: 1,
      diagram_type: 'lifecycle',
      meta: { title: 'Imported from Mermaid' },
      lanes: [{ id: LANE, label: 'States' }],
      states: order.map((id) => states.get(id)),
      transitions,
    },
    diagramType: 'lifecycle',
  };
}

/**
 * Read Mermaid text into a typed document.
 *
 * @param {string} text
 * `flow` is the positional read of a flowchart or graph (nodes, links with
 * their line and kind, nested subgraphs) and null for every other kind.
 *
 * @returns {{document: object, gaps: Array<{line: number, text: string, reason: string}>, diagramType: string, flow: object|null}}
 */
export function importMermaid(text) {
  const rawLines = String(text ?? '').split(/\r?\n/);
  const numbered = rawLines
    .map((value, index) => ({ text: value.trim(), line: index + 1 }))
    .filter((entry) => entry.text && !entry.text.startsWith('%%'));

  if (!numbered.length) throw new TypeError('import mermaid: the input is empty');

  const header = withoutStatementEnd(numbered[0].text);
  const kind = SUPPORTED.find((supported) => header.toLowerCase().startsWith(supported.toLowerCase()));
  if (!kind) {
    throw new TypeError(
      `import mermaid: ${JSON.stringify(header)} is not a diagram kind this reader understands. `
      + `Supported: flowchart, graph, sequenceDiagram, stateDiagram, stateDiagram-v2.`,
    );
  }

  const body = numbered.slice(1);
  const gaps = [];
  const parsed = kind === 'sequenceDiagram' ? parseSequence(body, gaps)
    : kind.toLowerCase().startsWith('statediagram') ? parseStateDiagram(body, gaps)
      : parseFlowchart(body, gaps, /^\S+\s+(TB|TD|BT|RL|LR)\b/i.exec(header)?.[1].toUpperCase() ?? null);

  return { flow: null, ...parsed, gaps };
}
