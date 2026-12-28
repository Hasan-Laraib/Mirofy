// A diagram checked against the code (row 6.114): each arrow of a Mermaid
// flowchart is read as a dependency claim and judged by the claims engine.
//
// `A --> B` says "A depends on B": a path of imports or model relationships
// from A's component to B's. Every arrow gets one of three verdicts, and the
// one that matters most is the one this is slowest to give:
//
//   * proven: a path within --depth hops, the chain and one citation per hop.
//   * contradicted: both boxes match code, no path exists at ANY length, and
//     no unread file could hide one. A path longer than --depth is not a
//     contradiction (the diagram may draw a layer it skips), and an unread
//     file in reach makes the answer unproven, never a red mark.
//   * unproven: everything else, with the reason: a box that matches nothing
//     or several things, both boxes on one component, a path only longer
//     than --depth, or gaps that block the answer.
//
// Undirected and bidirectional links are listed and never judged: they claim
// no direction, so there is nothing to check. A box the mapping file places
// outside the code takes its arrows out of judgement the same way. Then the
// other direction of the question: the model's relationships between drawn
// boxes that no arrow shows are listed as omitted, with their citations.
//
// Path finding is the claims engine's own: every distinct pair of components
// is two `path-exists` claims, one bounded by --depth and one not, checked in
// sets of at most MAX_CLAIMS; a contradicted pair gets a third, reversed, so
// an arrow drawn backwards names the path that does exist.
//
// Pure: it reads no file and runs nothing. Every list is in source order or
// sorted, so the same input gives the same report byte for byte.

import { checkClaims, MAX_CLAIM_TEXT, MAX_CLAIMS, MAX_HOPS } from './claims.mjs';
import { inert } from './autorun.mjs';
import { asArray, relationshipCitations, sortedCitations, unresolvedImportReason } from './claims-scan.mjs';
import { mermaidBlocks, unreadFenceReason } from './verify-source.mjs';
import { MAPPING_FILE, matchBoxes, readMapping, VerifyError } from './verify-match.mjs';
import { AFTER_DESCRIPTION, importMermaid } from '../../import/src/mermaid.mjs';

/** What a verify report establishes, and what it does not. */
export const VERIFY_CLAIM = 'Each arrow is read as "the box at its tail depends on the box at its head": a path of imports '
  + 'or model relationships from one to the other, within --depth hops. An arrow is contradicted only when both boxes '
  + 'match code, no path exists at any length, and no unread file could hide one. Calls, data flow and messages are not '
  + 'dependencies and are not checked.';

/** Why a block other than a flowchart or graph is not checked. */
export const NOT_CHECKABLE = 'not checkable: only flowchart/graph arrows are dependency claims';

/** Why an undirected or bidirectional link is listed and not judged. */
export const NOT_AN_ARROW = 'not a dependency arrow';

/** Why an arrow touching a box the mapping sets to null is listed and not judged. */
export const OUTSIDE = 'outside the code';

/** Hops a path may take and still prove an arrow, unless --depth says otherwise. */
export const DEFAULT_DEPTH = 1;

/** Lines that style or describe a diagram: display, not a claim, so never an unread line. */
export const DISPLAY_KEYWORDS = Object.freeze(['style', 'classDef', 'class', 'linkStyle', 'click', 'accTitle', 'accDescr']);

const DISPLAY_LINE = new RegExp(`^(?:${DISPLAY_KEYWORDS.join('|')})(?:[\\s:{]|$)`);
const CHECKABLE_HEADER = /^(?:flowchart|graph)/i;

const quote = (value) => JSON.stringify(String(value));
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Whether a component id can stand as a claim endpoint naming exactly itself.
 * A claim reads `label:`, `kind:` and `file:` as selectors and `*` as every
 * component, and refuses control characters and over-long text: such an id
 * would be judged as something else, or reject the whole claim set.
 */
const selectable = (id) => typeof id === 'string' && id !== '*' && !/^(?:label|kind|file):/.test(id)
  && !CONTROL.test(id) && id.length > 0 && id.length <= MAX_CLAIM_TEXT;
const pairKey = (from, to) => `${from}\u0000${to}`;
const boxName = (node) => (typeof node?.label === 'string' && node.label !== '' ? node.label : node?.id ?? '');

