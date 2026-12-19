// Rows 6.35-6.38. `hotspots` -- where change and structure meet, from git
// history, and which files change together without depending on each other.
//
// archify ranks a hotspot by size times fan-in, which is a fact about one
// commit. The files that cost a team are the ones that are complicated AND
// keep changing, which only history can show (Tornhill, "Your Code as a Crime
// Scene"; code-maat). So these tests build a real repository with scripted,
// dated commits and check every number against a count done by hand below.
//
// The fixture, in commit order (day N of January 2026, UTC):
//
//   C1   init: ten files, including README.md, .gitattributes and a generated table
//   C2   engine
//   C3   rename util/old.js -> util/helpers.js; invoice and summary follow it
//   C4-7 invoice + summary, four times           (billing and reports never import each other)
//   C8   invoice
//   C9   a sweep over 7 files                     (above --max-changeset 6)
//   C10-12 engine + server, three times           (server imports engine)
//   C13  engine, C14 engine + routes, C15 README, C16 generated table
//   side branch: C17 cli/main; main: C18 helpers; then a --no-ff merge
//
// Revisions in the window (merges excluded):
//   engine 8 (C1 C2 C9 C10 C11 C12 C13 C14), invoice 8, summary 7, server 5,
//   helpers 4 (C1 as old.js, C3, C9, C18 -- the rename is followed), routes 3, main 3.
//
// Coupling (C1 and C9 exceed the changeset limit and are left out):
//   invoice: C3 C4-7 C8 = 6, summary: C3 C4-7 = 5, shared 5 -> round(5*200/11) = 91%  HIDDEN
//   engine: C2 C10-14 = 6, server: C10-12 = 3, shared 3 -> round(3*200/9) = 67%       imports
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { coreRoot } from '../src/render.mjs';
import {
  analyseHotspots, generatedHeader, measureText, resolveRenames, DEFAULTS,
} from '../../explain/src/hotspots.mjs';
import { parseNumstatLog, readChangeHistory, resolveSince, SinceError } from '../../explain/src/git-history.mjs';
import { hotspotsForRepository } from '../../explain/src/hotspots-repo.mjs';
import { renderHotspotsText } from '../../explain/src/hotspots-view.mjs';
import { handleMessage, TOOLS } from '../../mcp/src/server.mjs';

const CLI = path.join(coreRoot, 'bin', 'mirofy.mjs');
const NUL = String.fromCharCode(0);

