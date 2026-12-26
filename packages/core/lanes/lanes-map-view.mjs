// Drawing a lanes report on the base architecture (row 6.96).
//
// One picture of the base: the components the lanes change and their direct
// neighbours. Each lane's changed components carry its letter in a badge and
// its outline; a component two or more lanes change is a collision; a base
// relationship that carries a cited import link between two lanes is marked
// with the two letters. The pairs table, notes, merge order, hubs, gaps and
// commits sit under the picture, so a page with nothing to draw still answers.
//
// A mark never relies on colour alone. A lane is a letter, an outline style
// and a badge shape: lanes A-D are solid outlines and round badges in four
// colours; lanes E-H reuse those colours with a dashed outline and a square
// badge. A collision is a × glyph, a dash-dot outline and words in the
// accessible name; a link is a lettered midpoint badge and a dotted path.
// Nothing is tinted: a fill would change the node text contrast row 4.18
// measures. Row 6.96 measures every colour used here against every canvas, in
// both themes.

import { catalogKeys, escapeHtml as esc, localeDirection, resolveLocale, translateMessage } from '../renderers/shared/i18n.mjs';
import { hostOrLocal } from '../renderers/shared/hosts.mjs';
import { addClass, midpoint, nodeGroupRanges } from '../delta/repository-delta-view.mjs';

const codepoint = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const CATALOG = new Set(catalogKeys());
const catalogHas = (key) => CATALOG.has(key);
const short = (sha) => (sha ? String(sha).slice(0, 12) : '?');
const round = (value) => Math.round(value * 10) / 10;
const asArray = (value) => (Array.isArray(value) ? value : []);

/** Distinct lane colours; lanes past these reuse them with a dashed outline and a square badge. */
export const LANE_COLOURS = 4;
export const COLLISION_GLYPH = '\u00d7';
const LINK_ARROW = '\u2192';

// Measured by row 6.96 against every preset's canvas in its theme. Letters and
// glyphs are drawn in --lanes-on-mark over a badge fill, and that pair is
// measured as text.
export const LANE_TOKENS = Object.freeze({
  light: Object.freeze({
    '--lane-0': '#0550ae',
    '--lane-1': '#8250df',
    '--lane-2': '#953800',
    '--lane-3': '#116329',
    '--lanes-collision': '#a40e26',
    '--lanes-link': '#1f2328',
    '--lanes-on-mark': '#ffffff',
  }),
  dark: Object.freeze({
    '--lane-0': '#58a6ff',
    '--lane-1': '#d2a8ff',
    '--lane-2': '#ffa657',
    '--lane-3': '#56d364',
    '--lanes-collision': '#ff7b72',
    '--lanes-link': '#e6edf3',
    '--lanes-on-mark': '#0d1117',
  }),
});

/** The CSS custom properties for both themes, keyed the way the artifact keys its own. */
export function lanesTokenCss() {
  const block = (theme) => Object.entries(LANE_TOKENS[theme]).map(([name, value]) => `${name}:${value}`).join(';');
  return `:root,[data-theme="dark"]{${block('dark')}}[data-theme="light"]{${block('light')}}`;
}

const SLOTS = 8;
const colourOf = (index) => `var(--lane-${index % LANE_COLOURS})`;
const squared = (index) => index >= LANE_COLOURS;

/** The marks. Class selectors only; `.lanes-marks` sits on the svg root. */
export const LANES_MARK_CSS = [
  ...Array.from({ length: SLOTS }, (_, i) => `.lanes-marks .lanes-outline-${i}{stroke:${colourOf(i)};stroke-width:3.5${squared(i) ? ';stroke-dasharray:8 4' : ''}}`),
  '.lanes-marks .lanes-outline-collision{stroke:var(--lanes-collision);stroke-width:4;stroke-dasharray:10 3 2 3}',
  '.lanes-marks .lanes-link{stroke:var(--lanes-link);stroke-width:3;stroke-dasharray:1 5;stroke-linecap:round}',
  ...Array.from({ length: SLOTS }, (_, i) => `.lanes-badge-${i} .lanes-badge-shape{fill:${colourOf(i)}}`),
  '.lanes-badge-collision .lanes-badge-shape{fill:var(--lanes-collision)}',
  '.lanes-badge-link .lanes-badge-shape{fill:var(--lanes-link)}',
  '.lanes-badge-text{fill:var(--lanes-on-mark);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;font-weight:700}',
].join('\n');

