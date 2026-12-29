// Scent for people: the marks on a file as text, Markdown or JSON.
//
// Everything the store or the repository supplied (a path, a sha, a reason)
// goes through `inert` / `inertJson` before it is printed, so a hostile store
// line cannot move the cursor or reorder a line.

import { inert, inertJson } from './autorun.mjs';

const DAY_MS = 86400e3;
const STORE_LABEL = '<git-common-dir>/mirofy/scent.jsonl';

/** Text made inert, without the surrounding quotes `inert` adds. */
const bare = (value) => inert(value).slice(1, -1);
/** A string made inert for JSON: escapes written out, so a later stringify adds nothing raw. */
const safe = (value) => inertJson(String(value)).slice(1, -1);

const short = (sha) => String(sha).slice(0, 7);
const strengthText = (strength) => strength.toFixed(2);

/** Whole days between the mark and `now`, floored; a mark from the future is 0. */
function ageDays(record, now) {
  const age = now - Date.parse(record.t);
  return Number.isFinite(age) && age > 0 ? Math.floor(age / DAY_MS) : 0;
}
const daysText = (days) => `${days} ${days === 1 ? 'day' : 'days'} ago`;

/** A Markdown code span that survives backticks inside the text. */
function codeSpan(value) {
  const text = bare(value);
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}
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
  const headed = groups.length > 1;
  const out = [];
  for (const { path, marks } of groups) {
    if (headed) out.push(bare(path));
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
  const headed = groups.length > 1;
  const out = [];
  for (const { path, marks } of groups) {
    if (headed) out.push(`### ${codeSpan(path)}`, '');
    if (marks.length === 0) out.push(`no marks on ${codeSpan(path)}`);
    for (const m of marks.slice(0, limit)) {
      const r = m.record;
      const through = m.via ? `, through an import of ${codeSpan(m.via.file)}` : '';
      out.push(`- ${strengthText(m.strength)} ${mdEscape(r.kind)} ${codeSpan(m.path)} reverted in ${codeSpan(short(r.evidence.revert))} `
        + `(reverts ${codeSpan(short(r.evidence.reverted))}), ${daysText(ageDays(r, result.now))}${through}`);
    }
    if (marks.length > limit) out.push(`…and ${marks.length - limit} more`);
    if (headed) out.push('');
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
 * Everything, unlimited, as a plain object. Strings are already inert.
 *
 * @param {{now:number, marks:any[], gaps:any[], storeShown?:string}} result
 */
export function scentJson(result) {
  return {
    now: new Date(result.now).toISOString(),
    store: typeof result.storeShown === 'string' ? safe(result.storeShown) : STORE_LABEL,
    marks: result.marks.map((m) => ({
      path: safe(m.path),
      kind: safe(m.record.kind),
      source: safe(m.record.source),
      strength: Math.round(m.strength * 10000) / 10000,
      via: m.via ? { file: safe(m.via.file) } : null,
      t: safe(m.record.t),
      evidence: { reverted: safe(m.record.evidence.reverted), revert: safe(m.record.evidence.revert) },
    })),
    gaps: (result.gaps ?? []).map((gap) => ({
      ...(typeof gap.line === 'number' ? { line: gap.line } : {}),
      ...(typeof gap.path === 'string' ? { path: safe(gap.path) } : {}),
      reason: safe(gap.reason),
    })),
  };
}

/** `scentJson` as the text to print. */
export function scentJsonText(result) {
  return inertJson(scentJson(result));
}
