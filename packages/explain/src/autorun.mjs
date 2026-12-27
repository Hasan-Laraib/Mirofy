// The autorun report: what a repository says runs by itself, each line cited
// and attributed to the commit that wrote it.
//
// Pure. `autorun-repo.mjs` reads the repository and asks git; this assembles
// what it found. Nothing here scores or judges: an entry is a statement of the
// file it cites.

import { AUTORUN_LANES } from '../../scanner/src/adapters/autorun.mjs';
import { lineOfReason } from './impact.mjs';

export const AUTORUN_CLAIM = 'What these files say runs by itself, and when, read without running anything. '
  + 'Each line is a statement of the file it cites, not a judgement of it. '
  + 'Commands those commands start, and files outside the list autorun reads, are not read.';

const text = (value) => String(value ?? '');
const laneRank = (lane) => AUTORUN_LANES.indexOf(lane);

/**
 * `path:line@<revision>`; the revision part is left off when there is none.
 * With no line it is `path@<revision>`. A revision of `working-tree` says the
 * file differs from the commit.
 *
 * @param {string} path
 * @param {number|null} line
 * @param {string|null} revision
 */
export function autorunCite(path, line, revision) {
  return `${path}${line == null ? '' : `:${line}`}${revision ? `@${revision}` : ''}`;
}

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @param {{read: object, revision: string|null, dirty: Set<string>,
 *          attribution: {status: string, untracked: string[], byPath: Map<string, Map<number, object>>}}} input
 */
export function assembleAutorun({ read, revision, dirty, attribution }) {
  const citeOf = (path, line) => autorunCite(path, line, revision && dirty.has(path) ? 'working-tree' : revision);
  const blamed = (path, line) => attribution.byPath.get(path)?.get(line) ?? null;
  const entries = read.entries.map((entry) => ({
    ...entry,
    cite: citeOf(entry.path, entry.line),
    attribution: blamed(entry.path, entry.line),
  })).sort((a, b) => laneRank(a.lane) - laneRank(b.lane) || compareText(a.path, b.path) || a.line - b.line
    || compareText(a.object, b.object) || compareText(text(a.event), text(b.event))
    || compareText(text(a.name), text(b.name)) || compareText(text(a.detail), text(b.detail))
    || compareText(text(a.command), text(b.command)));
  const unicode = read.unicode.map((finding) => ({
    ...finding,
    cite: citeOf(finding.path, finding.line),
    attribution: blamed(finding.path, finding.line),
  })).sort((a, b) => compareText(a.path, b.path) || a.line - b.line || a.column - b.column);
  const gaps = read.gaps.map((gap) => {
    const line = lineOfReason(gap.reason);
    return { path: gap.path, reason: gap.reason, line, cite: citeOf(gap.path, line) };
  }).sort((a, b) => compareText(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || compareText(a.reason, b.reason));
  const lanes = Object.fromEntries(AUTORUN_LANES.map((lane) => [lane, 0]));
  for (const entry of entries) lanes[entry.lane] += 1;
  return {
    schemaVersion: 1,
    kind: 'autorun-map',
    revision,
    lanes: AUTORUN_LANES,
    counts: { lanes, hiddenUnicode: unicode.length, gaps: gaps.length },
    entries,
    unicode,
    gaps,
    inventory: [...read.inventory],
    ignored: [...read.ignored],
    attribution: { status: attribution.status, untracked: [...attribution.untracked].sort() },
    claim: AUTORUN_CLAIM,
  };
}
