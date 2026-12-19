// Rows 6.40-6.42. The pull-request walkthrough, drawn on the diagram.
//
// Drift (row 6.17) lists changed facts. This draws them: the base and head
// models merged into one diagram, every component and relationship added,
// removed, changed or unchanged, and every state citing the evidence that
// caused it at the revision it came from.
//
// What it refuses to do is the point, as it is for drift:
//
//   * identity is never guessed. A component renamed in place is a removal and
//     an addition; when both cite the same file that is a recorded Gap, never
//     a claimed rename.
//   * a mark is never colour alone: a glyph, a line style, and the state in
//     the accessible name.
//   * the static SVG for a pull-request comment runs nothing and fetches
//     nothing, so an image proxy will serve it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { repositoryDelta, selectDrawn, deltaMermaid, MERMAID_COLOURS, withoutCredentials } from '../../explain/src/repo-delta.mjs';
import { prReport, deltaSection, PR_REPORT_MARKER } from '../../explain/src/pr-report.mjs';
import { evidenceDrift } from '../../explain/src/drift.mjs';
import { originRemote, originWebUrl } from '../../evidence/src/origin.mjs';
import { DELTA_TOKENS, DELTA_MARK_CSS, assertCamoSafe, annotateDeltaSvg } from '../../core/delta/repository-delta-view.mjs';
import { SUPPORTED_LOCALES, catalogKeys, translateMessage } from '../../core/renderers/shared/i18n.mjs';
import { resolveTokens } from '../../viewer/src/tokens/tokens.mjs';
import { contrastRatio, compositeOver } from '../src/color-science.mjs';
import { PRESETS, THEMES, canvasSamples } from '../src/palette-audit.mjs';
import { repoRoot } from '../src/render.mjs';
import { deltaFixtureRepo } from './helpers/delta-fixture.mjs';

const cli = path.join(repoRoot, 'packages/core/bin/mirofy.mjs');
const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

const component = (id, kind, label, files, extra = {}) => ({
  id, kind, labels: [label], authoredId: false,
  sources: files.map((file) => ({ path: file })),
  evidenceRefs: files.map((file) => ({ path: file })),
  ...extra,
});
const relationship = (from, to, refs) => ({
  id: `derived-${from}-${to}`, kind: 'relationship', from, to, labels: ['imports'],
  evidenceRefs: refs.map(([file, line]) => ({ path: file, lines: [line, line] })),
  metadata: { importCount: refs.length },
});

const baseModel = {
  components: [
    component('src/api', 'module', 'api', ['src/api/index.mjs']),
    component('src/store', 'module', 'store', ['src/store/repo.mjs']),
    component('src/legacy', 'module', 'legacy', ['src/legacy/old.mjs']),
    component('src/web', 'module', 'web', ['src/web/app.mjs']),
    component('', 'module', 'checkout-one', ['index.mjs'], { metadata: { repositoryRoot: true } }),
  ],
  relationships: [
    relationship('src/api', 'src/store', [['src/api/index.mjs', 3]]),
    relationship('src/legacy', 'src/store', [['src/legacy/old.mjs', 1]]),
    relationship('src/web', 'src/api', [['src/web/app.mjs', 2]]),
  ],
};
const headModel = {
  components: [
    component('src/api', 'module', 'api', ['src/api/index.mjs']),
    component('src/store', 'module', 'storage', ['src/store/repo.mjs']),
    component('src/cli', 'module', 'cli', ['src/cli/main.mjs']),
    component('src/web', 'module', 'web', ['src/web/app.mjs']),
    component('', 'module', 'checkout-two', ['index.mjs'], { metadata: { repositoryRoot: true } }),
  ],
  relationships: [
    // Same file, a different line: cited, never reported as a change.
    relationship('src/api', 'src/store', [['src/api/index.mjs', 9]]),
    relationship('src/cli', 'src/api', [['src/cli/main.mjs', 1]]),
    // A second file now imports the same target: the evidence changed.
    relationship('src/web', 'src/api', [['src/web/app.mjs', 2], ['src/web/routes.mjs', 4]]),
  ],
};
const compute = () => repositoryDelta(
  { model: baseModel, revision: BASE, gaps: 0 },
  { model: headModel, revision: HEAD, gaps: 0 },
  { repository: 'https://github.com/example/shop' },
);
const find = (list, id) => list.find((entry) => entry.id === id);

