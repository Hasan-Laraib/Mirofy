// Row 6.108. Autorun lines attributed to the commit that wrote them, and the
// autorun reader opt-in for the scan.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { autorunForRepository } from '../../explain/src/autorun-repo.mjs';
import { parseBlamePorcelain } from '../../explain/src/git-history.mjs';
import { ADAPTERS, CONFIG_ADAPTERS, scanRepository } from '../../scanner/src/scan-repository.mjs';
import { readAutorun } from '../../scanner/src/adapters/autorun.mjs';
import { deriveFromGraph } from '../../model/src/derive.mjs';
import { AUTORUN_FILES, isolatedGitEnv, makeAutorunFixture, writeFiles } from './helpers/autorun-fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCAN = path.join(ROOT, 'packages', 'scanner', 'bin', 'scan.mjs');
const MIROFY = path.join(ROOT, 'packages', 'core', 'bin', 'mirofy.mjs');

let tmp;
let fixture;
const saved = {};

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-autorun-attr-'));
  const set = isolatedGitEnv(tmp);
  for (const key of Object.keys(set)) saved[key] = process.env[key];
  Object.assign(process.env, set);
  fixture = makeAutorunFixture(tmp);
});

after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const find = (report, object, file, line) => report.entries.find((e) => e.object === object && e.path === file
  && (line === undefined || e.line === line));

test('[6.108] each cited line is attributed to its commit, author, date and summary by git blame, and an uncommitted line says not committed', async () => {
  const { dir, refs } = fixture;
  const { report, warnings } = await autorunForRepository(dir);
  assert.deepEqual(warnings, []);
  assert.equal(report.revision, refs.ci);
  assert.equal(report.attribution.status, 'blamed');
  const event = find(report, 'trigger:workflow-event', '.github/workflows/pr.yml', 3);
  assert.deepEqual(event.attribution, {
    commit: refs.ci, author: 'Grace Hopper', date: '2026-02-10', summary: 'ci: run checks on pull_request_target',
  });
  assert.equal(event.cite, `.github/workflows/pr.yml:3@${refs.ci}`);
  const pre = find(report, 'trigger:package-lifecycle', 'package.json', 5);
  assert.equal(pre.attribution.author, 'Ada Lovelace');
  assert.equal(pre.attribution.date, '2026-01-05');
  assert.equal(pre.attribution.commit, refs.first);
  assert.equal(pre.cite, 'package.json:5@working-tree');
  const post = find(report, 'trigger:package-lifecycle', 'package.json', 6);
  assert.deepEqual(post.attribution, { commit: null, notCommitted: true });
  assert.ok(!/(ada|grace)@/.test(JSON.stringify(report)), 'no author e-mail address in the report');
  assert.ok(!JSON.stringify(report.entries.map((e) => e.attribution)).includes('@'), 'no e-mail address in any attribution');

  const porcelain = [
    `${'a'.repeat(40)} 1 1 2`,
    'author Grace Hopper',
    'author-mail <grace@example.invalid>',
    'author-time 1770780600',
    'author-tz -0500',
    'committer Someone',
    'committer-time 1',
    'committer-tz +0000',
    'summary ci: first',
    'filename f.txt',
    '\tone',
    `${'a'.repeat(40)} 2 2`,
    '\ttwo',
    `${'0'.repeat(40)} 3 3 1`,
    'author Not Committed Yet',
    'author-time 1790000000',
    'author-tz +0000',
    'summary Version of f.txt from f.txt',
    'filename f.txt',
    '\tthree',
    '',
  ].join('\n');
  const parsed = parseBlamePorcelain(porcelain);
  const grace = { commit: 'a'.repeat(40), author: 'Grace Hopper', date: '2026-02-10', summary: 'ci: first' };
  assert.deepEqual([...parsed.entries()], [[1, grace], [2, grace], [3, { commit: null, notCommitted: true }]]);

  const again = await autorunForRepository(dir);
  assert.equal(JSON.stringify(again.report), JSON.stringify(report));
});

