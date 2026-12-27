// The change receipt as one offline page (row 6.104).
//
// The page is the receipt, read: the architecture delta drawn as `delta`
// draws it (one union, every change marked by a glyph and a line style), and
// under it the changes, what the change reaches, the rules it crossed, the
// claims at its head, Proof when it ran, the gaps, the warnings and the
// commits. A change that moves nothing in the architecture has no diagram,
// and the page says so; every table is still there.
//
// Nothing here judges: no score, no risk label. An outcome is a glyph and a
// word (`✓ pass`, `✗ fail`, `? unproven`), never a colour alone, and the page
// adds no colour token of its own. Almost every string came from the
// repository or from a claim -- paths, ids, rule reasons, the user's own
// command and its output -- so every one is escaped, in text and in
// attributes alike. The page loads nothing: one inline script, the theme
// toggle, and links only to a known forge's blobs when the head is a commit.

import { escapeHtml as esc, localeDirection, resolveLocale, translateMessage } from '../renderers/shared/i18n.mjs';
import { hostOrLocal } from '../renderers/shared/hosts.mjs';
import { DELTA_MARKS, DELTA_MARK_CSS, MARKED_STATUSES, changeList, deltaTokenCss } from '../delta/repository-delta-view.mjs';

/** An outcome's glyph; the page always writes the word beside it. */
export const OUTCOME_GLYPHS = Object.freeze({ pass: '\u2713', fail: '\u2717', unproven: '?' });

/** Format characters, variation selectors, line and paragraph separators; a test pins that every copy of this pattern is the same. */
export const INVISIBLE_CHARACTERS = /[\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u2028\u2029]/gu;
const asArray = (value) => (Array.isArray(value) ? value : []);
const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const FULL_SHA = /^[0-9a-f]{40,64}$/;
const short = (value) => (FULL_SHA.test(String(value ?? '')) ? String(value).slice(0, 12) : String(value ?? '?'));
const shortCite = (cite) => String(cite ?? '').replace(/@([0-9a-f]{40,64})$/, (_all, sha) => `@${sha.slice(0, 12)}`);
const STATUS_LETTER = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', copied: 'C', 'type-changed': 'T', unmerged: 'U', given: '\u00b7' };
const PROOF_VERDICT_KEYS = new Set(['pass', 'fixed', 'broken-by-change', 'failing-before-and-after', 'not-run']);
const BASELINE_STATES = new Set(['new', 'updated', 'unchanged']);

