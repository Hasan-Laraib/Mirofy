// Summary and reports for Replay. Pure: no I/O, no clock. Counts and cited
// items only; a rate appears only as "N of M". Every list is sorted.
import { isLanesFlag } from './replay-pairs.mjs';
import { codeSpan } from '../../explain/src/lanes-view.mjs';

const MAX_REVIEW = 30;

/** @param {string} a @param {string} b */
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const COUNT_KEYS = [
  'pairs', 'otherBase', 'attempted', 'skipped', 'errors', 'sameFileFlags', 'lanesFlags', 'lanesOnlyFlags', 'unproven', 'reworked',
  'reworkedCaughtBySameFile', 'reworkedCaughtByLanes', 'reworkedCaughtOnlyByLanes',
  'flaggedBySameFileAndReworked', 'flaggedByLanesAndReworked', 'reworkedSameFileLanesUnproven',
];

const zero = () => Object.fromEntries(COUNT_KEYS.map((k) => [k, 0]));

/** @param {any} repo */
function countRepository(repo) {
  const c = zero();
  c.pairs = repo.pairs.length;
  c.otherBase = repo.otherBase ?? 0;
  c.attempted = repo.attempted ?? repo.pairs.length + repo.skipped.length + repo.errors.length;
  c.skipped = repo.skipped.length;
  c.errors = repo.errors.length;
  for (const p of repo.pairs) {
    const same = p.sameFile.length > 0;
    const lanes = isLanesFlag(p.lanes.verdict);
    if (same) c.sameFileFlags += 1;
    if (lanes) c.lanesFlags += 1;
    if (lanes && !same) c.lanesOnlyFlags += 1;
    if (p.lanes.verdict === 'unproven') c.unproven += 1;
    if (!p.rework.reworked) continue;
    c.reworked += 1;
    if (same) { c.reworkedCaughtBySameFile += 1; c.flaggedBySameFileAndReworked += 1; }
    if (lanes) { c.reworkedCaughtByLanes += 1; c.flaggedByLanesAndReworked += 1; }
    if (lanes && !same) c.reworkedCaughtOnlyByLanes += 1;
    if (same && p.lanes.verdict === 'unproven') c.reworkedSameFileLanesUnproven += 1;
  }
  return c;
}

/**
 * @param {any[]} repoResults RepoResult, or `{ slug, error }` for a repository that failed outright
 */
export function summarise(repoResults) {
  const sorted = [...repoResults].sort((a, b) => compareText(a.slug, b.slug));
  const total = zero();
  const repositories = [];
  let repositoriesFailed = 0;
  for (const repo of sorted) {
    if (repo.error !== undefined) {
      repositoriesFailed += 1;
      repositories.push({ slug: repo.slug, error: String(repo.error) });
      continue;
    }
    const counts = countRepository(repo);
    for (const k of COUNT_KEYS) total[k] += counts[k];
    repositories.push({ slug: repo.slug, pulls: repo.pulls, ...counts });
  }
  return { repositories, total, repositoriesFailed, proof: 'not run' };
}

/**
 * Flagged pairs (same-file or Lanes flag), up to 30, chosen deterministically:
 * sorted by repository then pair key, then every k-th.
 * @param {any[]} results
 */
export function reviewSheet(results) {
  const flagged = [];
  for (const repo of results) {
    if (repo.error !== undefined) continue;
    for (const pair of repo.pairs) {
      if (pair.sameFile.length > 0 || isLanesFlag(pair.lanes.verdict)) flagged.push({ slug: repo.slug, pair });
    }
  }
  flagged.sort((a, b) => compareText(a.slug, b.slug) || compareText(a.pair.key, b.pair.key));
  const step = Math.max(1, Math.ceil(flagged.length / MAX_REVIEW));
  return flagged.filter((_, i) => i % step === 0);
}