/** The first line of a block that is not blank and not a `%%` comment, as importMermaid reads it. */
function headerOf(text) {
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (line !== '' && !line.startsWith('%%')) return line;
  }
  return null;
}

/** An importer reason names the block's line; the report names the file's. Only its own mention is rewritten. */
const fileReason = (reason, blockLine, fileLine) => String(reason)
  .replace(new RegExp(`\\bline ${blockLine}(?!\\d)`), `line ${fileLine}`);

/** The mapping, read and checked once: a Map as readMapping returns, or the file's document. */
function mappingOf(mapping, model, mappingPath) {
  if (mapping === null || mapping === undefined) return null;
  if (mapping instanceof Map) return mapping;
  return readMapping(mapping, { model, path: mappingPath ?? MAPPING_FILE });
}

/** checkClaims over any number of claims, in sets it accepts; the results by claim id. */
function judge(claims, scan) {
  const results = new Map();
  for (let start = 0; start < claims.length; start += MAX_CLAIMS) {
    const report = checkClaims({ ...scan, claims: claims.slice(start, start + MAX_CLAIMS), allowUnproven: true });
    for (const result of report.results) results.set(result.id, result);
  }
  return results;
}

/** The fields every arrow carries, before its verdict. */
const arrowBase = (edge, index, cite) => ({
  edge: index, from: edge.from, to: edge.to, label: edge.label ?? null, line: edge.line, cite: cite(edge.line), link: edge.link,
});

/** An arrow with its verdict, every field present and in one order. */
const judged = (base, { verdict, reason, detail, chain = null, hops = null, citations = [], blockedBy = [], candidates = null,
  reversed = null, ...rest }) => ({ ...base, verdict, reason, detail, chain, hops, citations, blockedBy, candidates, reversed, ...rest });

/** An arrow decided before any claim: unproven for a reason about its boxes. */
const unprovenByBoxes = (base, reason, detail, candidates = null) => judged(base, { verdict: 'unproven', reason, detail, candidates });

/**
 * Read one block: its header, its flow with file lines, and every arrow either
 * decided by its boxes or waiting on a component pair.
 */
