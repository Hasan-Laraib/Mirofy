// Verify output (row 6.115): a verify report as text, Markdown, the diagram
// redrawn with a verdict on every arrow, and a badge. All four are pure
// functions of the report: they read nothing and run nothing, and the same
// report gives the same bytes.
//
// Every string that came from the diagram or the repository (a label, a node
// id, link text, the source path, a component name inside a detail) is
// untrusted, and each format has its own way of keeping it inert:
//
//   * text      -> inert(): JSON-quoted, invisible characters written \u{XXXX}
//   * Markdown  -> code() and text() of the pull-request report: no raw HTML,
//                  no mention, no link, no pipe that splits a cell
//   * Mermaid   -> mermaidText(): entity-escaped, controls as #<decimal>;,
//                  invisible characters as \u{XXXX}, a backtick as #96;; a
//                  comment line goes through commentText() instead. A label
//                  cannot leave its quotes, and nothing emitted can open a
//                  directive (%%{ ... }%%), a click, a style or a classDef.
//
// The redraw keeps the diagram's own node ids, shapes, subgraphs and link
// families, so the importer reads it back to the same boxes and arrows; each
// arrow's label says its verdict as a glyph and a word, and its colour comes
// from the classic light palette of the viewer. Nothing is only a colour.

import { inert, visible } from './autorun.mjs';
import { code, MAX_BODY, text } from './pr-report.mjs';
import { VerifyError } from './verify-match.mjs';
import { NOT_AN_ARROW } from './verify.mjs';
import { unresolvedImportOfReason } from './claims-scan.mjs';
import { escapeMermaid, mermaidIds, SHAPE } from '../../import/src/mermaid-syntax.mjs';

/** First line of the Markdown report: what a comment updater looks for. */
export const VERIFY_MARKER = '<!-- mirofy:verify -->';

// packages/core/assets/template.html, classic light preset: --backend-stroke,
// --security-stroke, --cloud-stroke, --database-stroke, --external-stroke.
export const VERDICT_COLOURS = Object.freeze({
  proven: '#067a50', contradicted: '#ca2247', unproven: '#9e5a00', omitted: '#7c3aed', notJudged: '#606875',
});

export const VERDICT_GLYPHS = Object.freeze({ proven: '\u2713', contradicted: '\u2717', unproven: '?', omitted: '+' });

const BADGE_LEFT = '#334155'; // --toolbar-text
const asArray = (value) => (Array.isArray(value) ? value : []);

/** The characters JSON-style escaping cannot hold: unpaired surrogates become U+FFFD. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const wellFormed = (value) => String(value ?? '').replace(LONE_SURROGATE, '\uFFFD');
const CONTROLS = /[\u0000-\u001F\u007F-\u009F]/g;
const INVISIBLE_ANY = /[\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u2028\u2029]/gu;

/**
 * A diagram string inside a double-quoted Mermaid label: entity-escaped (so
 * it cannot leave its quotes or open `%%`), whitespace runs one space, C0 and
 * C1 controls `#<decimal>;`, invisible characters `\u{XXXX}`, a backtick
 * `#96;` (it would close a Markdown fence). Braces are `#123;` and `#125;`: Mermaid
 * reads `accDescr {` up to the first `}` as a description, so a brace in a label
 * could end it early. Braces are escaped before `visible()`, whose `\u{XXXX}`
 * form (the written form of an invisible character) keeps its own braces; that
 * form is only ever produced by this function, never read from the label.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function mermaidText(value) {
  return visible(escapeMermaid(wellFormed(value)).replace(/[{}]/g, (c) => `#${c.charCodeAt(0)};`)
    .replace(CONTROLS, (c) => `#${c.charCodeAt(0)};`)).replace(/`/g, '#96;');
}

/**
 * A diagram string inside a `%%` comment line: `%`, `{`, `}`, controls and
 * invisible characters percent-encoded, so the line cannot end, open a
 * directive or hide text.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function commentText(value) {
  return wellFormed(value).replace(new RegExp(`[%{}]|${CONTROLS.source}|${INVISIBLE_ANY.source}`, 'gu'), encodeURIComponent);
}

/** A diagram or repository string for a terminal: JSON-quoted, invisible characters visible. */
const quoted = (value) => inert(wellFormed(value));
/** The same without the quotes, for a citation or a path. */
const bare = (value) => quoted(value).slice(1, -1);