const PAGE_CSS = `
html body.receipt-page{margin:0;background:var(--bg);color:var(--text);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:auto;height:auto}
.receipt-page *{box-sizing:border-box}
.receipt-shell{max-width:1600px;margin:0 auto;padding:24px}
.receipt-head h1{margin:0 0 4px;font-size:24px;line-height:1.2}
.receipt-head p{margin:0 0 4px;color:var(--text-muted)}
.receipt-metrics{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 0;padding:0;list-style:none}
.receipt-metrics li{border:1px solid var(--panel-border);border-radius:8px;padding:6px 10px;background:var(--panel)}
.receipt-tools{display:flex;flex-wrap:wrap;gap:16px;align-items:center;margin:16px 0}
.receipt-theme{font:inherit;color:var(--text);background:transparent;border:1px solid var(--panel-border);border-radius:6px;padding:6px 14px;cursor:pointer;min-height:32px}
.receipt-theme[aria-pressed="true"]{border-color:var(--text);font-weight:700;text-decoration:underline;text-underline-offset:3px}
.receipt-theme:focus-visible,.receipt-page a:focus-visible,.receipt-page summary:focus-visible{outline:3px solid var(--text);outline-offset:2px}
.receipt-legend{display:flex;flex-wrap:wrap;gap:14px;margin:0;padding:0;list-style:none}
.receipt-legend li{display:inline-flex;gap:6px;align-items:center}
.delta-glyph{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:50%;font:700 13px/1 ui-monospace,monospace;color:var(--delta-on-mark)}
.delta-glyph-added{background:var(--delta-added)}.delta-glyph-removed{background:var(--delta-removed)}.delta-glyph-changed{background:var(--delta-changed)}
.receipt-stage{margin:14px 0 0;border:1px solid var(--panel-border);border-radius:10px;background:var(--panel);padding:10px;overflow:auto}
.receipt-stage svg{display:block;width:100%;height:auto}
.receipt-empty{margin:14px 0 0;border:1px dashed var(--panel-border);border-radius:10px;padding:16px;background:var(--panel)}
.receipt-page h2{font-size:17px;margin:24px 0 8px}
.receipt-page h3{font-size:14px;margin:14px 0 6px}
.receipt-page a{color:var(--text)}
.receipt-muted,.delta-kind,.delta-side{color:var(--text-muted)}
.receipt-flag{border:1px solid var(--panel-border);border-radius:4px;padding:0 4px;font-size:12px}
.receipt-list,.receipt-table ul,.delta-citations{margin:0;padding-inline-start:18px}
.receipt-page code{overflow-wrap:break-word}
.receipt-table code{overflow-wrap:normal;white-space:nowrap}
.receipt-table-wrap{overflow:auto}
.receipt-table{border-collapse:collapse;width:100%;min-width:720px;font-size:13px}
.receipt-table th,.receipt-table td{border-top:1px solid var(--panel-border);padding:8px;text-align:start;vertical-align:top}
.receipt-table thead th{border-top:0;color:var(--text-muted);font-weight:600}
.receipt-outcome{font-weight:700;white-space:nowrap}
.receipt-glyph{display:inline-block;min-width:1em;text-align:center}
.delta-changes{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.delta-change{border-top:1px solid var(--panel-border);padding-top:8px}
.delta-target{display:flex;flex-wrap:wrap;gap:6px;align-items:center;color:var(--text);text-decoration:none}
.delta-target strong{word-break:break-all}
.delta-id{display:block;color:var(--text-muted);font-size:12px;word-break:break-all}
.delta-detail{margin:6px 0 0;font-size:13px}
.delta-change details{margin-top:6px}
.delta-citations{font-size:12px}
.receipt-page pre{margin:6px 0 0;padding:8px;overflow:auto;border:1px solid var(--panel-border);border-radius:6px;background:var(--panel);font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre}
.receipt-runs li{margin:0 0 10px}
.receipt-runs p{margin:0 0 2px}
.receipt-claim{margin-top:22px;color:var(--text-muted)}
.receipt-claim p{margin:8px 0 0}
`;

const PAGE_SCRIPT = `(function(){var theme=document.querySelector('.receipt-theme');if(!theme)return;
theme.addEventListener('click',function(){var root=document.documentElement;var next=root.getAttribute('data-theme')==='dark'?'light':'dark';root.setAttribute('data-theme',next);
theme.setAttribute('aria-pressed',next==='dark'?'true':'false');});})();`;

/**
 * The receipt as one offline HTML page, around the annotated delta.
 *
 * @param {object} options
 * @param {object} options.receipt what receiptForRepository returns as `receipt`
 * @param {{nodes: object[], edges: object[], omitted: object[], budget: number}} options.drawn what was drawn
 * @param {string|null} options.svg the annotated union, or null when nothing is drawn
 * @param {string} [options.css] the rendered artifact's stylesheet (palette tokens and diagram classes)
 * @param {Map<string,string>} [options.nodeIds]
 * @param {Map<string,string>} [options.edgeIds]
 * @param {string} [options.title]
 * @param {string} [options.locale]
 * @param {'light'|'dark'} [options.theme]
 * @param {string} [options.preset]
 * @returns {string}
 */
