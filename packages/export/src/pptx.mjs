// Editable PowerPoint export (row 6.29), with no dependencies.
//
// A deck is where a diagram goes to be argued about -- a design review, an
// incident retro, a planning meeting. A screenshot pasted into one is dead on
// arrival: nobody can move a box. So this writes real DrawingML shapes and
// real connectors, each connector BOUND to the shapes it joins (`stCxn` /
// `endCxn`), so dragging a box in PowerPoint, Keynote, Impress or Google
// Slides drags its arrows with it.
//
// The deck is: a title slide, the whole diagram, then one slide per guided
// view, where the view's components keep full colour and the rest fade. Every
// slide is the same editable shapes; nothing is a picture.
//
// What makes it more than a drawing is the SPEAKER NOTES. Each slide's notes
// list the evidence for what is on it -- path:line@revision, provenance,
// owner -- so a deck shown in a review can still answer "where did this arrow
// come from?" after it has left the tool. That is why citations and guided
// views are reported as carried, not lost, by this exporter alone.
//
// Colours are the viewer's own light palette, resolved per preset from
// packages/viewer/src/tokens -- the same source the static SVG export uses --
// so a deck reads as the diagram it came from. Light because a slide is
// projected on white far more often than not. The viewer's fills are
// translucent over an opaque mask (so arrows underneath are hidden); the deck
// composites them over that mask once, giving solid fills that look the same
// and edit like any other colour.
//
// The package is written by hand: a ZIP (zip.mjs, STORE only) of the minimum
// set of OOXML parts PowerPoint opens without a repair prompt.

import { toGraph, lossReport, structureLoss, escapeXml } from './drawio.mjs';
import { zipStore } from './zip.mjs';
import { resolveTokens } from '../../viewer/src/tokens/tokens.mjs';
import { memberText } from '../../core/renderers/shared/class-layout.mjs';

const asArray = (value) => (Array.isArray(value) ? value : []);

/** One CSS pixel in English Metric Units: 914400 EMU per inch / 96 px per inch. */
export const EMU_PER_PX = 9525;
const emu = (px) => Math.round(px * EMU_PER_PX);

// PowerPoint's slide size limits: 1 inch to 56 inches a side.
const MIN_SLIDE_PX = 96;
const MAX_SLIDE_PX = 5376;
const MARGIN = 48;
const TITLE_BAND = 120;
const NOTES_SIZE = { cx: 6858000, cy: 9144000 };

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
  + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
  + 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.presentationml';

/**
 * Text for an XML text node or attribute. Escapes the metacharacters, and
 * removes the C0 controls XML 1.0 forbids outright: escaped or not, one of
 * them makes the part unreadable and the reader rejects the whole deck.
 */
function text(value) {
  return escapeXml(String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ''));
}

// --- Palette -----------------------------------------------------------------

function parseColour(value) {
  const hex = /^#([0-9a-f]{6})$/i.exec(value?.trim() ?? '');
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value?.trim() ?? '');
  if (rgba) return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) };
  return null;
}

const toHex = ({ r, g, b }) => [r, g, b]
  .map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('').toUpperCase();

/** `over` composited onto the opaque `under`, as the viewer's mask does. */
function solid(over, under) {
  const top = parseColour(over);
  const ground = parseColour(under) ?? { r: 255, g: 255, b: 255, a: 1 };
  if (!top) return toHex(ground);
  const mix = (a, b) => a * top.a + b * (1 - top.a);
  return toHex({ r: mix(top.r, ground.r), g: mix(top.g, ground.g), b: mix(top.b, ground.b) });
}

const KINDS = ['frontend', 'backend', 'database', 'cloud', 'security', 'messagebus', 'external'];

function paletteFor(document, dropped) {
  const preset = document.meta?.visual_preset ?? 'classic';
  const { tokens, matchedPreset } = resolveTokens(preset, 'light');
  if (preset !== 'classic' && !matchedPreset) {
    dropped.push(`visual preset "${preset}" has no palette; the deck uses the classic colours`);
  }
  const mask = tokens['--mask'] ?? '#ffffff';
  const kinds = {};
  for (const kind of KINDS) {
    kinds[kind] = {
      fill: solid(tokens[`--${kind}-fill`], mask),
      stroke: toHex(parseColour(tokens[`--${kind}-stroke`]) ?? { r: 100, g: 116, b: 139 }),
    };
  }
  const hex = (name, fallback) => toHex(parseColour(tokens[name]) ?? parseColour(fallback));
  return {
    // The viewer draws `module` (and any type it has no class for) in the
    // external colours; so does the deck.
    kind: (kind) => kinds[kind] ?? kinds.external,
    background: hex('--bg', '#ffffff'),
    mask: hex('--mask', '#ffffff'),
    text: hex('--text', '#0f172a'),
    muted: hex('--text-muted', '#64748b'),
    arrow: hex('--arrow', '#94a3b8'),
    emphasis: hex('--arrow-emphasis', '#059669'),
    lane: { fill: solid(tokens['--lane-fill'], tokens['--bg']), stroke: hex('--lane-stroke', '#cbd5e1') },
  };
}

