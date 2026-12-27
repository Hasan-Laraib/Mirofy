// The autorun map as one offline page (row 6.111).
//
// The page is what `mirofy autorun` reads, laid out: hidden Unicode first when
// there is any, a strip of how many triggers sit in each lane, then the seven
// lanes in order with one row per trigger (where it is cited, what it is, the
// command it runs, who wrote the line), then the gaps, the files git ignores
// and the claim. Nothing here judges: no score, no risk word. A lane and a
// state are a glyph and a word, never a colour alone, and the page adds no
// colour token: its colours are the classic preset's two theme blocks, cut
// out of assets/template.html by `baseThemeCss`.
//
// Every string came from the repository -- paths, commands, names, commit
// summaries -- so every one is escaped, in text and in attributes alike, and
// a character that changes how text is shown without showing itself (bidi
// controls, zero-width characters, tag characters, variation selectors) is
// written out as a visible `\u{XXXX}` escape. The page loads nothing: one
// inline script, the theme toggle.

import { escapeHtml as esc, localeDirection, resolveLocale, translateMessage } from '../renderers/shared/i18n.mjs';

/** The lanes, in the order every autorun output keeps. Core imports nothing from the scanner, so this repeats AUTORUN_LANES in packages/scanner/src/adapters/autorun.mjs; change both together. */
const LANES = Object.freeze(['open', 'install', 'commit-push', 'ci', 'agent', 'on-request', 'permission']);

/** A lane's glyph; the page always writes the word beside it. */
export const LANE_GLYPHS = Object.freeze({
  open: '\u25B6', install: '\u2B07', 'commit-push': '\u21E7', ci: '\u2699', agent: '\u2726', 'on-request': '\u25B7', permission: '\u26BF',
});

/** A command over this many characters, or this many lines, is collapsed to its first characters. */
const COLLAPSE_CHARACTERS = 200;
const COLLAPSE_LINES = 4;
/** Code points listed for one hidden-Unicode run; the rest are counted. */
const MAX_LISTED_CODE_POINTS = 64;

// Characters that change how text is shown without showing themselves
// (format characters, variation selectors, line and paragraph separators).
// The same pattern lives in packages/explain/src/autorun.mjs (INVISIBLE) and
// in packages/core/receipt/receipt-view.mjs (visible); core imports nothing
// from explain, so change all three together.
export const INVISIBLE = /[\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u2028\u2029]/gu;
// Control characters other than tab, line feed and carriage return (a command
// keeps its lines in <pre>): an escape sequence is shown, not passed on.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const escapeCodePoint = (character) => `\\u{${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`;
const FULL_SHA = /^[0-9a-f]{40,64}$/;
const asArray = (value) => (Array.isArray(value) ? value : []);
const given = (value) => value !== null && value !== undefined && value !== '';
const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const shortCite = (cite) => String(cite ?? '').replace(/@([0-9a-f]{40,64})$/, (_all, sha) => `@${sha.slice(0, 12)}`);

/**
 * The classic preset's two theme blocks, `[data-theme="dark"]` (with
 * `:root`, so a page without the attribute is dark) and `[data-theme="light"]`,
 * taken from the template. No preset block and no other rule comes with them.
 *
 * @param {string} templateHtml the text of assets/template.html
 * @returns {string}
 */
export function baseThemeCss(templateHtml) {
  const block = (theme) => {
    const found = new RegExp(`(?::root,\\s*)?\\[data-theme="${theme}"\\]\\s*\\{[^}]*\\}`).exec(String(templateHtml));
    if (!found) throw new Error(`The template has no [data-theme="${theme}"] block.`);
    return found[0].replace(/^\s+/gm, '');
  };
  return `${block('dark')}\n${block('light')}`;
}