test('[6.40] every component and relationship is added, removed, changed or unchanged, citing the side it came from', () => {
  const delta = compute();
  assert.equal(find(delta.components, 'src/cli').status, 'added');
  assert.equal(find(delta.components, 'src/legacy').status, 'removed');
  assert.equal(find(delta.components, 'src/api').status, 'unchanged');
  const store = find(delta.components, 'src/store');
  assert.equal(store.status, 'changed');
  assert.deepEqual(store.changes, [{ field: 'label', base: 'store', head: 'storage' }]);

  // An addition cites the head, a removal the base, each at its revision.
  const added = find(delta.components, 'src/cli');
  assert.equal(added.base, null);
  assert.deepEqual(added.head.evidence.map((c) => [c.side, c.revision, c.ref]), [['head', HEAD, `src/cli/main.mjs@${HEAD.slice(0, 12)}`]]);
  const removed = find(delta.relationships, 'src/legacy -> src/store');
  assert.equal(removed.status, 'removed');
  assert.equal(removed.head, null);
  assert.deepEqual(removed.base.evidence.map((c) => c.ref), [`src/legacy/old.mjs:1@${BASE.slice(0, 12)}`]);

  // A moved line is cited on each side and is not a change.
  const moved = find(delta.relationships, 'src/api -> src/store');
  assert.equal(moved.status, 'unchanged');
  assert.equal(moved.base.evidence[0].line, 3);
  assert.equal(moved.head.evidence[0].line, 9);

  const changed = find(delta.relationships, 'src/web -> src/api');
  assert.equal(changed.status, 'changed');
  assert.deepEqual(changed.changes, [{ field: 'evidence', added: ['src/web/routes.mjs'], removed: [] }]);
  assert.equal(changed.head.imports, 2);

  assert.deepEqual(delta.summary.components, { added: 1, removed: 1, changed: 1, unchanged: 3 });
  assert.deepEqual(delta.summary.relationships, { added: 1, removed: 1, changed: 1, unchanged: 1 });
});

test('[6.40] the repository-root module is not changed by the checkout directory name it is labelled with', () => {
  assert.equal(find(compute().components, '').status, 'unchanged');
});

test('[6.40] a rename is never guessed: removal plus addition, and a gap when they share evidence', () => {
  const base = { components: [component('@shop/billing', 'package', 'billing', ['packages/billing/package.json'])], relationships: [] };
  const head = { components: [component('@shop/payments', 'package', 'payments', ['packages/billing/package.json'])], relationships: [] };
  const delta = repositoryDelta({ model: base, revision: BASE }, { model: head, revision: HEAD });
  assert.deepEqual(delta.components.map((entry) => [entry.id, entry.status]), [['@shop/billing', 'removed'], ['@shop/payments', 'added']]);
  const gap = delta.gaps.find((entry) => entry.code === 'delta/unmatched-identity');
  assert.ok(gap, 'a removal and an addition citing one file must be recorded');
  assert.deepEqual(gap.ids, ['@shop/billing', '@shop/payments']);
  assert.match(gap.message, /does not claim a rename/);
  assert.doesNotMatch(JSON.stringify(delta), /"renamed"|"status":"renamed"/);
});

test('[6.40] a change of modelling granularity and unread files are recorded as gaps', () => {
  const base = { components: [component('src/a', 'module', 'a', ['src/a/x.mjs'])], relationships: [] };
  const head = { components: [component('@x/a', 'package', 'a', ['packages/a/package.json'])], relationships: [] };
  const delta = repositoryDelta({ model: base, revision: BASE, gaps: 2 }, { model: head, revision: HEAD, gaps: 0 });
  assert.ok(delta.gaps.some((gap) => gap.code === 'delta/granularity-changed'));
  assert.ok(delta.gaps.some((gap) => gap.code === 'delta/unread-files'));
});

