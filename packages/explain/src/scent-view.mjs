// Scent for people: the marks on a file as text, Markdown or JSON.
//
// Everything the store or the repository supplied (a path, a sha, a reason)
// goes through `inert` / `inertJson` before it is printed, so a hostile store
// line cannot move the cursor or reorder a line.

import { inert, inertJson } from './autorun.mjs';
import { codeSpan as span } from './lanes-view.mjs';
import { STORE_LABEL } from './scent-repo.mjs';

const DAY_MS = 86400e3;

/** Text made inert, without the surrounding quotes `inert` adds. */
const bare = (value) => inert(value).slice(1, -1);

const short = (sha) => String(sha).slice(0, 7);
const strengthText = (strength) => strength.toFixed(2);

/** Whole days between the mark and `now`, floored; a mark from the future is 0. */
function ageDays(record, now) {
  const age = now - Date.parse(record.t);
  return Number.isFinite(age) && age > 0 ? Math.floor(age / DAY_MS) : 0;
}
const daysText = (days) => `${days} ${days === 1 ? 'day' : 'days'} ago`;

/** A Markdown code span: the value made inert, then fenced so backticks cannot break out. */
const codeSpan = (value) => span(bare(value));
const mdEscape = (value) => bare(value).replace(/[\\`*_[\]<>|#&]/g, (c) => `\\${c}`);

/** The marks by queried path, in the order the paths were asked. */
function grouped(result) {
  const paths = Array.isArray(result.paths) && result.paths.length > 0 ? result.paths : [...new Set(result.marks.map((m) => m.path))];
  return paths.map((path) => ({ path, marks: result.marks.filter((m) => m.path === path) }));
}

function gapText(gap) {
  const where = typeof gap.line === 'number' ? `line ${gap.line}: ` : typeof gap.path === 'string' ? `${bare(gap.path)}: ` : '';
  return `${where}${bare(gap.reason)}`;
}

/**
 * @param {{now:number, paths?:string[], marks:any[], gaps:any[]}} result from `smell`
 * @param {{limit?: number}} [options]
 * @returns {string}
 */
export function scentText(result, { limit = 8 } = {}) {
  const groups = grouped(result);
  const out = [];
  for (const { path, marks } of groups) {
    out.push(bare(path));
    if (marks.length === 0) out.push(`no marks on ${bare(path)}`);
    for (const m of marks.slice(0, limit)) {
      const r = m.record;
      const through = m.via ? `, through an import of ${bare(m.via.file)}` : '';
      out.push(`${strengthText(m.strength)}  ${bare(r.kind)}  ${bare(m.path)}  reverted in ${bare(short(r.evidence.revert))} `
        + `(reverts ${bare(short(r.evidence.reverted))}), ${daysText(ageDays(r, result.now))}${through}`);
    }
    if (marks.length > limit) out.push(`…and ${marks.length - limit} more`);
  }
  for (const gap of result.gaps ?? []) out.push(`gap: ${gapText(gap)}`);
  return out.join('\n');
}

/** Same content as a list, shas and paths in code spans. */
export function scentMarkdown(result, { limit = 8 } = {}) {
  const groups = grouped(result);
  const out = [];
  for (const { path, marks } of groups) {
    out.push(`### ${codeSpan(path)}`, '');
    if (marks.length === 0) out.push(`no marks on ${codeSpan(path)}`);
    for (const m of marks.slice(0, limit)) {
      const r = m.record;
      const through = m.via ? `, through an import of ${codeSpan(m.via.file)}` : '';
      out.push(`- ${strengthText(m.strength)} ${mdEscape(r.kind)} ${codeSpan(m.path)} reverted in ${codeSpan(short(r.evidence.revert))} `
        + `(reverts ${codeSpan(short(r.evidence.reverted))}), ${daysText(ageDays(r, result.now))}${through}`);
    }
    if (marks.length > limit) out.push(`…and ${marks.length - limit} more`);
    out.push('');
  }
  const gaps = result.gaps ?? [];
  if (gaps.length > 0) {
    out.push('Gaps:', '');
    for (const gap of gaps) {
      const where = typeof gap.line === 'number' ? `line ${gap.line}: ` : typeof gap.path === 'string' ? `${codeSpan(gap.path)}: ` : '';
      out.push(`- ${where}${mdEscape(gap.reason)}`);
    }
  }
  while (out.at(-1) === '') out.pop();
  return out.join('\n');
}

/**
 * Everything, unlimited, as plain data with the raw strings. This is data, not
 * output: print it only through `scentJsonText`.
 *
 * @param {{now:number, marks:any[], gaps:any[], storeShown?:string}} result
 */
export function scentJson(result) {
  return {
    now: new Date(result.now).toISOString(),
    store: typeof result.storeShown === 'string' ? result.storeShown : STORE_LABEL,
    marks: result.marks.map((m) => ({
      path: m.path,
      kind: m.record.kind,
      source: m.record.source,
      strength: Math.round(m.strength * 10000) / 10000,
      via: m.via ? { file: m.via.file } : null,
      t: m.record.t,
      evidence: { reverted: m.record.evidence.reverted, revert: m.record.evidence.revert },
    })),
    gaps: (result.gaps ?? []).map((gap) => ({
      ...(typeof gap.line === 'number' ? { line: gap.line } : {}),
      ...(typeof gap.path === 'string' ? { path: gap.path } : {}),
      reason: gap.reason,
    })),
  };
}

/** `scentJson` as text: the only safe serialisation, every string through `inertJson` once. */
export function scentJsonText(result) {
  return inertJson(scentJson(result));
}