/** @param {unknown} s */
const cell = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/\[/g, '\\[').replace(/\]/g, '\\]').replace(/`/g, '\\`').replace(/\|/g, '\\|');
/** A value as a code span (fence longer than any backtick run inside it), safe inside a table cell. @param {unknown} s */
const code = (s) => codeSpan(s).replace(/\|/g, '\\|');
/** @param {string[]} items */
const codes = (items) => items.map(code).join(', ');
/** @param {unknown} s */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');


/** Reworked pairs, one per pair, by repository then pair key. @param {any[]} results */
export function reworkedPairs(results) {
  const rows = [];
  for (const repo of results) {
    if (repo.error !== undefined) continue;
    for (const pair of repo.pairs) if (pair.rework.reworked) rows.push({ slug: repo.slug, pair });
  }
  return rows.sort((a, b) => compareText(a.slug, b.slug) || compareText(a.pair.key, b.pair.key));
}

/** Skip reasons per repository with a count each (pull-request numbers folded to N). @param {any[]} results */
function skipReasons(results) {
  const out = [];
  for (const repo of results) {
    if (repo.error !== undefined || !repo.skipped.length) continue;
    const counts = new Map();
    for (const s of repo.skipped) {
      const reason = String(s.reason).replace(/\d+/g, 'N');
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    out.push({ slug: repo.slug, reasons: [...counts.entries()].sort((x, y) => y[1] - x[1] || compareText(x[0], y[0])) });
  }
  return out.sort((a, b) => compareText(a.slug, b.slug));
}

const SAMPLE_NOTE = 'Pairs that could be replayed are not a random sample, because a project that rebases pull requests contributes only the pairs that were not rebased.';

const COLUMNS = [
  ['otherBase', 'Not on the default branch'], ['attempted', 'Pairs attempted'], ['pairs', 'Pairs replayed'], ['skipped', 'Skipped'], ['errors', 'Errors'],
  ['sameFileFlags', 'Same-file flags'], ['lanesFlags', 'Lanes flags'], ['lanesOnlyFlags', 'Lanes flags with no same-file flag'],
  ['unproven', 'Unproven'], ['reworked', 'Reworked'],
  ['reworkedCaughtBySameFile', 'Reworked, same-file flagged'], ['reworkedCaughtByLanes', 'Reworked, Lanes flagged'],
  ['reworkedCaughtOnlyByLanes', 'Reworked, only Lanes flagged'],
  ['reworkedSameFileLanesUnproven', 'Reworked, same-file flagged, Lanes unproven'],
];

/** @param {any} summary */
function whatThisShows(summary) {
  const t = summary.total;
  const ok = summary.repositories.length - summary.repositoriesFailed;
  const lines = [
    `Across ${t.pairs} replayed pairs in ${ok} repositories, a same-file check flagged ${t.sameFileFlags} and Lanes flagged ${t.lanesFlags}.`,
    `Lanes flagged ${t.lanesOnlyFlags} pairs that a same-file check missed; ${t.reworkedCaughtOnlyByLanes} of those ${t.lanesOnlyFlags} were reworked. ${t.lanesOnlyFlags - t.reworkedCaughtOnlyByLanes} of those ${t.lanesOnlyFlags} were not reworked.`,
    `${t.reworked} pairs were reworked. The same-file check flagged ${t.reworkedCaughtBySameFile} of those ${t.reworked}; Lanes flagged ${t.reworkedCaughtByLanes} of those ${t.reworked}. ${t.reworkedSameFileLanesUnproven} reworked pairs were flagged by the same-file check while Lanes left them unproven.`,
    `${t.unproven} pairs were unproven and are not counted as flags. ${t.attempted} pairs were attempted; ${t.skipped} were skipped and ${t.errors} ended in an error.`,
  ];
  if (summary.repositoriesFailed) lines.push(`${summary.repositoriesFailed} of ${summary.repositories.length} repositories could not be replayed.`);
  lines.push('Ground truth B (running the tests on the merged state) was not run.');
  return lines.join(' ');
}

const DEFINITIONS = [
  '- **Merged pull request:** a pull request with a merge time inside the window.',
  '- **Overlapping pair:** two merged pull requests P and Q where each was opened before the other merged. `earlier` merged first (ties by lower number).',
  '- **Changed files:** `git diff --name-only` from the merge base to the head, in a scratch clone.',
  '- **Same-file flag:** the two sets of changed files intersect. The later pull request is read as it stood when the earlier one merged.',
  '- **Lanes flag:** the Lanes verdict is `conflict`, `breaks-together` or `coupled`. `unproven` is counted separately and is never a flag.',
  '- **Rework (ground truth A):** A1 holds when the later pull request has a non-merge commit authored after the earlier one merged that touches a file the earlier one changed. A2 holds when the default branch has a non-merge commit within 7 days after the later one merged that touches a file changed by each pull request (the squash commits of the two pull requests themselves are excluded). A pair is reworked when A1 or A2 holds.',
  '- **Ground truth B:** the tests run on the merged state. Replay does not run it: it is always reported as not run.',
  '- **Known limit:** A1 is built from shared files. A shared file makes a pair at least `coupled`, so A1 credits both detectors whenever Lanes is not `unproven`; only A2 can separate them.',
  '- **Known limit:** A2 dates default-branch commits by commit date, over all commits reachable from the default branch, so "within 7 days" is approximate for commits that arrived through a merge commit.',
  '- **Known limit:** only pull requests whose base is the default branch are paired; the others are counted per repository and not replayed.',
  '- **Known limit:** when a pull request merged the default branch into itself, its changes are counted from that merge-in onward.',
  '- **Known limit:** For a pull request merged by rebase, only its last rebased commit is excluded from the follow-up check, so its other commits can count as follow-up rework.',
].join('\n');

/**
 * @param {any} summary
 * @param {any[]} results
 * @param {{ ranAt: string, months: number }} meta
 */
export function renderMarkdown(summary, results, { ranAt, months }) {
  const out = [];
  out.push('# Replay: what Lanes flags beyond a same-file check', '');
  out.push(`- Run: ${ranAt}`);
  out.push(`- Window: pull requests merged in the last ${months} months`);
  out.push(`- Repositories: ${summary.repositories.map((r) => r.slug).join(', ') || 'none'}`, '');
  out.push('## Counts', '');
  out.push(`| Repository | ${COLUMNS.map(([, h]) => h).join(' | ')} |`);
  out.push(`| --- | ${COLUMNS.map(() => '---:').join(' | ')} |`);
  for (const r of summary.repositories) {
    if (r.error !== undefined) out.push(`| ${cell(r.slug)} | ${cell(`failed: ${r.error}`)} |${' |'.repeat(COLUMNS.length - 1)}`);
    else out.push(`| ${cell(r.slug)} | ${COLUMNS.map(([k]) => r[k]).join(' | ')} |`);
  }
  out.push(`| **Total** | ${COLUMNS.map(([k]) => summary.total[k]).join(' | ')} |`, '');
  out.push(`Repositories that failed: ${summary.repositoriesFailed}. Ground truth B (tests): ${summary.proof}.`, '');
  out.push('## Definitions', '', DEFINITIONS, '');
  out.push('## What this shows', '', whatThisShows(summary), '');
  out.push('## Reworked pairs', '');
  const reworked = reworkedPairs(results);
  out.push(`${reworked.length} pairs were reworked, each listed with its evidence.`, '');
  if (reworked.length) {
    out.push('| Repository | Earlier pull request | Later pull request | Same file | Lanes verdict | A1 commits | A2 commits |');
    out.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const { slug, pair } of reworked) {
      out.push(`| ${cell(slug)} | ${cell(pair.earlier.url)} | ${cell(pair.later.url)} | ${pair.sameFile.length ? codes(pair.sameFile) : 'no'} | ${cell(pair.lanes.verdict)} | ${codes(pair.rework.a1) || '-'} | ${codes(pair.rework.a2) || '-'} |`);
    }
    out.push('');
  }
  out.push('## Skipped pairs', '');
  const skips = skipReasons(results);
  if (skips.length) {
    for (const { slug, reasons } of skips) {
      out.push(`- ${cell(slug)}`);
      for (const [reason, n] of reasons) out.push(`  - ${n} x ${cell(reason)}`);
    }
  } else out.push('No pairs were skipped.');
  out.push('', SAMPLE_NOTE, '');
  const sheet = reviewSheet(results);
  out.push('## Hand-review sheet', '');
  out.push(`Up to ${MAX_REVIEW} flagged pairs (same-file or Lanes flag), sorted by repository then pair key, every k-th. ${sheet.length} listed. Fill the last two columns by reading both pull requests.`, '');
  out.push('| Repository | Earlier pull request | Later pull request | Replayed at (earlier / later) | Lanes verdict | Same file | Real collision? | Why |');
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const { slug, pair } of sheet) {
    out.push(`| ${cell(slug)} | ${cell(pair.earlier.url)} | ${cell(pair.later.url)} | ${code(pair.replayedAt.earlier)} / ${code(pair.replayedAt.later)} | ${cell(pair.lanes.verdict)} | ${pair.sameFile.length ? codes(pair.sameFile) : 'no'} |  |  |`);
  }
  out.push('');
  return out.join('\n');
}

