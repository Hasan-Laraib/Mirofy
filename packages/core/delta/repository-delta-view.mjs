// Drawing a repository delta (rows 6.40 and 6.41).
//
// The base and the head are laid out ONCE, as their union, so the three views
// -- Before, Delta, After -- share one geometry. Switching between them hides
// what did not exist on that side; nothing moves. A reviewer comparing two
// separately laid-out pictures has to find each box twice before they can see
// what changed about it, and every layout difference reads as a change.
//
// A mark never relies on colour alone. Added is a solid heavy outline and a
// "+" badge, removed a dashed outline, struck-through label and a "−" badge,
// changed a dotted outline and a "~" badge; relationships carry the same three
// glyphs at their midpoint and the same three line styles. Row 6.41 measures
// every colour used for them against every canvas, in both themes.

import { escapeHtml as esc, localeDirection, resolveLocale, translateMessage } from '../renderers/shared/i18n.mjs';
import { hostOrLocal } from '../renderers/shared/hosts.mjs';

const codepoint = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

export const DELTA_MARKS = Object.freeze({ added: '+', removed: '\u2212', changed: '~' });
export const MARKED_STATUSES = Object.freeze(['added', 'removed', 'changed']);

// Measured by row 6.41 against every preset's canvas in its theme. The badge
// glyph is drawn in --delta-on-mark over the badge fill, and that pair is
// measured as text.
export const DELTA_TOKENS = Object.freeze({
  light: Object.freeze({
    '--delta-added': '#1a7f37',
    '--delta-removed': '#c21c2c',
    '--delta-changed': '#8a5a00',
    '--delta-on-mark': '#ffffff',
  }),
  dark: Object.freeze({
    '--delta-added': '#3fb950',
    '--delta-removed': '#ff7b72',
    '--delta-changed': '#e3b341',
    '--delta-on-mark': '#0d1117',
  }),
});

/** The CSS custom properties for both themes, keyed the way the artifact keys its own. */
export function deltaTokenCss() {
  const block = (theme) => Object.entries(DELTA_TOKENS[theme]).map(([name, value]) => `${name}:${value}`).join(';');
  return `:root,[data-theme="dark"]{${block('dark')}}[data-theme="light"]{${block('light')}}`;
}

/**
 * The marks. Class selectors only, so the same rules survive the static
 * export, which strips every data-* attribute. `.delta-marks` sits on the svg
 * root: the static export always carries it, the page only in the Delta view.
 */
export const DELTA_MARK_CSS = [
  '.delta-marks .delta-outline-added{stroke:var(--delta-added);stroke-width:3.5}',
  '.delta-marks .delta-outline-removed{stroke:var(--delta-removed);stroke-width:3;stroke-dasharray:7 5}',
  '.delta-marks .delta-outline-changed{stroke:var(--delta-changed);stroke-width:3;stroke-dasharray:2 3}',
  '.delta-marks .delta-path-added{stroke:var(--delta-added);stroke-width:3}',
  '.delta-marks .delta-path-removed{stroke:var(--delta-removed);stroke-width:2.5;stroke-dasharray:7 5}',
  '.delta-marks .delta-path-changed{stroke:var(--delta-changed);stroke-width:2.5;stroke-dasharray:2 3}',
  '.delta-marks .delta-struck{text-decoration:line-through}',
  '.delta-badge{display:none}',
  '.delta-label-base{display:none}',
  '.delta-marks .delta-badge{display:inline}',
  '.delta-badge-added .delta-badge-dot{fill:var(--delta-added)}',
  '.delta-badge-removed .delta-badge-dot{fill:var(--delta-removed)}',
  '.delta-badge-changed .delta-badge-dot{fill:var(--delta-changed)}',
  '.delta-badge-glyph{fill:var(--delta-on-mark);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;font-weight:700}',
  '.delta-legend-text{fill:var(--text);font-size:11px}',
].join('\n');

