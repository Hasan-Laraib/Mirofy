// The pull-request facts in the pull-request comment: red flags, collisions
// with other open pull requests, reach and hotspots touched (row 6.122).
//
// Each part is a section prReport renders inside its size loop, after the
// rules and before the drift: `render(limit)` cuts every list at `limit` with
// "…and N more", and at limit 0 only the counts and the reasons stay. Every
// <details> opened is closed, and no HTML but <details>, <summary> and <sub>
// is written, which is all the fork-safe comment half lets through.
//
// Nearly everything shown here came from a repository or from another pull
// request: paths, commands, package names, titles, branch names, logins,
// reasons and notes. Names go through `code()`, prose through `inert()`, which
// is `text()` and also keeps a number, a URL or a `GH-` reference in a title
// from becoming a link: a bot comment that names `#34` posts a cross-reference
// into #34's timeline. A pull request's own number is a code span for the same
// reason. Nothing is scored; the counts are counts.

import { code, text } from './pr-report.mjs';
import { pairFindings } from './lanes-view.mjs';
import { noteFor } from './lanes.mjs';
import { RED_FLAGS } from './pr-facts.mjs';
import { SELF_NAME } from './pr-collisions.mjs';

const ZWJ = '\u200D';
const asArray = (value) => (Array.isArray(value) ? value : []);
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : '?');
/** A citation with its commit cut to 12 hex digits. */
const short = (cite) => String(cite ?? '').replace(/@([0-9a-fA-F]{12})[0-9a-fA-F]*$/, '@$1');
const sha12 = (sha) => String(sha ?? '').slice(0, 12);
const pr = (number) => code(Number.isInteger(number) ? `#${number}` : '#?');

/**
 * Prose from a pull request, inert: `text()` (no HTML, no markdown link or
 * emphasis, no mention, cut at 500 characters), and no autolink either: a
 * joiner after `#` or `GH-` before a digit, inside `://` and after `www`.
 */
