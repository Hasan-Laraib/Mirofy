// The gate verdict as one offline card page: `mirofy gate --format html`.
//
// The verdict first, as a glyph and a word (never a colour alone), then the
// reasons with their citations and fixes, what could not be checked, the
// warnings, what was not applicable, the items the policy allows and the
// notes. Nothing is scored. The page adds no colour token: its colours are the
// classic preset's two theme blocks, cut out of assets/template.html by
// `baseThemeCss` (autorun's page does the same).
//
// Almost every string came from the repository or the pull request -- paths,
// matched lines, package names, a policy's `because` -- so each is escaped, in
// text and in attributes alike, and a character that changes how text is
// shown without showing itself is written out as a visible `\u{XXXX}` escape.
// The page loads nothing: one inline script, the theme toggle. Core imports
// nothing from explain, so what the gate found arrives as data only.

import { escapeHtml as esc, localeDirection, resolveLocale, translateMessage } from '../renderers/shared/i18n.mjs';

// The same pattern lives in packages/explain/src/autorun.mjs (INVISIBLE) and
// packages/core/autorun/autorun-view.mjs; change all three together.
const INVISIBLE = /[\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u2028\u2029]/gu;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const escapeCodePoint = (character) => `\\u{${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`;
const asArray = (value) => (Array.isArray(value) ? value : []);
const shortCite = (cite) => String(cite ?? '').replace(/@([0-9a-f]{40,64})$/, (_all, sha) => `@${sha.slice(0, 12)}`);
const shortSha = (value) => (/^[0-9a-f]{40,64}$/.test(String(value ?? '')) ? String(value).slice(0, 12) : String(value ?? ''));
/** Items listed per finding; the JSON has all of them. */
const MAX_ITEMS = 50;
const MAX_TEXT = 300;

export const VERDICT_GLYPHS = Object.freeze({ pass: '\u2713', block: '\u2717', unproven: '?' });

const PAGE_CSS = `
html body.gate-page{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:auto;height:auto}
.gate-page *{box-sizing:border-box}
.gate-shell{max-width:1100px;margin:0 auto;padding:24px}
.gate-head h1{margin:0 0 8px;font-size:22px;line-height:1.2;overflow-wrap:anywhere}
.gate-head p{margin:0 0 4px;color:var(--text-muted)}
.gate-verdict{display:flex;align-items:center;gap:14px;border:2px solid var(--text);border-radius:12px;padding:14px 18px;margin:16px 0;background:var(--panel)}
.gate-verdict[data-verdict="pass"]{border-style:solid}
.gate-verdict[data-verdict="block"]{border-width:4px}
.gate-verdict[data-verdict="unproven"]{border-style:dashed}
.gate-glyph{font-size:32px;line-height:1;min-width:1.2em;text-align:center}
.gate-word{font-size:26px;font-weight:700}
.gate-tools{margin:12px 0 20px}
.gate-theme{font:inherit;color:var(--text);background:transparent;border:1px solid var(--panel-border);border-radius:6px;padding:6px 14px;cursor:pointer;min-height:32px}
.gate-theme[aria-pressed="true"]{border-color:var(--text);font-weight:700;text-decoration:underline;text-underline-offset:3px}
.gate-theme:focus-visible,.gate-page summary:focus-visible{outline:3px solid var(--text);outline-offset:2px}
.gate-page h2{font-size:17px;margin:22px 0 8px}
.gate-card{border:1px solid var(--panel-border);border-radius:10px;background:var(--panel);padding:12px 14px;margin:0 0 12px}
.gate-card h3{margin:0 0 6px;font-size:15px;overflow-wrap:anywhere}
.gate-card ul{margin:6px 0;padding-inline-start:18px}
.gate-card li{margin:0 0 6px;overflow-wrap:anywhere}
.gate-fix{margin:6px 0 0}
.gate-muted{color:var(--text-muted)}
.gate-cp{font:12px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;border:1px solid var(--text-muted);border-radius:3px;padding:0 3px;white-space:nowrap}
.gate-page code{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.gate-plain{margin:0;padding-inline-start:18px}
.gate-claim{margin-top:24px;color:var(--text-muted)}
.gate-claim p{margin:0}
`;