export function renderReceiptHtml({
  receipt, drawn, svg, css = '', nodeIds = new Map(), edgeIds = new Map(), title = 'Change receipt', locale = 'en', theme = 'light', preset = 'classic',
}) {
  const lang = resolveLocale(locale);
  const t = (key, values) => translateMessage(lang, key, values);
  /** A translated sentence with HTML put in its placeholders; the sentence itself is escaped. */
  const tHtml = (key, html) => t(key).split(/(\{[a-zA-Z0-9_]+\})/).map((part) => {
    const name = /^\{([a-zA-Z0-9_]+)\}$/.exec(part)?.[1];
    return name && Object.hasOwn(html, name) ? html[name] : esc(part);
  }).join('');
  const rtl = localeDirection(lang) === 'rtl';
  const arrow = rtl ? '\u2190' : '\u2192';
  const code = (value) => `<code dir="ltr">${esc(value)}</code>`;
  const muted = (html) => `<span class="receipt-muted">${html}</span>`;
  const list = (items, className = 'receipt-list') => (items.length ? `<ul${className ? ` class="${className}"` : ''}>${items.map((item) => `<li>${item}</li>`).join('')}</ul>` : '');
  const section = (id, heading, body) => `<section aria-labelledby="receipt-${id}-title"><h2 id="receipt-${id}-title">${esc(heading)}</h2>\n${body}\n</section>\n`;
  const sub = (heading, body) => (body ? `<h3>${esc(heading)}</h3>\n${body}\n` : '');
  const table = (columns, rows) => `<div class="receipt-table-wrap"><table class="receipt-table"><thead><tr>${columns.map((key) => `<th scope="col">${esc(t(key))}</th>`).join('')}</tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table></div>`;

  const { change = {}, delta = {}, reach = {}, rules = null, claims = null, proof = null } = receipt ?? {};
  // Links go to a forge only when the head is a commit anyone can fetch.
  const headSha = change?.head?.sha ?? null;
  const host = headSha ? hostOrLocal(delta?.repository ?? '') : hostOrLocal('');
  const linked = (href, html) => (href ? `<a href="${esc(href)}" rel="noopener noreferrer">${html}</a>` : html);
  /** A `path[:line]@revision` citation string, linked when the revision is a commit. */
  const cite = (value) => {
    if (!value) return '';
    const text = String(value);
    const parsed = /^(.+):(\d+)@([0-9a-f]{7,64})$/.exec(text) ?? /^(.+)@([0-9a-f]{7,64})$/.exec(text);
    let href = null;
    if (parsed && parsed.length === 4) href = host.blobUrl(parsed[3], parsed[1], Number(parsed[2]));
    else if (parsed) href = host.blobUrl(parsed[2], parsed[1]);
    return linked(href, code(shortCite(text)));
  };
  /** A claim citation object: {path, line?, endLine?, revision, cite}. */
  const citation = (entry) => {
    if (!entry || typeof entry !== 'object') return '';
    const revision = typeof entry.revision === 'string' && /^[0-9a-f]{7,64}$/.test(entry.revision) ? entry.revision : null;
    const href = revision && entry.path ? host.blobUrl(revision, entry.path, entry.line ?? undefined, entry.endLine ?? undefined) : null;
    return linked(href, code(shortCite(entry.cite ?? entry.path ?? '')));
  };
  const outcome = (value) => {
    if (Object.hasOwn(OUTCOME_GLYPHS, value)) {
      return `<span class="receipt-outcome receipt-outcome-${value}"><span class="receipt-glyph" aria-hidden="true">${OUTCOME_GLYPHS[value]}</span> ${esc(t(`receipt.outcome.${value}`))}</span>`;
    }
    if (value === 'not-evaluable') return `<span class="receipt-outcome">${esc(t('receipt.rules.notEvaluable'))}</span>`;
    return code(value);
  };
  const tally = (side) => [
    `${count(side?.passed)} ${outcome('pass')}`,
    `${count(side?.failed)} ${outcome('fail')}`,
    `${count(side?.unproven)} ${outcome('unproven')}`,
    ...(count(side?.notEvaluable) ? [`${count(side.notEvaluable)} ${outcome('not-evaluable')}`] : []),
  ].join(' · ');
  const exitOf = (exitCode) => (exitCode === null || exitCode === undefined ? '' : ` ${muted(`(${esc(t('lanes.proof.exit', { code: exitCode }))})`)}`);

  // ---- header ----
  const pageTitle = t('receipt.page.title', { title });
  const mode = change?.mode === 'range'
    ? tHtml('receipt.mode.range', { range: code(change.range ?? '') })
    : esc(t(change?.mode === 'staged' ? 'receipt.mode.staged' : 'receipt.mode.working-tree'));
  const against = tHtml('receipt.against', {
    head: code(headSha ? short(headSha) : change?.head?.label ?? '?'),
    base: `<bdi>${esc(change?.base?.ref ?? '')}</bdi> ${code(`@${short(change?.base?.sha)}`)}`,
  });
  const files = change?.files ?? {};
  const filesLine = esc(t('receipt.files', { changed: count(files.changed), untracked: count(files.untracked), deleted: count(files.deleted) }));
  const metric = (key, counts = {}) => `<li><strong>${esc(t(key))}</strong> `
    + MARKED_STATUSES.map((status) => `<span aria-hidden="true">${DELTA_MARKS[status]}</span>${count(counts[status])} ${esc(t(`delta.status.${status}`))}`).join(' · ')
    + ` · ${count(counts.unchanged)} ${esc(t('delta.status.unchanged'))}</li>`;
  const metrics = `<ul class="receipt-metrics">${metric('delta.summary.components', delta?.summary?.components)}${metric('delta.summary.relationships', delta?.summary?.relationships)}</ul>`;
  const legend = MARKED_STATUSES.map((status) => `<li><span class="delta-glyph delta-glyph-${status}" aria-hidden="true">${DELTA_MARKS[status]}</span>${esc(t(`delta.status.${status}`))}</li>`).join('');

  // ---- the delta, drawn and listed ----
  const diagram = svg === null || svg === undefined
    ? `<p class="receipt-empty">${esc(t('receipt.empty'))}</p>`
    : `<figure class="receipt-stage" dir="ltr">\n${svg}\n</figure>`;
  const omittedIds = new Set(asArray(drawn?.omitted).map((entry) => entry.id));
  const changes = changeList({ ...delta, components: asArray(delta?.components), relationships: asArray(delta?.relationships) },
    { nodeIds, edgeIds, omittedIds, host: hostOrLocal(delta?.repository ?? ''), locale: lang, budget: drawn?.budget ?? 24 });

  // ---- reach ----
  const summary = reach?.summary ?? {};
  const changedFiles = asArray(reach?.changed).map((entry) => `${muted(esc(STATUS_LETTER[entry.status] ?? '?'))} `
    + `<span dir="ltr">${entry.from ? `${code(entry.from)} \u2192 ` : ''}${code(entry.path)}</span>`
    + `${entry.component ? ` ${muted(code(entry.component))}` : ''}`
    + `${entry.untracked ? ` <span class="receipt-flag">${esc(t('receipt.untracked'))}</span>` : ''}`);
  const impacted = asArray(reach?.components?.impacted).map((entry) => `${code(entry.id)} — `
    + tHtml('receipt.reach.depth', { depth: esc(count(entry.depth)), files: esc(count(entry.files)), file: code(entry.firstFile ?? '') }));
  const tests = asArray(reach?.tests).map((entry) => `${code(entry.path)}${entry.side === 'base' ? ` ${muted(esc(t('receipt.reach.atBase')))}` : ''}`
    + `${asArray(entry.chain).length ? ` <span dir="ltr">${asArray(entry.chain).map((link) => cite(link.cite)).join(' \u2192 ')}</span>` : ''}`);
  const may = asArray(reach?.mayAlsoAffect).map((entry) => `${cite(entry.cite ?? `${entry.path}:${entry.line ?? '?'}`)} ${esc(entry.reason)}`
    + `${entry.specifier !== undefined ? `: ${code(entry.specifier)}` : ''}`);
  const reachBody = `<p>${esc(t('receipt.reach.reached', { reached: count(summary.reached), changed: count(summary.changed) }))}</p>\n`
    + sub(t('receipt.reach.changed'), list(changedFiles))
    + sub(t('receipt.reach.components'), list(impacted))
    + sub(t('receipt.reach.tests'), tests.length ? list(tests) : `<p>${esc(t('receipt.reach.noTests'))}</p>`)
    + sub(t('receipt.reach.mayAlsoAffect'), list(may));

  // ---- rules crossed ----
  const revisionLabel = headSha ?? change?.head?.label ?? '';
  /** A violation's sites as `path:line@revision`, lines first, each once. */
  const siteCites = (violation) => {
    const sites = asArray(violation.sites).length ? asArray(violation.sites) : asArray(violation.evidence);
    const lined = (site) => Number.isInteger(site?.startLine);
    const seen = [];
    const out = [];
    for (const site of [...sites.filter(lined), ...sites.filter((site) => !lined(site))]) {
      const where = typeof site === 'string' ? site : site?.path;
      if (!where) continue;
      if (!lined(site) && seen.some((entry) => entry.path === where)) continue;
      const text = `${where}${lined(site) ? `:${site.startLine}` : ''}${revisionLabel ? `@${short(revisionLabel)}` : ''}`;
      if (seen.some((entry) => entry.text === text)) continue;
      seen.push({ path: where, text });
      const href = headSha ? host.blobUrl(headSha, where, lined(site) ? site.startLine : undefined, lined(site) ? site.endLine : undefined) : null;
      out.push(linked(href, code(text)));
    }
    return out;
  };
  // Characters that change how text is shown without showing themselves
  // (format characters, variation selectors, line and paragraph separators),
  // written as visible `\u{XXXX}` escapes. The same pattern lives in
  // packages/explain/src/autorun.mjs (INVISIBLE); core imports nothing from
  // explain, so change both together.
  const visible = (value) => String(value ?? '').replace(INVISIBLE_CHARACTERS,
    (character) => `\\u{${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`);
  const violationHtml = (violation) => {
    if (violation.trigger) {
      // An automatic trigger: where it is, what kind, on which event, and what it runs.
      const given = (value) => value !== null && value !== undefined && value !== '';
      const words = [violation.trigger, violation.event, violation.command ?? violation.detail].filter(given);
      const before = violation.baseCount !== undefined && Number.isFinite(Number(violation.baseCount))
        ? esc(t('receipt.rules.atBase', { count: count(violation.baseCount) })) : null;
      return `${code(visible(`${violation.path}:${violation.line}`))} ${words.map((word) => code(visible(word))).join(', ')}`
        + `${Number(violation.count) > 1 ? ` ${muted(`\u00D7${esc(count(violation.count))}${before ? `; ${before}` : ''}`)}`
          : before ? ` ${muted(`(${before})`)}` : ''}`;
    }
    if (violation.cycle) {
      return `${asArray(violation.members).length ? `${asArray(violation.members).map(code).join(', ')}: ` : ''}`
        + `<span dir="ltr">${asArray(violation.cycle).map(code).join(' \u2192 ')}</span>`;
    }
    if (violation.missing) return `<span dir="ltr">${code(violation.from)} \u219b ${code(violation.to)}</span>`;
    // A violation that grew since the base says how large it was there.
    const atBase = (key) => (violation[key] !== undefined && Number.isFinite(Number(violation[key]))
      ? esc(t('receipt.rules.atBase', { count: count(violation[key]) })) : null);
    if (violation.component) {
      const before = atBase('baseDegree');
      return `${code(violation.component)} <span dir="ltr">${esc(count(violation.degree))} &gt; ${esc(count(violation.limit))}</span>`
        + `${before ? ` ${muted(`(${before})`)}` : ''}`;
    }
    const before = atBase('baseImports');
    return `<span dir="ltr">${code(violation.from)} \u2192 ${code(violation.to)}</span>`
      + `${Number(violation.imports) > 0 ? ` ${muted(`(${esc(count(violation.imports))}${before ? `; ${before}` : ''})`)}` : ''}`;
  };
  let rulesBody;
  if (!rules) rulesBody = `<p>${esc(t('receipt.rules.noFile'))}</p>`;
  else {
    const crossed = asArray(rules.crossed);
    const rows = crossed.map((rule) => {
      const violations = asArray(rule.violations).map((violation) => {
        const state = BASELINE_STATES.has(violation.baselineState) ? `<strong>${esc(t(`receipt.rules.state.${violation.baselineState}`))}</strong> ` : '';
        const sites = siteCites(violation);
        return `${state}${violationHtml(violation)}${sites.length ? ` ${sites.join(', ')}` : ''}`;
      });
      return `<tr class="receipt-rule"><th scope="row">${code(rule.id)} ${muted(esc(rule.kind ?? ''))}</th>`
        + `<td>${outcome(rule.base)} <span aria-hidden="true">${arrow}</span> ${outcome(rule.head)}</td>`
        + `<td>${esc(rule.reason ?? '')}</td><td>${violations.length ? list(violations, '') : '—'}</td></tr>`;
    });
    const improved = asArray(rules.improved).map((rule) => `${code(rule.id)} ${outcome(rule.base)} <span aria-hidden="true">${arrow}</span> ${outcome(rule.head)}`);
    const notes = asArray(rules.notes).map((note) => `${code(note.id)}: ${esc(note.note)}`);
    rulesBody = `<p>${tHtml('receipt.rules.counts', { total: esc(count(rules.total)), path: code(rules.path ?? 'architecture-rules.json'),
      base: tally(rules.base), head: tally(rules.head) })}</p>\n`
      + `<p>${rules.baseline ? tHtml('receipt.rules.baseline', { path: code(rules.baseline.path ?? '') }) : esc(t('receipt.rules.noBaseline'))}</p>\n`
      + (crossed.length
        ? sub(t('receipt.rules.crossed'), table(['receipt.col.rule', 'receipt.col.sides', 'receipt.col.why', 'receipt.col.violations'], rows))
        : `<p>${esc(t('receipt.rules.none'))}</p>\n`)
      + sub(t('receipt.rules.improved'), list(improved))
      + sub(t('receipt.rules.notes'), list(notes));
  }

  // ---- claims ----
  let claimsBody;
  if (!claims) claimsBody = `<p>${esc(t('receipt.claims.none'))}</p>`;
  else {
    const rows = asArray(claims.results).map((result) => {
      const cites = asArray(result.citations).map(citation);
      const blocked = asArray(result.blockedBy).map((gap) => `${gap.path ? `${code(gap.path)} ` : ''}${esc(gap.reason ?? '')}`
        + `${gap.cite ? ` ${cite(gap.cite)}` : ''}`);
      const candidates = asArray(result.candidates).map(citation);
      const chain = asArray(result.chain).length ? `<p><span dir="ltr">${asArray(result.chain).map(code).join(' \u2192 ')}</span></p>` : '';
      return `<tr class="receipt-claim-row"><th scope="row">${code(result.id)} ${muted(esc(result.kind ?? ''))}</th>`
        + `<td>${outcome(result.outcome)}</td><td>${esc(result.reason ?? '')}${chain}</td>`
        + `<td>${cites.length ? list(cites, '') : '—'}`
        + `${blocked.length ? `<p>${muted(esc(t('receipt.claims.blockedBy')))}</p>${list(blocked, '')}` : ''}`
        + `${candidates.length ? `<p>${muted(esc(t('receipt.claims.candidates')))}</p>${list(candidates, '')}` : ''}</td></tr>`;
    });
    claimsBody = `<p>${tally({ passed: claims.passed, failed: claims.failed, unproven: claims.unproven })}</p>\n`
      + (rows.length ? table(['receipt.col.claim', 'receipt.col.outcome', 'receipt.col.why', 'receipt.col.cites'], rows) : '')
      + (count(claims.unproven) > 0 ? `\n<p>${esc(t('receipt.claims.unproven'))}</p>` : '');
  }

  // ---- Proof, only when it was asked for ----
  let proofSection = '';
  if (proof) {
    const field = (key, html) => `${muted(`${esc(t(key))}:`)} ${html}`;
    // A run's outcome: pass and fail as the glyph and word claims and rules use;
    // the rest in words only, since a run that did not finish proved nothing.
    const runWords = { timeout: 'receipt.proof.run.timeout', skipped: 'lanes.proof.notRun', 'setup-failed': 'receipt.proof.run.setup-failed' };
    const runOutcome = (value) => (value === 'pass' || value === 'fail' ? outcome(value)
      : Object.hasOwn(runWords, value) ? `<span class="receipt-outcome">${esc(t(runWords[value]))}</span>` : code(value));
    const runs = asArray(proof.runs).map((run) => {
      const stateKey = run.state === 'base' || run.state === 'head' ? `receipt.proof.state.${run.state}` : null;
      const tail = asArray(run.tail).map(String);
      const setup = run.setup && typeof run.setup === 'object'
        ? `<p>${field('lanes.proof.setup', `${code(run.setup.command ?? '')}${run.setup.ran ? exitOf(run.setup.exitCode) : ` ${muted(`(${esc(t('lanes.proof.notRun'))})`)}`}`)}</p>`
        : '';
      return `<p><strong>${stateKey ? esc(t(stateKey)) : code(run.state)}</strong> ${code(short(run.sha))}`
        + `${run.snapshot ? ` ${muted(`(${esc(t('receipt.proof.snapshot'))})`)}` : ''}: ${runOutcome(run.outcome)}${exitOf(run.exitCode)}</p>${setup}`
        + (tail.length ? `<details><summary>${esc(t('receipt.proof.output', { count: tail.length }))}</summary><pre dir="ltr">${tail.map((line) => esc(line)).join('\n')}</pre></details>` : '');
    });
    const verdict = PROOF_VERDICT_KEYS.has(proof.verdict) ? esc(t(`receipt.proof.verdict.${proof.verdict}`)) : code(proof.verdict);
    const body = `<p><strong>${verdict}</strong></p>\n`
      + list([
        field('lanes.proof.command', code(proof.command ?? '')),
        ...(proof.setup ? [field('lanes.proof.setup', code(proof.setup))] : []),
        ...(asArray(proof.share).length ? [field('lanes.proof.shared', asArray(proof.share).map(code).join(', '))] : []),
        esc(t('lanes.proof.timeout', { seconds: proof.timeoutSeconds ?? '?' })),
      ])
      + (runs.length ? list(runs, 'receipt-list receipt-runs') : `<p>${esc(t('receipt.proof.noRun'))}</p>`);
    proofSection = section('proof', t('receipt.proof.title'), body);
  }

  // ---- gaps, warnings, commits ----
  const scanGaps = count(delta?.head?.scanGaps);
  const gapItems = [
    ...asArray(delta?.gaps).map((gap) => `${code(gap.code)} ${esc(gap.message)}`),
    ...asArray(reach?.gaps).map((gap) => {
      const paths = asArray(gap.paths);
      return paths.length
        ? `${code(gap.kind)} <details><summary>${esc(gap.reason ?? '')}</summary>${list(paths.map(code))}</details>`
        : `${code(gap.kind)} ${esc(gap.reason ?? '')}`;
    }),
  ];
  const gapsBody = (scanGaps ? `<p>${esc(t('receipt.gaps.scan', { count: scanGaps }))}</p>\n` : '')
    + (gapItems.length ? list(gapItems) : scanGaps ? '' : `<p>${esc(t('receipt.gaps.none'))}</p>`);
  const warnings = asArray(receipt?.warnings).map((warning) => esc(warning));
  const snapshot = asArray(proof?.runs).find((run) => run.state === 'head' && run.snapshot);
  const commits = list([
    `${esc(t('receipt.proof.state.base'))} <bdi>${esc(change?.base?.ref ?? '')}</bdi> ${code(change?.base?.sha ?? '?')}`,
    `${esc(t('receipt.proof.state.head'))} ${headSha ? `${change?.mode === 'range' && change.range ? `<bdi>${esc(String(change.range).split(/\.{2,3}/).pop())}</bdi> ` : ''}${code(headSha)}` : code(change?.head?.label ?? '?')}`,
    ...(snapshot ? [`${esc(t('receipt.commits.snapshot'))} ${code(snapshot.sha)}`] : []),
  ]);

  return `<!DOCTYPE html>
<html lang="${esc(lang)}" dir="${localeDirection(lang)}" data-theme="${theme === 'dark' ? 'dark' : 'light'}" data-preset="${esc(preset)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="mirofy receipt">
<title>${esc(pageTitle)}</title>
<style>
${css}
${deltaTokenCss()}
${DELTA_MARK_CSS}
${PAGE_CSS}
</style>
</head>
<body class="receipt-page">
<div class="receipt-shell">
<header class="receipt-head">
<h1>${esc(pageTitle)}</h1>
<p>${mode} · ${against}</p>
<p>${filesLine}</p>
${metrics}
</header>
<div class="receipt-tools">
<button type="button" class="receipt-theme" aria-pressed="${theme === 'dark'}">${esc(t('delta.theme.label'))}: ${esc(t('delta.theme.dark'))}</button>
<ul class="receipt-legend" aria-label="${esc(t('delta.legend.title'))}">${legend}</ul>
</div>
<main>
${diagram}
${section('changes', t('receipt.changes.title'), changes)}${section('reach', t('receipt.reach.title'), reachBody)}${section('rules', t('receipt.rules.title'), rulesBody)}${section('claims', t('receipt.claims.title'), claimsBody)}${proofSection}${section('gaps', t('receipt.gaps.title'), gapsBody)}${warnings.length ? section('warnings', t('receipt.warnings.title'), list(warnings)) : ''}${section('commits', t('receipt.commits.title'), commits)}</main>
<details class="receipt-claim"><summary>${esc(t('receipt.claim'))}</summary><p>${esc(receipt?.claim ?? '')}</p>${claims?.claim ? `<p>${esc(claims.claim)}</p>` : ''}</details>
</div>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}