/**
 * Lay out the drawn base components as one architecture document.
 *
 * The layout functions are passed in, as for deltaDocument: installed, the
 * layout package lives under core/pipeline/ and the CLI knows how to find it.
 *
 * @param {{nodes: object[], edges: object[]}} drawn what selectLanesDrawn returns
 * @param {{viewToDocument: Function, safeId: Function, title?: string, subtitle?: string, locale?: string}} options
 * @returns {{document: object, nodeIds: Map<string, string>, edgeIds: Map<string, string>}}
 */
export function lanesDocument(drawn, { viewToDocument, safeId, title = 'Lanes map', subtitle, locale = 'en' }) {
  const nodeIds = new Map();
  const taken = new Set();
  for (const entry of [...drawn.nodes].sort((left, right) => codepoint(left.id, right.id))) {
    // Two model ids can slug to one schema id; the second is suffixed, never merged.
    const base = safeId(entry.id);
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    taken.add(id);
    nodeIds.set(entry.id, id);
  }
  const view = {
    type: 'architecture',
    nodes: drawn.nodes.map((entry) => ({ id: nodeIds.get(entry.id), label: entry.label, kind: entry.kind || 'module' })),
    edges: drawn.edges.map((edge) => ({
      from: nodeIds.get(edge.from),
      to: nodeIds.get(edge.to),
      ...(edge.label ? { label: edge.label } : {}),
    })),
  };
  const { document } = viewToDocument(view, { title, repository: null });
  // viewToDocument keeps edge order: connection i is drawn.edges[i].
  const edgeIds = new Map();
  document.connections.forEach((connection, index) => {
    connection.id = `lanes-edge-${index + 1}`;
    edgeIds.set(drawn.edges[index].id, connection.id);
  });
  document.meta = { ...document.meta, title, ...(subtitle ? { subtitle } : {}), locale: resolveLocale(locale) };
  return { document, nodeIds, edgeIds };
}

/** A lane badge: a round one for lanes A-D, a rounded square past them. */
function laneBadge(index, letter, x, y) {
  const shape = squared(index)
    ? `<rect class="lanes-badge-shape" x="${x - 8.5}" y="${y - 8.5}" width="17" height="17" rx="3"/>`
    : `<circle class="lanes-badge-shape" cx="${x}" cy="${y}" r="9"/>`;
  return `<g class="lanes-badge lanes-badge-${index}" aria-hidden="true">${shape}<text class="lanes-badge-text" x="${x}" y="${y + 4}" text-anchor="middle">${esc(letter)}</text></g>`;
}

function collisionBadge(x, y) {
  return `<g class="lanes-badge lanes-badge-collision" aria-hidden="true"><circle class="lanes-badge-shape" cx="${x}" cy="${y}" r="9"/>`
    + `<text class="lanes-badge-text" x="${x}" y="${y + 4.5}" text-anchor="middle">${COLLISION_GLYPH}</text></g>`;
}

function linkBadge(text, x, y) {
  const width = round(text.length * 7.4 + 10);
  return `<g class="lanes-badge lanes-badge-link" aria-hidden="true"><rect class="lanes-badge-shape" x="${round(x - width / 2)}" y="${round(y - 8)}" width="${width}" height="16" rx="4"/>`
    + `<text class="lanes-badge-text" x="${x}" y="${round(y + 4)}" text-anchor="middle">${esc(text)}</text></g>`;
}

/** `A→B,C→B`: each link's consumer letter, then its producer's, once per pair of letters. */
function linkLetters(links, keyOf) {
  const seen = [];
  for (const link of links) {
    const text = `${keyOf.get(link.from)?.letter ?? '?'}${LINK_ARROW}${keyOf.get(link.to)?.letter ?? '?'}`;
    if (!seen.includes(text)) seen.push(text);
  }
  return seen.join(',');
}

/**
 * Mark the rendered base with each lane's changes.
 *
 * @param {string} svg the architecture renderer's svg for lanesDocument's document
 * @param {{nodes: object[], edges: object[]}} drawn
 * @param {Array<{name: string, letter: string, index: number}>} keys
 * @param {{nodeIds: Map<string,string>, edgeIds: Map<string,string>}} ids
 * @param {{locale?: string}} [options]
 */