// git with nothing of the user's: no global or system config, no hooks, no
// signing, no line-ending conversion. The fixture must be the same repository
// on every machine, or the counts below are not checks.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-hotspots-'));
const emptyConfig = path.join(tmp, 'gitconfig');
fs.writeFileSync(emptyConfig, '');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};
const git = (cwd, args, env = {}) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
  { cwd, env: { ...GIT_ENV, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

let day = 0;
function commit(repo, message, files = {}) {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(repo, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  git(repo, ['add', '-A']);
  day += 1;
  const date = `2026-01-${String(day).padStart(2, '0')}T12:00:00Z`;
  git(repo, ['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

// Deep indentation, so the engine is measurably the most complex file.
const nested = (depth, tag) => {
  const lines = [];
  for (let level = 0; level < depth; level += 1) lines.push(`${'  '.repeat(level)}if (x${level}) { // ${tag}`);
  for (let level = depth - 1; level >= 0; level -= 1) lines.push(`${'  '.repeat(level)}}`);
  return lines.join('\n');
};
const engine = (version) => [
  `export const version = ${version};`,
  'export function run(x0, x1, x2, x3, x4, x5, x6, x7) {',
  nested(8, `v${version}`),
  '}',
  '',
].join('\n');
const importer = (target, version) => `import { run } from '${target}';\nexport const v = ${version};\nexport const go = () => run();\n`;

const repo = path.join(tmp, 'fixture');
fs.mkdirSync(repo);
git(repo, ['init', '-q']);
git(repo, ['checkout', '-q', '-b', 'main']);

commit(repo, 'init', {
  'src/core/engine.js': engine(1),
  'src/api/server.js': importer('../core/engine.js', 1),
  'src/api/routes.js': importer('../core/engine.js', 1),
  'src/cli/main.js': importer('../core/engine.js', 1),
  'src/util/old.js': 'export const run = () => 1;\nexport const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
  'src/billing/invoice.js': importer('../util/old.js', 1),
  'src/reports/summary.js': importer('../util/old.js', 1),
  'README.md': '# fixture\n',
  '.gitattributes': 'src/gen/** linguist-generated\n',
  'src/gen/table.js': 'export const table = [1];\n',
});
commit(repo, 'engine: retry', { 'src/core/engine.js': engine(2) });
git(repo, ['mv', 'src/util/old.js', 'src/util/helpers.js']);
commit(repo, 'rename old to helpers', {
  'src/billing/invoice.js': importer('../util/helpers.js', 2),
  'src/reports/summary.js': importer('../util/helpers.js', 2),
});
for (let n = 3; n <= 6; n += 1) {
  commit(repo, `billing and reports ${n}`, {
    'src/billing/invoice.js': importer('../util/helpers.js', n),
    'src/reports/summary.js': importer('../util/helpers.js', n),
  });
}
commit(repo, 'invoice alone', { 'src/billing/invoice.js': importer('../util/helpers.js', 7) });
commit(repo, 'sweep', {
  'src/core/engine.js': engine(3),
  'src/api/server.js': importer('../core/engine.js', 2),
  'src/api/routes.js': importer('../core/engine.js', 2),
  'src/cli/main.js': importer('../core/engine.js', 2),
  'src/billing/invoice.js': importer('../util/helpers.js', 8),
  'src/reports/summary.js': importer('../util/helpers.js', 7),
  'src/util/helpers.js': 'export const run = () => 2;\nexport const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
});
for (let n = 4; n <= 6; n += 1) {
  commit(repo, `engine and server ${n}`, {
    'src/core/engine.js': engine(n),
    'src/api/server.js': importer('../core/engine.js', n),
  });
}
commit(repo, 'engine alone', { 'src/core/engine.js': engine(7) });
commit(repo, 'engine and routes', { 'src/core/engine.js': engine(8), 'src/api/routes.js': importer('../core/engine.js', 3) });
commit(repo, 'docs', { 'README.md': '# fixture\n\nmore\n' });
commit(repo, 'regenerate table', { 'src/gen/table.js': 'export const table = [1, 2];\n' });
git(repo, ['checkout', '-q', '-b', 'side']);
commit(repo, 'cli on a branch', { 'src/cli/main.js': importer('../core/engine.js', 3) });
git(repo, ['checkout', '-q', 'main']);
commit(repo, 'helpers', { 'src/util/helpers.js': 'export const run = () => 3;\nexport const a = 1;\nexport const b = 2;\nexport const c = 3;\n' });
day += 1;
const mergeDate = `2026-01-${String(day).padStart(2, '0')}T12:00:00Z`;
git(repo, ['merge', '-q', '--no-ff', '-m', 'merge side', 'side'], { GIT_AUTHOR_DATE: mergeDate, GIT_COMMITTER_DATE: mergeDate });

const FIXTURE_OPTIONS = { minRevisions: 2, maxChangeset: 6, minCouplingRevisions: 3, minSharedRevisions: 3, minCouplingDegree: 30 };
const analysed = await hotspotsForRepository(repo, { since: 'all', options: FIXTURE_OPTIONS });
const report = analysed.report;
const file = (name) => report.files.find((item) => item.path === name);
const pair = (a, b) => report.coupling.files.find((item) => (item.a === a && item.b === b) || (item.a === b && item.b === a));

const runCli = (args, cwd = tmp) => spawnSync(process.execPath, [CLI, 'hotspots', ...args], { cwd, encoding: 'utf8', env: GIT_ENV });

// ---------------------------------------------------------------------------
// 6.30 -- the ranking
// ---------------------------------------------------------------------------

test('[6.35] churn counts come from the history at the revision, merges excluded and renames followed', () => {
  assert.equal(file('src/core/engine.js').revisions, 8);
  assert.equal(file('src/billing/invoice.js').revisions, 8);
  assert.equal(file('src/reports/summary.js').revisions, 7);
  assert.equal(file('src/api/server.js').revisions, 5);
  assert.equal(file('src/api/routes.js').revisions, 3);
  // C1, C9 and the side-branch commit; the merge that brought it in is not a
  // second revision.
  assert.equal(file('src/cli/main.js').revisions, 3);
  // C1 was a commit to src/util/old.js. Without following the rename the
  // file would look two commits younger than it is.
  assert.equal(file('src/util/helpers.js').revisions, 4);
  assert.ok(report.window.renamesFollowed >= 1);
  // 18 non-merge commits, oldest and newest named.
  assert.equal(report.window.commits, 18);
  assert.match(report.window.range, /^[0-9a-f]{12}[.][.][0-9a-f]{12}$/);
  // Lines: engine() is 19 lines, and each of the seven rewrites changes its
  // version line and the eight tagged lines that open a block.
  const engineFile = file('src/core/engine.js');
  assert.equal(engineFile.linesAdded, 19 + 7 * 9);
  assert.equal(engineFile.linesDeleted, 7 * 9);
  assert.equal(engineFile.fanIn, 3);
  assert.equal(file('src/util/helpers.js').fanIn, 2);
});

test('[6.35] the score is churn × complexity × reach, its formula is in the report, and ties break by name', () => {
  // The most-changed, most-nested, most-imported file leads.
  assert.equal(report.files[0].path, 'src/core/engine.js');
  assert.equal(report.files[0].score, 1);
  for (const item of report.files) {
    const recomputed = item.factors.churn * item.factors.complexity * item.factors.reach;
    assert.ok(Math.abs(recomputed - item.score) < 0.001, `${item.path}: ${recomputed} vs ${item.score}`);
  }
  assert.match(report.formula.score, /churn × complexity × reach/);
  assert.match(report.formula.whitespaceComplexity, /not cyclomatic/);
  assert.deepEqual(report.files.map((item) => item.rank), report.files.map((_, index) => index + 1));
  // Every ranked file cites itself at the revision and the commits counted.
  for (const item of report.files) {
    assert.equal(item.citation, `${item.path}@${report.revision}`);
    assert.match(item.range, /^[0-9a-f]{12}[.][.][0-9a-f]{12}$/);
  }

  // A planted tie: two files identical in every factor. Name order decides,
  // in code-unit order, never the machine's locale.
  const history = {
    revision: 'r'.repeat(40), revisionDate: '2026-01-10T00:00:00Z', shallow: false,
    since: { spec: 'all', cutoff: null }, merges: 0, truncated: false,
    tree: ['b.js', 'a.js', 'B.js'],
    commits: [
      { sha: '2'.repeat(40), date: '2026-01-02', files: ['b.js', 'a.js', 'B.js'].map((p) => ({ path: p, added: 1, deleted: 0, binary: false })) },
      { sha: '1'.repeat(40), date: '2026-01-01', files: ['b.js', 'a.js', 'B.js'].map((p) => ({ path: p, added: 1, deleted: 0, binary: false })) },
    ],
  };
  const tie = analyseHotspots({ history, analysed: history.tree, texts: { 'a.js': '  x\n', 'b.js': '  x\n', 'B.js': '  x\n' },
    dependencies: [], componentOf: () => null, options: { minCouplingRevisions: 1, minSharedRevisions: 1 } });
  assert.deepEqual(tie.files.map((item) => item.path), ['B.js', 'a.js', 'b.js']);
  assert.equal(new Set(tie.files.map((item) => item.score)).size, 1);
});

test('[6.35] whitespace complexity is lines weighted by indentation, counted the same way every time', () => {
  // Four lines at depths 0, 1, 1 and 2: 4 + 4.
  assert.deepEqual(measureText('a\n    b\n\n\tc\n        d\n'), { loc: 4, indentation: 4, complexity: 8 });
  assert.deepEqual(measureText(''), { loc: 0, indentation: 0, complexity: 0 });
  // A flat file is not zero: zero would erase its churn from the product.
  assert.equal(measureText('a\nb\nc\n').complexity, 3);
  // Sizes are read at the revision, never the working tree: an uncommitted
  // edit must not move a committed ranking.
  const before = file('src/core/engine.js').complexity;
  assert.ok(before > file('src/api/server.js').complexity);
});

test('[6.35] the window is counted back from the revision, not from today', () => {
  assert.deepEqual(resolveSince('3.months', '2026-04-30T10:00:00Z'), { spec: '3.months', cutoff: '2026-01-30T10:00:00.000Z' });
  assert.deepEqual(resolveSince('2.weeks', '2026-01-15T00:00:00Z'), { spec: '2.weeks', cutoff: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(resolveSince('all', '2026-01-15T00:00:00Z'), { spec: 'all', cutoff: null });
  assert.throws(() => resolveSince('last tuesday', '2026-01-15T00:00:00Z'), SinceError);
  // A date-time with no offset is UTC on every machine, never local time.
  assert.equal(resolveSince('2026-01-01T10:00', 'x').cutoff, '2026-01-01T10:00:00.000Z');
  assert.equal(resolveSince('2026-01-01T10:00+02:00', 'x').cutoff, '2026-01-01T08:00:00.000Z');
  // A date that does not exist is refused, not rolled into the next month.
  assert.throws(() => resolveSince('2026-02-30', 'x'), SinceError);
  // One month before 31 March clamps to the end of February.
  assert.equal(resolveSince('1.month', '2026-03-31T00:00:00Z').cutoff, '2026-02-28T00:00:00.000Z');
  assert.equal(resolveSince('1.year', '2028-02-29T00:00:00Z').cutoff, '2027-02-28T00:00:00.000Z');
  // The revision is the merge on day 19, so three days back is day 16 at noon:
  // C16, the side-branch commit and C18.
  const recent = readChangeHistory(repo, { since: '3.days' });
  assert.equal(recent.since.cutoff, '2026-01-16T12:00:00.000Z');
  assert.equal(recent.commits.length, 3);
  for (const entry of recent.commits) assert.ok(new Date(entry.date) >= new Date(recent.since.cutoff));
});

// ---------------------------------------------------------------------------
// 6.31 -- change coupling
// ---------------------------------------------------------------------------

test('[6.36] change coupling finds the hidden pair: changed together, no dependency between them', () => {
  const hidden = pair('src/billing/invoice.js', 'src/reports/summary.js');
  assert.ok(hidden, 'the planted co-changing pair was not found');
  assert.equal(hidden.shared, 5);
  assert.equal(hidden.degree, 91);
  assert.equal(hidden.staticLink, 'none');
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.crossesComponents, true);
  assert.deepEqual([hidden.componentA, hidden.componentB].sort(), ['src/billing', 'src/reports']);

  // The pair that imports is coupled too, and NOT hidden.
  const linked = pair('src/api/server.js', 'src/core/engine.js');
  assert.equal(linked.shared, 3);
  assert.equal(linked.degree, 67);
  assert.equal(linked.staticLink, 'file');
  assert.equal(linked.hidden, false);

  // Component level: billing and reports have no relationship; api imports core.
  const components = report.coupling.components;
  const billing = components.find((item) => [item.a, item.b].sort().join() === 'src/billing,src/reports');
  assert.equal(billing.hidden, true);
  const api = components.find((item) => [item.a, item.b].sort().join() === 'src/api,src/core');
  assert.equal(api.staticLink, 'component');
});

test('[6.36] a commit over the changeset limit is left out of coupling but still counts as a revision', () => {
  // C9 touched seven files, including invoice and summary. Counted, the pair
  // would have six shared commits; it has five.
  assert.equal(pair('src/billing/invoice.js', 'src/reports/summary.js').shared, 5);
  assert.equal(file('src/billing/invoice.js').revisions, 8, 'the sweep stopped counting as a revision');
  const gap = report.gaps.find((item) => item.kind === 'large-commits-excluded-from-coupling');
  assert.equal(gap.count, 2, 'C1 (10 files) and C9 (7 files)');
  // Raised above both, the sweep couples everything it touched.
  const loose = analyseHotspots({ ...analysedInputs(), options: { ...FIXTURE_OPTIONS, maxChangeset: 50 } });
  assert.equal(loose.coupling.files.find((item) => item.a === 'src/billing/invoice.js' && item.b === 'src/reports/summary.js').shared, 7);
});

test('[6.36] coupling with a file the scanner could not fully read is unknown, never hidden', () => {
  const inputs = analysedInputs();
  const unsure = analyseHotspots({ ...inputs, options: FIXTURE_OPTIONS,
    scanGaps: [{ path: 'src/billing/invoice.js', reason: 'computed import specifier at line 1' }] });
  const planted = unsure.coupling.files.find((item) => item.a === 'src/billing/invoice.js' && item.b === 'src/reports/summary.js');
  assert.equal(planted.staticLink, 'unknown');
  assert.equal(planted.hidden, false);
  assert.ok(unsure.gaps.some((item) => item.kind === 'fan-in-lower-bound'));
});

// ---------------------------------------------------------------------------
// 6.32 -- what history cannot say
// ---------------------------------------------------------------------------

test('[6.37] a shallow clone is a recorded gap, and merges, generated files and non-source are named', async () => {
  const kinds = new Set(report.gaps.map((item) => item.kind));
  assert.ok(kinds.has('merge-commits-excluded'));
  assert.equal(report.gaps.find((item) => item.kind === 'merge-commits-excluded').count, 1);
  const generated = report.gaps.find((item) => item.kind === 'generated-or-vendored');
  assert.deepEqual(generated.paths, ['src/gen/table.js']);
  assert.ok(!report.files.some((item) => item.path === 'src/gen/table.js'), 'a generated file was ranked');
  assert.ok(report.gaps.find((item) => item.kind === 'not-source').paths.includes('README.md'));
  assert.ok(!kinds.has('shallow-history'), 'a full clone was reported shallow');

  const shallow = path.join(tmp, 'shallow');
  git(tmp, ['clone', '-q', '--depth', '3', pathToFileURL(repo).href, shallow]);
  const history = readChangeHistory(shallow, { since: 'all' });
  assert.equal(history.shallow, true);
  // The boundary commit is reported by git as adding every file it holds.
  // Counted, it gave every file a revision and its whole size as +lines.
  assert.ok(history.boundaryCommits.length >= 1, 'no boundary commit was found');
  for (const sha of history.boundaryCommits) {
    assert.ok(!history.commits.some((entry) => entry.sha === sha), 'a boundary commit was counted');
  }
  const { report: shallowReport } = await hotspotsForRepository(shallow, { since: 'all', options: FIXTURE_OPTIONS });
  const gap = shallowReport.gaps.find((item) => item.kind === 'shallow-history');
  assert.ok(gap, 'a shallow clone was not reported');
  assert.match(gap.reason, /lower bound/);
  assert.deepEqual(gap.commits, history.boundaryCommits);
  for (const item of shallowReport.files) {
    assert.ok(!history.boundaryCommits.includes(item.firstCommit), `${item.path} counts the boundary commit`);
    // Never more than the full clone says.
    assert.ok(item.revisions <= file(item.path).revisions);
  }
});

test('[6.37] a file with too few commits is listed as unranked, not ranked low', () => {
  const strict = analyseHotspots({ ...analysedInputs(), options: { ...FIXTURE_OPTIONS, minRevisions: 4 } });
  const gap = strict.gaps.find((item) => item.kind === 'too-few-revisions');
  assert.deepEqual(gap.paths.sort(), ['src/api/routes.js', 'src/cli/main.js']);
  assert.ok(!strict.files.some((item) => item.path === 'src/api/routes.js'));
});

test('[6.37] --max-commits that cuts the window says so', () => {
  const cut = readChangeHistory(repo, { since: 'all', maxCommits: 4 });
  assert.equal(cut.commits.length, 4);
  assert.equal(cut.truncated, true);
  const exact = readChangeHistory(repo, { since: 'all', maxCommits: 18 });
  assert.equal(exact.truncated, false, 'a window of exactly N was reported cut');
  const cutReport = analyseHotspots({ ...analysedInputs(), history: cut, options: FIXTURE_OPTIONS });
  assert.ok(cutReport.gaps.some((item) => item.kind === 'window-truncated'));
});

test('[6.37] numstat parsing reads renames and binaries from -z output', () => {
  const R = String.fromCharCode(30);
  const F = String.fromCharCode(31);
  const text = `${R}aaa${F}2026-01-02T00:00:00Z${NUL}\n1\t2\tsrc/a.js${NUL}-\t-\timg.png${NUL}0\t0\t${NUL}old.js${NUL}new.js${NUL}`
    + `\n${R}bbb${F}2026-01-01T00:00:00Z${NUL}\n3\t0\tsrc/a.js${NUL}`;
  const commits = parseNumstatLog(text);
  assert.equal(commits.length, 2);
  assert.deepEqual(commits[0].files, [
    { path: 'src/a.js', added: 1, deleted: 2, binary: false },
    { path: 'img.png', added: 0, deleted: 0, binary: true },
    { path: 'new.js', from: 'old.js', added: 0, deleted: 0, binary: false },
  ]);
  const { commits: resolved, renames } = resolveRenames([
    { sha: 'c2', date: '2', files: [{ path: 'b.js', from: 'a.js', added: 0, deleted: 0, binary: false }] },
    { sha: 'c1', date: '1', files: [{ path: 'a.js', added: 5, deleted: 0, binary: false }] },
  ], ['b.js']);
  assert.equal(renames, 1);
  assert.equal(resolved[1].files[0].path, 'b.js', 'the older commit was not attributed to the renamed file');
});

// ---------------------------------------------------------------------------
// 6.33 -- the surfaces: CLI and MCP
// ---------------------------------------------------------------------------

test('[6.38] mirofy hotspots prints the formula, the ranking and the hidden pair, and exits 0', () => {
  const text = runCli([repo, '--since', 'all', '--max-changeset', '6', '--min-shared', '3', '--min-revs', '3', '--min-coupling-revs', '3']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /score = churn × complexity × reach/);
  assert.match(text.stdout, / 1 {2}1[.]0000 +8 .* src\/core\/engine[.]js/);
  assert.match(text.stdout, /91% .* HIDDEN .* src\/billing\/invoice[.]js <-> src\/reports\/summary[.]js/);
  assert.match(text.stdout, /merge-commits-excluded/);

  const json = runCli(['--repo', repo, '--since', 'all', '--format', 'json', '--max-changeset', '6', '--min-shared', '3', '--min-revs', '3', '--min-coupling-revs', '3']);
  assert.equal(json.status, 0, json.stderr);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.files[0].path, 'src/core/engine.js');
  assert.equal(parsed.revision, git(repo, ['rev-parse', 'HEAD']).trim());
  // Same input, same output: the report is deterministic.
  assert.equal(runCli(['--repo', repo, '--since', 'all', '--format', 'json', '--max-changeset', '6', '--min-shared', '3', '--min-revs', '3', '--min-coupling-revs', '3']).stdout, json.stdout);
});

test('[6.38] mirofy hotspots refuses bad input with exit 2 and renders an offline page', () => {
  assert.equal(runCli([repo, '--format', 'pdf']).status, 2);
  assert.equal(runCli([repo, '--top', 'ten']).status, 2);
  assert.equal(runCli([repo, '--since', 'last tuesday']).status, 2);
  assert.equal(runCli([repo, '--no-such-flag']).status, 2);
  const notGit = path.join(tmp, 'not-a-repo');
  fs.mkdirSync(notGit, { recursive: true });
  const refused = runCli([notGit], notGit);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /git repository/);

  const out = path.join(tmp, 'html');
  // A token in the remote URL must never reach the page that cites it.
  git(repo, ['remote', 'add', 'origin', 'https://ci-user:secret-token-123@github.com/example/fixture.git']);
  let page;
  try {
    page = runCli([repo, path.join(out, 'hot.html'), '--since', 'all', '--format', 'html', '--out', out,
      '--max-changeset', '6', '--min-shared', '3', '--min-revs', '3', '--min-coupling-revs', '3']);
  } finally {
    git(repo, ['remote', 'remove', 'origin']);
  }
  assert.equal(page.status, 0, page.stderr);
  const html = fs.readFileSync(path.join(out, 'hot.html'), 'utf8');
  assert.doesNotMatch(html, /secret-token-123|ci-user/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'hotspots.architecture.json'), 'utf8')).meta.repository.url,
    'https://github.com/example/fixture');
  assert.match(html, /hidden co-change 91%/);
  const document = JSON.parse(fs.readFileSync(path.join(out, 'hotspots.architecture.json'), 'utf8'));
  assert.ok(document.connections.some((connection) => connection.variant === 'dashed'));
});

test('[6.38] hotspots over MCP answers asynchronously, and says so when it has no history', async () => {
  assert.ok(TOOLS.some((tool) => tool.name === 'hotspots'));
  const message = { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'hotspots', arguments: { top: 3 } } };
  const missing = handleMessage(message, { model: { components: [] }, graph: null });
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /no access to git history/);

  const answer = await handleMessage(message, { model: { components: [] }, graph: null, hotspotsFor: async () => report });
  assert.equal(answer.id, 9);
  assert.equal(answer.result.isError, false);
  assert.match(answer.result.content[0].text, /HIDDEN/);
  assert.match(answer.result.content[0].text, /score = churn × complexity × reach/);
  assert.equal(renderHotspotsText(report, { top: 3 }), answer.result.content[0].text);

  const failing = await handleMessage(message, { model: { components: [] }, graph: null,
    hotspotsFor: async () => { throw new RangeError('--since: bad'); } });
  assert.equal(failing.result.isError, true);
  assert.match(failing.result.content[0].text, /--since: bad/);
  assert.equal(DEFAULTS.maxChangeset, 30);
});