/**
 * Lay out the union of the drawn base and head as one architecture document.
 *
 * The layout functions are passed in rather than imported: installed, the
 * layout package lives under core/pipeline/, and the CLI already knows how to
 * find it.
 *
 * @param {object} delta what repositoryDelta returns
 * @param {{nodes: object[], edges: object[]}} drawn what selectDrawn returns
 * @param {{viewToDocument: Function, safeId: Function, title?: string, locale?: string}} options
 * @returns {{document: object, nodeIds: Map<string, string>, edgeIds: Map<string, string>}}
 */
export function deltaDocument(delta, drawn, { viewToDocument, safeId, title = 'Architecture delta', locale = 'en' }) {
  const nodeIds = new Map();
  const taken = new Set();
  for (const entry of [...drawn.nodes].sort((left, right) => codepoint(left.id, right.id))) {
    // Two model ids can slug to one schema id (`@a/b` and `a-b`); the second
    // is suffixed rather than merged into the first.
    const base = safeId(entry.id);
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    taken.add(id);
    nodeIds.set(entry.id, id);
  }
  const side = (entry) => entry.head ?? entry.base;
  const view = {
    type: 'architecture',
    nodes: drawn.nodes.map((entry) => ({ id: nodeIds.get(entry.id), label: side(entry).label, kind: side(entry).kind ?? 'module' })),
    edges: drawn.edges.map((edge) => ({
      from: nodeIds.get(edge.from),
      to: nodeIds.get(edge.to),
      ...(side(edge).label ? { label: side(edge).label } : {}),
    })),
  };
  const { document } = viewToDocument(view, { title, repository: null });
  // viewToDocument keeps edge order: connection i is drawn.edges[i].
  const edgeIds = new Map();
  document.connections.forEach((connection, index) => {
    connection.id = `delta-edge-${index + 1}`;
    edgeIds.set(drawn.edges[index].id, connection.id);
  });
  document.meta = {
    ...document.meta,
    title,
    subtitle: translateMessage(locale, 'delta.revisions', {
      base: shortRev(delta.base.revision),
      head: shortRev(delta.head.revision),
    }),
    locale: resolveLocale(locale),
  };
  return { document, nodeIds, edgeIds };
}

const shortRev = (revision) => (revision ? String(revision).slice(0, 12) : '?');

