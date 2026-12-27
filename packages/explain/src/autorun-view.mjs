// The autorun map as text, Markdown and `--ci` lines (row 6.110).
//
// Everything in a report that came from the repository is text somebody else
// wrote, printed under the user's name: in text it goes through `inert()`
// (JSON-quoted, invisible characters spelled out), in Markdown through
// `visible()` and `code()`/`text()`. Nothing here judges: a row says what a
// file says runs, and which commit wrote the line.

import { AUTORUN_LANES } from '../../scanner/src/adapters/autorun.mjs';
import { AUTORUN_CLAIM, inert, inertJson, visible } from './autorun.mjs';
import { MAX_BODY, code, text } from './pr-report.mjs';

export { inert, inertJson };

/** The first line of every Markdown autorun map, so a tool can find its own comment. */
export const AUTORUN_MARKER = '<!-- mirofy:autorun -->';

export const LANE_WHEN = Object.freeze({
  open: 'when the folder or container opens',
  install: 'when dependencies are installed',
  'commit-push': 'on git commits, pushes and other git hooks',
  ci: 'in CI, on repository events',
  agent: 'when a coding agent starts, uses a tool or loads its rules',
  'on-request': 'when someone runs the tests',
  permission: 'what is allowed without asking',
});

const NEWLINE = String.fromCharCode(10);
const NOTHING = 'Nothing here runs by itself, as far as the files autorun reads say.';
// Shorter and shorter lists until the body fits; 0 leaves only the counts.
const LIMITS = [50, 20, 10, 5, 0];

const asArray = (value) => (Array.isArray(value) ? value : []);
const given = (value) => value !== null && value !== undefined;
/** Inert without the quotes: a path, a kind, an event, a name. */
const bare = (value) => inert(value).slice(1, -1);
const sha12 = (value) => String(value ?? '').slice(0, 12);
/** `path:line@<full sha>` as `path:line@<12 hex>`; a working-tree or absent revision is left as it is. */
const shortCite = (cite) => String(cite ?? '').replace(/@([0-9a-f]{40,64})$/, (_, sha) => `@${sha.slice(0, 12)}`);

const hiddenLine = (finding) => `${bare(finding.path)}:${finding.line}:${finding.column} ${bare(finding.class)} `
  + `${bare(finding.codePoints?.[0])}${asArray(finding.codePoints).length > 1 ? '…' : ''} (${asArray(finding.codePoints).length})`;

/**
 * One line per finding of hidden Unicode, `<path>:<line>:<column> <class>
 * <first code point>[…] (<count>)`. Empty means `--ci` passes.
 *
 * @param {object} report
 * @returns {string[]}
 */
export function autorunFailures(report) {
  return asArray(report?.unicode).map(hiddenLine);
}

function attributionText(attribution) {
  if (!attribution) return '';
  if (attribution.notCommitted) return '  [not committed]';
  return `  [${sha12(attribution.commit)} ${bare(attribution.author)} ${attribution.date} ${bare(attribution.summary)}]`;
}

function entryLine(entry) {
  const parts = [`  ${bare(shortCite(entry.cite))}  ${bare(entry.object)}`];
  if (given(entry.event)) parts.push(` ${bare(entry.event)}`);
  if (given(entry.name)) parts.push(` (${bare(entry.name)})`);
  if (given(entry.detail)) parts.push(` ${inert(entry.detail)}`);
  if (given(entry.command)) parts.push(`: ${inert(entry.command)}`);
  return `${parts.join('')}${attributionText(entry.attribution)}`;
}

/**
 * @param {object} report an autorun report
 * @param {{top?: number, name?: string}} [options] `name` is the directory's name
 * @returns {string}
 */
export function renderAutorunText(report, { top = 40, name = 'repository' } = {}) {
  const out = [`Autorun map of ${bare(name)} at ${report.revision ? sha12(report.revision) : 'no revision'}`];
  const entries = asArray(report.entries);
  const unicode = asArray(report.unicode);
  if (!entries.length && !unicode.length) out.push('', NOTHING);
  for (const lane of AUTORUN_LANES) {
    const inLane = entries.filter((entry) => entry.lane === lane);
    if (!inLane.length) continue;
    out.push('', `${lane} (${LANE_WHEN[lane]}): ${inLane.length}`);
    for (const entry of inLane.slice(0, top)) out.push(entryLine(entry));
    if (inLane.length > top) out.push(`  …and ${inLane.length - top} more`);
  }
  if (unicode.length) {
    out.push('', `hidden Unicode: ${unicode.length}`);
    for (const finding of unicode.slice(0, top)) {
      out.push(`  ${hiddenLine(finding)}${given(finding.decoded) ? ` spells ${inert(finding.decoded)}` : ''}`);
    }
    if (unicode.length > top) out.push(`  …and ${unicode.length - top} more`);
  }
  const gaps = asArray(report.gaps);
  if (gaps.length) {
    out.push('', `gaps: ${gaps.length}`);
    for (const gap of gaps.slice(0, top)) out.push(`  ${bare(gap.path)}: ${bare(gap.reason)}`);
    if (gaps.length > top) out.push(`  …and ${gaps.length - top} more`);
  }
  const ignored = asArray(report.ignored);
  if (ignored.length) out.push('', `not read (git ignores them): ${ignored.map(bare).join(', ')}`);
  const status = report.attribution?.status;
  if (status === 'skipped') out.push('', 'attribution: skipped (--no-blame)');
  else if (status === 'no-history') out.push('', 'attribution: none (not a git repository, or no commit yet)');
  else if (asArray(report.attribution?.untracked).length) {
    out.push('', `not attributed (not in git): ${report.attribution.untracked.map(bare).join(', ')}`);
  }
  out.push('', report.claim ?? AUTORUN_CLAIM);
  return out.join(NEWLINE);
}