/**
 * Prose for a terminal: a detail or a reason as written, its quotes and
 * backslashes kept, every C0 and C1 control (a newline too) written
 * `\uXXXX` and every invisible or bidirectional character `\u{XXXX}`, so
 * it stays one line and shows what it holds. A label keeps going through
 * `quoted()`.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function terminalText(value) {
  return visible(wellFormed(value).replace(CONTROLS, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
}

const labelOf = (block) => {
  const labels = new Map(asArray(block?.boxes).map((box) => [box.id, box.label]));
  return (id) => (labels.has(id) ? labels.get(id) : id);
};

const revisionName = (revision) => {
  if (revision === null || revision === undefined) return 'no revision';
  return revision === 'working-tree' ? 'working-tree' : String(revision).slice(0, 12);
};

const VERDICT_WORDS = { proven: 'proven', contradicted: 'contradicted', unproven: 'unproven' };
const glyphOf = (verdict) => VERDICT_GLYPHS[verdict] ?? '\u2013';

/** Every judged arrow and every listed-not-judged link of a block, in the order the diagram draws them. */
function rowsOf(block) {
  const judged = asArray(block?.arrows);
  const listed = asArray(block?.notJudged).map((entry) => ({ ...entry, verdict: 'not judged', detail: entry.reason ?? NOT_AN_ARROW,
    citations: [], blockedBy: [], reversed: null }));
  return [...judged, ...listed].sort((a, b) => a.edge - b.edge);
}

const citeOf = (citation) => (typeof citation === 'string' ? citation : citation?.cite ?? '');

/**
 * What holds an arrow back, as evidence says it: an import no reader resolved
 * is its file and line and the specifier, an unread file its path.
 *
 * @param {any} gap a blockedBy entry
 * @param {{place: (where: string) => string, spec: (specifier: string) => string, unread: string}} format
 */
function blockedEvidence(gap, { place, spec, unread }) {
  const unresolved = unresolvedImportOfReason(gap?.reason);
  if (unresolved && gap?.path) {
    return `${place(`${gap.path}${unresolved.line !== null ? `:${unresolved.line}` : ''}`)} import ${spec(unresolved.specifier)} not resolved`;
  }
  return `${unread} ${place(gap?.path ?? 'an unnamed file')}`;
}

/** Cut a list at `top` entries with an `…and N more` line. */
function cut(list, top, more) {
  if (list.length <= top) return list;
  return [...list.slice(0, top), more(list.length - top)];
}

// ---------------------------------------------------------------------------
// Text

/**
 * The report for a terminal.
 *
 * @param {object} report
 * @param {{top?: number}} [options] entries shown per list before `…and N more`
 */
