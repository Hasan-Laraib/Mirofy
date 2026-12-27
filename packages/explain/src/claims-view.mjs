// The ways a claims report is read: as text in a terminal and as Markdown in a
// comment. Both are views of the report and add nothing to it -- no score. JSON
// is the report itself.
//
// A claim comes from a file or from an agent, and its words, and the paths and
// reasons a scan supplies, are all untrusted text. In text every such value is
// either plain (a conservative character set) or JSON-quoted, and never carries
// a control character; in Markdown every one goes through pr-report's code() or
// text(), so none is markup, HTML or a mention.

import { code, text } from './pr-report.mjs';

const NEWLINE = String.fromCharCode(10);

/** Said after every text answer with an unproven claim. */
export const CLAIMS_UNPROVEN_LINE = 'An unproven claim is not a true claim: the scan did not show it to hold or to fail, '
  + 'and `calls` is never checked. Check the gaps it names before acting on it.';

const asArray = (value) => (Array.isArray(value) ? value : []);

const MARK = { pass: '[pass]', fail: '[FAIL]', unproven: '[UNPROVEN]' };

const CONTROL = /[\u0000-\u001f\u007f]/g;
const flat = (value) => String(value ?? '').replace(CONTROL, ' ');
// A value that cannot be mistaken for anything but itself prints as it is;
// anything else prints JSON-quoted, so a quote, a backtick or markup is visibly data.
const PLAIN = /^[^\u0000-\u001f\u007f"`<\\|]*$/;
const shown = (value) => (PLAIN.test(String(value)) ? String(value) : JSON.stringify(String(value)));

/** `3 passed, 1 failed, 2 unproven of 6`. */
export function claimsSummary(report) {
  return `${report.passed} passed, ${report.failed} failed, ${report.unproven} unproven of ${report.total}`;
}

/** One gap a result is blocked by, as text. */
function gapText(gap) {
  const where = gap.cite ?? gap.path ?? 'the scan';
  return `${flat(where)} — ${flat(gap.reason)}${gap.adapter ? ` (${flat(gap.adapter)})` : ''}`;
}

/** The text view: one block per claim, in the order given. */
export function renderClaimsText(report, { top = 5 } = {}) {
  const lines = [];
  for (const result of asArray(report.results)) {
    lines.push(`${MARK[result.outcome] ?? '[?]'} ${shown(result.id)} — ${flat(result.reason)}`);
    if (result.chain?.length) lines.push(`         chain: ${result.chain.map((id) => shown(id)).join(' -> ')}`);
    if (result.members?.length) lines.push(`         among: ${result.members.map((id) => shown(id)).join(', ')}`);
    const cites = asArray(result.citations);
    if (cites.length) {
      lines.push(`         cited: ${cites.slice(0, top).map((cite) => flat(cite.cite)).join(', ')}`
        + `${cites.length > top ? `, …and ${cites.length - top} more` : ''}`);
    }
    const candidates = asArray(result.candidates);
    if (candidates.length) {
      lines.push(`         similar: ${candidates.slice(0, top).map((cite) => flat(cite.cite)).join(', ')}`
        + `${candidates.length > top ? `, …and ${candidates.length - top} more` : ''}`);
    }
    if (result.restsOnAcknowledgements) {
      lines.push(`         rests on ${result.restsOnAcknowledgements} acknowledged gap(s), not on a complete read`);
    }
    const blocked = asArray(result.blockedBy);
    for (const gap of blocked.slice(0, top)) lines.push(`         blocked by: ${gapText(gap)}`);
    if (blocked.length > top) lines.push(`         blocked by: …and ${blocked.length - top} more`);
  }
  return lines.join(NEWLINE);
}

/** The whole text answer: each claim, the tally, and the unproven line when one is. */
export function renderClaimsAnswer(report, options) {
  const parts = [renderClaimsText(report, options), '', claimsSummary(report)];
  if (report.unproven > 0) parts.push(CLAIMS_UNPROVEN_LINE);
  return parts.join(NEWLINE).replace(/^\n/, '');
}

/** What the report establishes and does not, as an italic Markdown line. */
export const claimsFootnote = (report) => `_${text(report.claim)}_`;

const GLYPH = { pass: '✓ pass', fail: '✗ FAIL', unproven: '? UNPROVEN' };

/**
 * The Markdown view: a table, at most `limit` claims (failures and unproven
 * first), and a summary. Every claim-supplied or scan-supplied string is escaped.
 * `glyphs` spells each outcome; the receipt writes them as its page does.
 */
export function renderClaimsMarkdown(report, { limit = 20, glyphs = GLYPH } = {}) {
  const results = asArray(report.results);
  const rank = { fail: 0, unproven: 1, pass: 2 };
  const ordered = results.map((result, at) => ({ result, at }))
    .sort((a, b) => (rank[a.result.outcome] - rank[b.result.outcome]) || (a.at - b.at))
    .map((entry) => entry.result);
  const lines = ['| Outcome | Claim | Why | Cited |', '| --- | --- | --- | --- |'];
  for (const result of ordered.slice(0, limit)) {
    const cites = asArray(result.citations).slice(0, 3).map((cite) => code(cite.cite, { inTable: true }));
    const more = asArray(result.citations).length > 3 ? ` …and ${asArray(result.citations).length - 3} more` : '';
    const blocked = asArray(result.blockedBy).slice(0, 2).map((gap) => `blocked by ${text(gapText(gap))}`);
    const why = [text(result.reason), ...blocked].join('<br>');
    lines.push(`| ${glyphs[result.outcome] ?? '?'} | ${text(result.id)} | ${why} | ${cites.join(', ')}${more} |`);
  }
  if (ordered.length > limit) lines.push('', `…and ${ordered.length - limit} more claims.`);
  const summary = claimsSummary(report);
  return { lines, summary };
}