/** `<g ...>` ... matching `</g>` for every node group. */
export function nodeGroupRanges(svg) {
  const ranges = [];
  const opener = /<g\s+id="node-[^"]*"\s+data-node-id="([^"]+)"[^>]*>/g;
  let open;
  while ((open = opener.exec(svg))) {
    const tags = /<\/?g\b[^>]*>/g;
    tags.lastIndex = open.index;
    let depth = 0;
    let tag;
    while ((tag = tags.exec(svg))) {
      depth += tag[0].startsWith('</') ? -1 : tag[0].endsWith('/>') ? 0 : 1;
      if (depth === 0) {
        ranges.push({ id: open[1], start: open.index, end: tags.lastIndex });
        opener.lastIndex = tags.lastIndex;
        break;
      }
    }
  }
  return ranges;
}

export function addClass(tag, className) {
  if (/\sclass="/.test(tag)) return tag.replace(/\sclass="([^"]*)"/, (_all, existing) => ` class="${existing} ${className}"`);
  return tag.replace(/^<([a-zA-Z]+)/, `<$1 class="${className}"`);
}

function badge(status, x, y) {
  return `<g class="delta-badge delta-badge-${status}" aria-hidden="true"><circle class="delta-badge-dot" cx="${x}" cy="${y}" r="9"/>`
    + `<text class="delta-badge-glyph" x="${x}" y="${y + 4.5}" text-anchor="middle">${DELTA_MARKS[status]}</text></g>`;
}

export function midpoint(points) {
  const coords = points.split(';').map((pair) => pair.split(',').map(Number));
  let total = 0;
  const lengths = [];
  for (let i = 1; i < coords.length; i += 1) {
    const length = Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
    lengths.push(length);
    total += length;
  }
  let walked = 0;
  for (let i = 1; i < coords.length; i += 1) {
    if (walked + lengths[i - 1] >= total / 2) {
      const t = lengths[i - 1] ? (total / 2 - walked) / lengths[i - 1] : 0;
      return [coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t];
    }
    walked += lengths[i - 1];
  }
  return coords[0];
}

const round = (value) => Math.round(value * 10) / 10;

/**
 * Mark the rendered union with each element's state.
 *
 * @param {string} svg the architecture renderer's svg for deltaDocument's document
 * @param {object} delta
 * @param {{nodeIds: Map<string,string>, edgeIds: Map<string,string>}} ids
 * @param {{locale?: string, marks?: boolean}} [options] `marks` puts `.delta-marks` on the root
 */
export function annotateDeltaSvg(svg, delta, { nodeIds, edgeIds }, { locale = 'en', marks = true } = {}) {
  const nodeState = new Map();
  const baseLabel = new Map();
  for (const entry of delta.components) {
    if (!nodeIds.has(entry.id)) continue;
    nodeState.set(nodeIds.get(entry.id), entry.status);
    // The union is drawn with the head's label; Before must show the base's.
    const renamed = entry.changes.find((change) => change.field === 'label');
    if (renamed) baseLabel.set(nodeIds.get(entry.id), String(renamed.base ?? ''));
  }
  const edgeState = new Map();
  for (const entry of delta.relationships) if (edgeIds.has(entry.id)) edgeState.set(edgeIds.get(entry.id), entry.status);
  const stateWord = (status) => translateMessage(locale, `delta.status.${status}`);

  // Nodes: a class on the group, an outline class on the stroked rect, the
  // state spoken in the accessible name, and a badge.
  const ranges = nodeGroupRanges(svg);
  let cursor = 0;
  const parts = [];
  for (const range of ranges) {
    parts.push(svg.slice(cursor, range.start));
    const status = nodeState.get(range.id) ?? 'unchanged';
    let group = svg.slice(range.start, range.end);
    group = group.replace(/^<g[^>]*>/, (tag) => addClass(tag, `delta-node delta-${status}`)
      .replace(/\saria-label="([^"]*)"/, (_all, label) => ` aria-label="${label}, ${esc(stateWord(status))}"`));
    if (status !== 'unchanged') {
      let rectIndex = 0;
      group = group.replace(/<rect\b[^>]*>/g, (tag) => {
        rectIndex += 1;
        return rectIndex === 2 ? addClass(tag, `delta-outline-${status}`) : tag;
      });
      if (status === 'removed') group = group.replace(/<text data-node-label=""[^>]*>/, (tag) => addClass(tag, 'delta-struck'));
      if (baseLabel.has(range.id)) {
        group = group.replace(/(<text data-node-label=""[^>]*>)([^<]*)(<\/text>)/, (_all, open, text, close) => {
          const base = baseLabel.get(range.id);
          const short = base.length > 26 ? `${base.slice(0, 12)}\u2026${base.slice(-12)}` : base;
          return `${addClass(open, 'delta-label-head')}${text}${close}${addClass(open.replace(/\sdata-node-label=""/, ''), 'delta-label-base')}${esc(short)}${close}`;
        });
      }
      const box = group.match(/<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)"/);
      if (box) {
        const x = Number(box[1]) + Number(box[3]) - 2;
        const y = Number(box[2]) + 2;
        group = group.replace(/<\/g>$/, `  ${badge(status, x, y)}\n        </g>`);
      }
    }
    parts.push(group);
    cursor = range.end;
  }
  parts.push(svg.slice(cursor));
  let out = parts.join('');

  // Relationships: the path and its label group, by the id deltaDocument gave.
  const edgeBadges = [];
  out = out.replace(/<path\s[^>]*\bdata-edge-id="([^"]+)"[^>]*>/g, (tag, id) => {
    const status = edgeState.get(id) ?? 'unchanged';
    if (status !== 'unchanged') {
      const points = tag.match(/data-composition-points="([^"]+)"/)?.[1];
      if (points) {
        const [x, y] = midpoint(points);
        edgeBadges.push(badge(status, round(x), round(y)));
      }
    }
    return addClass(tag, `delta-edge delta-${status}${status === 'unchanged' ? '' : ` delta-path-${status}`}`);
  });
  out = out.replace(/<g\s[^>]*\bdata-edge-id="([^"]+)"[^>]*>/g, (tag, id) => addClass(tag, `delta-edge delta-${edgeState.get(id) ?? 'unchanged'}`));

  // Relationship badges above everything but the legend, and a delta legend
  // under the diagram, so the static export explains its own marks.
  out = out.replace('        <!-- Legend -->', `        <!-- Delta relationship marks -->\n        ${edgeBadges.join('\n        ')}\n\n        <!-- Legend -->`);
  const box = out.match(/^<svg[^>]*viewBox="0 0 ([\d.]+) ([\d.]+)"/) ?? out.match(/<svg[^>]*viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  if (box) {
    const [width, height] = [Number(box[1]), Number(box[2])];
    const legendY = height + 18;
    const entries = MARKED_STATUSES.map((status, index) => {
      const x = 40 + index * 150;
      return `${badge(status, x, legendY)}<text class="delta-legend-text delta-badge" x="${x + 16}" y="${legendY + 4}">${esc(stateWord(status))}</text>`;
    }).join('');
    out = out.replace(/viewBox="0 0 [\d.]+ [\d.]+"/, `viewBox="0 0 ${width} ${height + 36}"`);
    out = out.replace(/<\/svg>\s*$/, `  <g class="delta-legend" aria-hidden="true">${entries}</g>\n      </svg>`);
  }
  if (marks) out = out.replace(/^(\s*<svg\b[^>]*?)(\sclass="([^"]*)")?(\s|>)/, (_all, head, _cls, existing, tail) => `${head} class="${existing ? `${existing} ` : ''}delta-marks"${tail}`);
  return out;
}