export function renderVerifyText(report, { top = 40 } = {}) {
  const lines = [];
  const status = report?.status ?? 'unproven';
  lines.push(`Diagram ${quoted(report?.source)} at ${bare(revisionName(report?.revision))}, depth ${Number(report?.depth) || 0}: ${status}`);
  for (const gap of asArray(report?.gaps)) lines.push(`  not read: ${bare(gap.cite)} ${terminalText(gap.reason)}`);
  const blocks = asArray(report?.blocks);
  for (const [index, block] of blocks.entries()) {
    const where = `${bare(report?.source)}:${Number(block.startLine) || 0}`;
    if (!block.checkable) {
      const reason = block.reason ?? 'not checkable';
      lines.push(`block ${index + 1} at ${where} ${terminalText(/^not checkable/.test(reason) ? reason : `not checkable: ${reason}`)}`);
      continue;
    }
    lines.push(`block ${index + 1} at ${where}`);
    const name = labelOf(block);
    const rows = rowsOf(block).filter((row) => row.verdict !== 'not judged');
    for (const row of cut(rows, top, (n) => ({ more: n }))) {
      if (row.more !== undefined) {
        lines.push(`  \u2026and ${row.more} more`);
        continue;
      }
      lines.push(`  ${bare(row.cite)}  ${glyphOf(row.verdict)} ${VERDICT_WORDS[row.verdict] ?? row.verdict}  `
        + `${quoted(name(row.from))} -> ${quoted(name(row.to))}: ${terminalText(row.detail)}`);
      const evidence = [
        ...asArray(row.citations).map((citation) => `      ${bare(citeOf(citation))}`),
        ...asArray(row.reversed?.citations).map((citation) => `      reverse: ${bare(citeOf(citation))}`),
        ...asArray(row.blockedBy).map((gap) => `      ${blockedEvidence(gap, { place: bare, spec: quoted, unread: 'unread:' })}`),
      ];
      lines.push(...cut(evidence, top, (n) => `      \u2026and ${n} more`));
      if (row.candidates) {
        const side = (list) => (asArray(list).length ? asArray(list).map(bare).join(', ') : 'none');
        lines.push(`      candidates: from ${side(row.candidates.from)}; to ${side(row.candidates.to)}`);
      }
    }
    const notJudged = rowsOf(block).filter((row) => row.verdict === 'not judged');
    for (const row of cut(notJudged, top, (n) => ({ more: n }))) {
      lines.push(row.more !== undefined ? `  \u2026and ${row.more} more not judged`
        : `  not judged: ${bare(row.cite)}  ${quoted(name(row.from))} -> ${quoted(name(row.to))}: ${terminalText(row.reason)}`);
    }
    for (const entry of cut(asArray(block.omitted), top, (n) => ({ more: n }))) {
      if (entry.more !== undefined) {
        lines.push(`  \u2026and ${entry.more} more omitted`);
        continue;
      }
      const cites = cut(asArray(entry.citations).map((citation) => bare(citeOf(citation))), 3, (n) => `\u2026and ${n} more`).join(' ');
      lines.push(`  omitted: ${quoted(name(entry.from))} -> ${quoted(name(entry.to))}  ${cites}`);
    }
    for (const entry of cut(asArray(block.unread), top, (n) => ({ more: n }))) {
      lines.push(entry.more !== undefined ? `  \u2026and ${entry.more} more not read` : `  not read: ${bare(entry.cite)} ${terminalText(entry.reason)}`);
    }
  }
  const counts = report?.counts ?? {};
  lines.push(`${counts.proven ?? 0} proven, ${counts.contradicted ?? 0} contradicted, ${counts.unproven ?? 0} unproven, `
    + `${counts.notJudged ?? 0} not judged, ${counts.omitted ?? 0} omitted, ${counts.unread ?? 0} line(s) not read, ${counts.fileGaps ?? 0} file gap(s)`);
  lines.push(String(report?.claim ?? ''));
  return `${lines.join('\n')}\n`;
}

/** One line per contradicted arrow, for a failing exit and a PR check. */
export function verifyFailures(report) {
  const failures = [];
  for (const block of asArray(report?.blocks)) {
    const name = labelOf(block);
    for (const arrow of asArray(block.arrows)) {
      if (arrow.verdict === 'contradicted') failures.push(`${bare(arrow.cite)} ${quoted(name(arrow.from))} -> ${quoted(name(arrow.to))} contradicted`);
    }
  }
  return failures;
}

// ---------------------------------------------------------------------------
// Mermaid

const DIRECTIONS = new Set(['TB', 'TD', 'BT', 'RL', 'LR']);
const DIAGRAM_KEYWORDS = new Set(['accdescr', 'acctitle', 'href', 'call', 'interpolate', 'default', 'direction', 'class', 'classdef',
  'click', 'style', 'linkstyle', 'end', 'subgraph', 'graph', 'flowchart']);
const ID_CHARACTERS = /[^\p{L}\p{N}_]/gu;

/** The link family at its shortest length: only the structural lead of the link as written is read, never its text. */
function linkOf(link, kind) {
  const written = String(link ?? '');
  const lead = written.replace(/^</, '');
  const family = lead.startsWith('~') ? 'invisible' : lead.startsWith('-.') ? 'dotted' : lead.startsWith('=') ? 'thick' : 'normal';
  const table = {
    directed: { normal: '-->', dotted: '-.->', thick: '==>', invisible: '~~~' },
    undirected: { normal: '---', dotted: '-.-', thick: '===', invisible: '~~~' },
    bidirectional: { normal: '<-->', dotted: '<-.->', thick: '<==>', invisible: '<-->' },
  };
  return (table[kind] ?? table.directed)[family];
}

/** Final ids: the exporter's renames (reserved words, `--`), then anything outside letters, digits and `_` replaced. */
function idsOf(nodes) {
  const { ids } = mermaidIds(nodes, 'flowchart');
  const taken = new Set();
  const final = new Map();
  for (const node of nodes) {
    let id = String(ids.get(node.id)).replace(ID_CHARACTERS, '_') || 'n';
    // Case-insensitive, with the exporter's `_` suffix: a keyword the flow
    // lexer reads before an id (`accDescr {` opens a description that the
    // first `}` closes) must not start a node line.
    while (DIAGRAM_KEYWORDS.has(id.toLowerCase())) id += '_';
    for (let n = 2; taken.has(id); n += 1) id = `${id.replace(/_\d+$/, '')}_${n}`;
    taken.add(id);
    final.set(node.id, id);
  }
  return { ids: final, taken };
}

