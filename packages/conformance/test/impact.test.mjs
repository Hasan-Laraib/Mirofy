// Rows 6.50-6.53. `impact` -- what a change reaches by imports, every link
// cited, with the limits of that answer named.
//
// The fixture is a real repository with scripted, dated commits, so every
// depth, chain and line below is checked against a count done by hand here.
//
//   main     C1 (2026-02-01)  the system before the change
//   feature  C2 (2026-02-02)  the change:
//              M src/core/engine.js        (imported by server and b)
//              M src/cycle/a.js            (a <-> b is an import cycle)
//              M src/cli/main.js           (now imports core directly: breaks the cli-not-core rule)
//              D src/old/legacy.js         (src/web/extra.js still imports it)
//              R src/util/name.js -> src/util/label.js   (page.js updated)
//              M src/web/page.js
//              M README.md                 (read by no adapter)
//
// Import graph at the head (importer -> imported, line):
//   src/api/server.js:2  -> src/core/engine.js
//   src/api/routes.js:2  -> src/api/server.js
//   src/web/app.js:1     -> src/api/routes.js
//   src/cli/main.js:1    -> src/api/routes.js,  src/cli/main.js:2 -> src/core/engine.js
//   src/cycle/a.js:1     -> src/cycle/b.js,     src/cycle/b.js:1 -> src/cycle/a.js,  src/cycle/b.js:2 -> src/core/engine.js
//   test/engine.test.js:1 -> src/api/server.js
//   src/web/page.js:1    -> src/util/label.js
//   src/web/extra.js:1   -> ../old/legacy.js  (resolves to no file at the head)
//   src/dyn/loader.js:2  import('./' + name)  (computed: a gap)
//
// Reverse closure from the changed files, breadth first, frontiers in path order:
//   d1  src/api/server.js (via engine:2), src/cycle/b.js (via engine, b.js:2)
//   d2  src/api/routes.js (routes:2 -> server:2 -> engine), test/engine.test.js
//   d3  src/web/app.js    (app:1 -> routes:2 -> server:2 -> engine)
// At the base, the deleted legacy.js was imported by src/web/extra.js (d1).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { coreRoot } from '../src/render.mjs';
import { analyseImpact, globToRegExp, DEFAULT_TEST_PATTERNS } from '../../explain/src/impact.mjs';
import { impactForRepository } from '../../explain/src/impact-repo.mjs';
import { parseNameStatus } from '../../explain/src/git-history.mjs';
import { renderImpactMarkdown, renderImpactText } from '../../explain/src/impact-view.mjs';
import { handleMessage, TOOLS } from '../../mcp/src/server.mjs';

const CLI = path.join(coreRoot, 'bin', 'mirofy.mjs');
const NUL = String.fromCharCode(0);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-impact-'));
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