/** The citation list for one side, as HTML. */
function citationItems(citations, host, locale) {
  return citations.map((citation) => {
    const href = citation.revision ? host.blobUrl(citation.revision, citation.path, citation.line, citation.endLine) : null;
    const label = `<code dir="ltr">${esc(citation.ref)}</code>`;
    return `<li>${href ? `<a href="${esc(href)}" rel="noopener noreferrer">${label}</a>` : label} <span class="delta-side">${esc(translateMessage(locale, `delta.side.${citation.side}`))}</span></li>`;
  }).join('');
}

function changeDetail(entry, locale) {
  const parts = [];
  for (const change of entry.changes) {
    const field = translateMessage(locale, `delta.field.${change.field}`);
    if (change.field === 'evidence') {
      const gained = change.added.map((file) => `+ ${file}`);
      const lost = change.removed.map((file) => `\u2212 ${file}`);
      parts.push(`<span class="delta-field">${esc(field)}:</span> <code>${esc([...gained, ...lost].join(', '))}</code>`);
    } else {
      parts.push(`<span class="delta-field">${esc(field)}:</span> <code>${esc(change.base ?? '')}</code> → <code>${esc(change.head ?? '')}</code>`);
    }
  }
  return parts.length ? `<p class="delta-detail">${parts.join('<br>')}</p>` : '';
}

/**
 * Every changed component and relationship, as a list a reader can walk.
 * Exported for the receipt page, which lists the same changes.
 */