// --- DrawingML pieces ----------------------------------------------------------

const FADE = 35000; // 35% opacity for what a guided view is not about

const colour = (hex, faded) => (faded
  ? `<a:srgbClr val="${hex}"><a:alpha val="${FADE}"/></a:srgbClr>`
  : `<a:srgbClr val="${hex}"/>`);
const fill = (hex, faded) => `<a:solidFill>${colour(hex, faded)}</a:solidFill>`;

/** @typedef {{text: string, size: number, bold?: boolean, colour: string}} Line */

/**
 * One paragraph per line.
 * @param {Line[]} lines
 * @param {{align?: string, faded?: boolean}} [options]
 */
function paragraphs(lines, { align = 'ctr', faded = false } = {}) {
  return lines.map((line) => {
    const rPr = `<a:rPr lang="en-US" sz="${line.size}"${line.bold ? ' b="1"' : ''} dirty="0">${fill(line.colour, faded)}</a:rPr>`;
    const run = line.text ? `<a:r>${rPr}<a:t>${text(line.text)}</a:t></a:r>` : '';
    return `<a:p><a:pPr algn="${align}"/>${run}<a:endParaRPr lang="en-US" sz="${line.size}" dirty="0"/></a:p>`;
  }).join('');
}

/**
 * @typedef {object} ShapeSpec
 * @property {number} id
 * @property {string} name
 * @property {string} [descr]
 * @property {number} x
 * @property {number} y
 * @property {number} width
 * @property {number} height
 * @property {string} [geometry]
 * @property {string} [fillHex]
 * @property {{hex: string, width?: number, dash?: boolean}} [line]
 * @property {Line[]} [lines]
 * @property {string} [anchor]
 * @property {string} [align]
 * @property {boolean} [faded]
 * @property {boolean} [textBox]
 * @property {boolean} [autofit]
 */

/** @param {ShapeSpec} spec */
function shape({ id, name, descr, x, y, width, height, geometry = 'roundRect', fillHex, line, lines = [], anchor = 'ctr',
  align = 'ctr', faded = false, textBox = false, autofit = true }) {
  const lineXml = line
    ? `<a:ln w="${emu(line.width ?? 2)}">${fill(line.hex, faded)}${line.dash ? '<a:prstDash val="dash"/>' : ''}</a:ln>`
    : '<a:ln><a:noFill/></a:ln>';
  const inset = emu(6);
  return '<p:sp>'
    + `<p:nvSpPr><p:cNvPr id="${id}" name="${text(name)}"${descr ? ` descr="${text(descr)}"` : ''}/>`
    + `<p:cNvSpPr${textBox ? ' txBox="1"' : ''}/><p:nvPr/></p:nvSpPr>`
    + `<p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/></a:xfrm>`
    + `<a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom>`
    + `${fillHex ? fill(fillHex, faded) : '<a:noFill/>'}${lineXml}</p:spPr>`
    + `<p:txBody><a:bodyPr wrap="square" lIns="${inset}" tIns="${inset}" rIns="${inset}" bIns="${inset}" rtlCol="0" anchor="${anchor}">`
    + `${autofit ? '<a:normAutofit/>' : '<a:noAutofit/>'}</a:bodyPr><a:lstStyle/>`
    + `${paragraphs(lines.length ? lines : [{ text: '', size: 1100, colour: '000000' }], { align, faded })}</p:txBody>`
    + '</p:sp>';
}

// Connection sites of `roundRect` and `can`, in the order the preset geometry
// defines them: 0 top, 1 left, 2 bottom, 3 right.
const SITE = { top: 0, left: 1, bottom: 2, right: 3 };

function sitePoint(node, site) {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  // A cylinder's top site sits where its lid meets its body, not at the top edge.
  const top = node.geometry === 'can' ? node.y + Math.min(node.width, node.height) * 0.25 : node.y;
  return [
    [cx, top], [node.x, cy], [cx, node.y + node.height], [node.x + node.width, cy],
  ][site];
}