test('[6.38] a subdirectory of a repository is ranked with paths relative to it', async () => {
  const { report: sub } = await hotspotsForRepository(path.join(repo, 'src'), { since: 'all', options: FIXTURE_OPTIONS });
  const engineFile = sub.files.find((item) => item.path === 'core/engine.js');
  assert.ok(engineFile, `nothing ranked under src/: ${JSON.stringify(sub.files.map((item) => item.path))}`);
  assert.equal(engineFile.revisions, 8);
  assert.equal(engineFile.fanIn, 3);
  assert.ok(!sub.gaps.some((item) => item.kind === 'unreadable-at-revision'), 'paths at the revision did not resolve');
  // README.md is outside src/: the README-only commit is not in this window.
  assert.equal(sub.window.commits, 17);
  const cli = runCli([path.join(repo, 'src'), '--since', 'all', '--format', 'json']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).files[0].path, 'core/engine.js');
});

test('[6.38] untracked and modified files never move a ranking measured at the revision', async () => {
  // Five untracked importers of the engine, and an edit that would drop one
  // committed import. Read from the working tree they would change its fan-in.
  const extra = [];
  for (let n = 0; n < 5; n += 1) {
    const name = path.join(repo, 'src', 'api', `untracked${n}.js`);
    fs.writeFileSync(name, importer('../core/engine.js', n));
    extra.push(name);
  }
  const routes = path.join(repo, 'src', 'api', 'routes.js');
  const committed = fs.readFileSync(routes, 'utf8');
  fs.writeFileSync(routes, 'export const nothing = 1;\n');
  // A checkout an earlier run left behind when it was killed: its process
  // (an id no process has) is gone, so this run removes it.
  const stale = path.join(os.tmpdir(), `mirofy-hotspots-99999999-${process.pid}`);
  git(repo, ['worktree', 'add', '--detach', '--quiet', path.join(stale, 'tree'), 'HEAD']);
  try {
    const { report: dirty } = await hotspotsForRepository(repo, { since: 'all', options: FIXTURE_OPTIONS });
    assert.equal(dirty.files.find((item) => item.path === 'src/core/engine.js').fanIn, 3);
    assert.equal(dirty.scannedAt, 'a temporary checkout of the revision');
    assert.deepEqual(dirty.warnings, []);
    assert.deepEqual(dirty.files.map((item) => [item.path, item.score]), report.files.map((item) => [item.path, item.score]));
  } finally {
    for (const name of extra) fs.rmSync(name);
    fs.writeFileSync(routes, committed);
  }
  // The temporary checkout is gone, the stale one too, and git has no record of either.
  assert.equal(git(repo, ['worktree', 'list', '--porcelain']).split('\n').filter((line) => line.startsWith('worktree ')).length, 1);
  assert.equal(fs.existsSync(stale), false);
});