export function changeList(delta, { nodeIds, edgeIds, omittedIds, host, locale, budget }) {
  const entries = [
    ...delta.components.filter((entry) => entry.status !== 'unchanged').map((entry) => ({ entry, kind: 'component' })),
    ...delta.relationships.filter((entry) => entry.status !== 'unchanged').map((entry) => ({ entry, kind: 'relationship' })),
  ];
  if (!entries.length) return `<p class="delta-empty">${esc(translateMessage(locale, 'delta.changes.empty'))}</p>`;
  const order = { removed: 0, added: 1, changed: 2 };
  entries.sort((left, right) => (order[left.entry.status] - order[right.entry.status])
    || codepoint(left.kind, right.kind) || codepoint(left.entry.id, right.entry.id));
  const items = entries.map(({ entry, kind }, index) => {
    const target = kind === 'component' ? nodeIds.get(entry.id) : edgeIds.get(entry.id);
    const name = (id) => {
      const component = delta.components.find((candidate) => candidate.id === id);
      return component ? (component.head ?? component.base).label : id;
    };
    // Isolated, so a Latin name on each side of the arrow cannot reorder it
    // in a right-to-left page, where the arrow follows the reading order.
    const arrow = localeDirection(locale) === 'rtl' ? '\u2190' : '\u2192';
    const labelHtml = kind === 'component'
      ? `<bdi>${esc((entry.head ?? entry.base).label)}</bdi>`
      : `<bdi>${esc(name(entry.from))}</bdi> ${arrow} <bdi>${esc(name(entry.to))}</bdi>`;
    const status = translateMessage(locale, `delta.status.${entry.status}`);
    const heading = `<span class="delta-glyph delta-glyph-${entry.status}" aria-hidden="true">${DELTA_MARKS[entry.status]}</span>`
      + `<span class="delta-kind">${esc(translateMessage(locale, `delta.kind.${kind}`))}, ${esc(status)}</span> `
      + `<strong>${labelHtml}</strong>`;
    const link = target
      ? `<a class="delta-target" href="#${kind === 'component' ? `node-${esc(target)}` : `change-${index + 1}`}" data-delta-target="${esc(target)}" data-delta-kind="${kind}">${heading}</a>`
      : `<span class="delta-target">${heading}</span>`;
    const notDrawn = omittedIds.has(entry.id)
      ? `<p class="delta-detail">${esc(translateMessage(locale, 'delta.omitted.note', { budget }))}</p>` : '';
    const citations = [...(entry.base?.evidence ?? []), ...(entry.head?.evidence ?? [])];
    const keep = entry.status === 'added' ? (entry.head?.evidence ?? [])
      : entry.status === 'removed' ? (entry.base?.evidence ?? []) : citations;
    const evidence = keep.length
      ? `<details><summary>${esc(translateMessage(locale, 'delta.evidence.title'))} (${keep.length})</summary><ul class="delta-citations">${citationItems(keep, host, locale)}</ul></details>`
      : '';
    return `<li id="change-${index + 1}" class="delta-change delta-change-${entry.status}"><code class="delta-id" dir="ltr">${esc(entry.id)}</code>${link}${changeDetail(entry, locale)}${notDrawn}${evidence}</li>`;
  });
  return `<ol class="delta-changes">${items.join('\n')}</ol>`;
}