function readBlock(block, { model, mapping, cite, mappingName, pairs }) {
  const header = headerOf(block.text);
  const shell = {
    index: block.index, startLine: block.startLine, header: header === null ? null : header.split(/\s/)[0],
    checkable: false, reason: NOT_CHECKABLE, direction: null,
    boxes: [], arrows: [], notJudged: [], omitted: [], unread: [], display: 0, subgraphs: [], nodes: [], edges: [],
  };
  if (header === null || !CHECKABLE_HEADER.test(header)) return { block: shell, pending: [] };
  const read = importMermaid(block.text);
  if (!read.flow) return { block: shell, pending: [] };
  const fileLine = (line) => block.startLine - 1 + line;
  const flow = read.flow;
  const nodes = flow.nodes.map((node) => ({ ...node, line: fileLine(node.line) }));
  const edges = flow.edges.map((edge) => ({ ...edge, label: edge.label ?? null, line: fileLine(edge.line) }));
  const subgraphs = flow.subgraphs.map((subgraph) => ({ ...subgraph, line: fileLine(subgraph.line) }));
  const matches = matchBoxes(nodes, model, mapping);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const boxes = nodes.map((node) => ({ id: node.id, label: node.label, line: node.line, cite: cite(node.line), ...matches.get(node.id) }));

  let display = asArray(flow.display).length;
  const unread = [];
  for (const gap of read.gaps) {
    // A line that goes on after an accDescr block may hold an arrow: unread, never display.
    if (DISPLAY_LINE.test(String(gap.text ?? '')) && !String(gap.reason).includes(AFTER_DESCRIPTION)) { display += 1; continue; }
    const line = fileLine(gap.line);
    unread.push({ line, cite: cite(line), reason: fileReason(gap.reason, gap.line, line) });
  }
  unread.sort((a, b) => a.line - b.line);

  const arrows = [];
  const notJudged = [];
  const pending = [];
  for (const [index, edge] of edges.entries()) {
    const base = arrowBase(edge, index, cite);
    if (edge.kind !== 'directed') {
      notJudged.push({ ...base, reason: NOT_AN_ARROW });
      continue;
    }
    const ends = [matches.get(edge.from), matches.get(edge.to)];
    const names = [byId.get(edge.from), byId.get(edge.to)].map(boxName);
    if (ends.some((end) => end.status === 'outside')) {
      notJudged.push({ ...base, reason: OUTSIDE });
      continue;
    }
    // Candidates whenever either end is ambiguous, even when the other matches nothing.
    const ambiguous = ends.some((end) => end.status === 'ambiguous');
    const candidates = ambiguous
      ? { from: ends[0].status === 'ambiguous' ? [...ends[0].candidates] : [], to: ends[1].status === 'ambiguous' ? [...ends[1].candidates] : [] }
      : null;
    const ambiguity = ends.flatMap((end, i) => (end.status === 'ambiguous'
      ? [`the box ${quote(names[i])} matches ${end.candidates.length} components (${end.candidates.join(', ')})`] : [])).join('; ');
    const unmatched = [...new Set(names.filter((_, i) => ends[i].status === 'unmatched'))];
    if (unmatched.length) {
      const which = unmatched.length === 1 ? `the box ${quote(unmatched[0])} matches` : `the boxes ${unmatched.map(quote).join(' and ')} match`;
      arrows.push(unprovenByBoxes(base, 'unmatched', `${which} no component in the model; name it in ${mappingName}.`
        + (ambiguous ? ` Also, ${ambiguity}.` : ''), candidates));
      continue;
    }
    if (ambiguous) {
      arrows.push(unprovenByBoxes(base, 'ambiguous', `${ambiguity}; name the one meant in ${mappingName}.`, candidates));
      continue;
    }
    const [from, to] = ends.map((end) => end.component);
    if (from === to) {
      arrows.push(unprovenByBoxes(base, 'same-component', `both boxes are the component ${quote(from)}; an arrow within one `
        + 'component is not a dependency between two.'));
      continue;
    }
    const unnamed = [from, to].filter((id) => !selectable(id));
    if (unnamed.length) {
      arrows.push(unprovenByBoxes(base, 'unselectable', `the component id ${[...new Set(unnamed)].map(quote).join(' and ')} cannot be `
        + 'named in a claim, so no path was looked for.'));
      continue;
    }
    const key = pairKey(from, to);
    if (!pairs.has(key)) pairs.set(key, { n: pairs.size, from, to });
    const slot = arrows.length;
    arrows.push(null);
    pending.push({ slot, base, pair: pairs.get(key) });
  }
  return {
    block: { ...shell, checkable: true, reason: null, direction: flow.direction ?? null, boxes, arrows, notJudged,
      unread, display, subgraphs, nodes, edges },
    pending,
  };
}

/** The verdict of an arrow over a judged component pair. */
function verdictOf(base, pair, results, depth) {
  const bounded = results.get(`d${pair.n}`);
  const unbounded = results.get(`u${pair.n}`);
  const decided = (fields) => judged(base, fields);
  if (bounded.outcome === 'pass') {
    const chain = bounded.chain;
    const hops = chain.length - 1;
    const uncited = hops - bounded.citations.length;
    return decided({ verdict: 'proven', reason: 'path',
      detail: `a path in ${hops} hop(s), within --depth ${depth}: ${chain.join(' -> ')}.`
        + (uncited > 0 ? ` No evidence is recorded for ${uncited} hop(s).` : ''),
      chain, hops, citations: bounded.citations });
  }
  if (unbounded.outcome === 'pass') {
    const chain = unbounded.chain;
    const hops = chain.length - 1;
    // When unread files could hide a path within --depth, the found path is
    // the shortest known, not the shortest: the gaps are said, never dropped.
    const blockedBy = bounded.outcome === 'unproven' ? bounded.blockedBy : [];
    const hidden = blockedBy.length
      ? `; ${blockedBy.length} unread file(s) could hide a path within --depth: ${blockedBy.map((gap) => gap.path ?? 'an unnamed file').join(', ')}`
      : '';
    return decided({ verdict: 'unproven', reason: 'indirect',
      detail: `the shortest ${blockedBy.length ? 'known ' : ''}path takes ${hops} hops, over --depth ${depth}: ${chain.join(' -> ')}${hidden}. `
        + 'A longer path is not what the arrow draws, so it is not proof; it is not a contradiction either.',
      chain, hops, citations: unbounded.citations, blockedBy });
  }
  if (unbounded.outcome === 'unproven') {
    return decided({ verdict: 'unproven', reason: 'blocked', detail: unbounded.reason, blockedBy: unbounded.blockedBy });
  }
  const reverse = results.get(`r${pair.n}`);
  const reversed = reverse?.outcome === 'pass' ? { chain: reverse.chain, citations: reverse.citations } : null;
  return decided({ verdict: 'contradicted', reason: 'no-path',
    detail: unbounded.reason + (reversed ? ` The reverse path exists: ${reversed.chain.join(' -> ')}; the arrow may be drawn backwards.` : ''),
    reversed,
    ...(unbounded.restsOnAcknowledgements ? { restsOnAcknowledgements: unbounded.restsOnAcknowledgements } : {}) });
}