test('[6.40] unread files are a gap for a lost relationship and for evidence lost, not only for components', () => {
  const pair = [component('src/a', 'module', 'a', ['src/a/x.mjs']), component('src/b', 'module', 'b', ['src/b/y.mjs'])];
  // Only an edge disappears: one unreadable importing file is enough for that.
  const lostEdge = repositoryDelta(
    { model: { components: pair, relationships: [relationship('src/a', 'src/b', [['src/a/x.mjs', 1]])] }, revision: BASE, gaps: 0 },
    { model: { components: pair, relationships: [] }, revision: HEAD, gaps: 1 },
  );
  const gap = lostEdge.gaps.find((entry) => entry.code === 'delta/unread-files');
  assert.ok(gap, 'a relationship removed while a scan had unread files must be a gap');
  assert.deepEqual(gap.ids, ['src/a -> src/b']);
  assert.match(gap.message, /1 gap\(s\)/);
  // An edge that keeps its endpoints but loses a cited file.
  const lostFile = repositoryDelta(
    { model: { components: pair, relationships: [relationship('src/a', 'src/b', [['src/a/x.mjs', 1], ['src/a/z.mjs', 2]])] }, revision: BASE, gaps: 0 },
    { model: { components: pair, relationships: [relationship('src/a', 'src/b', [['src/a/x.mjs', 1]])] }, revision: HEAD, gaps: 1 },
  );
  assert.deepEqual(lostFile.gaps.find((entry) => entry.code === 'delta/unread-files')?.ids, ['src/a -> src/b']);
  // Evidence only gained, with unread files: nothing could have been hidden.
  const gained = repositoryDelta(
    { model: { components: pair, relationships: [relationship('src/a', 'src/b', [['src/a/x.mjs', 1]])] }, revision: BASE, gaps: 1 },
    { model: { components: pair, relationships: [relationship('src/a', 'src/b', [['src/a/x.mjs', 1], ['src/a/z.mjs', 2]])] }, revision: HEAD, gaps: 1 },
  );
  assert.ok(!gained.gaps.some((entry) => entry.code === 'delta/unread-files'));
});

test('[6.40] a side whose model drew nothing is a gap, not a claim that everything was removed', () => {
  // Two workspace packages, a -> b; the head deletes b, and a repository with
  // one package left is modelled by module, of which it has none to draw.
  const base = {
    components: [component('@x/a', 'package', 'a', ['packages/a/package.json']), component('@x/b', 'package', 'b', ['packages/b/package.json'])],
    relationships: [relationship('@x/a', '@x/b', [['packages/a/package.json', 5]])],
  };
  const delta = repositoryDelta({ model: base, revision: BASE }, { model: { components: [], relationships: [] }, revision: HEAD });
  const gap = delta.gaps.find((entry) => entry.code === 'delta/side-empty');
  assert.ok(gap, JSON.stringify(delta.gaps));
  assert.match(gap.message, /The head model has no components/);
  const reverse = repositoryDelta({ model: { components: [], relationships: [] }, revision: BASE }, { model: base, revision: HEAD });
  assert.match(reverse.gaps.find((entry) => entry.code === 'delta/side-empty')?.message ?? '', /The base model has no components/);
  const neither = repositoryDelta({ model: { components: [], relationships: [] } }, { model: { components: [], relationships: [] } });
  assert.deepEqual(neither.gaps, []);
});

test('[6.40] a duplicate relationship is a gap, compared once', () => {
  const pair = [component('src/a', 'module', 'a', ['src/a/x.mjs']), component('src/b', 'module', 'b', ['src/b/y.mjs'])];
  const edge = relationship('src/a', 'src/b', [['src/a/x.mjs', 1]]);
  const delta = repositoryDelta(
    { model: { components: pair, relationships: [edge, edge] }, revision: BASE },
    { model: { components: pair, relationships: [edge] }, revision: HEAD },
  );
  const gap = delta.gaps.find((entry) => entry.code === 'delta/duplicate-id');
  assert.ok(gap);
  assert.match(gap.message, /The base model holds 1 duplicate relationship endpoint pair/);
  assert.equal(delta.relationships.length, 1);
});

test('[6.40] credentials in a remote URL never reach the delta', () => {
  assert.equal(withoutCredentials('https://user:tok@github.com/example/shop.git'), 'https://github.com/example/shop.git');
  assert.equal(withoutCredentials('https://x-access-token:ghs_secret@github.com/example/shop'), 'https://github.com/example/shop');
  assert.equal(withoutCredentials('ssh://git:pw@github.com/example/shop.git'), 'ssh://git@github.com/example/shop.git');
  assert.equal(withoutCredentials('git@github.com:example/shop.git'), 'git@github.com:example/shop.git');
  assert.equal(withoutCredentials('deploy-token@gitlab.com:example/shop.git'), 'gitlab.com:example/shop.git');
  assert.equal(withoutCredentials('a:b@c@host/x'), null);
  const delta = repositoryDelta({ model: baseModel, revision: BASE }, { model: headModel, revision: HEAD },
    { repository: 'https://user:tok@github.com/example/shop' });
  assert.equal(delta.repository, 'https://github.com/example/shop');
});