export function annotateLanesSvg(svg, drawn, keys, { nodeIds, edgeIds }, { locale = 'en' } = {}) {
  const t = (key, values) => translateMessage(locale, key, values);
  const keyOf = new Map(keys.map((key) => [key.name, key]));
  const nodeOf = new Map();
  for (const entry of drawn.nodes) if (nodeIds.has(entry.id)) nodeOf.set(nodeIds.get(entry.id), entry);
  const linksOf = new Map();
  for (const edge of drawn.edges) if (edgeIds.has(edge.id) && asArray(edge.links).length) linksOf.set(edgeIds.get(edge.id), edge.links);

  const ranges = nodeGroupRanges(svg);
  let cursor = 0;
  const parts = [];
  for (const range of ranges) {
    parts.push(svg.slice(cursor, range.start));
    let group = svg.slice(range.start, range.end);
    const entry = nodeOf.get(range.id);
    const lanes = asArray(entry?.lanes).map((name) => keyOf.get(name)).filter(Boolean).sort((x, y) => x.index - y.index);
    if (lanes.length) {
      const collision = Boolean(entry.collision) || lanes.length >= 2;
      const words = [
        ...(collision ? [t('lanes.status.collision')] : []),
        ...lanes.map((key) => t('lanes.status.changedBy', { letter: key.letter, name: key.name })),
      ];
      group = group.replace(/^<g[^>]*>/, (tag) => addClass(tag, `lanes-node${collision ? ' lanes-collision' : ''}`)
        .replace(/\saria-label="([^"]*)"/, (_all, label) => ` aria-label="${label}, ${esc(words.join(', '))}"`));
      const outline = collision ? 'lanes-outline-collision' : `lanes-outline-${lanes[0].index}`;
      let rectIndex = 0;
      group = group.replace(/<rect\b[^>]*>/g, (tag) => {
        rectIndex += 1;
        return rectIndex === 2 ? addClass(tag, outline) : tag;
      });
      const box = group.match(/<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)"/);
      if (box) {
        // Read left to right: the collision glyph, then the letters; the last sits at the top-right corner.
        const marks = [...(collision ? [null] : []), ...lanes];
        const right = Number(box[1]) + Number(box[3]) - 2;
        const y = Number(box[2]) + 2;
        const badges = marks.map((key, at) => {
          const x = round(right - (marks.length - 1 - at) * 20);
          return key ? laneBadge(key.index, key.letter, x, y) : collisionBadge(x, y);
        });
        group = group.replace(/<\/g>$/, `  ${badges.join('')}\n        </g>`);
      }
    }
    parts.push(group);
    cursor = range.end;
  }
  parts.push(svg.slice(cursor));
  let out = parts.join('');

  const edgeBadges = [];
  out = out.replace(/<path\s[^>]*\bdata-edge-id="([^"]+)"[^>]*>/g, (tag, id) => {
    const links = linksOf.get(id);
    if (!links) return tag;
    const points = tag.match(/data-composition-points="([^"]+)"/)?.[1];
    if (points) {
      const [x, y] = midpoint(points);
      edgeBadges.push(linkBadge(linkLetters(links, keyOf), round(x), round(y)));
    }
    return addClass(tag, 'lanes-link');
  });
  if (edgeBadges.length) {
    const marks = `        <!-- Lanes link marks -->\n        ${edgeBadges.join('\n        ')}\n\n`;
    out = out.includes('        <!-- Legend -->')
      ? out.replace('        <!-- Legend -->', `${marks}        <!-- Legend -->`)
      : out.replace(/<\/svg>\s*$/, `${marks}</svg>`);
  }
  return out.replace(/<svg\b[^>]*>/, (tag) => addClass(tag, 'lanes-marks'));
}

