// Row 1.22. The tree diagram type: one root, parent pointers, a tidy layout.
//
// What this proves is the three claims the type makes and a reader relies on
// without checking: a document that is not a tree is refused by name rather
// than drawn as something else, no two cards ever overlap whatever the shape
// of the tree, and the escape hatches carry the hierarchy out intact. Each is
// asserted on the shipped code paths -- the renderer as a process, the layout
// the exporters share -- not on a copy written for the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { coreRoot } from '../src/render.mjs';
import {
  AUTO_LEFT_RIGHT_BREADTH,
  elbowPoints,
  layoutTree,
  treeEdges,
  treeStructureProblems,
} from '../../core/renderers/tree/tree-layout.mjs';
import { toMermaid } from '../../export/src/mermaid.mjs';
import { toDrawio } from '../../export/src/drawio.mjs';
import { repositoryTree, languageOf } from '../../core/renderers/tree/repository-tree.mjs';

const renderer = path.join(coreRoot, 'renderers/tree/render-tree.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-tree-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

function doc(nodes, meta = {}) {
  return { schema_version: 1, diagram_type: 'tree', meta: { title: 'Tree', ...meta }, nodes };
}

function render(document, name) {
  const input = path.join(tmp, `${name}.tree.json`);
  const output = path.join(tmp, `${name}.html`);
  fs.writeFileSync(input, JSON.stringify(document));
  const result = spawnSync(process.execPath, [renderer, input, output], {
    encoding: 'utf8',
    env: { ...process.env, MIROFY_DIAGNOSTIC_FORMAT: 'json' },
  });
  return { ...result, html: fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : null };
}

// A deterministic pseudo-random tree: wide near the root, deep further down,
// with labels long and short, CJK included, so the layout meets every shape.
function generated(count, seed = 11) {
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const nodes = [{ id: 'n0', label: 'Root' }];
  for (let index = 1; index < count; index += 1) {
    const window = Math.min(index, 30);
    const parent = index - 1 - Math.floor(next() * window);
    nodes.push({
      id: `n${index}`,
      parent: `n${Math.max(0, parent)}`,
      label: index % 13 === 0 ? `服务名称 ${index}` : `node-${index}${index % 7 === 0 ? '-with-a-longer-name' : ''}`,
      ...(index % 3 === 0 ? { detail: `detail ${index}` } : {}),
      ...(index % 5 === 0 ? { badge: 'TS' } : {}),
    });
  }
  return nodes;
}

function overlaps(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

test('[1.22] a tree validates its structure, lays out without overlap in both orientations, and exports as a flowchart', () => {
  // Not a tree: each is refused by name, through the diagnostic channel.
  /** @type {Array<{nodes: Array<{id: string, label: string, parent?: string}>, message: RegExp}>} */
  const cases = [
    { nodes: [{ id: 'a', label: 'A', parent: 'b' }, { id: 'b', label: 'B', parent: 'a' }], message: /no root/ },
    { nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], message: /2 roots \("a", "b"\)/ },
    { nodes: [{ id: 'r', label: 'R' }, { id: 'a', label: 'A', parent: 'b' }, { id: 'b', label: 'B', parent: 'a' }], message: /cycle: "a" → "b" → "a"|cycle: "b" → "a" → "b"/ },
    { nodes: [{ id: 'r', label: 'R' }, { id: 'a', label: 'A', parent: 'ghost' }], message: /unknown parent "ghost"/ },
  ];
  for (const { nodes, message } of cases) {
    assert.ok(treeStructureProblems(nodes).some((problem) => message.test(problem)),
      `${JSON.stringify(nodes)} -> ${treeStructureProblems(nodes).join(' | ')}`);
  }
  const refused = render(doc(cases[2].nodes), 'cycle');
  assert.notEqual(refused.status, 0, 'a cycle must not render');
  assert.equal(refused.html, null, 'a refused tree must write nothing');
  assert.match(refused.stderr, /tree\/structure/, 'the refusal is a structured diagnostic, not a crash');
  assert.match(refused.stderr, /cycle/);

  // One node renders: the smallest tree is still a tree.
  const single = render(doc([{ id: 'only', label: 'Only node' }]), 'single');
  assert.equal(single.status, 0, single.stderr);
  assert.match(single.html, /data-node-id="only"/);

  // No overlap, at 3 and at 150 nodes, top-down and left-right.
  for (const count of [3, 40, 150]) {
    const nodes = generated(count);
    assert.deepEqual(treeStructureProblems(nodes), []);
    for (const orientation of ['top-down', 'left-right']) {
      const laid = layoutTree(nodes, { orientation });
      assert.equal(laid.orientation, orientation);
      assert.equal(laid.cards.size, count, 'every node gets a card');
      const cards = [...laid.cards.values()];
      for (let i = 0; i < cards.length; i += 1) {
        assert.ok(cards[i].x >= 0 && cards[i].x + cards[i].width <= laid.width, `${cards[i].node.id} is clipped horizontally`);
        assert.ok(cards[i].y >= 0 && cards[i].y + cards[i].height <= laid.height, `${cards[i].node.id} is clipped vertically`);
        for (let j = i + 1; j < cards.length; j += 1) {
          assert.ok(!overlaps(cards[i], cards[j]), `${orientation}/${count}: ${cards[i].node.id} overlaps ${cards[j].node.id}`);
        }
      }
      // Connectors are orthogonal elbows that leave the parent and reach the child.
      for (const edge of treeEdges(nodes)) {
        const points = elbowPoints(laid, edge.from, edge.to);
        for (let k = 1; k < points.length; k += 1) {
          assert.ok(points[k][0] === points[k - 1][0] || points[k][1] === points[k - 1][1],
            `${edge.from}->${edge.to} has a diagonal segment`);
        }
      }
      // Determinism: the same document lays out the same way.
      assert.deepEqual([...layoutTree(nodes, { orientation }).cards.values()].map((c) => [c.x, c.y]),
        cards.map((c) => [c.x, c.y]));
    }
  }

  // `auto` turns a wide tree sideways, past the documented threshold.
  const wide = [{ id: 'r', label: 'Root' }, ...Array.from({ length: 16 }, (_, i) => ({ id: `c${i}`, parent: 'r', label: `Child ${i}` }))];
  assert.ok(layoutTree(wide, { orientation: 'top-down' }).width > AUTO_LEFT_RIGHT_BREADTH);
  assert.equal(layoutTree(wide).orientation, 'left-right');
  assert.equal(layoutTree(wide.slice(0, 4)).orientation, 'top-down');

  // Exports carry the hierarchy: Mermaid has no tree grammar, so a flowchart
  // in the tree's own direction, one edge per parent pointer.
  const org = doc([
    { id: 'root', label: 'Platform', detail: 'VP' },
    { id: 'api', parent: 'root', label: 'API', kind: 'backend' },
    { id: 'db', parent: 'api', label: 'DB', kind: 'database' },
  ]);
  const mermaid = toMermaid(org, 'tree');
  assert.match(mermaid.content, /^flowchart TD$/m);
  assert.match(mermaid.content, /^ {2}root --> api$/m);
  assert.match(mermaid.content, /^ {2}api --> db$/m);
  assert.ok(mermaid.dropped.some((line) => /detail or badge/.test(line)), 'the dropped detail is reported');
  assert.match(toMermaid({ ...org, meta: { ...org.meta, orientation: 'left-right' } }, 'tree').content, /^flowchart LR$/m);
  const drawio = toDrawio(org, 'tree');
  assert.equal((drawio.content.match(/edge="1"/g) ?? []).length, 2);
  assert.match(drawio.content, /source="api" target="db"/);
});

// From code: `mirofy tree <repo>` draws the directory tree the scanner's
// inventory found, and nothing it did not. The repository is built here so
// every claim is checkable: an ignored directory that must not appear, a
// directory below the depth limit that must be reported as left out, and a
// pinned revision so each directory's citation is verified against git.
function write(root, file, content = 'x\n') {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}

test('[1.22] mirofy tree draws the inventory\'s directories with file counts and language badges, each verified against the pinned revision', () => {
  const repo = path.join(tmp, 'shop');
  for (const file of [
    'package.json',
    'src/index.ts', 'src/cart.ts', 'src/util.js',
    'src/api/routes.ts',
    'src/api/v1/deep/handler.ts',
    'docs/readme.md',
    'build/generated.js',
  ]) write(repo, file);
  write(repo, '.gitignore', 'build/\n');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  git('add', '.');
  git('commit', '-q', '-m', 'initial');
  const revision = git('rev-parse', 'HEAD');

  const out = path.join(tmp, 'out');
  const html = path.join(out, 'tree.html');
  const result = spawnSync(process.execPath, [
    path.join(coreRoot, 'bin/mirofy.mjs'), 'tree', repo, html, '--out', out, '--depth', '2',
    '--repo-url', 'https://github.com/acme/shop', '--revision', revision,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /2 deeper directories were not drawn/, 'the depth limit is reported, not silent');

  const document = JSON.parse(fs.readFileSync(path.join(out, 'tree.json'), 'utf8'));
  const byLabel = new Map(document.nodes.map((node) => [node.label, node]));
  assert.deepEqual([...byLabel.keys()].sort(), ['api/', 'docs/', 'shop', 'src/'],
    'build/ is git-ignored, so the inventory has no such directory to draw');
  // .gitignore is a dotfile, which the scanner's inventory skips: 7 files.
  assert.equal(byLabel.get('shop').detail, '7 files');
  assert.equal(byLabel.get('src/').detail, '5 files', 'counts include everything below');
  assert.equal(byLabel.get('src/').badge, 'TS');
  assert.equal(byLabel.get('docs/').badge, undefined, 'no language owns .md, so no badge is invented');
  assert.equal(byLabel.get('api/').parent, byLabel.get('src/').id);
  for (const node of document.nodes) {
    assert.equal(node.provenance, 'statically-derived');
    assert.equal(node.sources.length, 1);
  }

  // The render verified every citation against the pinned revision, so the
  // artifact carries the evidence block naming it.
  const artifact = fs.readFileSync(html, 'utf8');
  assert.match(artifact, new RegExp(revision));
  assert.match(artifact, /data-node-label="api\/"/);

  // The builder is pure: same files, same document.
  const files = ['a/x.py', 'a/y.py', 'b/z.go'];
  assert.deepEqual(repositoryTree(files, { name: 'r' }), repositoryTree(files, { name: 'r' }));
  assert.equal(languageOf('lib/x.MJS'), 'JS');
  assert.equal(languageOf('Makefile'), null);
});