// Control characters other than line breaks and tabs (an escape sequence would
// move a terminal's cursor, and some viewers print it raw) are spelled out too.
const CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const shown = (value) => visible(value).replace(CONTROLS, (c) => `\\u{${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`);
// A repository value in a table cell: invisible characters spelled out, then a code span.
const cell = (value) => code(shown(value), { inTable: true });
const proseCell = (value) => text(shown(value)).replace(/\|/g, '\\|');

function addedBy(attribution) {
  if (!attribution) return '';
  if (attribution.notCommitted) return 'not committed';
  return `${code(sha12(attribution.commit), { inTable: true })} ${proseCell(attribution.author)} ${attribution.date}`;
}

function whatCell(entry) {
  const parts = [cell(entry.object)];
  if (given(entry.event)) parts.push(cell(entry.event));
  if (given(entry.name)) parts.push(`(${cell(entry.name)})`);
  if (given(entry.detail)) parts.push(cell(entry.detail));
  return parts.join(' ');
}

function renderMarkdown(report, limit) {
  const entries = asArray(report.entries);
  const unicode = asArray(report.unicode);
  const gaps = asArray(report.gaps);
  const lanes = AUTORUN_LANES.filter((lane) => entries.some((entry) => entry.lane === lane));
  const out = [AUTORUN_MARKER, '## What runs by itself', ''];
  const revision = report.revision ? `\`${sha12(report.revision)}\`` : 'no revision';
  out.push(`${entries.length} thing(s) that run by themselves in ${lanes.length} lane(s) at ${revision}, `
    + `${unicode.length} run(s) of hidden Unicode, ${gaps.length} gap(s).`);
  if (!entries.length && !unicode.length) out.push('', NOTHING);
  if (unicode.length) {
    out.push('', '### Hidden Unicode', '');
    if (limit > 0) {
      out.push('| Where | Class | Code points | Spells | Added by |', '|---|---|---|---|---|');
      for (const finding of unicode.slice(0, limit)) {
        const points = asArray(finding.codePoints);
        out.push(`| ${cell(`${shortCite(finding.cite)}:${finding.column}`)} | ${cell(finding.class)} `
          + `| ${cell(points[0])}${points.length > 1 ? ` … (${points.length})` : ''} `
          + `| ${given(finding.decoded) ? cell(finding.decoded) : ''} | ${addedBy(finding.attribution)} |`);
      }
      if (unicode.length > limit) out.push(`| …and ${unicode.length - limit} more | | | | |`);
    } else out.push(`${unicode.length} run(s); the list is left out to fit. Run \`mirofy autorun\` for all of it.`);
  }
  for (const lane of lanes) {
    const inLane = entries.filter((entry) => entry.lane === lane);
    out.push('', `### ${lane}`, '', `${LANE_WHEN[lane]}: ${inLane.length}`);
    if (limit === 0) continue;
    out.push('', '| Where | What | Command | Added by |', '|---|---|---|---|');
    for (const entry of inLane.slice(0, limit)) {
      out.push(`| ${cell(shortCite(entry.cite))} | ${whatCell(entry)} | ${given(entry.command) ? cell(entry.command) : ''} `
        + `| ${addedBy(entry.attribution)} |`);
    }
    if (inLane.length > limit) out.push(`| …and ${inLane.length - limit} more | | | |`);
  }
  if (gaps.length) {
    out.push('', '### Gaps', '');
    if (limit === 0) out.push(`${gaps.length} gap(s); the list is left out to fit.`);
    else {
      for (const gap of gaps.slice(0, limit)) out.push(`- ${code(shown(gap.path))}: ${text(shown(gap.reason))}`);
      if (gaps.length > limit) out.push(`- …and ${gaps.length - limit} more`);
    }
  }
  out.push('', '---', `> ${report.claim ?? AUTORUN_CLAIM}`);
  return out.join(NEWLINE);
}

/**
 * The map as a pull-request description: at most MAX_BODY characters,
 * re-rendered with shorter lists until it fits, so a cut never lands inside a
 * code span or a table.
 *
 * @param {object} report
 * @returns {string}
 */
export function renderAutorunMarkdown(report) {
  let markdown = renderMarkdown(report, LIMITS[0]);
  for (const limit of LIMITS.slice(1)) {
    if (markdown.length <= MAX_BODY) break;
    markdown = renderMarkdown(report, limit);
  }
  return markdown.length <= MAX_BODY ? markdown : [AUTORUN_MARKER, '## What runs by itself', '',
    'This map is too large for a pull-request description even with every list cut. Run `mirofy autorun --format json` for all of it.',
    '', '---', `> ${AUTORUN_CLAIM}`].join(NEWLINE);
}