const reportedBlock = (report, block) => {
  const blocks = asArray(report?.blocks);
  const checkable = (index) => blocks[index]?.checkable === true;
  let index = block;
  if (block === null || block === undefined) {
    index = blocks.findIndex((entry) => entry.checkable === true);
    if (index < 0) throw new VerifyError('verify: no diagram block is checkable, so there is nothing to redraw');
  } else if (!Number.isInteger(block) || block < 0 || block >= blocks.length) {
    throw new VerifyError(`verify: --block ${Number.isInteger(block) ? block + 1 : '?'} is out of range; the file holds ${blocks.length} block(s)`);
  } else if (!checkable(block)) {
    throw new VerifyError(`verify: block ${block + 1} is not checkable: only flowchart/graph blocks are redrawn`);
  }
  return { index, block: blocks[index] };
};

/**
 * One block redrawn as a flowchart: the diagram's own boxes, shapes and
 * subgraphs, every arrow labelled and coloured with its verdict, and the
 * dependencies it leaves out added dashed.
 *
 * @param {object} report
 * @param {{block?: number|null}} [options] 0-based block index; default the first checkable
 */
export function renderVerifyMermaid(report, { block = null } = {}) {
  const { block: chosen } = reportedBlock(report, block);
  const nodes = asArray(chosen.nodes);
  const { ids, taken } = idsOf(nodes);
  const idOf = (id) => {
    if (!ids.has(id)) throw new VerifyError('verify: an arrow or omitted dependency names a box the block does not hold');
    return ids.get(id);
  };
  const verdicts = new Map();
  for (const arrow of asArray(chosen.arrows)) verdicts.set(arrow.edge, arrow.verdict);
  for (const entry of asArray(chosen.notJudged)) verdicts.set(entry.edge, 'not judged');

  const counts = (verdict) => asArray(chosen.arrows).filter((arrow) => arrow.verdict === verdict).length;
  const lines = [
    `%% mirofy verify: ${commentText(report?.source)}:${Number(chosen.startLine) || 0} @ ${commentText(report?.revision ?? 'no revision')}, depth ${Number(report?.depth) || 0}`,
    `%% ${VERDICT_GLYPHS.proven} proven ${counts('proven')} \u00B7 ${VERDICT_GLYPHS.contradicted} contradicted ${counts('contradicted')} `
      + `\u00B7 ${VERDICT_GLYPHS.unproven} unproven ${counts('unproven')} \u00B7 ${VERDICT_GLYPHS.omitted} omitted ${asArray(chosen.omitted).length}`,
    `flowchart ${DIRECTIONS.has(chosen.direction) ? chosen.direction : 'TD'}`,
  ];

  const nodeLine = (node) => {
    const [open, close] = SHAPE[node.type] ?? SHAPE.backend;
    return `${idOf(node.id)}${open}"${mermaidText(node.label)}"${close}`;
  };
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const subgraphs = asArray(chosen.subgraphs);
  const inside = new Set();
  const sgIds = [];
  for (const [i] of subgraphs.entries()) {
    let id = `sg${i}`;
    while (taken.has(id)) id += '_';
    taken.add(id);
    sgIds.push(id);
  }
  const placed = new Set();
  const emitSubgraph = (index, depth) => {
    const pad = '  '.repeat(depth + 1);
    const sg = subgraphs[index];
    lines.push(`${pad}subgraph ${sgIds[index]}["${mermaidText(sg.label ?? sgIds[index])}"]`);
    for (const id of asArray(sg.nodes)) {
      if (byId.has(id) && !placed.has(id)) {
        placed.add(id);
        lines.push(`${pad}  ${nodeLine(byId.get(id))}`);
      }
    }
    for (const [child, entry] of subgraphs.entries()) if (entry.parent === index) emitSubgraph(child, depth + 1);
    lines.push(`${pad}end`);
  };
  for (const sg of subgraphs) for (const id of asArray(sg.nodes)) inside.add(id);
  for (const node of nodes) if (!inside.has(node.id)) lines.push(`  ${nodeLine(node)}`);
  for (const [i, sg] of subgraphs.entries()) if (sg.parent === null || sg.parent === undefined) emitSubgraph(i, 0);

  const styles = [];
  const edges = asArray(chosen.edges);
  for (const [index, edge] of edges.entries()) {
    const verdict = verdicts.get(index) ?? 'not judged';
    const link = linkOf(edge.link, edge.kind);
    const words = verdict === 'not judged' ? 'not judged' : `${glyphOf(verdict)} ${verdict}`;
    const caption = `${words}${edge.label ? ` \u00B7 ${edge.label}` : ''}`;
    // Mermaid cannot label an invisible link, and one is never judged (it states no direction).
    const label = link === '~~~' ? '' : `|"${mermaidText(caption)}"|`;
    lines.push(`  ${idOf(edge.from)} ${link}${label} ${idOf(edge.to)}`);
    styles.push(`  linkStyle ${index} stroke:${VERDICT_COLOURS[verdict === 'not judged' ? 'notJudged' : verdict]},stroke-width:2px`);
  }
  for (const [offset, entry] of asArray(chosen.omitted).entries()) {
    lines.push(`  ${idOf(entry.from)} -.->|"${VERDICT_GLYPHS.omitted} omitted"| ${idOf(entry.to)}`);
    styles.push(`  linkStyle ${edges.length + offset} stroke:${VERDICT_COLOURS.omitted},stroke-width:2px,stroke-dasharray:4 3`);
  }
  lines.push(...styles);
  for (const entry of asArray(chosen.unread)) lines.push(`  %% not read: line ${Number(entry.line) || 0}`);
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Markdown

const LIMITS = [200, 50, 10, 0];
const WORDS = { proven: 'proven', contradicted: 'contradicted', unproven: 'unproven', 'not judged': 'not judged' };

function markdownWith(report, limit) {
  const out = [VERIFY_MARKER, '## Diagram check', ''];
  const counts = report?.counts ?? {};
  out.push(`${code(report?.source)} at ${code(revisionName(report?.revision))}, depth ${Number(report?.depth) || 0}: **${text(report?.status)}**`, '');
  out.push(`${VERDICT_GLYPHS.proven} proven ${counts.proven ?? 0} \u00B7 ${VERDICT_GLYPHS.contradicted} contradicted ${counts.contradicted ?? 0} `
    + `\u00B7 ${VERDICT_GLYPHS.unproven} unproven ${counts.unproven ?? 0} \u00B7 not judged ${counts.notJudged ?? 0} `
    + `\u00B7 ${VERDICT_GLYPHS.omitted} omitted ${counts.omitted ?? 0} \u00B7 lines not read ${counts.unread ?? 0} \u00B7 file gaps ${counts.fileGaps ?? 0}`, '');
  for (const gap of asArray(report?.gaps)) out.push(`- not read: ${code(gap.cite)} ${text(gap.reason)}`);
  if (asArray(report?.gaps).length) out.push('');
  const blocks = asArray(report?.blocks);
  for (const [index, block] of blocks.entries()) {
    const where = code(`${report?.source}:${Number(block.startLine) || 0}`);
    if (!block.checkable) {
      out.push(`### ${where}`, '', text(block.reason ?? 'not checkable'), '');
      continue;
    }
    const name = labelOf(block);
    const rows = rowsOf(block);
    out.push(`### ${where}`, '');
    if (limit > 0 && rows.length + asArray(block.omitted).length <= limit) {
      out.push('```mermaid', renderVerifyMermaid(report, { block: index }).trimEnd(), '```', '');
    } else if (rows.length > 0) {
      out.push(`The redrawn diagram is left out here (${rows.length} arrows); \`mirofy verify --format mermaid\` writes it.`, '');
    }
    if (rows.length) {
      out.push('| Line | Arrow | Verdict | Evidence |', '| --- | --- | --- | --- |');
      for (const row of rows.slice(0, limit)) {
        const evidence = [
          ...asArray(row.citations).map((citation) => code(citeOf(citation), { inTable: true })),
          ...asArray(row.reversed?.citations).map((citation) => `reverse ${code(citeOf(citation), { inTable: true })}`),
          ...asArray(row.blockedBy).map((gap) => blockedEvidence(gap, { place: (value) => code(value, { inTable: true }), spec: (value) => code(value, { inTable: true }), unread: 'unread' })),
        ];
        const side = (label, list) => (asArray(list).length ? [`${label} ${asArray(list).map((id) => code(id, { inTable: true })).join(', ')}`] : []);
        const candidates = row.candidates ? [...side('candidates for the tail:', row.candidates.from), ...side('candidates for the head:', row.candidates.to)] : [];
        const rests = row.restsOnAcknowledgements
          ? [`rests on ${Number(row.restsOnAcknowledgements)} acknowledged gap(s): files the rule file says may hide a path`] : [];
        const cell = [text(row.detail ?? row.reason), ...cut(evidence, 3, (n) => `\u2026and ${n} more`), ...candidates, ...rests].join('<br>');
        out.push(`| ${code(row.cite, { inTable: true })} | ${text(name(row.from))} \u2192 ${text(name(row.to))} `
          + `| ${glyphOf(row.verdict)} ${WORDS[row.verdict] ?? text(row.verdict)} | ${cell} |`);
      }
      if (rows.length > limit) out.push('', `\u2026and ${rows.length - limit} more arrows`);
      out.push('');
    }
    const omitted = asArray(block.omitted);
    if (omitted.length) {
      out.push('Omitted dependencies (in the code, not drawn):', '');
      for (const entry of omitted.slice(0, limit)) {
        const cites = cut(asArray(entry.citations).map((citation) => code(citeOf(citation))), 3, (n) => `\u2026and ${n} more`).join(' ');
        out.push(`- ${text(name(entry.from))} \u2192 ${text(name(entry.to))} ${cites}`);
      }
      if (omitted.length > limit) out.push(`- \u2026and ${omitted.length - limit} more`);
      out.push('');
    }
    const unread = asArray(block.unread);
    if (unread.length) {
      out.push('Not read:', '');
      for (const entry of unread.slice(0, limit)) out.push(`- ${code(entry.cite)} ${text(entry.reason)}`);
      if (unread.length > limit) out.push(`- \u2026and ${unread.length - limit} more`);
      out.push('');
    }
  }
  out.push(`> ${text(report?.claim)}`);
  return `${out.join('\n')}\n`;
}

/**
 * The report as Markdown, at most MAX_BODY characters: rendered with 200 rows
 * per block, then 50, 10 and none until it fits, and cut at a line as a last
 * resort.
 */
export function renderVerifyMarkdown(report) {
  for (const limit of LIMITS) {
    const body = markdownWith(report, limit);
    if (body.length <= MAX_BODY) return body;
  }
  // Even with no rows the body can be over the limit (very many blocks): cut
  // at a line, say so, and always end with the claim.
  const last = markdownWith(report, 0);
  const tail = `\n\u2026and more, cut to fit.\n\n> ${text(report?.claim)}\n`;
  const kept = last.slice(0, Math.max(0, MAX_BODY - tail.length));
  return `${kept.slice(0, kept.lastIndexOf('\n'))}${tail}`;
}

// ---------------------------------------------------------------------------
// Badge

const escapeXml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const partWidth = (value) => Math.ceil([...value].length * 7) + 10;

/**
 * A two-part SVG badge: `diagram` and the status. Same report, same bytes.
 *
 * @param {object} report
 */
export function renderVerifyBadge(report) {
  const status = report?.status ?? 'unproven';
  let right;
  let fill;
  if (status === 'contradicted') {
    right = `${Number(report?.counts?.contradicted) || 0} contradicted`;
    fill = VERDICT_COLOURS.contradicted;
  } else if (status === 'matches') {
    const revision = report?.revision;
    right = revision === null || revision === undefined ? 'matches'
      : `matches @${revision === 'working-tree' ? 'working-tree' : String(revision).slice(0, 7)}`;
    fill = VERDICT_COLOURS.proven;
  } else {
    right = 'unproven';
    fill = VERDICT_COLOURS.unproven;
  }
  const left = 'diagram';
  const leftWidth = partWidth(left);
  const rightWidth = partWidth(right);
  const label = escapeXml(`${left}: ${right}`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${leftWidth + rightWidth}" height="20" role="img" aria-label="${label}">`
    + `<title>${label}</title>`
    + `<rect width="${leftWidth}" height="20" fill="${BADGE_LEFT}"/>`
    + `<rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${fill}"/>`
    + '<g fill="#fff" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle">'
    + `<text x="${leftWidth / 2}" y="14">${left}</text>`
    + `<text x="${leftWidth + rightWidth / 2}" y="14">${escapeXml(right)}</text>`
    + '</g></svg>\n';
}