const PAGE_CSS = `
html body.autorun-page{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:auto;height:auto}
.autorun-page *{box-sizing:border-box}
.autorun-shell{max-width:1400px;margin:0 auto;padding:24px}
.autorun-head h1{margin:0 0 4px;font-size:24px;line-height:1.2;overflow-wrap:anywhere}
.autorun-head p{margin:0 0 4px;color:var(--text-muted)}
.autorun-tools{margin:16px 0}
.autorun-theme{font:inherit;color:var(--text);background:transparent;border:1px solid var(--panel-border);border-radius:6px;padding:6px 14px;cursor:pointer;min-height:32px}
.autorun-theme[aria-pressed="true"]{border-color:var(--text);font-weight:700;text-decoration:underline;text-underline-offset:3px}
.autorun-theme:focus-visible,.autorun-page summary:focus-visible{outline:3px solid var(--text);outline-offset:2px}
.autorun-page h2{font-size:17px;margin:0 0 8px;display:flex;gap:8px;align-items:baseline}
.autorun-glyph{display:inline-block;min-width:1.2em;text-align:center}
.autorun-muted{color:var(--text-muted)}
.autorun-hidden{border:2px solid var(--text);border-radius:10px;padding:14px 16px;margin:0 0 20px;background:var(--panel)}
.autorun-hidden ul{margin:8px 0 0;padding-inline-start:18px}
.autorun-hidden li{margin:0 0 10px;overflow-wrap:anywhere}
.autorun-cp{font:12px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;border:1px solid var(--text-muted);border-radius:3px;padding:0 3px;white-space:nowrap}
.autorun-strip{margin:16px 0 22px;border:1px solid var(--panel-border);border-radius:10px;background:var(--panel);padding:10px}
.autorun-strip svg{display:block;width:100%;max-width:760px;height:auto}
.autorun-strip text{fill:var(--text);font:13px system-ui,-apple-system,"Segoe UI",sans-serif}
.autorun-strip rect{fill:var(--text)}
.autorun-lane{margin:0 0 24px}
.autorun-when{margin:0 0 8px;color:var(--text-muted)}
.autorun-table-wrap{overflow:auto}
.autorun-table{border-collapse:collapse;width:100%;min-width:760px;table-layout:fixed;font-size:13px}
.autorun-table th,.autorun-table td{border-top:1px solid var(--panel-border);padding:8px;text-align:start;vertical-align:top}
.autorun-table thead th{border-top:0;color:var(--text-muted);font-weight:600}
.autorun-page code{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.autorun-page pre{margin:0;padding:8px;overflow:auto;border:1px solid var(--panel-border);border-radius:6px;background:var(--panel);font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre}
.autorun-page details{margin:0}
.autorun-page summary{cursor:pointer}
.autorun-page details pre{margin-top:6px}
.autorun-date,.autorun-nowrap{white-space:nowrap}
.autorun-claim{margin-top:22px;color:var(--text-muted)}
.autorun-claim p{margin:0}
`;

const PAGE_SCRIPT = `(function(){var theme=document.querySelector('.autorun-theme');if(!theme)return;
theme.addEventListener('click',function(){var root=document.documentElement;var next=root.getAttribute('data-theme')==='dark'?'light':'dark';root.setAttribute('data-theme',next);
theme.setAttribute('aria-pressed',next==='dark'?'true':'false');});})();`;

/**
 * The autorun map as one offline HTML page.
 *
 * @param {object} options
 * @param {object} options.report what autorunForRepository returns as `report`
 * @param {string} [options.css] the theme blocks, from `baseThemeCss`
 * @param {string} [options.title] the directory's name
 * @param {string} [options.locale]
 * @param {'light'|'dark'} [options.theme]
 * @returns {string}
 */