test('[6.38] only the files hotspots itself wrote leave the checkout matching the revision', async () => {
  const out = path.join(repo, 'scan');
  fs.mkdirSync(out, { recursive: true });
  const own = [path.join(out, 'hotspots.json'), path.join(out, 'hotspots.architecture.json'), path.join(repo, 'hotspots.html')];
  for (const file of own) fs.writeFileSync(file, '{}\n');
  try {
    const { report: clean } = await hotspotsForRepository(repo, { since: 'all', options: FIXTURE_OPTIONS, ownOutputs: own });
    assert.equal(clean.scannedAt, 'the checkout, which matches the revision');
    assert.equal(clean.files.find((item) => item.path === 'src/core/engine.js').fanIn, 3);
    // Anything else that differs, even a note no adapter reads, means a clean checkout.
    fs.writeFileSync(path.join(repo, 'NOTES.txt'), 'todo\n');
    const { report: note } = await hotspotsForRepository(repo, { since: 'all', options: FIXTURE_OPTIONS, ownOutputs: own });
    assert.equal(note.scannedAt, 'a temporary checkout of the revision');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(path.join(repo, 'hotspots.html'), { force: true });
    fs.rmSync(path.join(repo, 'NOTES.txt'), { force: true });
  }
  // A path the revision tracks is never "our output", whatever the caller says:
  // a repository with its own scan/ directory keeps its edits counted.
  const engine = path.join(repo, 'src', 'core', 'engine.js');
  const committed = fs.readFileSync(engine, 'utf8');
  fs.appendFileSync(engine, '// edited\n');
  try {
    const { report: tracked } = await hotspotsForRepository(repo, { since: 'all', options: FIXTURE_OPTIONS, ownOutputs: [engine] });
    assert.equal(tracked.scannedAt, 'a temporary checkout of the revision');
  } finally {
    fs.writeFileSync(engine, committed);
  }
});