/**
 * The model's relationships between components drawn in the block that no
 * directed arrow shows, one entry per component pair, named by the first box
 * (node order) on each component.
 */
function omittedIn(block, outgoing, revision) {
  const firstBox = new Map();
  const order = new Map();
  for (const [index, box] of block.boxes.entries()) {
    order.set(box.id, index);
    if (box.status === 'matched' && !firstBox.has(box.component)) firstBox.set(box.component, box.id);
  }
  const componentOf = new Map(block.boxes.map((box) => [box.id, box.status === 'matched' ? box.component : null]));
  const drawn = new Set();
  for (const edge of block.edges) {
    const from = componentOf.get(edge.from);
    const to = componentOf.get(edge.to);
    if (edge.kind === 'directed' && from && to) drawn.add(pairKey(from, to));
  }
  const found = new Map();
  for (const component of firstBox.keys()) {
    for (const relationship of outgoing.get(component) ?? []) {
      const to = String(relationship.to);
      if (to === component || !firstBox.has(to) || drawn.has(pairKey(component, to))) continue;
      const key = pairKey(component, to);
      if (!found.has(key)) found.set(key, { from: component, to, relationships: [] });
      found.get(key).relationships.push(relationship);
    }
  }
  return [...found.values()]
    .map(({ from, to, relationships }) => ({
      from: firstBox.get(from), to: firstBox.get(to), fromComponent: from, toComponent: to,
      citations: sortedCitations(relationships.flatMap((relationship) => relationshipCitations(relationship, revision))),
    }))
    .sort((a, b) => order.get(a.from) - order.get(b.from) || order.get(a.to) - order.get(b.to));
}

/** `contradicted` when any arrow is; `matches` only when everything was read and every judged arrow is proven. */
export function verifyStatus(report) {
  const blocks = asArray(report?.blocks);
  const arrows = blocks.flatMap((block) => asArray(block.arrows));
  if (arrows.some((arrow) => arrow.verdict === 'contradicted')) return 'contradicted';
  const clean = arrows.length > 0 && arrows.every((arrow) => arrow.verdict === 'proven')
    && blocks.every((block) => block.checkable && asArray(block.unread).length === 0)
    && asArray(report?.gaps).length === 0;
  return clean ? 'matches' : 'unproven';
}

/** A depth is a whole number from 1 to MAX_HOPS; anything else is refused before any scan is read. */
export function checkDepth(depth) {
  if (!Number.isInteger(depth) || depth < 1 || depth > MAX_HOPS) {
    throw new VerifyError(`verify: --depth is a whole number from 1 to ${MAX_HOPS}; got ${inert(String(depth))}`);
  }
}

/**
 * Verify the Mermaid diagrams of one file against one scan.
 *
 * @param {object} input
 * @param {string} input.text the file's text
 * @param {string} input.source the file as cited (`docs/architecture.md`)
 * @param {boolean} input.markdown a Markdown file (every mermaid block) or a Mermaid file (one block)
 * @param {{components?: object[], relationships?: object[]}} input.model
 * @param {object[]} input.facts
 * @param {object[]} input.gaps the scan's gaps
 * @param {Iterable<string>|null} [input.files]
 * @param {Iterable<string>|null} [input.analysed]
 * @param {string|null} [input.revision] what code citations say after the @
 * @param {string|null} [input.commit]
 * @param {number} [input.depth] hops a path may take and prove an arrow, 1 to MAX_HOPS
 * @param {Map<string, string|null>|object|null} [input.mapping] readMapping's Map, or the mapping file's document
 * @param {string|null} [input.mappingPath] the mapping file as named in messages and the report
 * @param {object[]} [input.acknowledgements] the rule file's acknowledgedGaps
 * @param {Array<{path: string, specifier: string, line: number|null, workspace: boolean}>} [input.unresolved]
 *   imports the scan did not resolve to a file (a scan side's `unresolved`): each one in a file a component
 *   owns, but a workspace package imported by name, could hide a path, so it holds a contradiction back
 */