test('[6.108] attribution is skipped with --no-blame, said once outside a git repository, and said once for an untracked file', async () => {
  const { dir } = fixture;
  const { report } = await autorunForRepository(dir);
  const husky = report.entries.filter((e) => e.path === '.husky/pre-commit');
  assert.ok(husky.length > 0);
  for (const entry of husky) assert.equal(entry.attribution, null);
  assert.deepEqual(report.attribution.untracked, ['.husky/pre-commit']);

  const skipped = await autorunForRepository(dir, { blame: false });
  assert.equal(skipped.report.attribution.status, 'skipped');
  assert.ok(skipped.report.entries.length > 0);
  for (const entry of skipped.report.entries) assert.equal(entry.attribution, null);

  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  writeFiles(plain, AUTORUN_FILES);
  const bare = await autorunForRepository(plain);
  assert.equal(bare.report.revision, null);
  assert.equal(bare.report.attribution.status, 'no-history');
  assert.equal(find(bare.report, 'trigger:package-lifecycle', 'package.json', 5).cite, 'package.json:5');
  assert.equal(bare.warnings.length, 1);
  assert.match(bare.warnings[0], /not a git repository/);
});

test('[6.108] scanRepository adds autorun only when asked: the default scan, its graph and its coverage are byte-identical', async () => {
  assert.deepEqual(ADAPTERS.map((a) => a.id), ['workspace', 'imports', 'python', 'go', 'java', 'rust', 'kotlin',
    'cpp', 'csharp', 'php', 'ruby', 'routes', 'compose']);
  const { dir, refs } = fixture;
  const plain = await scanRepository({ repoRoot: dir, revision: refs.ci });
  assert.equal(plain.autorun, null);
  const plainJson = plain.graph.toJSON();
  assert.ok(!plainJson.facts.some((f) => f.adapter === 'autorun'));
  assert.ok(!plainJson.gaps.some((g) => g.adapter === 'autorun'));
  assert.ok(!('autorun' in plain.inventories));

  const asked = await scanRepository({ repoRoot: dir, revision: refs.ci, autorun: true });
  const askedJson = asked.graph.toJSON();
  assert.ok(askedJson.facts.some((f) => f.adapter === 'autorun'));
  assert.deepEqual(askedJson.facts.filter((f) => f.adapter !== 'autorun'), plainJson.facts);
  assert.deepEqual(askedJson.gaps.filter((g) => g.adapter !== 'autorun'), plainJson.gaps);
  assert.ok(asked.inventories.autorun.length > 0);
  assert.deepEqual(asked.autorun.entries, readAutorun(dir).entries);
  assert.ok(CONFIG_ADAPTERS.has('autorun'));
});

test('[6.108] scan --autorun writes the facts, the gaps and the autorun inventory into the evidence graph, and the derived model is unchanged', () => {
  const { dir } = fixture;
  const scan = (name, extra = []) => {
    const out = path.join(tmp, name);
    const run = spawnSync(process.execPath, [SCAN, dir, '--out', out, ...extra], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(fs.readFileSync(path.join(out, 'evidence-graph.json'), 'utf8'));
  };
  const flagless = scan('s-plain');
  const asked = scan('s-autorun', ['--autorun']);
  assert.ok(!('autorun' in flagless));
  assert.equal(asked.autorun.schemaVersion, 1);
  assert.deepEqual(asked.autorun.entries, readAutorun(dir).entries);
  assert.ok(asked.autorun.inventory.includes('.github/workflows/pr.yml'));
  assert.ok(asked.gaps.some((g) => g.adapter === 'autorun' && g.path === '.github/workflows/anchors.yml'));
  assert.deepEqual(deriveFromGraph(asked), deriveFromGraph(flagless));

  const ruled = path.join(tmp, 'ruled');
  fs.mkdirSync(ruled);
  writeFiles(ruled, { ...AUTORUN_FILES, 'architecture-rules.json': '{"rules": [{"kind": "no-new-autorun"}]}\n' });
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: ruled }).status, 0);
  const env = { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.invalid', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.invalid' };
  assert.equal(spawnSync('git', ['add', '-A'], { cwd: ruled, env }).status, 0);
  assert.equal(spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: ruled, env }).status, 0);
  const viaRule = path.join(tmp, 's-rule');
  const run = spawnSync(process.execPath, [SCAN, ruled, '--out', viaRule], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.ok('autorun' in JSON.parse(fs.readFileSync(path.join(viaRule, 'evidence-graph.json'), 'utf8')));

  const html = path.join(tmp, 'm.html');
  const mapped = spawnSync(process.execPath, [MIROFY, 'map', dir, html, '--out', path.join(tmp, 's-map'), '--quiet', '--autorun'],
    { encoding: 'utf8' });
  assert.equal(mapped.status, 0, mapped.stderr + mapped.stdout);
  const mapGraph = JSON.parse(fs.readFileSync(path.join(tmp, 's-map', 'evidence-graph.json'), 'utf8'));
  assert.ok('autorun' in mapGraph);
});
