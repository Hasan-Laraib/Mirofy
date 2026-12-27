// The autorun report: what a repository says runs by itself, each line cited
// and attributed to the commit that wrote it.
//
// Pure. `autorun-repo.mjs` reads the repository and asks git; this assembles
// what it found. Nothing here scores or judges: an entry is a statement of the
// file it cites.

import { createHash } from 'node:crypto';
import { AUTORUN_LANES } from '../../scanner/src/adapters/autorun.mjs';
import { INVISIBLE, visible } from '../../scanner/src/hidden-unicode.mjs';
import { lineOfReason } from './impact.mjs';

export const AUTORUN_CLAIM = 'What these files say runs by itself, and when, read without running anything. '
  + 'Each line is a statement of the file it cites, not a judgement of it. '
  + 'Commands those commands start, and files outside the list autorun reads, are not read.';

/** Why `no-new-autorun` is unproven over evidence the autorun reader never read. */
export const AUTORUN_NOT_SCANNED = 'No autorun scan in this evidence: what runs automatically was not read, '
  + 'so this rule has not been shown to hold. Scan with --autorun (mirofy map . --autorun).';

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


/**
 * What the rule `no-new-autorun` reads, from an evidence graph written with
 * `--autorun`: the autorun inventory and entries, and the gaps the autorun
 * reader left (only those). Null when the graph has no autorun section of a
 * version this reads, so the rule says it was not scanned rather than passing.
 *
 * @param {any} graph
 * @returns {{inventory: string[], entries: object[], gaps: object[]}|null}
 */
export function autorunFromGraph(graph) {
  const section = graph?.autorun;
  if (section?.schemaVersion !== 1 || !Array.isArray(section.inventory) || !Array.isArray(section.entries)) return null;
  return {
    inventory: section.inventory,
    entries: section.entries,
    gaps: (Array.isArray(graph.gaps) ? graph.gaps : []).filter((gap) => gap?.adapter === 'autorun'),
  };
}

const MAX_SUBJECT_TEXT = 200;

// Control characters that are not whitespace (whitespace is folded below):
// C0 but tab, line feed, vertical tab, form feed and carriage return; DEL; C1.
const CONTROL = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F]/g;
const codePointEscape = (character) => `\\u{${character.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`;

/**
 * Repository text as a fingerprint holds it: every invisible character and
 * every control character that is not whitespace written as `\u{XXXX}` (as
 * `visible()` writes them), then line endings and runs of whitespace made one
 * space and the ends trimmed, so reflowing a command or checking it out with
 * CRLF keeps its identity, and a fingerprint is inert wherever it is printed
 * (assert, the pull-request report, SARIF, the baseline file). Over 200
 * characters it is the first 200 and the first 12 hex digits of the SHA-256 of
 * the whole, so a baseline stays readable and two long commands that differ
 * after the cut stay apart.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normaliseAutorunText(value) {
  const flat = visible(String(value ?? '').replace(/\r\n/g, '\n')).replace(CONTROL, codePointEscape)
    .trim().replace(/\s+/g, ' ');
  const characters = [...flat];
  if (characters.length <= MAX_SUBJECT_TEXT) return flat;
  const digest = createHash('sha256').update(flat).digest('hex').slice(0, 12);
  return `${characters.slice(0, MAX_SUBJECT_TEXT).join('')} …sha256:${digest}`;
}

/**
 * The part of a `no-new-autorun` fingerprint that names one trigger: its file,
 * kind, event, name, detail and command, `-` where absent. No line number, so
 * moving the line leaves it be. Takes an autorun entry (`object`) or a
 * violation (`trigger`).
 *
 * @param {Record<string, any>} entry
 * @returns {string}
 */
export function autorunSubject(entry) {
  return [entry?.path, entry?.object ?? entry?.trigger, entry?.event, entry?.name, entry?.detail, entry?.command]
    .map((value) => normaliseAutorunText(value ?? '-'))
    .join(' · ');
}

// Characters that change how a line is shown without showing themselves, and
// `visible()`, which writes each as `\u{XXXX}` (for Markdown, where `code()`
// then makes the value inert). Defined in the scanner, which quotes repository
// keys in its gap reasons with them; packages/core/autorun/autorun-view.mjs and
// packages/core/receipt/receipt-view.mjs keep their own copies of the pattern
// (core imports nothing from explain); change all three together.
export { INVISIBLE, visible };