export function verifyDiagram({ text, source, markdown, model, facts, gaps, files = null, analysed = null,
  revision = null, commit = null, depth = DEFAULT_DEPTH, mapping = null, mappingPath = null, acknowledgements = [], unresolved = [] }) {
  checkDepth(depth);
  const mapped = mappingOf(mapping, model, mappingPath);
  const mappingName = mappingPath ?? MAPPING_FILE;
  const read = mermaidBlocks(text, { markdown: Boolean(markdown) });
  if (read.blocks.length === 0) {
    const unreadFences = read.gaps.filter((gap) => gap.reason === unreadFenceReason(gap.line)).map((gap) => gap.line);
    throw new VerifyError(`verify: ${inert(source)} holds no mermaid block; verify reads fenced blocks whose info string starts with mermaid`
      + (unreadFences.length ? `; ${unreadFences.length} mermaid block(s) inside a block quote or indented beyond 3 spaces were not read: `
        + `line${unreadFences.length === 1 ? '' : 's'} ${unreadFences.join(', ')}` : ''));
  }
  const cite = (line) => `${source}:${line}`;

  const pairs = new Map();
  const readBlocks = read.blocks.map((block) => readBlock(block, { model, mapping: mapped, cite, mappingName, pairs }));

  // Two claims per distinct pair, then a reversed one for each pair with no path either way.
  // An import the scan could not follow is a gap at its line. A workspace
  // package imported by name is its component, which the model already holds.
  const unfollowed = asArray(unresolved).filter((entry) => entry && !entry.workspace && entry.path)
    .map((entry) => ({ path: entry.path, reason: unresolvedImportReason(entry.specifier, entry.line), adapter: 'imports' }));
  const scan = { model, facts, gaps: [...asArray(gaps), ...unfollowed], revision, files, analysed, acknowledgements: asArray(acknowledgements) };
  const pairList = [...pairs.values()];
  const results = judge(pairList.flatMap((pair) => [
    { id: `d${pair.n}`, kind: 'path-exists', from: pair.from, to: pair.to, maxHops: depth },
    { id: `u${pair.n}`, kind: 'path-exists', from: pair.from, to: pair.to },
  ]), scan);
  const contradicted = pairList.filter((pair) => results.get(`d${pair.n}`).outcome !== 'pass' && results.get(`u${pair.n}`).outcome === 'fail');
  for (const [id, result] of judge(contradicted.map((pair) => ({ id: `r${pair.n}`, kind: 'path-exists', from: pair.to, to: pair.from })), scan)) {
    results.set(id, result);
  }

  const outgoing = new Map();
  for (const relationship of asArray(model?.relationships)) {
    const from = String(relationship.from);
    if (!outgoing.has(from)) outgoing.set(from, []);
    outgoing.get(from).push(relationship);
  }

  const blocks = readBlocks.map(({ block, pending }) => {
    const arrows = [...block.arrows];
    for (const { slot, base, pair } of pending) arrows[slot] = verdictOf(base, pair, results, depth);
    const done = { ...block, arrows };
    return block.checkable ? { ...done, omitted: omittedIn(done, outgoing, revision) } : done;
  });

  const count = (verdict) => blocks.reduce((sum, block) => sum + block.arrows.filter((arrow) => arrow.verdict === verdict).length, 0);
  const total = (field) => blocks.reduce((sum, block) => sum + block[field].length, 0);
  const report = {
    schemaVersion: 1,
    kind: 'diagram-verification',
    source,
    revision,
    commit,
    depth,
    mapping: mapped === null ? null : mappingName,
    status: null,
    counts: {
      proven: count('proven'), contradicted: count('contradicted'), unproven: count('unproven'),
      notJudged: total('notJudged'), omitted: total('omitted'), unread: total('unread'),
      blocks: blocks.length, checkable: blocks.filter((block) => block.checkable).length,
    },
    gaps: read.gaps.map((gap) => ({ line: gap.line, cite: cite(gap.line), reason: gap.reason })),
    blocks,
    claim: VERIFY_CLAIM,
  };
  report.status = verifyStatus(report);
  return report;
}