export function renderAutorunHtml({ report, css = '', title = 'repository', locale = 'en', theme = 'light' }) {
  const lang = resolveLocale(locale);
  const t = (key, values) => translateMessage(lang, key, values);
  const rtl = localeDirection(lang) === 'rtl';
  const boxed = (character) => `<span class="autorun-cp">${escapeCodePoint(character)}</span>`;
  /** Text: escaped, then every invisible or control character as a boxed `\u{XXXX}`. */
  const h = (value) => esc(value).replace(INVISIBLE, boxed).replace(CONTROL_CHARACTERS, boxed);
  /** An attribute value: escaped, invisible and control characters as plain `\u{XXXX}` text. */
  const attr = (value) => esc(value).replace(INVISIBLE, escapeCodePoint).replace(CONTROL_CHARACTERS, escapeCodePoint);
  /** A translated sentence with HTML put in its placeholders; the sentence itself is escaped. */
  const tHtml = (key, html) => t(key).split(/(\{[a-zA-Z0-9_]+\})/).map((part) => {
    const name = /^\{([a-zA-Z0-9_]+)\}$/.exec(part)?.[1];
    return name && Object.hasOwn(html, name) ? html[name] : esc(part);
  }).join('');
  const code = (value) => `<code dir="ltr">${h(value)}</code>`;
  /** A cite that can break before the `@` or inside the path, never inside the revision; its text is unchanged. */
  const citeCode = (value) => {
    const text = shortCite(value);
    const at = text.lastIndexOf('@');
    return at < 1 ? code(text) : `<code dir="ltr">${h(text.slice(0, at))}<wbr>@<span class="autorun-nowrap">${h(text.slice(at + 1))}</span></code>`;
  };
  /** Repository text inside a right-to-left cell: isolated so its own order is kept. */
  const bdi = (value) => `<bdi>${h(value)}</bdi>`;
  const muted = (html) => `<span class="autorun-muted">${html}</span>`;
  const glyph = (character) => `<span class="autorun-glyph" aria-hidden="true">${character}</span>`;
  const laneName = (lane) => t(`autorun.lane.${lane}`);

  const entries = asArray(report?.entries);
  const unicode = asArray(report?.unicode);
  const gaps = asArray(report?.gaps);
  const ignored = asArray(report?.ignored);
  const attribution = report?.attribution ?? {};
  const untracked = new Set(asArray(attribution.untracked));
  const laneCounts = Object.fromEntries(LANES.map((lane) => [lane, entries.filter((entry) => entry.lane === lane).length]));
  const lanesUsed = LANES.filter((lane) => laneCounts[lane] > 0).length;

  // ---- header ----
  const pageTitle = t('autorun.page.title', { title });
  const revision = report?.revision
    ? tHtml('autorun.revision', { revision: code(FULL_SHA.test(report.revision) ? report.revision.slice(0, 12) : report.revision) })
    : esc(t('autorun.noRevision'));
  const counts = esc(t('autorun.counts', { triggers: entries.length, lanes: lanesUsed, hidden: unicode.length, gaps: gaps.length }));
  const notes = [
    attribution.status === 'skipped' ? t('autorun.blame.skipped') : null,
    attribution.status === 'no-history' ? t('autorun.blame.noHistory') : null,
  ].filter(Boolean).map((note) => `<p class="autorun-muted">${esc(note)}</p>`).join('\n');

  // ---- who wrote a line ----
  const byCell = (entry) => {
    const who = entry.attribution;
    if (who?.notCommitted) return `${glyph('\u25CB')}${esc(t('autorun.notCommitted'))}`;
    if (who) return `${code(String(who.commit ?? '').slice(0, 12))} ${bdi(who.author)} <span class="autorun-muted autorun-date">${h(who.date)}</span><br>${muted(bdi(who.summary))}`;
    if (untracked.has(entry.path)) return `${glyph('\u2205')}${esc(t('autorun.untracked'))}`;
    return '\u2014';
  };

  // ---- hidden Unicode, first ----
  let hiddenSection = '';
  if (unicode.length) {
    const items = unicode.map((finding) => {
      const points = asArray(finding.codePoints);
      const listed = points.slice(0, MAX_LISTED_CODE_POINTS).map((point) => `<code dir="ltr">${h(point)}</code>`).join(' ');
      const more = points.length > MAX_LISTED_CODE_POINTS ? ` ${muted(esc(t('autorun.more', { count: points.length - MAX_LISTED_CODE_POINTS })))}` : '';
      const classKey = `autorun.hidden.class.${finding.class}`;
      const kind = ['bidi', 'zero-width', 'tag', 'variation-selector'].includes(finding.class) ? esc(t(classKey)) : code(finding.class);
      let decoded = '';
      if (given(finding.decoded)) {
        const text = Array.from(String(finding.decoded));
        const shown = text.slice(0, COLLAPSE_CHARACTERS).join('');
        decoded = `<br>${tHtml('autorun.hidden.spells', { text: `<span dir="ltr">\u201C${h(shown)}\u201D${text.length > COLLAPSE_CHARACTERS ? ' \u2026' : ''}</span>` })}`;
      }
      const by = finding.attribution ? `<br>${muted(byCell(finding))}` : '';
      return `<li>${citeCode(finding.cite ?? `${finding.path}:${finding.line}`)} <strong>${kind}</strong> `
        + `${muted(`${count(finding.line)}:${count(finding.column)}`)} <span dir="ltr">${listed}</span>${more} (${points.length})${decoded}${by}</li>`;
    });
    hiddenSection = `<section class="autorun-hidden" aria-labelledby="autorun-hidden-title"><h2 id="autorun-hidden-title">${glyph('\u25C6')}${esc(t('autorun.hidden.title'))}</h2>\n`
      + `<p>${esc(t('autorun.hidden.intro'))}</p>\n<ul>${items.join('\n')}</ul>\n</section>\n`;
  }

  // ---- the strip: one bar per lane, the glyph and the word beside it ----
  const widest = Math.max(1, ...Object.values(laneCounts));
  const rows = LANES.map((lane, index) => {
    const y = 8 + index * 28;
    const width = Math.round((laneCounts[lane] / widest) * 300);
    return `<text x="0" y="${y + 14}" aria-hidden="true">${LANE_GLYPHS[lane]}</text>`
      + `<text x="22" y="${y + 14}">${h(laneName(lane))}</text>`
      + `<rect x="300" y="${y}" width="${width}" height="18" rx="3"/>`
      + `<text x="${306 + width}" y="${y + 14}">${laneCounts[lane]}</text>`;
  });
  const stripLabel = `${t('autorun.strip.label')}: ${LANES.map((lane) => `${laneName(lane)} ${laneCounts[lane]}`).join(', ')}`;
  const strip = `<figure class="autorun-strip" dir="ltr">\n<svg viewBox="0 0 760 ${8 + LANES.length * 28}" role="img" aria-label="${attr(stripLabel)}">\n${rows.join('\n')}\n</svg>\n</figure>\n`;

  // ---- a lane's rows ----
  const commandCell = (command) => {
    if (!given(command)) return '\u2014';
    const text = String(command);
    const characters = Array.from(text);
    if (characters.length <= COLLAPSE_CHARACTERS && text.split('\n').length <= COLLAPSE_LINES) return `<pre dir="ltr">${h(text)}</pre>`;
    const first = characters.slice(0, COLLAPSE_CHARACTERS).join('');
    const rest = characters.length - COLLAPSE_CHARACTERS;
    return `<details><summary><code dir="ltr">${h(first)}</code>${rest > 0 ? ` ${muted(esc(t('autorun.more', { count: rest })))}` : ''}</summary>`
      + `<pre dir="ltr">${h(text)}</pre></details>`;
  };
  const whatCell = (entry) => [
    code(entry.object),
    given(entry.event) ? code(entry.event) : '',
    given(entry.name) ? `<code dir="ltr">(${h(entry.name)})</code>` : '',
    given(entry.detail) ? code(entry.detail) : '',
    entry.object === 'trigger:devcontainer-host' ? `<br>${glyph('\u2302')}${esc(t('autorun.host'))}` : '',
  ].filter(Boolean).join(' ');
  const laneSection = (lane) => {
    const mine = entries.filter((entry) => entry.lane === lane);
    const body = mine.length
      ? `<div class="autorun-table-wrap"><table class="autorun-table"><colgroup><col style="width:26%"><col style="width:24%"><col style="width:28%"><col style="width:22%"></colgroup><thead><tr>${['where', 'what', 'command', 'by'].map((key) => `<th scope="col">${esc(t(`autorun.col.${key}`))}</th>`).join('')}</tr></thead><tbody>\n`
        + mine.map((entry) => `<tr><td>${citeCode(entry.cite ?? `${entry.path}:${entry.line}`)}</td><td>${whatCell(entry)}</td>`
          + `<td>${commandCell(entry.command)}</td><td>${byCell(entry)}</td></tr>`).join('\n')
        + '\n</tbody></table></div>'
      : `<p class="autorun-muted">${esc(t('autorun.lane.none'))}</p>`;
    return `<section class="autorun-lane" id="lane-${lane}" aria-labelledby="lane-${lane}-title">`
      + `<h2 id="lane-${lane}-title">${glyph(LANE_GLYPHS[lane])}${esc(laneName(lane))} ${muted(`(${laneCounts[lane]})`)}</h2>\n`
      + `<p class="autorun-when">${esc(t(`autorun.when.${lane}`))}</p>\n${body}\n</section>\n`;
  };

  // ---- gaps, ignored, claim ----
  const gapItems = gaps.map((gap) => `<li>${citeCode(gap.cite ?? gap.path)} ${bdi(gap.reason)}</li>`);
  const gapsSection = `<section aria-labelledby="autorun-gaps-title"><h2 id="autorun-gaps-title">${esc(t('autorun.gaps.title'))}</h2>\n`
    + `${gapItems.length ? `<ul>${gapItems.join('\n')}</ul>` : `<p class="autorun-muted">${esc(t('autorun.gaps.none'))}</p>`}\n`
    + `${ignored.length ? `<p>${tHtml('autorun.ignored', { paths: ignored.map(code).join(', ') })}</p>\n` : ''}</section>\n`;

  return `<!DOCTYPE html>
<html lang="${esc(lang)}" dir="${rtl ? 'rtl' : 'ltr'}" data-theme="${theme === 'dark' ? 'dark' : 'light'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="mirofy autorun">
<title>${attr(pageTitle)}</title>
<style>
${css}
${PAGE_CSS}
</style>
</head>
<body class="autorun-page">
<div class="autorun-shell">
<header class="autorun-head">
<h1>${h(pageTitle)}</h1>
<p>${revision}</p>
<p>${counts}</p>
${notes}
</header>
<div class="autorun-tools">
<button type="button" class="autorun-theme" aria-pressed="${theme === 'dark'}">${esc(t('delta.theme.label'))}: ${esc(t('delta.theme.dark'))}</button>
</div>
<main>
${hiddenSection}${strip}${LANES.map(laneSection).join('')}${gapsSection}</main>
<footer class="autorun-claim"><p>${esc(t('autorun.claim'))}</p></footer>
</div>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}