/**
 * @param {any} summary
 * @param {any[]} results
 * @param {{ ranAt: string, months: number }} meta
 */
export function renderHtml(summary, results, { ranAt, months }) {
  const row = (cells, tag = 'td') => `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join('')}</tr>`;
  const link = (url) => (String(url).startsWith('https://') ? `<a href="${esc(url)}">${esc(url)}</a>` : esc(url));
  const h = [];
  h.push('<!DOCTYPE html>', '<html lang="en">', '<head>', '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Replay: what Lanes flags beyond a same-file check</title>',
    '<style>body{font:15px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:72rem;padding:0 1rem;color:#1a1a1a}'
    + 'table{border-collapse:collapse;margin:1rem 0}th,td{border:1px solid #ccc;padding:.3rem .5rem;text-align:left;vertical-align:top}'
    + 'th{background:#f3f3f3}code{font-size:.85em;word-break:break-all}.n{text-align:right}</style>',
    '</head>', '<body>', '<h1>Replay: what Lanes flags beyond a same-file check</h1>',
    `<p>Run: ${esc(ranAt)}. Window: pull requests merged in the last ${months} months. Repositories: ${esc(summary.repositories.map((r) => r.slug).join(', ') || 'none')}.</p>`,
    '<h2>Counts</h2>', '<table>', row(['Repository', ...COLUMNS.map(([, t]) => esc(t))], 'th'));
  for (const r of summary.repositories) {
    if (r.error !== undefined) h.push(`<tr><td>${esc(r.slug)}</td><td colspan="${COLUMNS.length}">failed: ${esc(r.error)}</td></tr>`);
    else h.push(row([esc(r.slug), ...COLUMNS.map(([k]) => r[k])]));
  }
  h.push(row(['<strong>Total</strong>', ...COLUMNS.map(([k]) => summary.total[k])]), '</table>',
    `<p>Repositories that failed: ${summary.repositoriesFailed}. Ground truth B (tests): ${esc(summary.proof)}.</p>`,
    '<h2>What this shows</h2>', `<p>${esc(whatThisShows(summary))}</p>`,
    ...[
    '<h2>Reworked pairs</h2>',
    ...(reworkedPairs(results).length ? ['<table>',
      row(['Repository', 'Earlier pull request', 'Later pull request', 'Same file', 'Lanes verdict', 'A1 commits', 'A2 commits'], 'th'),
      ...reworkedPairs(results).map(({ slug, pair }) => row([esc(slug), link(pair.earlier.url), link(pair.later.url),
        pair.sameFile.length ? pair.sameFile.map((f) => `<code>${esc(f)}</code>`).join(', ') : 'no', esc(pair.lanes.verdict),
        pair.rework.a1.map((x) => `<code>${esc(x)}</code>`).join(', ') || '-', pair.rework.a2.map((x) => `<code>${esc(x)}</code>`).join(', ') || '-'])),
      '</table>'] : ['<p>No pair was reworked.</p>'])
    ],
    '<h2>Every pair</h2>', '<table>',
    row(['Repository', 'Earlier pull request', 'Later pull request', 'Replayed at (earlier / later)', 'Lanes verdict', 'Coupling', 'Conflicts', 'Same file', 'Rework A1', 'Rework A2'], 'th'));
  for (const repo of results) {
    if (repo.error !== undefined) continue;
    for (const p of repo.pairs) {
      h.push(row([esc(repo.slug), link(p.earlier.url), link(p.later.url),
        `<code>${esc(p.replayedAt.earlier)}</code> / <code>${esc(p.replayedAt.later)}</code>`,
        esc(p.lanes.verdict), p.lanes.coupling, esc(p.lanes.conflicts.join(', ')),
        esc(p.sameFile.join(', ')), esc(p.rework.a1.join(', ')), esc(p.rework.a2.join(', '))]));
    }
  }
  h.push('</table>');
  const notes = results.filter((r) => r.error === undefined).flatMap((r) => [
    ...r.skipped.map((s) => `${r.slug} ${s.key}: skipped, ${s.reason}`),
    ...r.errors.map((e) => `${r.slug} ${e.key}: error, ${e.message}`),
    ...r.warnings.map((w) => `${r.slug}: ${w}`),
  ]);
  if (notes.length) h.push('<h2>Skipped, errors and warnings</h2>', `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`);
  h.push('</body>', '</html>', '');
  return h.join('\n');
}