/** Which faces a connector leaves and enters by: the dominant axis between centres. */
function sites(from, to) {
  if (from === to) return [SITE.right, SITE.top];
  const dx = (to.x + to.width / 2) - (from.x + from.width / 2);
  const dy = (to.y + to.height / 2) - (from.y + from.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? [SITE.right, SITE.left] : [SITE.left, SITE.right];
  return dy >= 0 ? [SITE.bottom, SITE.top] : [SITE.top, SITE.bottom];
}

function connector({ id, name, from, to, fromSite, toSite, hex, dashed, faded, width }) {
  const [x1, y1] = sitePoint(from, fromSite);
  const [x2, y2] = sitePoint(to, toSite);
  const flip = `${x2 < x1 ? ' flipH="1"' : ''}${y2 < y1 ? ' flipV="1"' : ''}`;
  return '<p:cxnSp>'
    + `<p:nvCxnSpPr><p:cNvPr id="${id}" name="${text(name)}"/>`
    + `<p:cNvCxnSpPr><a:stCxn id="${from.shapeId}" idx="${fromSite}"/><a:endCxn id="${to.shapeId}" idx="${toSite}"/></p:cNvCxnSpPr>`
    + '<p:nvPr/></p:nvCxnSpPr>'
    + `<p:spPr><a:xfrm${flip}><a:off x="${emu(Math.min(x1, x2))}" y="${emu(Math.min(y1, y2))}"/>`
    + `<a:ext cx="${emu(Math.abs(x2 - x1))}" cy="${emu(Math.abs(y2 - y1))}"/></a:xfrm>`
    + '<a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom>'
    + `<a:ln w="${emu(width)}">${fill(hex, faded)}${dashed ? '<a:prstDash val="dash"/>' : ''}<a:tailEnd type="triangle"/></a:ln>`
    + '</p:spPr></p:cxnSp>';
}

const spTree = (body) => '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
  + '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
  + `${body}</p:spTree>`;

const slideXml = (body) => `${DECL}<p:sld ${NS}><p:cSld>${spTree(body)}</p:cSld>`
  + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>';

// --- Evidence for the notes --------------------------------------------------

/** path:line-end@revision, resolving the revision the way the viewer does. */
function citation(source, meta) {
  const lines = source.line
    ? `:${source.line}${source.end_line && source.end_line !== source.line ? `-${source.end_line}` : ''}`
    : '';
  let pin = '';
  if (source.repository) {
    const repository = asArray(meta?.repositories).find((entry) => entry.id === source.repository);
    pin = repository ? `@${repository.revision} (${source.repository})` : ` (repository ${source.repository}, revision not pinned)`;
  } else if (meta?.repository?.revision) {
    pin = `@${meta.repository.revision}`;
  }
  return `${source.path}${lines}${pin}${source.label ? ` -- ${source.label}` : ''}`;
}

function evidenceLines(raw, meta) {
  const lines = [];
  const facts = [];
  if (raw.provenance) facts.push(`provenance: ${raw.provenance}`);
  if (raw.owner) facts.push(`owner: ${raw.owner}`);
  if (raw.deployment?.networkScope) facts.push(`network: ${raw.deployment.networkScope}`);
  if (asArray(raw.deployment?.regions).length) facts.push(`regions: ${raw.deployment.regions.join(', ')}`);
  if (facts.length) lines.push(`    ${facts.join('; ')}`);
  const sources = asArray(raw.sources);
  for (const source of sources) lines.push(`    ${citation(source, meta)}`);
  if (raw.source_count && raw.source_count > sources.length) {
    lines.push(`    (${raw.source_count} sources in total; ${sources.length} listed)`);
  }
  if (sources.length === 0) lines.push('    no citation');
  return lines;
}

function notesFor({ heading, nodes, edges, byId, meta }) {
  const lines = [...heading];
  if (nodes.length) lines.push('', 'Components');
  for (const node of nodes) {
    lines.push(`  ${node.label} [${node.id}, ${node.kind}]`, ...evidenceLines(node.raw, meta));
  }
  if (edges.length) lines.push('', 'Relationships');
  for (const edge of edges) {
    const from = byId.get(edge.from)?.label ?? edge.from;
    const to = byId.get(edge.to)?.label ?? edge.to;
    lines.push(`  ${from} -> ${to}${edge.label ? ` "${edge.label}"` : ''} [${edge.id}]`, ...evidenceLines(edge.raw, meta));
  }
  return lines;
}

function notesXml(lines) {
  const body = lines.map((line) => (line
    ? `<a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>${text(line)}</a:t></a:r></a:p>`
    : '<a:p><a:endParaRPr lang="en-US" dirty="0"/></a:p>')).join('');
  return `${DECL}<p:notes ${NS}><p:cSld>${spTree(
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>'
    + '<p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>'
    + '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
    + `<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${body || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody></p:sp>`,
  )}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
}

// --- Fixed parts ---------------------------------------------------------------

function themeXml(name, palette) {
  const accents = ['frontend', 'backend', 'database', 'cloud', 'security', 'messagebus']
    .map((kind, index) => `<a:accent${index + 1}><a:srgbClr val="${palette.kind(kind).stroke}"/></a:accent${index + 1}>`).join('');
  const font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
  const phFill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const lineStyle = (w) => `<a:ln w="${w}">${phFill}</a:ln>`;
  return `${DECL}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${name}"><a:themeElements>`
    + `<a:clrScheme name="Mirofy"><a:dk1><a:srgbClr val="${palette.text}"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>`
    + `<a:dk2><a:srgbClr val="${palette.kind('external').stroke}"/></a:dk2><a:lt2><a:srgbClr val="${palette.background}"/></a:lt2>`
    + `${accents}<a:hlink><a:srgbClr val="${palette.kind('frontend').stroke}"/></a:hlink>`
    + `<a:folHlink><a:srgbClr val="${palette.kind('database').stroke}"/></a:folHlink></a:clrScheme>`
    + `<a:fontScheme name="Mirofy"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme>`
    + `<a:fmtScheme name="Mirofy"><a:fillStyleLst>${phFill.repeat(3)}</a:fillStyleLst>`
    + `<a:lnStyleLst>${lineStyle(9525)}${lineStyle(19050)}${lineStyle(28575)}</a:lnStyleLst>`
    + `<a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst>`
    + `<a:bgFillStyleLst>${phFill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme>`
    + '</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';
}

const CLR_MAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" '
  + 'accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

const masterXml = (palette) => `${DECL}<p:sldMaster ${NS}><p:cSld>`
  + `<p:bg><p:bgPr>${fill(palette.background)}<a:effectLst/></p:bgPr></p:bg>${spTree('')}</p:cSld>`
  + `<p:clrMap ${CLR_MAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;

const layoutXml = () => `${DECL}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank">${spTree('')}</p:cSld>`
  + '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>';

const notesMasterXml = () => `${DECL}<p:notesMaster ${NS}><p:cSld>${spTree(
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>'
  + '<p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="381000" y="685800"/><a:ext cx="6096000" cy="3429000"/></a:xfrm>'
  + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></p:spPr></p:sp>'
  + '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>'
  + '<p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="4343400"/><a:ext cx="5486400" cy="4114800"/></a:xfrm>'
  + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>'
  + '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>',
)}</p:cSld><p:clrMap ${CLR_MAP}/></p:notesMaster>`;

const rels = (list) => `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
  + list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${target}"/>`).join('')
  + '</Relationships>';

// --- The deck ------------------------------------------------------------------

/**
 * Convert a validated document to an editable PowerPoint deck.
 *
 * @returns {{content: Uint8Array, extension: string, dropped: string[]}}
 */
export function toPptx(document, diagramType) {
  const graph = toGraph(document, diagramType);
  // DrawingML has no crow's-foot line end, so an ERD relationship carries its
  // cardinality in its label rather than losing it.
  if (diagramType === 'erd') {
    graph.edges = graph.edges.map((edge) => ({ ...edge, label: `${edge.label ? `${edge.label} ` : ''}(${edge.raw.cardinality})` }));
  }
  // DrawingML's line ends are all filled, so a hollow triangle and a filled
  // diamond would read the same: a class relation carries its kind as text.
  if (diagramType === 'class') {
    graph.edges = graph.edges.map((edge) => ({ ...edge, label: `${edge.label ? `${edge.label} ` : ''}(${edge.raw.kind})` }));
  }
  const { edges, relationships } = graph;
  // Each node learns its preset geometry and, per slide, the id its connectors bind to.
  // An ERD entity is a table card, not a datastore drum: its rows are the point.
  const nodes = graph.nodes.map((node) => ({ ...node, geometry: node.kind === 'database' && diagramType !== 'erd' && diagramType !== 'class' ? 'can' : 'roundRect', shapeId: 0 }));
  const meta = document.meta ?? {};
  const extra = [];
  const palette = paletteFor(document, extra);
  const byId = new Map(nodes.map((node) => [node.id, node]));

  // A connector bound to a shape that is not there makes the slide fail to
  // load; leave the edge out and say so.
  const drawable = edges.filter((edge) => byId.has(edge.from) && byId.has(edge.to));
  const dangling = edges.length - drawable.length;
  if (dangling > 0) extra.push(`${dangling} relationship(s) point at a node that is not there and were left out`);

  const declared = asArray(document.boundaries);
  const wrapsOf = declared.map((boundary) => new Set(asArray(boundary.wraps).filter((id) => byId.has(id))));
  const boundaries = declared.map((boundary, index) => {
    const wrapped = [...wrapsOf[index]].map((id) => byId.get(id));
    if (wrapped.length === 0) return null;
    // A boundary that contains another grows by one step per level inside it,
    // so nested rectangles and their labels do not land on top of each other.
    const inside = wrapsOf.filter((other, j) => j !== index && other.size > 0
      && [...other].every((id) => wrapsOf[index].has(id))
      && (other.size < wrapsOf[index].size || j > index)).length;
    const pad = (typeof boundary.pad === 'number' ? boundary.pad : 24) + inside * 24;
    const x = Math.min(...wrapped.map((node) => node.x)) - pad;
    const y = Math.min(...wrapped.map((node) => node.y)) - pad - 20; // room for the boundary's own label
    return {
      id: `boundary-${index}`, label: boundary.label ?? '', kind: boundary.kind, wraps: wrapped.map((node) => node.id), x, y,
      width: Math.max(...wrapped.map((node) => node.x + node.width)) + pad - x,
      height: Math.max(...wrapped.map((node) => node.y + node.height)) + pad - y,
    };
  }).filter(Boolean);

  // Shift the diagram as a whole so it clears the slide title; never re-lay it out.
  const boxes = [...nodes, ...boundaries];
  const minX = boxes.length ? Math.min(...boxes.map((box) => box.x)) : 0;
  const minY = boxes.length ? Math.min(...boxes.map((box) => box.y)) : 0;
  const dx = MARGIN - minX;
  const dy = TITLE_BAND - minY;
  for (const box of boxes) {
    box.x += dx;
    box.y += dy;
  }

  const wanted = {
    width: Math.max(1280, ...boxes.map((box) => box.x + box.width + MARGIN)),
    height: Math.max(720, ...boxes.map((box) => box.y + box.height + MARGIN)),
  };
  const slideSize = {
    width: Math.min(MAX_SLIDE_PX, Math.max(MIN_SLIDE_PX, wanted.width)),
    height: Math.min(MAX_SLIDE_PX, Math.max(MIN_SLIDE_PX, wanted.height)),
  };
  if (slideSize.width < wanted.width || slideSize.height < wanted.height) {
    extra.push(`the diagram (${Math.round(wanted.width)}x${Math.round(wanted.height)} px) is larger than the largest slide `
      + `PowerPoint allows (${MAX_SLIDE_PX} px a side); what lies past the edge is on the slide but off the page`);
  }

  if (diagramType === 'sequence' && drawable.length > 0) {
    extra.push(`message order and lifelines are not represented: ${drawable.length} message(s) become connectors between participants`);
  }
  const lanes = asArray(document.lanes).length;
  if (lanes > 0) extra.push(`${lanes} lane(s) are not drawn`);
  if (diagramType === 'erd' && drawable.length > 0) {
    extra.push(`crow's-foot notation is not drawn: each of ${drawable.length} relationship(s) carries its cardinality in its label instead, and connectors join tables, not column rows`);
  }
  if (diagramType === 'class' && drawable.length > 0) {
    extra.push(`UML end notation is not drawn: each of ${drawable.length} relation(s) carries its kind in its label instead, and multiplicities are not written`);
  }
  const cards = asArray(document.cards).length;
  if (cards > 0) extra.push(`${cards} card(s) have no counterpart on a slide`);
  extra.push(...structureLoss(document, 'a slide', ['lanes', 'cards']));
  const branded = nodes.filter((node) => node.raw?.brand).length;
  if (branded > 0) extra.push(`${branded} brand mark(s) are not drawn`);
  // DrawingML connectors cannot hold text, so each label is a separate box
  // placed at the midpoint. It stays where it was drawn when a shape moves.
  const labelled = drawable.filter((edge) => edge.label).length;
  if (labelled > 0) extra.push(`${labelled} edge label(s) are text boxes that do not move with their connector`);

  /** The diagram, with everything outside `focus` faded. */
  /** @param {{title: string, subtitle?: string, focus?: Set<string>}} slide */
  function diagramSlide({ title, subtitle, focus }) {
    let nextId = 2;
    const parts = [];
    const inFocus = (id) => !focus || focus.has(id);
    parts.push(shape({
      id: nextId++, name: 'Title', x: MARGIN, y: 28, width: slideSize.width - 2 * MARGIN, height: 48, textBox: true,
      anchor: 't', align: 'l', autofit: false, lines: [{ text: title, size: 2400, bold: true, colour: palette.text }],
    }));
    if (subtitle) {
      parts.push(shape({
        id: nextId++, name: 'Subtitle', x: MARGIN, y: 72, width: slideSize.width - 2 * MARGIN, height: 32, textBox: true,
        anchor: 't', align: 'l', autofit: false, lines: [{ text: subtitle, size: 1400, colour: palette.muted }],
      }));
    }
    for (const boundary of boundaries) {
      const security = boundary.kind === 'security-group';
      parts.push(shape({
        id: nextId++, name: `boundary: ${boundary.label}`, descr: `${boundary.kind}: ${boundary.wraps.join(', ')}`,
        x: boundary.x, y: boundary.y, width: boundary.width, height: boundary.height, geometry: 'rect',
        fillHex: palette.lane.fill, line: { hex: security ? palette.kind('security').stroke : palette.lane.stroke, dash: true, width: 1.5 },
        anchor: 't', align: 'l', autofit: false, faded: !boundary.wraps.some(inFocus),
        lines: [{ text: boundary.label, size: 1000, bold: true, colour: palette.muted }],
      }));
    }
    for (const node of nodes) node.shapeId = nextId++;
    const connectorParts = [];
    const labelParts = [];
    for (const edge of drawable) {
      const from = byId.get(edge.from);
      const to = byId.get(edge.to);
      const [fromSite, toSite] = sites(from, to);
      const faded = !(inFocus(edge.from) && inFocus(edge.to));
      const variant = edge.raw?.variant;
      connectorParts.push(connector({
        id: nextId++, name: edge.id, from, to, fromSite, toSite, faded, dashed: variant === 'dashed',
        hex: variant === 'emphasis' ? palette.emphasis : variant === 'security' ? palette.kind('security').stroke : palette.arrow,
        width: typeof edge.raw?.width === 'number' ? edge.raw.width : 2,
      }));
      if (edge.label) {
        // A connector cannot hold text in DrawingML, so its label is a small
        // box at the midpoint. It does not follow the connector when a shape
        // moves; it is named after the edge so it is easy to find.
        const [x1, y1] = sitePoint(from, fromSite);
        const [x2, y2] = sitePoint(to, toSite);
        const width = Math.min(240, Math.max(48, edge.label.length * 7 + 28));
        labelParts.push(shape({
          id: nextId++, name: `${edge.id} label`, x: (x1 + x2) / 2 - width / 2, y: (y1 + y2) / 2 - 11, width, height: 22,
          geometry: 'rect', fillHex: palette.mask, textBox: true, autofit: false, faded,
          lines: [{ text: edge.label, size: 900, colour: palette.muted }],
        }));
      }
    }
    const nodeParts = nodes.map((node) => {
      const { fill: fillHex, stroke } = palette.kind(node.kind);
      /** @type {Line[]} */
      const lines = [{ text: node.label, size: 1100, bold: true, colour: palette.text }];
      if (node.raw?.sublabel) lines.push({ text: node.raw.sublabel, size: 900, colour: palette.muted });
      // ERD rows as paragraphs, keys first, so the table reads as a table.
      for (const column of node.card?.columns ?? []) {
        const keys = column.badges.length ? `${column.badges.join(',')} ` : '';
        lines.push({ text: `${keys}${column.name}: ${column.type}${column.nullable ? '?' : ''}`, size: 800, bold: Boolean(column.pk), colour: palette.text });
      }
      // Class compartments as paragraphs: stereotype, then members.
      if (diagramType === 'class' && node.card) {
        if (node.card.stereotypeLine) lines.splice(0, 0, { text: node.card.stereotypeLine, size: 800, colour: palette.muted });
        for (const member of [...node.card.fields, ...node.card.methods]) lines.push({ text: memberText(member), size: 800, colour: palette.text });
      }
      const table = diagramType === 'erd' || diagramType === 'class';
      return shape({
        id: node.shapeId, name: node.id, descr: `${node.kind}: ${node.label}`, x: node.x, y: node.y, width: node.width,
        height: node.height, geometry: node.geometry, fillHex, line: { hex: stroke, width: 2 }, faded: !inFocus(node.id), lines,
        ...(table ? { anchor: 't', align: 'l', autofit: false } : {}),
      });
    });
    // Boundaries at the back, then connectors, then the boxes they join, then edge labels on top.
    return slideXml([...parts, ...connectorParts, ...nodeParts, ...labelParts].join(''));
  }

  const repositories = [
    ...(meta.repository ? [meta.repository] : []),
    ...asArray(meta.repositories),
  ];
  const repositoryLine = repositories.map((entry) => `${entry.url}@${entry.revision}`);

  // Title slide.
  const counts = [
    `${nodes.length} ${diagramType === 'sequence' ? 'participant' : 'component'}(s)`,
    `${drawable.length} relationship(s)`,
    ...(asArray(meta.views).length ? [`${asArray(meta.views).length} guided view(s)`] : []),
  ].join(' · ');
  /** @type {Line[]} */
  const titleLines = [{ text: meta.title ?? diagramType, size: 4000, bold: true, colour: palette.text }];
  if (meta.subtitle) titleLines.push({ text: meta.subtitle, size: 2000, colour: palette.muted });
  titleLines.push({ text: `${diagramType} diagram · ${counts}`, size: 1400, colour: palette.muted });
  for (const entry of repositories) {
    titleLines.push({ text: `${entry.url.replace(/^https:\/\//, '')} @ ${entry.revision.slice(0, 12)}`, size: 1200, colour: palette.muted });
  }
  const titleSlide = slideXml(
    shape({
      id: 2, name: 'Accent', x: MARGIN, y: slideSize.height * 0.3, width: 8, height: slideSize.height * 0.4, geometry: 'rect',
      fillHex: palette.kind('backend').stroke, autofit: false,
    })
    + shape({
      id: 3, name: 'Title', x: MARGIN + 32, y: slideSize.height * 0.3, width: slideSize.width - 2 * MARGIN - 32,
      height: slideSize.height * 0.4, textBox: true, anchor: 'ctr', align: 'l', autofit: false, lines: titleLines,
    }),
  );

  const slides = [{
    xml: titleSlide,
    notes: [
      `${meta.title ?? diagramType} -- exported from Mirofy as a ${diagramType} diagram.`,
      ...(repositoryLine.length
        ? ['', 'Repository, pinned to the revision every citation in these notes was read at:', ...repositoryLine.map((line) => `  ${line}`)]
        : ['', 'No repository is pinned: citations name paths without a revision.']),
      '',
      'Each slide\'s notes list the evidence for what is on it, as path:line@revision.',
    ],
  }, {
    xml: diagramSlide({ title: meta.title ?? diagramType, subtitle: meta.subtitle }),
    notes: notesFor({ heading: ['The whole diagram.'], nodes, edges: drawable, byId, meta }),
  }];

  for (const view of asArray(meta.views)) {
    const focus = new Set(asArray(view.focus));
    slides.push({
      xml: diagramSlide({ title: view.label ?? view.id, subtitle: view.note, focus }),
      notes: notesFor({
        heading: [`Guided view: ${view.label ?? view.id}`, ...(view.note ? [view.note] : [])],
        nodes: nodes.filter((node) => focus.has(node.id)),
        edges: drawable.filter((edge) => focus.has(edge.from) && focus.has(edge.to)),
        byId,
        meta,
      }),
    });
  }

  // --- Package ---------------------------------------------------------------
  const entries = [];
  const overrides = [
    ['/ppt/presentation.xml', `${CT}.presentation.main+xml`],
    ['/ppt/slideMasters/slideMaster1.xml', `${CT}.slideMaster+xml`],
    ['/ppt/slideLayouts/slideLayout1.xml', `${CT}.slideLayout+xml`],
    ['/ppt/notesMasters/notesMaster1.xml', `${CT}.notesMaster+xml`],
    ['/ppt/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml'],
    ['/ppt/theme/theme2.xml', 'application/vnd.openxmlformats-officedocument.theme+xml'],
    ['/ppt/presProps.xml', `${CT}.presProps+xml`],
    ['/ppt/viewProps.xml', `${CT}.viewProps+xml`],
    ['/ppt/tableStyles.xml', `${CT}.tableStyles+xml`],
    ['/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml'],
    ['/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml'],
    ...slides.flatMap((_, index) => [
      [`/ppt/slides/slide${index + 1}.xml`, `${CT}.slide+xml`],
      [`/ppt/notesSlides/notesSlide${index + 1}.xml`, `${CT}.notesSlide+xml`],
    ]),
  ];
  entries.push({
    name: '[Content_Types].xml',
    data: `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + overrides.map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join('')
      + '</Types>',
  });
  entries.push({
    name: '_rels/.rels',
    data: rels([
      ['rId1', 'officeDocument', 'ppt/presentation.xml'],
      ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'],
      ['rId3', 'extended-properties', 'docProps/app.xml'],
    ]),
  });
  entries.push({
    name: 'docProps/core.xml',
    data: `${DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" `
      + 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
      + 'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + `<dc:title>${text(meta.title ?? diagramType)}</dc:title><dc:creator>Mirofy</dc:creator></cp:coreProperties>`,
  });
  entries.push({
    name: 'docProps/app.xml',
    data: `${DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">`
      + `<Application>Mirofy</Application><Slides>${slides.length}</Slides><Notes>${slides.length}</Notes></Properties>`,
  });

  const slideRels = slides.map((_, index) => [`rId${index + 7}`, 'slide', `slides/slide${index + 1}.xml`]);
  entries.push({
    name: 'ppt/presentation.xml',
    data: `${DECL}<p:presentation ${NS} saveSubsetFonts="1">`
      + '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
      + '<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>'
      + `<p:sldIdLst>${slideRels.map(([id], index) => `<p:sldId id="${256 + index}" r:id="${id}"/>`).join('')}</p:sldIdLst>`
      + `<p:sldSz cx="${emu(slideSize.width)}" cy="${emu(slideSize.height)}"/>`
      + `<p:notesSz cx="${NOTES_SIZE.cx}" cy="${NOTES_SIZE.cy}"/></p:presentation>`,
  });
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    data: rels([
      ['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'],
      ['rId2', 'notesMaster', 'notesMasters/notesMaster1.xml'],
      ['rId3', 'theme', 'theme/theme1.xml'],
      ['rId4', 'presProps', 'presProps.xml'],
      ['rId5', 'viewProps', 'viewProps.xml'],
      ['rId6', 'tableStyles', 'tableStyles.xml'],
      ...slideRels,
    ]),
  });
  entries.push({ name: 'ppt/presProps.xml', data: `${DECL}<p:presentationPr ${NS}/>` });
  entries.push({ name: 'ppt/viewProps.xml', data: `${DECL}<p:viewPr ${NS}/>` });
  entries.push({
    name: 'ppt/tableStyles.xml',
    data: `${DECL}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
  });
  entries.push({ name: 'ppt/slideMasters/slideMaster1.xml', data: masterXml(palette) });
  entries.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    data: rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]),
  });
  entries.push({ name: 'ppt/slideLayouts/slideLayout1.xml', data: layoutXml() });
  entries.push({
    name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    data: rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
  });
  entries.push({ name: 'ppt/notesMasters/notesMaster1.xml', data: notesMasterXml() });
  entries.push({
    name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
    data: rels([['rId1', 'theme', '../theme/theme2.xml']]),
  });
  entries.push({ name: 'ppt/theme/theme1.xml', data: themeXml('Mirofy', palette) });
  entries.push({ name: 'ppt/theme/theme2.xml', data: themeXml('Mirofy Notes', palette) });

  slides.forEach((slide, index) => {
    const n = index + 1;
    entries.push({ name: `ppt/slides/slide${n}.xml`, data: slide.xml });
    entries.push({
      name: `ppt/slides/_rels/slide${n}.xml.rels`,
      data: rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'notesSlide', `../notesSlides/notesSlide${n}.xml`]]),
    });
    entries.push({ name: `ppt/notesSlides/notesSlide${n}.xml`, data: notesXml(slide.notes) });
    entries.push({
      name: `ppt/notesSlides/_rels/notesSlide${n}.xml.rels`,
      data: rels([['rId1', 'notesMaster', '../notesMasters/notesMaster1.xml'], ['rId2', 'slide', `../slides/slide${n}.xml`]]),
    });
  });

  // Citations travel in the notes and every guided view has its own slide, so
  // neither is reported lost; everything else is, from the document.
  const dropped = [...lossReport(document, relationships, { citations: true, views: true, repository: true, layout: graph.layout }), ...(graph.dropped ?? []), ...extra];
  return { content: zipStore(entries), extension: '.pptx', dropped };
}