export function inert(value) {
  return text(value)
    .replace(/#(?=\d)/g, `#${ZWJ}`)
    .replace(/\b(GH-)(?=\d)/gi, `$1${ZWJ}`)
    .replace(/:\/\//g, `:${ZWJ}//`)
    .replace(/\b(www)\./gi, `$1${ZWJ}.`);
}

const FULL_LISTS = '> The full lists are in pr-facts.json in the workflow artifact.';

/** A list cut at `limit`, with what was left out counted. `cut.any` says whether anything was. */
function listed(items, limit, render, cut) {
  const lines = items.slice(0, limit).map(render);
  if (items.length > limit) {
    lines.push(`- …and ${items.length - limit} more`);
    cut.any = true;
  }
  return lines;
}

/** A collapsed list: the summary keeps the count however short the list is cut. */
function collapsed(summary, items, limit, render, cut) {
  return ['', `<details><summary>${summary}</summary>`, '', ...listed(items, limit, render, cut), '', '</details>'];
}

const notChecked = (heading, part) => ({
  lines: [heading, '', `Not checked: ${inert(part?.reason ?? 'no reason was given')}.`],
  summary: 'not checked',
});

const isChecked = (part) => Boolean(part) && part.checked !== false;

// ---------------------------------------------------------------- red flags

const TITLE = Object.fromEntries(RED_FLAGS.map((flag) => [flag.id, flag.title]));
const titleOf = (flag) => TITLE[flag.id] ?? inert(flag.title);

function flagItem(item) {
  const parts = [code(short(item.cite))];
  if (item.name != null) parts.push(code(item.name));
  if (item.command != null) parts.push(code(item.command));
  if (Array.isArray(item.codePoints)) parts.push(code(item.codePoints.join(' ')));
  return `- ${parts.join(' ')}`;
}

const gapItem = (gap) => `- Could not read: ${code(gap.path)} at ${gap.side === 'base' ? 'base' : 'head'}: ${inert(gap.reason)}`;

function redFlagsSection(part, limit) {
  const heading = '### Red flags';
  if (!isChecked(part)) return notChecked(heading, part);
  const flags = asArray(part.flags);
  const cut = { any: false };
  const lines = [heading, ''];
  const found = flags.filter((flag) => flag.checked !== false && flag.found);
  const absent = flags.filter((flag) => flag.checked !== false && !flag.found);
  const unchecked = flags.filter((flag) => flag.checked === false);
  const notRead = (flag) => asArray(flag.notRead);
  for (const flag of found) {
    const items = asArray(flag.items);
    const gaps = asArray(flag.gaps);
    lines.push(`- **${titleOf(flag)}** (${items.length})`);
    lines.push(...collapsed(`Cited (${items.length})`, [...items.map((item) => ({ item })), ...gaps.map((gap) => ({ gap }))], limit,
      (entry) => (entry.item ? flagItem(entry.item) : gapItem(entry.gap)), cut), '');
    if (notRead(flag).length) lines.push(`Changed, not read for packages: ${listedInline(notRead(flag), limit, cut)}.`, '');
  }
  if (absent.length) lines.push(`Not found: ${absent.map(titleOf).join(', ')}.`, '');
  for (const flag of absent.filter((each) => notRead(each).length)) {
    lines.push(`Changed, not read for packages: ${listedInline(notRead(flag), limit, cut)}.`, '');
  }
  for (const flag of unchecked) lines.push(`- ${titleOf(flag)}: not checked — ${inert(flag.reason ?? 'no reason was given')}`);
  if (unchecked.length) lines.push('');
  if (cut.any) lines.push(FULL_LISTS, '');
  lines.push('> Hidden Unicode is read in agent instruction files and the files whose triggers autorun reads. '
    + 'Red flags are facts to look at; none is a score, and none fails a build.');
  const names = found.map(titleOf).join(', ') || 'none found';
  return { lines, summary: `${names}${unchecked.length ? `, ${unchecked.length} not checked` : ''}` };
}

/** Names on one line, cut at `limit` (at least one, so the line still says what it is about). */
function listedInline(names, limit, cut) {
  const shown = Math.max(limit, 1);
  const out = names.slice(0, shown).map((name) => code(name)).join(', ');
  if (names.length <= shown) return out;
  cut.any = true;
  return `${out} …and ${names.length - shown} more`;
}

// ---------------------------------------------------------------- collisions

const VERDICT_ORDER = ['conflict', 'breaks-together', 'coupled', 'unproven', 'independent'];
const VERDICT_LABEL = {
  conflict: 'conflict', 'breaks-together': 'breaks together', coupled: 'coupled', unproven: 'unproven', independent: 'independent',
};
const labelOf = (verdict) => VERDICT_LABEL[verdict] ?? inert(verdict);
const DUPLICATE = 'the API listed this pull request more than once';

/** A Lanes pair with every list its findings read, so a partial pair renders as what it holds. */
const pairOf = (collision) => ({
  overlap: [], conflicts: [], coupling: [], unproven: [], notRead: [], together: null, reason: null, proof: null,
  ...(collision.pair ?? {}),
  verdict: collision.verdict,
});

/** Lanes' note for the other pull request; its "no changes" note names the lane and the base as code. */
function noteText(note) {
  const empty = /^lane (#\d+) has no changes relative to (.+), so it cannot collide with anything\.$/.exec(String(note));
  return empty ? `lane ${code(empty[1])} has no changes relative to ${code(empty[2])}, so it cannot collide with anything.` : inert(note);
}

function collisionLine(collision, bold) {
  const label = bold ? `**${labelOf(collision.verdict)}**` : labelOf(collision.verdict);
  const gaps = Number(collision.gaps) > 0 ? ` (${num(collision.gaps)} acknowledged gap(s))` : '';
  return `- ${label} with ${pr(collision.number)} ${inert(collision.title)} — ${code(collision.headRef ?? '?')}`
    + ` by ${code(collision.author ?? '?')}${collision.draft ? ' (draft)' : ''}${gaps}`;
}

function collisionsSection(part, limit) {
  const heading = '### Collisions with open pull requests';
  if (!isChecked(part)) return notChecked(heading, part);
  const cut = { any: false };
  const ref = part.base?.ref ?? sha12(part.base?.sha);
  const compared = asArray(part.compared);
  const notCompared = asArray(part.notCompared);
  const lines = [heading, ''];
  const counts = Object.fromEntries(VERDICT_ORDER.map((verdict) => [verdict, compared.filter((c) => c.verdict === verdict).length]));
  if (!compared.length) {
    lines.push(`No other open pull request into ${code(ref)} was compared.`);
  } else {
    const byVerdict = VERDICT_ORDER.filter((verdict) => counts[verdict]).map((verdict) => `${counts[verdict]} ${VERDICT_LABEL[verdict]}`);
    lines.push(`Compared with ${compared.length} open pull request(s) into ${code(ref)}: ${byVerdict.join(', ')}.`);
  }
  const loud = compared.filter((c) => c.verdict === 'conflict' || c.verdict === 'breaks-together');
  const quiet = compared.filter((c) => !loud.includes(c));
  const noteLine = (collision) => (collision.note == null ? [] : [`  - Note: ${noteText(collision.note)}`]);
  if (loud.length) {
    lines.push('');
    for (const collision of loud.slice(0, limit)) {
      const pair = pairOf(collision);
      const other = `#${collision.number}`;
      const overlap = pair.overlap.length ? [{ other, files: pair.overlap }] : [];
      lines.push(collisionLine(collision, true),
        ...pairFindings(pair, code, inert).map((finding) => `  - ${finding}`),
        `  - Heads-up: ${noteFor(SELF_NAME, asArray(pair.coupling), overlap, code)}`,
        ...noteLine(collision));
    }
    if (loud.length > limit) {
      lines.push(`- …and ${loud.length - limit} more`);
      cut.any = true;
    }
  }
  if (quiet.length) {
    lines.push(...collapsed(`Coupled, independent or unproven (${quiet.length})`, quiet, limit,
      (collision) => [collisionLine(collision, false), ...noteLine(collision)].join('\n'), cut));
  }
  if (notCompared.length) {
    // A pull request listed twice was compared once; its second listing is not a pull request left out.
    const twice = notCompared.filter((entry) => entry.reason === DUPLICATE).length;
    const others = notCompared.length - twice;
    lines.push(...collapsed(`Not compared (${others}${twice ? `, ${twice} listed more than once` : ''})`, notCompared, limit,
      (entry) => `- ${pr(entry.number)} ${inert(entry.title)}: ${inert(entry.reason)}`, cut));
  }
  if (part.truncated) {
    lines.push('', `> More than ${num(part.limit)} other open pull requests target ${code(ref)}; `
      + `only the ${num(part.limit)} most recently updated were compared.`);
  }
  if (cut.any) lines.push('', FULL_LISTS);
  lines.push('', '> Read from scans of this head, the other head and the merge git builds for the two. No command was run and nothing was pushed.');
  const together = [
    counts.conflict ? `${counts.conflict} conflict` : null,
    counts['breaks-together'] ? `${counts['breaks-together']} breaks together` : null,
  ].filter(Boolean);
  const summary = together.length ? `${together.join(', ')} of ${compared.length} compared` : `none of ${compared.length} compared collide`;
  return { lines, summary };
}

// ---------------------------------------------------------------- reach and hotspots

const gapLine = (gap) => `> ${code(gap.kind)} ${inert(gap.reason)}`;
const reachedLine = (entry) => `- ${code(entry.path)} depth ${num(entry.depth)}${entry.cite ? ` — ${code(short(entry.cite))}` : ''}`;

function reachSection(part, limit) {
  const heading = '### Reach';
  if (!isChecked(part)) return notChecked(heading, part);
  const cut = { any: false };
  const s = part.summary ?? {};
  const files = asArray(part.files);
  const tests = asArray(part.tests);
  const lines = [heading, '',
    `${num(s.changed)} changed file(s) reach ${num(s.reached)} file(s) by imports, ${num(s.tests)} of them test(s).`
    + `${Number(s.reachedAtBase) > 0 ? ` ${num(s.reachedAtBase)} more imported deleted files at the base.` : ''}`];
  if (files.length) lines.push(...collapsed(`Files reached (${files.length})`, files, limit, reachedLine, cut));
  if (tests.length) lines.push(...collapsed(`Tests reached (${tests.length})`, tests, limit, reachedLine, cut));
  for (const gap of asArray(part.gaps)) lines.push('', gapLine(gap));
  if (cut.any) lines.push('', FULL_LISTS);
  lines.push('', '> Import reachability, not coverage: a reached test may never run the changed lines.');
  return { lines, summary: `${num(s.reached)} files, ${num(s.tests)} tests` };
}

function hotspotsSection(part, limit) {
  const heading = '### Hotspots touched';
  if (!isChecked(part)) return notChecked(heading, part);
  const cut = { any: false };
  const touched = asArray(part.touched);
  const window = part.window ?? {};
  const lines = [heading, '',
    `${touched.length} of the top ${num(part.top)} hotspots at ${code(sha12(part.revision))} change here `
    + `(ranked over ${num(window.commits)} commits since ${inert(window.since ?? 'the first commit')}).`];
  if (touched.length) {
    lines.push('', ...listed(touched, limit,
      (entry) => `- rank ${num(entry.rank)}: ${code(entry.path)} — ${num(entry.revisions)} commits — ${code(short(entry.cite))}`, cut));
  }
  for (const gap of asArray(part.gaps)) lines.push('', gapLine(gap));
  if (cut.any) lines.push('', FULL_LISTS);
  return { lines, summary: `${touched.length} of top ${num(part.top)}` };
}

/**
 * The four sections, in the order the comment shows them.
 *
 * @param {any} facts what prFactsForRepository returns as `facts`
 * @returns {Array<{label: string, render: (limit: number) => {lines: string[], summary: string}}>}
 */
export function prFactsSections(facts) {
  return [
    { label: 'Red flags', render: (limit) => redFlagsSection(facts?.redFlags, limit) },
    { label: 'Collisions', render: (limit) => collisionsSection(facts?.collisions, limit) },
    { label: 'Reach', render: (limit) => reachSection(facts?.reach, limit) },
    { label: 'Hotspots', render: (limit) => hotspotsSection(facts?.hotspots, limit) },
  ];
}

/**
 * The section shown when a facts file was asked for and could not be read.
 *
 * @param {string} reason
 */
export function factsUnreadable(reason) {
  return {
    label: 'PR facts',
    render: () => ({
      lines: ['### PR facts', '', `PR facts were not gathered: ${inert(reason)}. The step log says why.`],
      summary: 'not gathered',
    }),
  };
}