// A second repository: Go packages, a TypeScript path alias, and a file that
// says it was generated. None of these is file-to-file, and "hidden" must not
// be claimed for any of them.
const poly = path.join(tmp, 'poly');
fs.mkdirSync(poly);
git(poly, ['init', '-q']);
const goFile = (name, version) => `package store\n\nfunc ${name}() int {\n\treturn ${version}\n}\n`;
commit(poly, 'init', {
  'go.mod': 'module example.com/poly\n\ngo 1.22\n',
  'pkg/store/a.go': goFile('A', 1),
  'pkg/store/b.go': goFile('B', 1),
  'pkg/store/a_test.go': 'package store\n\nimport "testing"\n\nfunc TestA(t *testing.T) { A() }\n',
  'cmd/app/main.go': 'package main\n\nimport "example.com/poly/pkg/store"\n\nfunc main() { store.A() }\n',
  'cmd/tool/main.go': 'package main\n\nimport "example.com/poly/pkg/store"\n\nfunc main() { store.B() }\n',
  'package.json': '{"name":"web","version":"0.0.0"}\n',
  'web/lib/util.ts': 'export const util = 1;\n',
  'web/app/page.ts': "import { util } from '@/lib/util';\nexport const page = util;\n",
  'web/gen/schema.js': '// Code generated by schemagen. DO NOT EDIT.\nexport const schema = 1;\n',
});
for (let n = 2; n <= 4; n += 1) {
  commit(poly, `store ${n}`, {
    'pkg/store/a.go': goFile('A', n),
    'pkg/store/b.go': goFile('B', n),
    'pkg/store/a_test.go': `package store\n\nimport "testing"\n\nfunc TestA(t *testing.T) { _ = A() + ${n} }\n`,
  });
  commit(poly, `web ${n}`, {
    'web/lib/util.ts': `export const util = ${n};\n`,
    'web/app/page.ts': `import { util } from '@/lib/util';\nexport const page = util + ${n};\n`,
    'web/gen/schema.js': `// Code generated by schemagen. DO NOT EDIT.\nexport const schema = ${n};\n`,
  });
}
const { report: polyReport } = await hotspotsForRepository(poly, { since: 'all', options: FIXTURE_OPTIONS });
const polyPair = (a, b) => polyReport.coupling.files.find((item) => [item.a, item.b].sort().join() === [a, b].sort().join());