const PAGE_CSS = `
html body.lanes-page{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:auto;height:auto}
.lanes-page *{box-sizing:border-box}
.lanes-shell{max-width:1600px;margin:0 auto;padding:24px}
.lanes-head h1{margin:0 0 4px;font-size:24px;line-height:1.2}
.lanes-head p{margin:0 0 4px;color:var(--text-muted)}
.lanes-tools{display:flex;flex-wrap:wrap;gap:16px;align-items:center;margin:16px 0}
.lanes-theme{font:inherit;color:var(--text);background:transparent;border:1px solid var(--panel-border);border-radius:6px;padding:6px 14px;cursor:pointer;min-height:32px}
.lanes-theme[aria-pressed="true"]{border-color:var(--text);font-weight:700;text-decoration:underline;text-underline-offset:3px}
.lanes-theme:focus-visible,.lanes-page a:focus-visible,.lanes-page summary:focus-visible{outline:3px solid var(--text);outline-offset:2px}
.lanes-page h2{font-size:16px;margin:22px 0 8px}
.lanes-legend{display:flex;flex-wrap:wrap;gap:10px 22px;margin:0;padding:0;list-style:none}
.lanes-legend li{display:inline-flex;flex-wrap:nowrap;gap:6px;align-items:center;max-width:100%}
.lanes-key{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 4px;border-radius:50%;font:700 12px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--lanes-on-mark);background:var(--lanes-link)}
${Array.from({ length: SLOTS }, (_, i) => `.lanes-key-${i}{background:${colourOf(i)}${squared(i) ? ';border-radius:4px' : ''}}`).join('\n')}
.lanes-key-collision{background:var(--lanes-collision)}
.lanes-key-link{background:var(--lanes-link);border-radius:4px}
svg.lanes-swatch{display:inline-block;flex:none;width:34px;min-width:0;height:10px;max-width:none;transform:none;vertical-align:middle;overflow:visible}
.lanes-muted{color:var(--text-muted)}
.lanes-stage{margin:14px 0 0;border:1px solid var(--panel-border);border-radius:10px;background:var(--panel);padding:10px;overflow:auto}
.lanes-stage svg{display:block;width:100%;height:auto}
.lanes-empty{margin:14px 0 0;border:1px dashed var(--panel-border);border-radius:10px;padding:16px;background:var(--panel)}
.lanes-table-wrap{overflow:auto}
.lanes-pairs{border-collapse:collapse;width:100%;min-width:760px;font-size:13px}
.lanes-pairs th,.lanes-pairs td{border-top:1px solid var(--panel-border);padding:8px;text-align:start;vertical-align:top}
.lanes-pairs thead th{border-top:0;color:var(--text-muted);font-weight:600}
.lanes-pairs ul,.lanes-list{margin:0;padding-inline-start:18px}
.lanes-pairs code,.lanes-list code,.lanes-notes code{overflow-wrap:break-word}
.lanes-page a{color:var(--text)}
.lanes-notes dt{font-weight:600;margin-top:8px}
.lanes-notes dd{margin:2px 0 0;padding-inline-start:18px}
.lanes-runs li{margin:0 0 10px}
.lanes-runs p{margin:0 0 2px}
.lanes-page pre{margin:6px 0 0;padding:8px;overflow:auto;border:1px solid var(--panel-border);border-radius:6px;background:var(--panel);font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre}
.lanes-claim{margin-top:22px;color:var(--text-muted)}
.lanes-claim p{margin:8px 0 0}
`;

const PAGE_SCRIPT = `(function(){var theme=document.querySelector('.lanes-theme');if(!theme)return;
theme.addEventListener('click',function(){var root=document.documentElement;var next=root.getAttribute('data-theme')==='dark'?'light':'dark';root.setAttribute('data-theme',next);
theme.setAttribute('aria-pressed',next==='dark'?'true':'false');});})();`;

/**
 * The lanes report as one offline HTML page, around the annotated base.
 *
 * @param {object} options
 * @param {object} options.report what lanesForRepository returns as `report`
 * @param {{nodes: object[], edges: object[], offMap: object[], unplaced: object[], budget: number}} options.drawn
 * @param {Array<{name: string, letter: string, index: number}>} options.keys
 * @param {string|null} options.svg the annotated svg, or null when nothing is drawn
 * @param {string} options.css the rendered artifact's stylesheet (palette tokens and diagram classes)
 * @param {string} [options.title]
 * @param {string} [options.locale]
 * @param {'light'|'dark'} [options.theme]
 * @param {string} [options.preset]
 * @param {string|null} [options.repository] the origin URL; links go to its blobs when the host is known
 * @param {string[]} [options.warnings]
 */