const PAGE_CSS = `
.delta-page{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:auto;height:auto}
.delta-page *{box-sizing:border-box}
.delta-shell{max-width:1600px;margin:0 auto;padding:24px}
.delta-head h1{margin:0 0 4px;font-size:24px;line-height:1.2}
.delta-head p{margin:0;color:var(--text-muted)}
.delta-metrics{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 0;padding:0;list-style:none}
.delta-metrics li{border:1px solid var(--panel-border);border-radius:8px;padding:6px 10px;background:var(--panel)}
.delta-tools{display:flex;flex-wrap:wrap;gap:16px;align-items:center;margin:16px 0}
.delta-switch{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--panel-border);border-radius:8px;background:var(--panel)}
.delta-switch button,.delta-theme{font:inherit;color:var(--text);background:transparent;border:1px solid transparent;border-radius:6px;padding:6px 14px;cursor:pointer;min-height:32px}
.delta-switch button[aria-checked="true"]{border-color:var(--text);font-weight:700;text-decoration:underline;text-underline-offset:3px}
.delta-theme{border-color:var(--panel-border)}
.delta-theme[aria-pressed="true"]{border-color:var(--text);font-weight:700;text-decoration:underline;text-underline-offset:3px}
.delta-switch button:focus-visible,.delta-theme:focus-visible,.delta-target:focus-visible,.delta-change a:focus-visible{outline:3px solid var(--text);outline-offset:2px}
.delta-legend-row{display:flex;flex-wrap:wrap;gap:14px;margin:0;padding:0;list-style:none;color:var(--text)}
.delta-legend-row li{display:inline-flex;gap:6px;align-items:center}
.delta-glyph{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;font:700 13px/1 ui-monospace,monospace;color:var(--delta-on-mark)}
.delta-glyph-added{background:var(--delta-added)}.delta-glyph-removed{background:var(--delta-removed)}.delta-glyph-changed{background:var(--delta-changed)}
.delta-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(280px,380px);gap:18px;align-items:start}
@media (max-width:900px){.delta-layout{grid-template-columns:1fr}}
.delta-stage{margin:0;border:1px solid var(--panel-border);border-radius:10px;background:var(--panel);padding:10px;overflow:auto}
.delta-stage svg{display:block;width:100%;height:auto}
.delta-stage[data-view="base"] .delta-added,.delta-stage[data-view="head"] .delta-removed,.delta-stage[data-view="base"] .delta-label-head{display:none}
.delta-stage[data-view="base"] .delta-label-base{display:inline}
.delta-stage .delta-focus>rect:nth-of-type(2),.delta-stage path.delta-focus{stroke-width:5}
.delta-side-panel{border:1px solid var(--panel-border);border-radius:10px;background:var(--panel);padding:14px;max-height:80vh;overflow:auto}
.delta-side-panel h2{font-size:15px;margin:0 0 10px}
.delta-side-panel h2:not(:first-child){margin-top:18px}
.delta-changes{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.delta-change{border-top:1px solid var(--panel-border);padding-top:8px}
.delta-target{display:flex;flex-wrap:wrap;gap:6px;align-items:center;color:var(--text);text-decoration:none}
.delta-target strong{word-break:break-all}
.delta-kind{color:var(--text-muted)}
.delta-id{display:block;color:var(--text-muted);font-size:12px;word-break:break-all}
.delta-detail{margin:6px 0 0;font-size:13px}
.delta-change details{margin-top:6px}
.delta-citations{margin:6px 0 0;padding-inline-start:18px;font-size:12px}
.delta-citations a{color:var(--text)}
.delta-side{color:var(--text-muted)}
.delta-foot{margin-top:18px;color:var(--text-muted);font-size:13px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
`;

const PAGE_SCRIPT = `(function(){
var stage=document.querySelector('.delta-stage');var svg=stage&&stage.querySelector('svg');if(!svg)return;
var radios=[].slice.call(document.querySelectorAll('[data-delta-view]'));
function select(view,focus){stage.setAttribute('data-view',view);svg.classList.toggle('delta-marks',view==='delta');
radios.forEach(function(button){var on=button.getAttribute('data-delta-view')===view;button.setAttribute('aria-checked',on?'true':'false');button.tabIndex=on?0:-1;if(on&&focus)button.focus();});}
var rtl=document.documentElement.getAttribute('dir')==='rtl';
radios.forEach(function(button,index){button.addEventListener('click',function(){select(button.getAttribute('data-delta-view'));});
button.addEventListener('keydown',function(event){var step={ArrowRight:rtl?-1:1,ArrowDown:1,ArrowLeft:rtl?1:-1,ArrowUp:-1}[event.key];var next=null;
if(step)next=(index+step+radios.length)%radios.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=radios.length-1;
if(next===null)return;event.preventDefault();select(radios[next].getAttribute('data-delta-view'),true);});});
var theme=document.querySelector('.delta-theme');if(theme)theme.addEventListener('click',function(){var root=document.documentElement;var next=root.getAttribute('data-theme')==='dark'?'light':'dark';root.setAttribute('data-theme',next);
theme.setAttribute('aria-pressed',next==='dark'?'true':'false');});
var focused=[];[].slice.call(document.querySelectorAll('[data-delta-target]')).forEach(function(link){link.addEventListener('click',function(event){
var id=link.getAttribute('data-delta-target');var kind=link.getAttribute('data-delta-kind');select('delta');
focused.forEach(function(el){el.classList.remove('delta-focus');});
focused=[].slice.call(svg.querySelectorAll(kind==='component'?'[data-node-id="'+id+'"]':'[data-edge-id="'+id+'"]'));
focused.forEach(function(el){el.classList.add('delta-focus');});
if(focused[0]){event.preventDefault();if(focused[0].scrollIntoView)focused[0].scrollIntoView({block:'center',inline:'center'});if(kind==='component'&&focused[0].focus)focused[0].focus();}});});
})();`;