test('[6.36] files of one Go package are same-package, never hidden, and share their package fan-in', () => {
  const pair = polyPair('pkg/store/a.go', 'pkg/store/b.go');
  assert.ok(pair, 'the co-changing Go files were not coupled');
  assert.equal(pair.staticLink, 'same-package');
  assert.equal(pair.hidden, false);
  // Two commands import the package. The scanner cites one file of it; each
  // file of the package is credited, rather than one getting both and the
  // other none.
  const a = polyReport.files.find((item) => item.path === 'pkg/store/a.go');
  const b = polyReport.files.find((item) => item.path === 'pkg/store/b.go');
  assert.equal(a.fanIn, 2);
  assert.equal(b.fanIn, 2);
  assert.equal(a.fanInUnit, 'package');
  // A test file is compiled only into its own package's tests: no importer reaches it.
  assert.equal(polyReport.files.find((item) => item.path === 'pkg/store/a_test.go').fanIn, 0);
});

test('[6.38] an edited manifest no inventory lists still means a clean checkout of the revision', async () => {
  // go.mod decides which imports are this module's. Renamed in the working
  // tree, every in-module import would read as external and the package fan-in
  // would drop to zero -- unless the scan reads the revision instead.
  const goMod = path.join(poly, 'go.mod');
  const committed = fs.readFileSync(goMod, 'utf8');
  fs.writeFileSync(goMod, 'module example.com/renamed\n\ngo 1.22\n');
  try {
    const { report: edited } = await hotspotsForRepository(poly, { since: 'all', options: FIXTURE_OPTIONS });
    assert.equal(edited.scannedAt, 'a temporary checkout of the revision');
    assert.equal(edited.files.find((item) => item.path === 'pkg/store/a.go').fanIn, 2);
  } finally {
    fs.writeFileSync(goMod, committed);
  }
});