test('[6.40] every command reads the origin through one credential-free reader', () => {
  // class, erd, hotspots, impact, delta and layout cite the repository through
  // evidence/src/origin.mjs, so a token in a CI remote reaches none of them.
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-origin-'));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  try {
    git('init', '-q');
    assert.equal(originRemote(repo), null, 'no origin is null, never a guess');
    assert.equal(originWebUrl(repo), null);
    const cases = [
      ['https://ci-user:secret-token-123@github.com/example/shop.git', 'https://github.com/example/shop.git', 'https://github.com/example/shop'],
      ['ssh://git:pw@github.com/example/shop.git', 'ssh://git@github.com/example/shop.git', 'https://github.com/example/shop'],
      ['git@github.com:example/shop.git', 'git@github.com:example/shop.git', 'https://github.com/example/shop'],
      ['deploy-token@gitlab.com:example/shop.git', 'gitlab.com:example/shop.git', null],
    ];
    let first = true;
    for (const [remote, safe, web] of cases) {
      git('remote', first ? 'add' : 'set-url', 'origin', remote);
      first = false;
      assert.equal(originRemote(repo), safe, remote);
      assert.equal(originWebUrl(repo), web, remote);
    }
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('[6.40] the delta is deterministic and independent of input order', () => {
  const shuffled = {
    components: [...headModel.components].reverse(),
    relationships: [...headModel.relationships].reverse(),
  };
  const once = JSON.stringify(compute());
  const again = JSON.stringify(repositoryDelta(
    { model: { components: [...baseModel.components].reverse(), relationships: [...baseModel.relationships].reverse() }, revision: BASE, gaps: 0 },
    { model: shuffled, revision: HEAD, gaps: 0 },
    { repository: 'https://github.com/example/shop' },
  ));
  assert.equal(again, once);
  const ids = compute().components.map((entry) => entry.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
});

test('[6.40] a change the drawing budget cannot hold is named as omitted, never dropped', () => {
  const drawn = selectDrawn(compute(), { budget: 2 });
  assert.equal(drawn.nodes.length, 2);
  const omitted = drawn.omitted.map((entry) => entry.id);
  // Changes come first, in id order: cli and legacy are drawn, store is not.
  assert.deepEqual(drawn.nodes.map((entry) => entry.id), ['src/cli', 'src/legacy']);
  assert.ok(omitted.includes('src/store'));
  assert.ok(omitted.includes('src/web -> src/api'));
});

// ---- the CLI, end to end, on a real two-commit repository --------------------

const fixtureRepo = deltaFixtureRepo;

const runCli = (args, cwd) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });

test('[6.40] mirofy delta draws two revisions of a real repository, citing each at its commit', () => {
  const { dir, repo } = fixtureRepo();
  try {
    const out = path.join(dir, 'out');
    const ran = runCli(['delta', '--base', 'HEAD~1', '--head', 'HEAD', '--repo', repo, '--out-dir', out], dir);
    assert.equal(ran.status, 0, ran.stderr + ran.stdout);
    for (const file of ['architecture-delta.json', 'architecture-delta.md', 'architecture-delta.html',
      'architecture-delta.light.svg', 'architecture-delta.dark.svg']) {
      assert.ok(fs.existsSync(path.join(out, file)), `${file} was not written`);
    }
    const delta = JSON.parse(fs.readFileSync(path.join(out, 'architecture-delta.json'), 'utf8'));
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    const base = execFileSync('git', ['rev-parse', 'HEAD~1'], { cwd: repo, encoding: 'utf8' }).trim();
    assert.equal(delta.base.revision, base);
    assert.equal(delta.head.revision, head);
    assert.equal(find(delta.components, 'src/cli').status, 'added');
    assert.equal(find(delta.components, 'src/legacy').status, 'removed');
    assert.equal(find(delta.relationships, 'src/web -> src/api').status, 'changed');
    assert.match(find(delta.relationships, 'src/legacy -> src/store').base.evidence[0].ref, new RegExp(`^src/legacy/old\\.mjs:1@${base.slice(0, 12)}$`));
    // The worktrees it checked out are gone again.
    const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: repo, encoding: 'utf8' }).trim().split('\n');
    assert.equal(worktrees.length, 1, worktrees.join('\n'));

    // The same inputs give the same bytes.
    const again = path.join(dir, 'again');
    assert.equal(runCli(['delta', '--base', 'HEAD~1', '--head', 'HEAD', '--repo', repo, '--out-dir', again], dir).status, 0);
    for (const file of ['architecture-delta.json', 'architecture-delta.html', 'architecture-delta.light.svg']) {
      assert.equal(fs.readFileSync(path.join(again, file), 'utf8'), fs.readFileSync(path.join(out, file), 'utf8'), `${file} differs between runs`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.40] mirofy delta writes no credential from the origin URL, https or scp-style', () => {
  const { dir, repo } = fixtureRepo();
  try {
    /** @type {Array<{remote: string, secret: RegExp, name: string}>} */
    const remotes = [
      { remote: 'https://someone:tok_s3cret@github.com/example/shop.git', secret: /tok_s3cret|someone/, name: 'https' },
      { remote: 'deploytoken_s3cret@gitlab.com:example/shop.git', secret: /deploytoken_s3cret/, name: 'scp' },
    ];
    for (const { remote, secret, name } of remotes) {
      spawnSync('git', ['remote', 'remove', 'origin'], { cwd: repo });
      execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: repo });
      const out = path.join(dir, `out-${name}`);
      const ran = runCli(['delta', '--base', 'HEAD~1', '--head', 'HEAD', '--repo', repo, '--out-dir', out], dir);
      assert.equal(ran.status, 0, ran.stderr + ran.stdout);
      assert.doesNotMatch(ran.stdout + ran.stderr, secret);
      for (const file of fs.readdirSync(out)) {
        assert.doesNotMatch(fs.readFileSync(path.join(out, file), 'utf8'), secret, `${file} carries a credential from ${remote}`);
      }
    }
    // The flag is cleaned the same way as the configured remote.
    const flagged = runCli(['delta', '--base', 'HEAD~1', '--head', 'HEAD', '--repo', repo, '--format', 'json',
      '--repo-url', 'https://u:flag_s3cret@github.com/example/shop', '--out', path.join(dir, 'flag.json')], dir);
    assert.equal(flagged.status, 0, flagged.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'flag.json'), 'utf8')).repository, 'https://github.com/example/shop');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.40] mirofy delta reads a scan directory without writing into it', () => {
  const { dir, repo } = fixtureRepo();
  try {
    const scanner = path.join(repoRoot, 'packages/scanner/bin/scan.mjs');
    const scan = path.join(dir, 'scan');
    const made = spawnSync(process.execPath, [scanner, '--out', scan, '--root', repo], { cwd: repo, encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    const before = fs.readdirSync(scan).sort();
    assert.ok(!before.includes('model.json'), before.join(','));
    const ran = runCli(['delta', '--base-scan', scan, '--head-scan', scan, '--format', 'json', '--out', path.join(dir, 'd.json')], dir);
    assert.equal(ran.status, 0, ran.stderr + ran.stdout);
    assert.deepEqual(fs.readdirSync(scan).sort(), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.40] mirofy delta exits 2 on a usage error and 1 on a revision it cannot read', () => {
  const { dir, repo } = fixtureRepo();
  try {
    assert.equal(runCli(['delta', '--base', 'HEAD~1'], repo).status, 2);
    assert.equal(runCli(['delta', '--base', 'HEAD~1', '--head', 'HEAD', '--format', 'png'], repo).status, 2);
    assert.equal(runCli(['delta', '--base', 'HEAD', '--head', 'HEAD', '--base-scan', 'x'], repo).status, 2);
    const missing = runCli(['delta', '--base', 'no-such-ref', '--head', 'HEAD', '--out', path.join(dir, 'x.json'), '--format', 'json'], repo);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /no-such-ref is not a commit/);
    const unchanged = runCli(['delta', '--base', 'HEAD', '--head', 'HEAD', '--format', 'json', '--out', path.join(dir, 'same.json')], repo);
    assert.equal(unchanged.status, 0, 'a delta that finds nothing is still a delta');
    const same = JSON.parse(fs.readFileSync(path.join(dir, 'same.json'), 'utf8'));
    assert.equal(same.summary.components.added + same.summary.components.removed + same.summary.components.changed, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.40] mirofy delta asked for one picture with nothing to draw exits 1 and writes no empty file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-delta-empty-'));
  try {
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, 'README.md'), '# nothing to read\n');
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo, stdio: 'ignore' });
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'empty');
    const scan = path.join(dir, 'scan');
    const scanner = path.join(repoRoot, 'packages/scanner/bin/scan.mjs');
    const made = spawnSync(process.execPath, [scanner, '--out', scan, '--root', repo], { cwd: repo, encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    // A named picture of nothing is not a success: `map` and `hotspots` refuse
    // the same way, and a script that went on to publish the file would find
    // none there.
    for (const format of ['html', 'svg']) {
      const target = path.join(dir, `delta.${format}`);
      const ran = runCli(['delta', '--base-scan', scan, '--head-scan', scan, '--format', format, '--out', target], dir);
      assert.equal(ran.status, 1, `--format ${format}: ${ran.stderr}${ran.stdout}`);
      assert.match(ran.stderr, /nothing to draw/);
      assert.match(ran.stderr, /--format json|--format markdown/, 'the message names what can still be written');
      assert.ok(!fs.existsSync(target), `--format ${format} left a file behind`);
    }
    // --out-dir is the action's call, and asks for everything there is: the
    // text is the answer and is kept, and the run still succeeds.
    const out = path.join(dir, 'out');
    const all = runCli(['delta', '--base-scan', scan, '--head-scan', scan, '--out-dir', out], dir);
    assert.equal(all.status, 0, all.stderr + all.stdout);
    assert.match(all.stdout, /nothing to draw/);
    assert.deepEqual(fs.readdirSync(out).sort(), ['architecture-delta.json', 'architecture-delta.md']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.40] mirofy delta whose scan is interrupted exits as interrupted, after cleaning up', { skip: process.platform === 'win32' && 'POSIX signals' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-delta-signal-'));
  try {
    const { dir: fixtureDir, repo } = fixtureRepo();
    try {
      // The scan child dies of the signal a Ctrl-C sends the whole process
      // group; the parent is spared here so the test observes how it reacts.
      const preload = path.join(dir, 'interrupt-scan.mjs');
      fs.writeFileSync(preload, "if (/scan\\.mjs$/.test(process.argv[1] ?? '')) process.kill(process.pid, process.env.MIROFY_TEST_SIGNAL);\n");
      const tmp = path.join(dir, 'tmp');
      fs.mkdirSync(tmp);
      for (const { signal, code } of [{ signal: 'SIGINT', code: 130 }, { signal: 'SIGTERM', code: 143 }]) {
        const ran = spawnSync(process.execPath, [cli, 'delta', '--base', 'HEAD~1', '--head', 'HEAD', '--repo', repo,
          '--format', 'json', '--out', path.join(dir, 'd.json')], {
          cwd: dir, encoding: 'utf8',
          env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, MIROFY_TEST_SIGNAL: signal, TMPDIR: tmp },
        });
        assert.equal(ran.status, code, `${signal}: ${ran.stderr}${ran.stdout}`);
        assert.match(ran.stderr, new RegExp(`interrupted \\(${signal}\\)`));
        assert.doesNotMatch(ran.stderr, /scanning .* failed/);
        assert.ok(!fs.existsSync(path.join(dir, 'd.json')));
        assert.deepEqual(fs.readdirSync(tmp), [], 'the scratch directory was left behind');
        const worktrees = execFileSync('git', ['worktree', 'list'], { cwd: repo, encoding: 'utf8' }).trim().split('\n');
        assert.equal(worktrees.length, 1, worktrees.join('\n'));
      }
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.41] the PR-comment SVGs have no script, no foreignObject and no reference outside themselves', () => {
  const { dir, repo } = fixtureRepo();
  try {
    for (const theme of ['light', 'dark']) {
      const file = path.join(dir, `${theme}.svg`);
      const ran = runCli(['delta', '--base', 'HEAD~1', '--head', 'HEAD', '--format', 'svg', '--theme', theme, '--out', file], repo);
      assert.equal(ran.status, 0, ran.stderr);
      const svg = fs.readFileSync(file, 'utf8');
      assert.doesNotThrow(() => assertCamoSafe(svg));
      assert.doesNotMatch(svg, /<script|<foreignObject|\son[a-z]+=|href="(?!#)|url\((?!#)|@import|https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
      assert.match(svg, /class="delta-marks"/);
      // Every state is a glyph as well as a colour, and the legend says which.
      assert.match(svg, /delta-badge-added[\s\S]*?>\+<\/text>/);
      assert.match(svg, /delta-badge-removed[\s\S]*?>\u2212<\/text>/);
      assert.match(svg, /delta-badge-changed[\s\S]*?>~<\/text>/);
      assert.match(svg, /stroke-dasharray:7 5/);
    }
    assert.throws(() => assertCamoSafe('<svg><image href="https://x.test/a.png"/></svg>'), /outside the file/);
    assert.throws(() => assertCamoSafe('<svg><script>1</script></svg>'), /script/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.41] the Before / Delta / After page is labelled, keyboard operable and translated', () => {
  const { dir, repo } = fixtureRepo();
  try {
    for (const lang of ['en', 'ar', 'ja']) {
      const file = path.join(dir, `${lang}.html`);
      const ran = runCli(['delta', '--base', 'HEAD~1', '--head', 'HEAD', '--format', 'html', '--lang', lang, '--out', file], repo);
      assert.equal(ran.status, 0, ran.stderr);
      const html = fs.readFileSync(file, 'utf8');
      assert.match(html, new RegExp(`<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"`));
      assert.match(html, new RegExp(`role="radiogroup" aria-label="${translateMessage(lang, 'delta.view.label')}"`));
      for (const view of ['base', 'delta', 'head']) {
        assert.ok(html.includes(`data-delta-view="${view}" aria-checked="${view === 'delta'}" tabindex="${view === 'delta' ? 0 : -1}">${translateMessage(lang, `delta.view.${view}`)}</button>`), `${lang}: ${view} toggle`);
      }
      assert.match(html, /ArrowRight[\s\S]*Home[\s\S]*End/, 'arrow keys, Home and End move the selection');
      // The state is in each node's accessible name, not only its outline.
      assert.ok(html.includes(`, ${translateMessage(lang, 'delta.status.added')}"`));
      // Each change links to its node and lists citations at their revision.
      assert.match(html, /<a class="delta-target" href="#node-src-cli"/);
      assert.match(html, /<ul class="delta-citations"><li><code dir="ltr">src\/cli\/main\.mjs@[0-9a-f]{12}<\/code>/);
      // The diagram stays left to right in a right-to-left page.
      assert.match(html, /<figure class="delta-stage" data-view="delta" dir="ltr">/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[6.41] the Before view shows a changed component under its base label', () => {
  const at = (label) => ({ components: [component('src/x', 'module', label, ['src/x/a.mjs'])], relationships: [] });
  const delta = repositoryDelta({ model: at('old-name'), revision: BASE }, { model: at('new-name'), revision: HEAD });
  const svg = '<svg viewBox="0 0 10 10" role="graphics-document"><g id="node-x" data-node-id="src/x" aria-label="Focus new-name">'
    + '<rect x="0"/><rect x="1" class="c-k"/><text data-node-label="" x="1" class="t-primary">new-name</text></g></svg>';
  const out = annotateDeltaSvg(svg, delta, { nodeIds: new Map([['src/x', 'src/x']]), edgeIds: new Map() });
  assert.match(out, /<text data-node-label="" x="1" class="t-primary delta-label-head">new-name<\/text><text x="1" class="t-primary delta-label-base">old-name<\/text>/);
  // Hidden unless the page shows Before, so the Delta view and the static SVGs carry the head label only.
  assert.match(DELTA_MARK_CSS, /\.delta-label-base\{display:none\}/);
});

test('[6.41] every delta string is translated in all 12 locales', () => {
  const keys = catalogKeys().filter((key) => key.startsWith('delta.'));
  assert.ok(keys.length >= 25, `only ${keys.length} delta keys`);
  assert.equal(SUPPORTED_LOCALES.length, 12);
  for (const key of keys) {
    for (const locale of SUPPORTED_LOCALES) {
      assert.ok(translateMessage(locale, key).trim(), `${key} is empty in ${locale}`);
    }
  }
  // The toggle and the states are words a reader sees first; none may be left in English.
  for (const key of ['delta.view.base', 'delta.view.delta', 'delta.view.head', 'delta.status.added', 'delta.status.removed', 'delta.status.changed', 'delta.changes.title', 'delta.claim']) {
    for (const locale of SUPPORTED_LOCALES.filter((entry) => entry !== 'en')) {
      assert.notEqual(translateMessage(locale, key), translateMessage('en', key), `${key} is English in ${locale}`);
    }
  }
});

test('[6.41] the delta marks clear WCAG AA against every preset canvas in both themes', () => {
  const failures = [];
  for (const preset of PRESETS) {
    for (const theme of THEMES) {
      const tokens = resolveTokens(preset, theme).tokens;
      const marks = DELTA_TOKENS[theme];
      const grounds = [...canvasSamples(preset, theme, tokens), compositeOver(tokens['--mask'], tokens['--bg'])];
      for (const status of ['added', 'removed', 'changed']) {
        const colour = marks[`--delta-${status}`];
        for (const ground of grounds) {
          // Outlines, dashed paths and badge discs are graphics: 3:1.
          const ratio = contrastRatio(colour, ground);
          if (ratio < 3) failures.push(`${preset}/${theme} ${status} ${colour} on ${ground}: ${ratio.toFixed(2)}`);
        }
        // The glyph inside the badge is text: 4.5:1 against the disc.
        const glyph = contrastRatio(marks['--delta-on-mark'], colour);
        if (glyph < 4.5) failures.push(`${preset}/${theme} ${status} glyph: ${glyph.toFixed(2)}`);
      }
    }
  }
  assert.deepEqual(failures, []);
  // The Mermaid colours in the PR comment, on GitHub's light and dark canvas.
  for (const colour of Object.values(MERMAID_COLOURS)) {
    for (const ground of ['#ffffff', '#0d1117']) {
      assert.ok(contrastRatio(colour, ground) >= 3, `${colour} on ${ground}`);
    }
  }
});

// ---- the pull-request comment -------------------------------------------------

test('[6.42] the PR report draws the delta as Mermaid, marks never colour alone, text inert', () => {
  const delta = compute();
  const { markdown } = prReport({ drift: evidenceDrift({ facts: [] }, { facts: [] }), hasRules: false, delta });
  assert.ok(markdown.startsWith(PR_REPORT_MARKER));
  assert.match(markdown, /\*\*Delta:\*\* components \+1 −1 ~1, relationships \+1 −1 ~1/);
  const mermaid = markdown.match(/```mermaid\n([\s\S]*?)```/)?.[1];
  assert.ok(mermaid, 'no mermaid block');
  assert.match(mermaid, /\["\+ cli"\]/);
  assert.match(mermaid, /\["\u2212 legacy"\]/);
  assert.match(mermaid, /\["~ storage"\]/);
  assert.match(mermaid, /-\.->\|\u2212\|/, 'a removed relationship is dashed and marked');
  assert.match(mermaid, /==>\|\+\|/, 'an added relationship is heavy and marked');
  assert.match(markdown, /src\/legacy\/old\.mjs:1@a{12}/, 'a removal cites the base');

  // A hostile label from the repository under review stays inert inside Mermaid.
  const hostile = repositoryDelta(
    { model: { components: [], relationships: [] }, revision: BASE },
    { model: { components: [component('x', 'module', 'a"]; click n1 "https://evil.test" @octocat <b>&', ['x.mjs'])], relationships: [] }, revision: HEAD },
  );
  const block = deltaMermaid(hostile);
  assert.doesNotMatch(block, /https?:|@|<|&|"]; click/);
  assert.ok(block.includes('["+ a#34;#93;#59; click n1 #34;https#58;//evil.test#34; #64;octocat #60;b#62;#38;"]'), block);
  // A name in any script is kept as written, not reduced to underscores.
  const named = repositoryDelta(
    { model: { components: [], relationships: [] }, revision: BASE },
    { model: { components: [component('y', 'module', 'café-服务 مخزن', ['y.mjs'])], relationships: [] }, revision: HEAD },
  );
  assert.ok(deltaMermaid(named).includes('["+ café-服务 مخزن"]'), deltaMermaid(named));
});

test('[6.42] an unchanged delta says so, and a report cut for size drops the picture first', () => {
  const same = repositoryDelta({ model: baseModel, revision: BASE }, { model: baseModel, revision: BASE });
  assert.match(deltaSection(same).lines.join('\n'), /No component or relationship changed/);
  assert.equal(deltaSection(compute(), 0).lines.some((line) => line === '```mermaid'), false);
});

test('[6.42] the action draws the delta, ships it as an artifact and keeps the text summary', () => {
  const action = fs.readFileSync(path.join(repoRoot, 'action.yml'), 'utf8');
  const step = action.slice(action.indexOf('- name: Draw the architecture delta'));
  assert.ok(step.length > 0 && action.includes('- name: Draw the architecture delta'));
  assert.match(step, /mirofy\.mjs" delta --base-scan "\$OUT\/base" --head-scan "\$OUT\/head"/);
  assert.match(step, /--out-dir "\$OUT\/delta"/);
  assert.match(action, /\$\{\{ steps\.prepare\.outputs\.out \}\}\/delta\/architecture-delta\.light\.svg/);
  assert.match(action, /\$\{\{ steps\.prepare\.outputs\.out \}\}\/delta\/architecture-delta\.dark\.svg/);
  assert.match(action, /--delta "\$DELTA_JSON"/);
  // Drift is still reported in full alongside it.
  assert.match(action, /pr-report\.mjs/);
  const docs = fs.readFileSync(path.join(repoRoot, 'docs/github-action.md'), 'utf8');
  assert.match(docs, /workflow artifact/i);
  assert.match(docs, /mermaid/i);
});