function write(repo, files) {
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(repo, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}
function commit(repo, message, date) {
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
}

const RULES = {
  rules: [
    { id: 'cli-not-core', kind: 'forbid-dependency', from: 'src/cli', to: 'src/core' },
    // No id: it is named by the id assert and SARIF derive from what it says.
    { kind: 'max-fan-out', select: 'src/misc', limit: 3 },
  ],
  acknowledgedGaps: [{ path: 'src/dyn/loader.js', reasonContains: 'computed import specifier',
    because: 'The loader picks a plugin by name at run time; reviewed, it never reaches src/cli or src/core.' }],
};

const repo = path.join(tmp, 'fixture');
fs.mkdirSync(repo);
git(repo, ['init', '-q']);
git(repo, ['checkout', '-q', '-b', 'main']);
write(repo, {
  'src/core/engine.js': 'export const run = () => 1;\n',
  'src/api/server.js': '// the server\nimport { run } from \'../core/engine.js\';\nexport const serve = () => run();\n',
  'src/api/routes.js': '// routes\nimport { serve } from \'./server.js\';\nexport const routes = [serve];\n',
  'src/web/app.js': 'import { routes } from \'../api/routes.js\';\nexport const app = routes;\n',
  'src/cli/main.js': 'import { routes } from \'../api/routes.js\';\nexport const main = routes;\n',
  'src/cycle/a.js': 'import { b } from \'./b.js\';\nexport const a = () => b;\n',
  'src/cycle/b.js': 'import { a } from \'./a.js\';\nimport { run } from \'../core/engine.js\';\nexport const b = () => [a, run];\n',
  'test/engine.test.js': 'import { serve } from \'../src/api/server.js\';\nserve();\n',
  'src/util/name.js': 'export const name = \'n\';\nexport const one = 1;\nexport const two = 2;\nexport const three = 3;\n',
  'src/web/page.js': 'import { name } from \'../util/name.js\';\nexport const page = name;\n',
  'src/old/legacy.js': 'export const legacy = true;\n',
  'src/web/extra.js': 'import { legacy } from \'../old/legacy.js\';\nexport const extra = legacy;\n',
  'src/dyn/loader.js': 'export async function load(name) {\n  return import(\'./\' + name);\n}\n',
  'src/misc/disk.js': 'import fs from \'node:fs\';\nexport const read = (file) => fs.readFileSync(file);\n',
  'README.md': '# fixture\n',
  'architecture-rules.json': `${JSON.stringify(RULES, null, 2)}\n`,
});
commit(repo, 'init', '2026-02-01T12:00:00Z');
const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();
git(repo, ['checkout', '-q', '-b', 'feature']);
write(repo, {
  'src/core/engine.js': 'export const run = () => 2;\n',
  'src/cycle/a.js': 'import { b } from \'./b.js\';\nexport const a = () => b();\n',
  'src/cli/main.js': 'import { routes } from \'../api/routes.js\';\nimport { run } from \'../core/engine.js\';\nexport const main = [routes, run];\n',
  'src/web/page.js': 'import { name } from \'../util/label.js\';\nexport const page = name;\n',
  'README.md': '# fixture\n\nchanged\n',
});
fs.rmSync(path.join(repo, 'src/old/legacy.js'));
git(repo, ['mv', 'src/util/name.js', 'src/util/label.js']);
commit(repo, 'the change', '2026-02-02T12:00:00Z');
const headSha = git(repo, ['rev-parse', 'HEAD']).trim();

const { report } = await impactForRepository(repo, { base: 'main' });
const reached = (file) => report.files.find((entry) => entry.path === file);
const runCli = (args, cwd = repo, input = undefined) => spawnSync(process.execPath, [CLI, 'impact', ...args],
  { cwd, encoding: 'utf8', env: GIT_ENV, ...(input === undefined ? {} : { input }) });

// ---------------------------------------------------------------------------
// 6.50 -- the change set and the closure
// ---------------------------------------------------------------------------

test('[6.50] the change set is read from git with renames and deletions recorded, against the merge-base', () => {
  assert.equal(report.range.mode, 'refs');
  assert.equal(report.range.mergeBase, baseSha);
  assert.equal(report.head.revision, headSha);
  const byPath = new Map(report.changed.map((entry) => [entry.path, entry]));
  assert.deepEqual([...byPath.keys()], ['README.md', 'src/cli/main.js', 'src/core/engine.js', 'src/cycle/a.js',
    'src/old/legacy.js', 'src/util/label.js', 'src/web/page.js']);
  assert.equal(byPath.get('src/old/legacy.js').status, 'deleted');
  assert.equal(byPath.get('src/util/label.js').status, 'renamed');
  assert.equal(byPath.get('src/util/label.js').from, 'src/util/name.js');
  assert.equal(byPath.get('src/core/engine.js').component, 'src/core');
  // Parsed from -z output, not from text a path could break.
  assert.deepEqual(parseNameStatus(['M', 'a b.js', 'R087', 'old.js', 'new.js', 'D', 'gone.js', ''].join(NUL)), [
    { status: 'modified', path: 'a b.js' },
    { status: 'renamed', path: 'new.js', from: 'old.js', similarity: 87 },
    { status: 'deleted', path: 'gone.js' },
  ]);
});

test('[6.50] the reverse closure has the depth and the cited chain of imports that leads to each file', () => {
  assert.deepEqual(report.files.map((file) => `${file.depth} ${file.path}`), [
    '1 src/api/server.js', '1 src/cycle/b.js', '2 src/api/routes.js', '2 test/engine.test.js', '3 src/web/app.js',
  ]);
  const app = reached('src/web/app.js');
  assert.equal(app.reaches, 'src/core/engine.js');
  assert.deepEqual(app.chain.map((edge) => edge.cite), [
    `src/web/app.js:1@${headSha}`, `src/api/routes.js:2@${headSha}`, `src/api/server.js:2@${headSha}`,
  ]);
  assert.deepEqual(app.chain.map((edge) => edge.to), ['src/api/routes.js', 'src/api/server.js', 'src/core/engine.js']);
  assert.equal(report.summary.maxDepth, 3);
  // Components: changed ones at depth 0, reached ones by the file walk, in depth order.
  assert.deepEqual(report.components.changed, ['src/cli', 'src/core', 'src/cycle', 'src/old', 'src/util', 'src/web']);
  assert.deepEqual(report.components.impacted.map((entry) => `${entry.depth} ${entry.id} ${entry.files}`), ['1 src/api 2', '2 test 1']);
});

test('[6.50] a deleted file is walked at the base, and an import still naming it is reported', () => {
  assert.deepEqual(report.removedReach.map((file) => `${file.depth} ${file.path} ${file.atHead}`), ['1 src/web/extra.js present']);
  assert.equal(report.removedReach[0].chain[0].cite, `src/web/extra.js:1@${baseSha}`);
  assert.deepEqual(report.danglingImports.map((entry) => `${entry.cite} ${entry.named}`), [`src/web/extra.js:1@${headSha} src/old/legacy.js`]);
  // The rename's old path is walked at the base too; its importer (page.js) is
  // part of the change, so it is not listed again.
  assert.ok(!report.removedReach.some((file) => file.path === 'src/web/page.js'));
});

// ---------------------------------------------------------------------------
// 6.51 -- tests, cycles and rules
// ---------------------------------------------------------------------------

test('[6.51] tests are the files matching the test patterns that import a changed file, stated as reachability, not coverage', () => {
  assert.deepEqual(report.tests.map((entry) => `${entry.depth} ${entry.path}`), ['2 test/engine.test.js']);
  assert.match(report.claim, /not coverage/);
  assert.ok(globToRegExp('**/*.test.*').test('test/engine.test.js'));
  assert.ok(globToRegExp('**/test/**').test('test/engine.test.js'));
  assert.ok(globToRegExp('**/*_test.go').test('pkg/a_test.go'));
  assert.ok(!globToRegExp('**/*.test.*').test('src/contest.js'));
  assert.deepEqual(report.testPatterns, [...DEFAULT_TEST_PATTERNS]);
});

test('[6.51] an import cycle through a changed file is reported with each link cited', () => {
  assert.equal(report.cycles.length, 1);
  assert.equal(report.cycles[0].through, 'src/cycle/a.js');
  assert.deepEqual(report.cycles[0].chain.map((edge) => edge.cite), [`src/cycle/a.js:1@${headSha}`, `src/cycle/b.js:1@${headSha}`]);
});

test('[6.51] rules that select a touched component are listed with their outcome at the base and the head', () => {
  assert.equal(report.rules.path, 'architecture-rules.json');
  const rule = report.rules.touched.find((entry) => entry.id === 'cli-not-core');
  assert.ok(rule, JSON.stringify(report.rules));
  assert.deepEqual(rule.selectsChanged, ['src/cli', 'src/core']);
  assert.equal(rule.base.outcome, 'pass');
  assert.equal(rule.head.outcome, 'fail');
  assert.equal(rule.outcomeChanged, true);
  assert.deepEqual(report.rules.untouched, ['max-fan-out:src/misc']);
});

// ---------------------------------------------------------------------------
// 6.52 -- gaps: what could make the answer short
// ---------------------------------------------------------------------------

test('[6.52] an unresolved or computed import is may-also-affect, never folded into the closure or dropped', () => {
  assert.deepEqual(report.mayAlsoAffect.map((entry) => entry.cite), [`src/dyn/loader.js:2@${headSha}`]);
  assert.ok(!report.files.some((file) => file.path === 'src/dyn/loader.js'));
  const kinds = report.gaps.map((gap) => gap.kind);
  assert.ok(kinds.includes('may-also-affect'), kinds.join(', '));
  const notAnalysed = report.gaps.find((gap) => gap.kind === 'not-analysed');
  assert.deepEqual(notAnalysed.paths, ['README.md']);
});

test('[6.89] a changed file with only a computed route path has no changed-file-gaps; a computed import specifier does', () => {
  const side = (scanGaps) => /** @type {import('../../explain/src/impact.mjs').ImpactSide} */ ({ state: { kind: /** @type {const} */ ('revision'), revision: 'h', label: 'h' }, files: ['src/a.js'], analysed: ['src/a.js'],
    dependencies: [], scanGaps, unresolved: [], componentOf: () => 'src', model: null });
  const changes = [{ status: 'modified', path: 'src/a.js' }];
  const kinds = (gaps) => analyseImpact({ changes, head: side(gaps) }).gaps.map((gap) => gap.kind);
  assert.ok(!kinds([{ path: 'src/a.js', reason: 'computed route path at line 3; the route cannot be known statically' }]).includes('changed-file-gaps'));
  assert.ok(kinds([{ path: 'src/a.js', reason: 'computed import specifier at line 3; the target cannot be known statically' }]).includes('changed-file-gaps'));
});

test('[6.52] --depth and --max-files stop the walk and say so', async () => {
  const shallow = (await impactForRepository(repo, { base: 'main', depth: 1, scanBase: false })).report;
  assert.deepEqual(shallow.files.map((file) => file.path), ['src/api/server.js', 'src/cycle/b.js']);
  const limit = shallow.gaps.find((gap) => gap.kind === 'depth-limit');
  // routes.js and engine.test.js import server.js; a.js is itself changed.
  assert.equal(limit.count, 2);
  // Without a base scan the deleted file's importers are unknown, and that is a gap too.
  assert.ok(shallow.gaps.some((gap) => gap.kind === 'deleted-without-base'));

  const capped = (await impactForRepository(repo, { base: 'main', maxFiles: 2, scanBase: false })).report;
  assert.equal(capped.files.length, 2);
  assert.ok(capped.gaps.some((gap) => gap.kind === 'truncated'));
});

test('[6.52] the pure analysis walks a Go package import to every file of the package, and names implicit languages', () => {
  const sha = 'a'.repeat(40);
  // pkg/x.go, pkg/y.go and the internal test pkg/y_test.go are package pkg;
  // pkg/ext_test.go is package pkg_test and imports pkg like any other importer.
  const clauses = new Map([
    ['pkg/x.go', { name: 'pkg', line: 1 }], ['pkg/y.go', { name: 'pkg', line: 2 }],
    ['pkg/y_test.go', { name: 'pkg', line: 1 }], ['pkg/ext_test.go', { name: 'pkg_test', line: 1 }],
    ['cmd/main.go', { name: 'main', line: 1 }],
  ]);
  const side = {
    state: { kind: /** @type {'revision'} */ ('revision'), revision: sha, label: sha },
    files: ['pkg/x.go', 'pkg/y.go', 'pkg/y_test.go', 'pkg/ext_test.go', 'cmd/main.go', 'svc/A.java'],
    analysed: ['pkg/x.go', 'pkg/y.go', 'pkg/y_test.go', 'pkg/ext_test.go', 'cmd/main.go', 'svc/A.java'],
    dependencies: [{ from: 'cmd/main.go', to: 'pkg/x.go', line: 3 }, { from: 'pkg/ext_test.go', to: 'pkg/x.go', line: 4 }],
    linkageOf: (file) => (file.endsWith('.go') ? 'package' : file.endsWith('.java') ? 'implicit' : 'file'),
    componentOf: (file) => file.split('/')[0],
    goPackageClause: (file) => clauses.get(file) ?? null,
  };
  const go = analyseImpact({ changes: [{ status: 'modified', path: 'pkg/y.go' }, { status: 'modified', path: 'svc/A.java' }], head: side });
  // Everything in pkg is depth 1: same-package files and the internal test by
  // their package clause, the external test and cmd by their import of pkg.
  assert.deepEqual(go.files.map((file) => `${file.depth} ${file.path} ${file.chain[0].cite}`), [
    `1 cmd/main.go cmd/main.go:3@${sha}`,
    `1 pkg/ext_test.go pkg/ext_test.go:4@${sha}`,
    `1 pkg/x.go pkg/x.go:1@${sha}`,
    `1 pkg/y_test.go pkg/y_test.go:1@${sha}`,
  ]);
  assert.equal(go.files[0].chain[0].viaPackageFile, 'pkg/x.go');
  assert.equal(go.files.find((file) => file.path === 'pkg/y_test.go').chain[0].samePackage, true);
  assert.deepEqual(go.tests.map((test) => test.path), ['pkg/ext_test.go', 'pkg/y_test.go']);
  assert.ok(go.gaps.some((gap) => gap.kind === 'implicit-dependencies' && gap.paths.includes('svc/A.java')));
  // A _test.go file is compiled into its own package's tests only.
  const testOnly = analyseImpact({ changes: [{ status: 'modified', path: 'pkg/y_test.go' }], head: side });
  assert.deepEqual(testOnly.files, []);
  // A package clause that cannot be read is a gap, never assumed membership.
  const unread = analyseImpact({ changes: [{ status: 'modified', path: 'pkg/y.go' }],
    head: { ...side, goPackageClause: (file) => (file === 'pkg/y_test.go' ? null : clauses.get(file) ?? null) } });
  assert.ok(!unread.files.some((file) => file.path === 'pkg/y_test.go'));
  assert.deepEqual(unread.gaps.find((gap) => gap.kind === 'same-package-unproven').paths, ['pkg/y_test.go']);
});

test('[6.52] repository text in the Markdown comment is quoted, so it cannot mention anyone or open HTML', () => {
  const sha = 'b'.repeat(40);
  const side = {
    state: { kind: /** @type {'revision'} */ ('revision'), revision: sha, label: sha },
    files: ['a/x.js', 'c/z.js', 'd/w.js'],
    analysed: ['a/x.js', 'c/z.js', 'd/w.js'],
    dependencies: [],
    unresolved: [
      { path: 'c/z.js', specifier: '@acme/a', line: 3, workspace: true },
      { path: 'd/w.js', specifier: '</details><img src=x onerror=alert(1)>', line: 1, workspace: false },
    ],
    componentOf: (file) => (file.startsWith('a/') ? '@acme/a' : file.split('/')[0]),
  };
  const report = analyseImpact({ changes: [{ status: 'modified', path: 'a/x.js' }], head: side });
  assert.deepEqual(report.mayAlsoAffect.map((entry) => entry.specifier), ['@acme/a', '</details><img src=x onerror=alert(1)>']);
  const markdown = renderImpactMarkdown(report);
  const prose = markdown.replace(/`[^`\n]*`/g, '');
  assert.doesNotMatch(prose, /@(?!\u200b)/, 'an @ outside a code span is a live mention');
  assert.doesNotMatch(prose, /<img/);
  // Inside a code span it is literal text; outside, every fold closes once.
  assert.equal(prose.split('</details>').length, prose.split('<details>').length);
  assert.match(markdown, /`@acme\/a`/);
});

// ---------------------------------------------------------------------------
// 6.53 -- the surfaces: --files, --staged, --working-tree, CLI and MCP
// ---------------------------------------------------------------------------

test('[6.53] --files, --staged and --working-tree choose the change set and the state that is scanned', async () => {
  const named = (await impactForRepository(repo, { files: ['src/api/routes.js', 'src/nope.js'] })).report;
  assert.deepEqual(named.files.map((file) => `${file.depth} ${file.path}`), ['1 src/cli/main.js', '1 src/web/app.js']);
  assert.deepEqual(named.gaps.find((gap) => gap.kind === 'not-in-state').paths, ['src/nope.js']);

  // Staged: an edit to server.js that imports util/label. The scan reads the
  // index, so an unstaged edit to app.js beside it changes nothing.
  const serverPath = path.join(repo, 'src/api/server.js');
  const appPath = path.join(repo, 'src/web/app.js');
  const serverBefore = fs.readFileSync(serverPath, 'utf8');
  const appBefore = fs.readFileSync(appPath, 'utf8');
  try {
    fs.writeFileSync(serverPath, `${serverBefore}import { name } from '../util/label.js';\n`);
    git(repo, ['add', 'src/api/server.js']);
    fs.writeFileSync(appPath, 'export const app = 1;\n');
    const staged = (await impactForRepository(repo, { staged: true })).report;
    assert.equal(staged.head.kind, 'index');
    assert.deepEqual(staged.changed.map((entry) => entry.path), ['src/api/server.js']);
    // app.js still imports routes in the index.
    assert.ok(staged.files.some((file) => file.path === 'src/web/app.js' && file.chain[0].cite === 'src/web/app.js:1@index'));
    assert.ok(staged.gaps.some((gap) => gap.kind === 'uncommitted-state'));

    // Working tree: the unstaged app.js edit and an untracked importer are the change now.
    fs.writeFileSync(path.join(repo, 'src/web/new.js'), 'import { app } from \'./app.js\';\nexport const fresh = app;\n');
    const worktree = (await impactForRepository(repo, { workingTree: true })).report;
    assert.equal(worktree.head.kind, 'working-tree');
    const changed = new Map(worktree.changed.map((entry) => [entry.path, entry]));
    assert.equal(changed.get('src/web/new.js').untracked, true);
    assert.ok(changed.has('src/web/app.js'));
    assert.ok(worktree.files.some((file) => file.path === 'src/web/new.js') === false, 'a changed file is not also listed as reached');
  } finally {
    git(repo, ['reset', '-q', '--hard']);
    fs.rmSync(path.join(repo, 'src/web/new.js'), { force: true });
  }
  assert.equal(fs.readFileSync(appPath, 'utf8'), appBefore);
});

test('[6.53] mirofy impact prints the closure in text, JSON and Markdown, deterministically, and exits 0', () => {
  const text = runCli(['--base', 'main']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /d3 {2}src\/web\/app[.]js {2}\[src\/web\]/);
  assert.match(text.stdout, /src\/web\/app[.]js:1 → src\/api\/routes[.]js:2 → src\/api\/server[.]js:2 → src\/core\/engine[.]js/);
  assert.match(text.stdout, /import reachability, not coverage/);
  assert.match(text.stdout, /cli-not-core \(forbid-dependency\): pass at the base -> fail at the head {2}OUTCOME CHANGED/);

  const json = runCli(['--base', 'main', '--json']);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).summary.reached, 5);
  assert.equal(runCli(['--base', 'main', '--json']).stdout, json.stdout);

  const markdown = runCli(['--base', 'main', '--format', 'markdown']);
  assert.equal(markdown.status, 0, markdown.stderr);
  assert.match(markdown.stdout, /^### Mirofy impact/);
  assert.match(markdown.stdout, /<details><summary>Files reached by imports \(5\)<\/summary>/);
  assert.equal(markdown.stdout.trim(), renderImpactMarkdown(JSON.parse(json.stdout)).trim());

  // The file list on stdin, NUL- or newline-separated, as git prints it.
  const piped = runCli(['--files', '-', '--json'], repo, `src/api/routes.js${NUL}`);
  assert.equal(piped.status, 0, piped.stderr);
  assert.deepEqual(JSON.parse(piped.stdout).changed.map((entry) => entry.path), ['src/api/routes.js']);
});

test('[6.53] mirofy impact refuses bad input with exit 2 and renders an offline page', () => {
  assert.equal(runCli(['--base', 'main', '--format', 'pdf']).status, 2);
  assert.equal(runCli(['--base', 'main', '--depth', '0']).status, 2);
  assert.equal(runCli(['--base', 'no-such-ref']).status, 2);
  assert.equal(runCli(['--staged', '--working-tree']).status, 2);
  assert.equal(runCli(['--base', 'main', '--files', 'a.js']).status, 2);
  assert.equal(runCli(['--no-such-flag']).status, 2);
  // No --base, and no origin/HEAD to read the default branch from: refused, not guessed.
  const noBase = runCli([]);
  assert.equal(noBase.status, 2);
  assert.match(noBase.stderr, /default branch is not known/);
  const notGit = path.join(tmp, 'not-a-repo');
  fs.mkdirSync(notGit, { recursive: true });
  const refused = runCli([notGit, '--files', 'a.js'], notGit);
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /git repository/);

  const out = path.join(tmp, 'html');
  // A CI checkout often keeps a token in the remote URL. The page cites the
  // repository, and must never carry the token with it.
  git(repo, ['remote', 'add', 'origin', 'https://ci-user:secret-token-123@github.com/example/fixture.git']);
  let page;
  try {
    page = runCli([repo, path.join(out, 'impact.html'), '--base', 'main', '--format', 'html', '--out', out]);
  } finally {
    git(repo, ['remote', 'remove', 'origin']);
  }
  assert.equal(page.status, 0, page.stderr);
  const html = fs.readFileSync(path.join(out, 'impact.html'), 'utf8');
  assert.doesNotMatch(html, /secret-token-123|ci-user/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'impact.architecture.json'), 'utf8')).meta.repository.url,
    'https://github.com/example/fixture');
  assert.match(html, /reached · depth 1/);
  const document = JSON.parse(fs.readFileSync(path.join(out, 'impact.architecture.json'), 'utf8'));
  assert.ok(document.components.some((component) => component.tag === 'changed'));
  const check = spawnSync(process.execPath, [CLI, 'check', path.join(out, 'impact.html')], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  // Written to its default places inside the repository, what impact wrote
  // is never part of the next working-tree change set.
  const inside = runCli(['--base', 'main', '--format', 'html']);
  assert.equal(inside.status, 0, inside.stderr);
  assert.ok(fs.existsSync(path.join(repo, 'impact.html')) && fs.existsSync(path.join(repo, 'scan', 'impact.json')));
  try {
    const worktree = runCli(['--working-tree', '--json']);
    assert.equal(worktree.status, 0, worktree.stderr);
    assert.deepEqual(JSON.parse(worktree.stdout).changed, []);
  } finally {
    fs.rmSync(path.join(repo, 'impact.html'), { force: true });
    fs.rmSync(path.join(repo, 'scan'), { recursive: true, force: true });
  }
});

test('[6.53] change_impact over MCP answers asynchronously, and says so when it has no repository', async () => {
  const tool = TOOLS.find((entry) => entry.name === 'change_impact');
  assert.ok(tool);
  assert.match(tool.description, /not breakage/);
  const message = { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'change_impact', arguments: { base: 'main', top: 5 } } };
  const missing = handleMessage(message, { model: { components: [] }, graph: null });
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /no access to the repository/);

  /** @type {any} */
  let asked = null;
  const answer = await handleMessage(message, { model: { components: [] }, graph: null,
    impactFor: async (options) => { asked = options; return report; } });
  assert.equal(answer.id, 4);
  assert.equal(answer.result.isError, false);
  assert.equal(answer.result.content[0].text, renderImpactText(report, { top: 5 }));
  // Bounded by default over MCP.
  assert.equal(asked.maxFiles, 2000);
  assert.equal(asked.base, 'main');

  const empty = await handleMessage({ ...message, params: { name: 'change_impact', arguments: { files: [] } } },
    { model: { components: [] }, graph: null, impactFor: async () => report });
  assert.equal(empty.result.isError, true);
  const failing = await handleMessage(message, { model: { components: [] }, graph: null,
    impactFor: async () => { throw new Error('"no-such-ref" names no commit in this repository'); } });
  assert.equal(failing.result.isError, true);
  assert.match(failing.result.content[0].text, /names no commit/);
});