test('[6.36] a path alias is an unresolved import: its pair is unknown, never hidden', () => {
  const pair = polyPair('web/app/page.ts', 'web/lib/util.ts');
  assert.ok(pair, 'the co-changing alias pair was not coupled');
  assert.equal(pair.staticLink, 'unknown');
  assert.equal(pair.hidden, false);
  const gap = polyReport.gaps.find((item) => item.kind === 'unresolved-in-repository-imports');
  assert.deepEqual(gap.paths, ['web/app/page.ts']);
  assert.deepEqual(gap.specifiers, ['@/lib/util']);
  assert.equal(polyReport.coupling.files.filter((item) => item.hidden).length, 0);
});

test('[6.37] a file that says it was generated is excluded, and the gap names the marker', () => {
  const gap = polyReport.gaps.find((item) => item.kind === 'generated-or-vendored');
  assert.deepEqual(gap.paths, ['web/gen/schema.js']);
  assert.deepEqual(gap.attributes, ['header: Code generated ... DO NOT EDIT.']);
  assert.ok(!polyReport.files.some((item) => item.path === 'web/gen/schema.js'));
  assert.equal(generatedHeader('/**\n * Generated by scripts/x.mjs. Do not edit by hand.\n */'), 'Do not edit by hand');
  assert.equal(generatedHeader('// @generated\n'), '@generated');
  assert.equal(generatedHeader('a\nb\nc\nd\ne\n// DO NOT EDIT\n'), null, 'a marker past line five counted');
  assert.equal(generatedHeader('package x\n\n// Code generated by stringer. DO NOT EDIT.\n'), 'Code generated ... DO NOT EDIT.');
  // Code that mentions a marker is not a declaration.
  assert.equal(generatedHeader('const tag = "@generated";\n'), null);
  assert.equal(generatedHeader('export const note = "// Code generated x DO NOT EDIT.";\n'), null);
  assert.equal(generatedHeader('// see the DO NOT EDIT rule in CONTRIBUTING\n'), null);
});

/** The fixture's analysis inputs, for re-running the pure function with one thing changed. */
function analysedInputs() {
  const history = readChangeHistory(repo, { since: 'all' });
  const deps = [
    { from: 'src/api/server.js', to: 'src/core/engine.js' },
    { from: 'src/api/routes.js', to: 'src/core/engine.js' },
    { from: 'src/cli/main.js', to: 'src/core/engine.js' },
    { from: 'src/billing/invoice.js', to: 'src/util/helpers.js' },
    { from: 'src/reports/summary.js', to: 'src/util/helpers.js' },
  ];
  const texts = Object.fromEntries(history.tree.map((name) => [name, git(repo, ['show', `HEAD:${name}`])]));
  return {
    history,
    analysed: history.tree.filter((name) => name.endsWith('.js')),
    generated: new Map([['src/gen/table.js', 'linguist-generated']]),
    texts,
    dependencies: deps,
    componentOf: (name) => name.slice(0, name.lastIndexOf('/')),
    componentDependencies: [{ from: 'src/api', to: 'src/core' }, { from: 'src/cli', to: 'src/core' },
      { from: 'src/billing', to: 'src/util' }, { from: 'src/reports', to: 'src/util' }],
  };
}