export function renderLanesHtml({
  report, drawn, keys, svg, css = '', title = 'Lanes map', locale = 'en', theme = 'light', preset = 'classic', repository = null, warnings = [],
}) {
  const lang = resolveLocale(locale);
  const t = (key, values) => translateMessage(lang, key, values);
  /** A translated sentence with HTML put in its placeholders; the sentence itself is escaped. */
  const tHtml = (key, html) => t(key).split(/(\{[a-zA-Z0-9_]+\})/).map((part) => {
    const name = /^\{([a-zA-Z0-9_]+)\}$/.exec(part)?.[1];
    return name && Object.hasOwn(html, name) ? html[name] : esc(part);
  }).join('');
  const code = (value) => `<code dir="ltr">${esc(value)}</code>`;
  const host = hostOrLocal(repository ?? '');
  const keyOf = new Map(keys.map((key) => [key.name, key]));
  const letter = (name) => keyOf.get(name)?.letter ?? '?';
  const keyMark = (name) => {
    const key = keyOf.get(name);
    return key ? `<span class="lanes-key lanes-key-${key.index}">${esc(key.letter)}</span>` : '';
  };
  const lane = (name) => `${keyMark(name)} <bdi>${esc(name)}</bdi>`;
  const pairName = (pair) => `${lane(pair.a)} + ${lane(pair.b)}`;
  const letters = (from, to) => `<span class="lanes-key lanes-key-link" dir="ltr">${esc(`${letter(from)}${LINK_ARROW}${letter(to)}`)}</span>`;
  const cite = (value) => {
    if (!value) return '';
    const parsed = /^(.+):(\d+|\?)@([0-9a-f]{7,64})$/.exec(String(value));
    const href = parsed ? host.blobUrl(parsed[3], parsed[1], parsed[2] === '?' ? undefined : Number(parsed[2])) : null;
    return href ? `<a href="${esc(href)}" rel="noopener noreferrer">${code(value)}</a>` : code(value);
  };
  const list = (items, className = 'lanes-list') => (items.length ? `<ul${className ? ` class="${className}"` : ''}>${items.map((item) => `<li>${item}</li>`).join('')}</ul>` : '');
  const section = (id, heading, body) => (body ? `<section aria-labelledby="lanes-${id}-title"><h2 id="lanes-${id}-title">${esc(heading)}</h2>\n${body}\n</section>\n` : '');
  const swatch = (className) => `<svg class="lanes-swatch lanes-marks" viewBox="0 0 34 10" aria-hidden="true" focusable="false"><line x1="2" y1="5" x2="32" y2="5" fill="none" class="${className}"/></svg>`;
  const verdictWord = (verdict) => {
    const key = `lanes.verdict.${verdict}`;
    // An unknown verdict is shown as written (escaped by every caller), never a crash.
    return typeof verdict === 'string' && catalogHas(key) ? t(key) : String(verdict);
  };
  const pairs = asArray(report.pairs);
  const shown = new Set(asArray(drawn?.nodes).flatMap((entry) => asArray(entry.lanes)));
  const reportLane = new Map(asArray(report.lanes).map((entry) => [entry.name, entry]));

  // ---- legend ----
  const landing = (entry) => {
    if (!entry || entry.landed === undefined) return '';
    if (entry.landed === null) {
      const files = asArray(entry.landingConflicts);
      return ` <span class="lanes-muted">${esc(t('lanes.landing.notLanded'))}${files.length ? `: ${files.map(code).join(', ')}` : ''}</span>`;
    }
    if (entry.landed === entry.sha) return '';
    const key = entry.fork === entry.sha ? 'lanes.landing.already' : 'lanes.landing.merged';
    return ` <span class="lanes-muted">${esc(t(key, { sha: short(entry.landed) }))}</span>`;
  };
  const legendItems = keys.map((key) => {
    const entry = reportLane.get(key.name);
    const off = shown.has(key.name) ? '' : ` <span class="lanes-muted">${esc(t('lanes.lane.offMap'))}</span>`;
    return `${keyMark(key.name)}${swatch(`lanes-outline-${key.index}`)}<bdi>${esc(key.name)}</bdi>`
      + `${entry?.sha ? ` <code dir="ltr">@${esc(short(entry.sha))}</code>` : ''}${landing(entry)}${off}`;
  });
  legendItems.push(`<span class="lanes-key lanes-key-collision" aria-hidden="true">${COLLISION_GLYPH}</span>${swatch('lanes-outline-collision')}${esc(t('lanes.legend.collision'))}`);
  legendItems.push(`<span class="lanes-key lanes-key-link" dir="ltr" aria-hidden="true">A${LINK_ARROW}B</span>${swatch('lanes-link')}${esc(t('lanes.legend.link'))}`);

  // ---- pairs table ----
  const withProof = Boolean(report.proof);
  const reasonsOf = (pair) => asArray(pair.unproven).filter((gap) => gap.path === null || gap.path === undefined).map((gap) => String(gap.reason));
  const exitOf = (exitCode) => (exitCode === null || exitCode === undefined ? '' : ` <span class="lanes-muted">(${esc(t('lanes.proof.exit', { code: exitCode }))})</span>`);
  const proofSide = (label, result, reasons) => `<li><span class="lanes-key lanes-key-link">${esc(label)}</span> `
    + (result
      ? `${code(result.outcome)}${exitOf(result.exitCode)}`
      : `${esc(t('lanes.proof.notRun'))}${reasons.length ? ` — ${reasons.map((reason) => esc(reason)).join('; ')}` : ''}`)
    + '</li>';
  // Planned scopes are never merged, so their empty Why cell says what was
  // read at the base instead of claiming that nothing fails together.
  const nothingWhy = (pair) => (report.mode !== 'scopes' ? 'lanes.why.none'
    : asArray(pair.coupling).length ? 'lanes.why.linkedScopes' : 'lanes.why.noneScopes');
  const rows = pairs.map((pair) => {
    const why = [];
    if (asArray(pair.overlap).length) why.push(`${esc(t('lanes.why.both'))}: ${pair.overlap.map(code).join(', ')}`);
    const together = pair.together;
    for (const item of asArray(together?.unresolved)) {
      why.push(`${esc(t('lanes.why.unresolved'))}: ${code(item.specifier)} ${code(`${item.path}:${item.line}`)} ${cite(item.cite)}`);
    }
    for (const cycle of asArray(together?.cycles)) {
      why.push(`${esc(t('lanes.why.cycle'))}: <span dir="ltr">${asArray(cycle.files).map(code).join(' \u2194 ')}</span> ${cite(cycle.cite)}`);
    }
    for (const rule of asArray(together?.rules)) why.push(`${esc(t('lanes.why.rule'))}: ${code(rule.id)}`);
    if (pair.proof && together?.proof) why.push(esc(t('lanes.why.proof')));
    for (const gap of asArray(pair.unproven)) {
      why.push(`${esc(verdictWord('unproven'))}: ${gap.path ? `${code(gap.path)} ` : ''}${esc(gap.reason)}${gap.cite ? ` ${cite(gap.cite)}` : ''}`);
    }
    if (asArray(pair.notRead).length) why.push(`${esc(t('lanes.why.notRead'))}: ${pair.notRead.map(code).join(', ')}`);
    const linksCell = asArray(pair.coupling).map((link) => `${letters(link.from, link.to)} <span dir="ltr">${code(link.importer)} ${LINK_ARROW} ${code(link.imported)}</span> ${cite(link.cite)}`);
    const conflicts = [...asArray(pair.conflicts).map(code), ...(pair.reason ? [esc(pair.reason)] : [])];
    const reasons = reasonsOf(pair);
    const sideReasons = (name) => {
      const own = reasons.filter((reason) => reason.startsWith(`lane ${name} `));
      return own.length ? own : reasons;
    };
    const proofCell = withProof
      ? `<td class="lanes-proof"><ul>${proofSide(letter(pair.a), pair.proof?.a ?? null, sideReasons(pair.a))}${proofSide(letter(pair.b), pair.proof?.b ?? null, sideReasons(pair.b))}`
        + `${proofSide(t('lanes.proof.merge'), pair.proof?.merge ?? null, reasons)}</ul></td>`
      : '';
    return `<tr class="lanes-pair lanes-verdict-${esc(pair.verdict)}"><th scope="row">${pairName(pair)}</th>`
      + `<td class="lanes-verdict"><strong>${esc(verdictWord(pair.verdict))}</strong></td>`
      + `<td class="lanes-why">${list(why.length ? why : [esc(t(nothingWhy(pair)))], '')}</td>`
      + `<td class="lanes-links">${linksCell.length ? list(linksCell, '') : '—'}</td>`
      + `<td class="lanes-conflicts">${conflicts.length ? list(conflicts, '') : '—'}</td>${proofCell}</tr>`;
  });
  const head = ['lanes.col.pair', 'lanes.col.verdict', 'lanes.col.why', 'lanes.col.links', 'lanes.col.conflicts', ...(withProof ? ['lanes.col.proof'] : [])]
    .map((key) => `<th scope="col">${esc(t(key))}</th>`).join('');
  const table = `<div class="lanes-table-wrap"><table class="lanes-pairs"><thead><tr>${head}</tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table></div>`;

  // ---- proof: which commands ran where, and what they printed ----
  const field = (key, html) => `<span class="lanes-muted">${esc(t(key))}:</span> ${html}`;
  /** A run's state ("lane x", "merge of a + b") placed by looking it up among the report's own lanes and pairs. */
  const stateMark = (state) => {
    for (const entry of asArray(report.lanes)) if (state === `lane ${entry.name}`) return lane(entry.name);
    for (const pair of pairs) if (state === `merge of ${pair.a} + ${pair.b}`) return `${esc(t('lanes.proof.merge'))} ${pairName(pair)}`;
    return code(state);
  };
  const setupOf = (setup) => {
    if (!setup) return [];
    const how = !setup.ran ? ` <span class="lanes-muted">(${esc(t('lanes.proof.notRun'))})</span>`
      : setup.exitCode === null || setup.exitCode === undefined ? ` <span class="lanes-muted">(${esc(t('lanes.proof.unfinished'))})</span>`
      : exitOf(setup.exitCode);
    return [field('lanes.proof.setup', `${code(setup.command)}${how}`)];
  };
  const runs = asArray(report.proof?.runs).map((run) => {
    const tail = asArray(run.tail).map(String);
    const facts = [
      field('lanes.proof.command', `${code(run.command)}${run.ran ? '' : ` <span class="lanes-muted">(${esc(t('lanes.proof.notRun'))})</span>`}`),
      ...setupOf(run.setup),
      ...(run.checkout ? [field('lanes.proof.where', code(run.checkout))] : []),
      field('lanes.proof.commit', code(run.sha ?? '?')),
    ];
    return `<p>${asArray(run.states).map(stateMark).join(', ')}: ${code(run.outcome)}${exitOf(run.exitCode)}</p><p>${facts.join('; ')}</p>`
      + (tail.length ? `<details><summary>${esc(t('lanes.proof.tail', { count: tail.length }))}</summary><pre dir="ltr">${tail.map((line) => esc(line)).join('\n')}</pre></details>` : '');
  });
  const proofBody = report.proof
    ? list([
      field('lanes.proof.command', code(report.proof.command)),
      ...(report.proof.setup ? [field('lanes.proof.setup', code(report.proof.setup))] : []),
      ...(asArray(report.proof.share).length ? [field('lanes.proof.shared', asArray(report.proof.share).map(code).join(', '))] : []),
      esc(t('lanes.proof.timeout', { seconds: report.proof.timeoutSeconds ?? '?' })),
    ]) + list(runs, 'lanes-list lanes-runs')
    : '';

  // ---- notes, order, hubs ----
  const notes = asArray(report.lanes).map((entry) => `<dt>${lane(entry.name)}</dt><dd>${esc(report.notes && Object.hasOwn(report.notes, entry.name) ? report.notes[entry.name] : '')}</dd>`).join('');
  const rebase = pairs.filter((pair) => pair.verdict === 'conflict' || pair.verdict === 'breaks-together')
    .map((pair) => `${pairName(pair)} (${esc(verdictWord(pair.verdict))}): ${esc(t('lanes.order.rebase'))}`);
  const order = `<ol class="lanes-list">${asArray(report.order).map((name) => `<li>${lane(name)}</li>`).join('')}</ol>${list(rebase)}`;
  const hubs = list(asArray(report.hubs).map((hub) => `${code(hub.path)} ${asArray(hub.lanes).map(keyMark).join(' ')} `
    + `<span class="lanes-muted">${esc(Math.round(Number(hub.share) * 100))}% (${esc(hub.commits)})</span>`));

  // ---- changed but not on the diagram ----
  const offReason = (reason, extra = {}) => {
    if (reason === 'no-component') return esc(t('lanes.offMap.noComponent'));
    if (reason === 'not-in-base') return esc(t('lanes.offMap.notInBase'));
    if (reason === 'budget') return esc(t('lanes.offMap.budget', { budget: drawn?.budget ?? '?' }));
    if (reason === 'same-component') return tHtml('lanes.offMap.sameComponent', { component: code(extra.component ?? '?') });
    if (reason === 'no-relationship') return esc(t('lanes.offMap.noRelationship'));
    return code(reason);
  };
  const offMap = list([
    ...asArray(drawn?.offMap).map((entry) => `${lane(entry.lane)} ${code(entry.path)} — ${offReason(entry.reason)}`),
    ...asArray(drawn?.unplaced).map((entry) => `${letters(entry.link.from, entry.link.to)} <span dir="ltr">${code(entry.link.importer)} ${LINK_ARROW} ${code(entry.link.imported)}</span> `
      + `${cite(entry.link.cite)} — ${entry.reason === 'not-in-base' ? esc(t('lanes.offMap.linkNotInBase')) : offReason(entry.reason, entry)}`),
  ]);

  // ---- gaps and unproven, warnings, commits ----
  const gaps = list([
    ...asArray(report.gaps).map((gap) => `${code(gap.kind)} ${asArray(gap.lanes).map(keyMark).join(' ')} ${gap.path ? `${code(gap.path)} ` : ''}${esc(gap.reason ?? '')}`
      + `${gap.cite ? ` ${cite(gap.cite)}` : ''}${gap.because ? ` — ${esc(gap.because)}` : ''}`),
    ...pairs.flatMap((pair) => asArray(pair.unproven).map((gap) => `${keyMark(pair.a)} + ${keyMark(pair.b)} ${gap.path ? `${code(gap.path)} ` : ''}${esc(gap.reason)}${gap.cite ? ` ${cite(gap.cite)}` : ''}`)),
  ]);
  const commits = list([
    `${esc(t('lanes.commits.base'))} <bdi>${esc(report.baseRef ?? '')}</bdi> ${code(report.base?.sha ?? '?')}`,
    ...asArray(report.lanes).map((entry) => [
      `${lane(entry.name)} ${code(entry.sha ?? '?')}`,
      ...(entry.fork ? [`${esc(t('lanes.commits.fork'))} ${code(entry.fork)}`] : []),
      ...(entry.landed ? [`${esc(t('lanes.commits.landed'))} ${code(entry.landed)}`] : []),
    ].join('; ')),
    ...asArray(report.proof?.runs).map((run) => `${esc(t('lanes.commits.proof'))} ${asArray(run.states).map((state) => `<bdi>${esc(state)}</bdi>`).join(', ')} ${code(run.sha)} ${code(run.outcome)}`),
  ]);

  const pageTitle = t('lanes.page.title', { title });
  const mode = t(report.mode === 'scopes' ? 'lanes.mode.scopes' : 'lanes.mode.refs');
  const diagram = svg === null || svg === undefined
    ? `<p class="lanes-empty">${esc(t('lanes.empty'))}</p>`
    : `<figure class="lanes-stage" dir="ltr">\n${svg}\n</figure>`;
  return `<!DOCTYPE html>
<html lang="${esc(lang)}" dir="${localeDirection(lang)}" data-theme="${theme === 'dark' ? 'dark' : 'light'}" data-preset="${esc(preset)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="mirofy lanes">
<title>${esc(pageTitle)}</title>
<style>
${css}
${lanesTokenCss()}
${LANES_MARK_CSS}
${PAGE_CSS}
</style>
</head>
<body class="lanes-page">
<div class="lanes-shell">
<header class="lanes-head">
<h1>${esc(pageTitle)}</h1>
<p>${report.baseRef ? tHtml('lanes.against', { base: `<bdi>${esc(report.baseRef)}</bdi>`, sha: esc(short(report.base?.sha)) }) : esc(`@${short(report.base?.sha)}`)} · ${esc(mode)}</p>
<p>${esc(report.mergeChecks ?? '')}</p>
</header>
<div class="lanes-tools">
<button type="button" class="lanes-theme" aria-pressed="${theme === 'dark'}">${esc(t('delta.theme.label'))}: ${esc(t('delta.theme.dark'))}</button>
</div>
${section('legend', t('lanes.legend.title'), list(legendItems, 'lanes-legend'))}<main>
${diagram}
${section('pairs', t('lanes.pairs.title'), table)}${section('proof', t('lanes.proof.title'), proofBody)}${section('notes', t('lanes.notes.title'), notes ? `<dl class="lanes-notes">${notes}</dl>` : '')}${section('order', t('lanes.order.title'), order)}${section('hubs', t('lanes.hubs.title'), hubs)}${section('offmap', t('lanes.offMap.title'), offMap)}${section('gaps', t('lanes.gaps.title'), gaps)}${section('warnings', t('lanes.warnings.title'), list(asArray(warnings).map((warning) => esc(warning))))}${section('commits', t('lanes.commits.title'), commits)}</main>
<details class="lanes-claim"><summary>${esc(t('lanes.claim'))}</summary><p>${esc(report.claim ?? '')}</p></details>
</div>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}