// DEL and the C1 controls: JSON.stringify escapes C0 but leaves these as they
// are, and U+009B is an 8-bit CSI that some terminals act on as ESC [ does.
const HIGH_CONTROL = /[\u007F-\u009F]/g;
/** A character as JSON `\uXXXX` escapes, one per UTF-16 unit (a surrogate pair above U+FFFF). */
const jsonEscape = (character) => [...Array(character.length).keys()]
  .map((i) => `\\u${character.charCodeAt(i).toString(16).padStart(4, '0')}`).join('');

/**
 * A report that holds repository text, as JSON: `JSON.stringify(value, null,
 * 2)`, then every invisible character, DEL and C1 control written as a JSON
 * `\uXXXX` escape. JSON already escapes the C0 controls; it leaves a
 * right-to-left override, a tag character or an 8-bit CSI as it is, and a
 * terminal or a log viewer showing the JSON would then reorder or hide text,
 * or obey it. Such a character can only stand inside a JSON string, so the
 * output parses back to the same value.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function inertJson(value) {
  return JSON.stringify(value, null, 2).replace(INVISIBLE, jsonEscape).replace(HIGH_CONTROL, jsonEscape);
}

/**
 * Repository text made inert for a terminal: JSON-quoted (so control
 * characters, quotes and newlines are escapes; DEL and the C1 controls, which
 * JSON leaves be, are written `\u007f`, `\u009b` the same way), then every
 * invisible character written as `\u{XXXX}`, so a command cannot move the
 * cursor, reorder a line or hide part of itself.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function inert(value) {
  return visible(jsonQuote(value));
}

/**
 * A value JSON-quoted, with DEL and the C1 controls written `\u007f`,
 * `\u009b` as JSON writes the C0 ones. Invisible characters are left for the
 * caller.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function jsonQuote(value) {
  return JSON.stringify(String(value ?? '')).replace(HIGH_CONTROL, jsonEscape);
}

const PICTOGRAPH_BEFORE = /\p{Extended_Pictographic}\p{Emoji_Modifier}?[\uFE0E\uFE0F]?$/u;
const PICTOGRAPH_AFTER = /^\p{Extended_Pictographic}/u;

/**
 * `visible()` for names outside the autorun map (a changed path, a component,
 * a rule reason): it keeps what an emoji is made of, U+FE0E and U+FE0F (text
 * or emoji presentation) and U+200D between two pictographs, so `warn⚠️` and
 * `👩‍💻` print as they are. Every other invisible character (bidi controls,
 * tag characters, a joiner anywhere else) is still written `\u{XXXX}`. The
 * autorun map and its rule escape everything, emoji parts included.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function visibleKeepingEmoji(value) {
  return String(value ?? '').replace(INVISIBLE, (character, offset, whole) => {
    if (character === '\uFE0E' || character === '\uFE0F') return character;
    if (character === '\u200D' && PICTOGRAPH_BEFORE.test(whole.slice(Math.max(0, offset - 5), offset))
      && PICTOGRAPH_AFTER.test(whole.slice(offset + 1, offset + 3))) return character;
    return codePointEscape(character);
  });
}

/** Inert, without the quotes: for a path, a kind, an event or a name. */
const bare = (value) => inert(value).slice(1, -1);

/**
 * One `no-new-autorun` violation on one line:
 * `<path>:<line> <trigger>[ <event>][ (<name>)]: <command, else detail, quoted>[ ×<count>]`.
 *
 * @param {Record<string, any>} violation
 * @returns {string}
 */
export function describeAutorunViolation(violation) {
  const event = violation.event === null || violation.event === undefined ? '' : ` ${bare(violation.event)}`;
  const name = violation.name === null || violation.name === undefined ? '' : ` (${bare(violation.name)})`;
  const count = Number(violation.count) > 1 ? ` \u00D7${Number(violation.count)}` : '';
  return `${bare(violation.path)}:${violation.line} ${bare(violation.trigger ?? violation.object)}${event}${name}: `
    + `${inert(violation.command ?? violation.detail ?? '-')}${count}`;
}