const PAGE_SCRIPT = `(function(){var theme=document.querySelector('.gate-theme');if(!theme)return;
theme.addEventListener('click',function(){var root=document.documentElement;var next=root.getAttribute('data-theme')==='dark'?'light':'dark';root.setAttribute('data-theme',next);
theme.setAttribute('aria-pressed',next==='dark'?'true':'false');});})();`;

/**
 * The gate verdict as one offline HTML page.
 *
 * @param {object} options
 * @param {any} options.gate what gateForRepository returns as `gate`
 * @param {string} [options.css] the theme blocks, from autorun-view's `baseThemeCss`
 * @param {string} [options.title] the directory's name
 * @param {string} [options.locale]
 * @param {'light'|'dark'} [options.theme]
 * @returns {string}
 */
export function renderGateHtml({ gate, css = '', title = 'repository', locale = 'en', theme = 'light' }) {
  const lang = resolveLocale(locale);
  const t = (key, values) => translateMessage(lang, key, values);
  const rtl = localeDirection(lang) === 'rtl';
  const boxed = (character) => `<span class="gate-cp">${escapeCodePoint(character)}</span>`;
  const h = (value) => {
    const text = Array.from(String(value ?? ''));
    const cut = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT).join('')}\u2026` : text.join('');
    return esc(cut).replace(INVISIBLE, boxed).replace(CONTROL_CHARACTERS, boxed);
  };
  const attr = (value) => esc(value).replace(INVISIBLE, escapeCodePoint).replace(CONTROL_CHARACTERS, escapeCodePoint);
  const code = (value) => `<code dir="ltr">${h(value)}</code>`;
  const bdi = (value) => `<bdi>${h(value)}</bdi>`;
  const muted = (html) => `<span class="gate-muted">${html}</span>`;

  const verdict = ['pass', 'block', 'unproven'].includes(gate?.verdict) ? gate.verdict : 'unproven';
  const reasons = asArray(gate?.reasons);
  const warnings = asArray(gate?.warnings);
  const unproven = asArray(gate?.unproven);
  const notApplicable = asArray(gate?.notApplicable);
  const allowed = asArray(gate?.allowedItems);
  const notes = asArray(gate?.notes);
  const policy = gate?.policy;
  const policyWords = !policy || policy.source === 'default' || !policy.path ? 'default'
    : `${policy.path}${policy.revision ? (/^[0-9a-f]{40,64}$/.test(policy.revision) ? `@${policy.revision.slice(0, 7)}` : ` (${policy.revision})`) : ''}`;
  const change = gate?.change;
  const changeWords = change?.mode === 'range'
    ? `${change.range ?? ''} (${shortSha(change.base?.sha)} \u2192 ${shortSha(change.head?.sha)})`
    : `${change?.mode === 'staged' ? 'index' : 'working tree'} / HEAD ${shortSha(change?.base?.sha)}`;

  const where = (item) => (item?.cite ? shortCite(item.cite)
    : item?.path ? `${item.path}${Number.isInteger(item.line) ? `:${item.line}` : ''}` : '\u2014');
  const what = (item) => {
    if (item?.matched) return `${item.side === 'base' ? '\u2212 ' : ''}${item.matched}`;
    if (item?.trigger) return `${[item.trigger, item.event, item.name ? `(${item.name})` : null].filter(Boolean).join(' ')}${item.command ? `: ${item.command}` : ''}`;
    if (item?.name && item?.target) return `${item.name} \u2248 ${item.target}`;
    if (item?.name) return item.name;
    if (item?.codePoints) return asArray(item.codePoints).join(' ');
    return item?.detail ?? item?.status ?? null;
  };
  const itemList = (items, { because = false } = {}) => {
    const rows = items.slice(0, MAX_ITEMS).map((item) => {
      const found = what(item);
      const line = item?.text !== undefined ? `<br>${code(String(item.text).trim())}` : '';
      const why = because ? `<br>${esc(t('gate.because'))}: ${bdi(item.because)}${item.policyLine ? ` ${muted(code(item.policyLine))}` : ''}` : '';
      return `<li>${code(where(item))}${found ? ` ${bdi(found)}` : ''}${line}${why}</li>`;
    });
    if (items.length > MAX_ITEMS) rows.push(`<li>${muted(`\u2026 +${items.length - MAX_ITEMS}`)}</li>`);
    return rows.length ? `<ul>${rows.join('\n')}</ul>` : '';
  };
  const card = (finding, { fix = true, because = false } = {}) => `<article class="gate-card">`
    + `<h3>${esc(finding.title ?? finding.id)} ${muted(`${code(finding.id)}${finding.policyLine ? ` \u00B7 ${code(finding.policyLine)}` : ''}`)}</h3>\n`
    + itemList(asArray(finding.items), { because })
    + (fix && finding.fix ? `<p class="gate-fix"><strong>${esc(t('gate.fix'))}:</strong> ${bdi(finding.fix)}</p>` : '')
    + '</article>\n';
  const section = (id, heading, body) => `<section aria-labelledby="gate-${id}"><h2 id="gate-${id}">${esc(t(heading))}</h2>\n${body}</section>\n`;
  const none = `<p class="gate-muted">${esc(t('gate.none'))}</p>`;
  const plain = (rows) => (rows.length ? `<ul class="gate-plain">${rows.join('\n')}</ul>` : none);

  const counts = t('gate.counts', { reasons: reasons.length, warnings: warnings.length, unproven: unproven.length, notApplicable: notApplicable.length });
  const pageTitle = t('gate.page.title', { title });
  const word = t(`gate.verdict.${verdict}`);

  const main = [
    section('reasons', 'gate.section.reasons', reasons.length ? reasons.map((finding) => card(finding)).join('') : none),
    section('unproven', 'gate.section.unproven',
      plain(unproven.map((entry) => `<li>${code(entry.id)} ${bdi(entry.reason)}${entry.policyLine ? ` ${muted(code(entry.policyLine))}` : ''}</li>`))),
    section('warnings', 'gate.section.warnings', warnings.length ? warnings.map((finding) => card(finding)).join('') : none),
    section('not-applicable', 'gate.section.notApplicable', plain(notApplicable.map((entry) => `<li>${code(entry.id)} ${bdi(entry.reason)}</li>`))),
    allowed.length ? section('allowed', 'gate.section.allowed', allowed.map((entry) => card(entry, { fix: false, because: true })).join('')) : '',
    notes.length ? section('notes', 'gate.section.notes', plain(notes.map((note) => `<li>${bdi(note)}</li>`))) : '',
  ].join('');

  return `<!DOCTYPE html>
<html lang="${esc(lang)}" dir="${rtl ? 'rtl' : 'ltr'}" data-theme="${theme === 'dark' ? 'dark' : 'light'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="mirofy gate">
<title>${attr(pageTitle)}</title>
<style>
${css}
${PAGE_CSS}
</style>
</head>
<body class="gate-page">
<div class="gate-shell">
<header class="gate-head">
<h1>${h(pageTitle)}</h1>
<div class="gate-verdict" data-verdict="${verdict}" role="status"><span class="gate-glyph" aria-hidden="true">${VERDICT_GLYPHS[verdict]}</span><span class="gate-word">${esc(word)}</span><span>${esc(counts)}</span></div>
<p>${esc(t('gate.policy', { policy: '\u0000' })).replace('\u0000', code(policyWords))}</p>
<p>${esc(t('gate.change', { change: '\u0000' })).replace('\u0000', code(changeWords))}</p>
</header>
<div class="gate-tools">
<button type="button" class="gate-theme" aria-pressed="${theme === 'dark'}">${esc(t('delta.theme.label'))}: ${esc(t('delta.theme.dark'))}</button>
</div>
<main>
${main}</main>
<footer class="gate-claim"><p>${esc(t('gate.claim'))}</p></footer>
</div>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}