/**
 * The delta as one offline HTML page.
 *
 * @param {object} options
 * @param {object} options.delta
 * @param {{nodes: object[], edges: object[], omitted: object[], budget: number}} options.drawn
 * @param {string} options.svg the annotated svg
 * @param {string} options.css the rendered artifact's stylesheet (palette tokens and diagram classes)
 * @param {Map<string,string>} options.nodeIds
 * @param {Map<string,string>} options.edgeIds
 * @param {string} [options.title]
 * @param {string} [options.locale]
 * @param {'light'|'dark'} [options.theme]
 * @param {string} [options.preset]
 */
export function renderDeltaHtml({ delta, drawn, svg, css, nodeIds, edgeIds, title = 'Architecture delta', locale = 'en', theme = 'light', preset = 'classic' }) {
  const lang = resolveLocale(locale);
  const t = (key, values) => translateMessage(lang, key, values);
  const host = hostOrLocal(delta.repository ?? '');
  const omittedIds = new Set(drawn.omitted.map((entry) => entry.id));
  const metric = (key, counts) => `<li><strong>${esc(t(key))}</strong> `
    + MARKED_STATUSES.map((status) => `${DELTA_MARKS[status]}${counts[status]} ${esc(t(`delta.status.${status}`))}`).join(' · ')
    + ` · ${counts.unchanged} ${esc(t('delta.status.unchanged'))}</li>`;
  const views = ['base', 'delta', 'head'].map((view) => `<button type="button" role="radio" data-delta-view="${view}" aria-checked="${view === 'delta'}" tabindex="${view === 'delta' ? 0 : -1}">${esc(t(`delta.view.${view}`))}</button>`).join('');
  const legend = MARKED_STATUSES.map((status) => `<li><span class="delta-glyph delta-glyph-${status}" aria-hidden="true">${DELTA_MARKS[status]}</span>${esc(t(`delta.status.${status}`))}</li>`).join('');
  const gaps = delta.gaps.length
    ? `<h2>${esc(t('delta.gaps.title'))}</h2><ul class="delta-gaps">${delta.gaps.map((gap) => `<li><code>${esc(gap.code)}</code> ${esc(gap.message)}</li>`).join('')}</ul>`
    : '';
  const omitted = drawn.omitted.length
    ? `<h2>${esc(t('delta.omitted.title'))}</h2><ul>${drawn.omitted.map((entry) => `<li><code>${esc(entry.id)}</code></li>`).join('')}</ul>`
    : '';
  const pageTitle = t('delta.page.title', { title });
  return `<!DOCTYPE html>
<html lang="${esc(lang)}" dir="${localeDirection(lang)}" data-theme="${theme === 'dark' ? 'dark' : 'light'}" data-preset="${esc(preset)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="mirofy delta">
<title>${esc(pageTitle)}</title>
<style>
${css}
${deltaTokenCss()}
${DELTA_MARK_CSS}
${PAGE_CSS}
</style>
</head>
<body class="delta-page">
<div class="delta-shell">
<header class="delta-head">
<h1>${esc(pageTitle)}</h1>
<p>${esc(t('delta.revisions', { base: shortRev(delta.base.revision), head: shortRev(delta.head.revision) }))}</p>
<ul class="delta-metrics">${metric('delta.summary.components', delta.summary.components)}${metric('delta.summary.relationships', delta.summary.relationships)}</ul>
</header>
<div class="delta-tools">
<div class="delta-switch" role="radiogroup" aria-label="${esc(t('delta.view.label'))}">${views}</div>
<button type="button" class="delta-theme" aria-pressed="${theme === 'dark'}">${esc(t('delta.theme.label'))}: ${esc(t('delta.theme.dark'))}</button>
<ul class="delta-legend-row" aria-label="${esc(t('delta.legend.title'))}">${legend}</ul>
</div>
<main class="delta-layout">
<figure class="delta-stage" data-view="delta" dir="ltr">
${svg}
</figure>
<aside class="delta-side-panel" aria-labelledby="delta-changes-title">
<h2 id="delta-changes-title">${esc(t('delta.changes.title'))}</h2>
${changeList(delta, { nodeIds, edgeIds, omittedIds, host, locale: lang, budget: drawn.budget })}
${gaps}
${omitted}
</aside>
</main>
<p class="delta-foot">${esc(t('delta.claim'))}</p>
</div>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}

/**
 * A standalone SVG of the delta for a pull-request comment.
 *
 * Built by the same static export as `--format svg-static`, from an artifact
 * holding the annotated svg, so it carries the diagram's own styles resolved
 * for one theme. The result has no script, no foreignObject, no event handler
 * and no reference outside itself -- which is what GitHub's image proxy needs
 * to show it -- and `assertCamoSafe` refuses anything else.
 *
 * @param {object} options
 * @param {string} options.svg the annotated svg (with `.delta-marks`)
 * @param {string} options.css the artifact stylesheet
 * @param {Record<string,string>} options.tokens resolveTokens(preset, theme).tokens
 * @param {'light'|'dark'} options.theme
 * @param {Function} options.toStaticSvg
 */
export function deltaStaticSvg({ svg, css, tokens, theme, toStaticSvg }) {
  const artifact = `<html><head><style>${css}\n${DELTA_MARK_CSS}</style></head><body>${svg}</body></html>`;
  const result = toStaticSvg(artifact, { tokens: { ...tokens, ...DELTA_TOKENS[theme] } });
  if (result.unresolved.length) {
    throw new Error(`delta: ${result.unresolved.length} unresolved custom propert${result.unresolved.length === 1 ? 'y' : 'ies'}: ${result.unresolved.join(', ')}`);
  }
  // A static SVG carries no page behind it. The light one is read on a light
  // page; the dark one gets its canvas painted in, so it never shows light
  // text on whatever the host happens to put behind an image.
  let out = result.svg;
  if (theme === 'dark') {
    out = out.replace(/(<svg\b[^>]*>)(<style>[\s\S]*?<\/style>)/, (_all, open, style) => `${open}${style}<rect width="100%" height="100%" fill="${tokens['--bg']}"/><rect width="100%" height="100%" fill="${tokens['--panel']}"/>`);
  }
  assertCamoSafe(out);
  return out;
}

/**
 * Refuse an SVG that an image proxy would block or that could run anything.
 *
 * @param {string} svg
 */
export function assertCamoSafe(svg) {
  const problems = [];
  if (/<script\b/i.test(svg)) problems.push('a <script> element');
  if (/<foreignObject\b/i.test(svg)) problems.push('a <foreignObject> element');
  if (/\son[a-z]+\s*=/i.test(svg)) problems.push('an event-handler attribute');
  if (/(?:xlink:)?href\s*=\s*"(?!#)/i.test(svg)) problems.push('a reference outside the file');
  if (/url\(\s*['"]?(?!#)/i.test(svg)) problems.push('a url() outside the file');
  if (/@import\b/i.test(svg)) problems.push('an @import');
  if (problems.length) throw new Error(`delta: the static SVG is not safe to embed: ${problems.join(', ')}`);
}
