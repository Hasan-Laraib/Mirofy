// Rows 2.8, 2.9, 2.10. The three v1 scanner adapters.
//
// The scanner rule, verbatim from 31-V1-ARCHITECTURE.md: "NEVER guess. An
// unanalysable file is a Gap, not an omission." Every adapter test therefore
// has two halves: the facts it must find, and the Gap it must record where
// analysis honestly stops. An adapter that only ever emits facts has not
// been shown to obey the rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const REVISION = 'b'.repeat(40);
const NEWLINE = String.fromCharCode(10);

function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'product-scan-'));
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}

// ---------------------------------------------------------------------------
// Row 2.9 — workspace topology
// ---------------------------------------------------------------------------

test('[2.9] workspace scanner reports packages and their dependencies as config-derived facts', async () => {
  const { workspaceAdapter } = await import('../../scanner/src/adapters/workspace.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'] }),
    'packages/a/package.json': JSON.stringify({ name: '@acme/a', dependencies: { '@acme/b': '*' } }),
    'packages/b/package.json': JSON.stringify({ name: '@acme/b' }),
  });
  const { facts, gaps, inventory } = await runAdapter(workspaceAdapter, { repoRoot, revision: REVISION });

  assert.deepEqual(gaps, []);
  const depends = facts.find((f) => f.subject === '@acme/a' && f.predicate === 'depends-on' && f.object === '@acme/b');
  assert.ok(depends, `no depends-on fact between the workspace packages (got ${JSON.stringify(facts.map((f) => [f.subject, f.predicate, f.object]))})`);
  assert.equal(depends.provenance, 'config-derived');
  assert.equal(depends.location.path, 'packages/a/package.json');
  assert.equal(depends.revision, REVISION);
  assert.equal(depends.adapter, 'workspace');

  const contains = facts.filter((f) => f.predicate === 'contains-package');
  assert.equal(contains.length, 2, 'both workspace packages should be reported');
  // The inventory carries every file the adapter looked at -- the coverage
  // denominator -- not only the ones that produced facts.
  assert.ok(inventory.includes('package.json'));
  assert.ok(inventory.includes('packages/b/package.json'), 'a package producing no depends-on facts must still be in the inventory');
});

test('[2.9] a malformed package.json is a Gap naming the parse error, not a throw and not an omission', async () => {
  const { workspaceAdapter } = await import('../../scanner/src/adapters/workspace.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'] }),
    'packages/a/package.json': '{ this is not json',
    'packages/b/package.json': JSON.stringify({ name: '@acme/b' }),
  });
  const { facts, gaps, inventory } = await runAdapter(workspaceAdapter, { repoRoot, revision: REVISION });

  const gap = gaps.find((g) => g.path === 'packages/a/package.json');
  assert.ok(gap, 'the malformed manifest did not become a Gap');
  assert.match(gap.reason, /JSON|parse/i, 'the Gap does not say why analysis stopped');
  // The healthy package is still analysed -- one bad file never aborts a scan.
  assert.ok(facts.some((f) => f.object === '@acme/b' && f.predicate === 'contains-package'));
  assert.ok(inventory.includes('packages/a/package.json'), 'the unanalysable file must still be inventoried');
});

// ---------------------------------------------------------------------------
// Row 2.8 — TS/JS imports
// ---------------------------------------------------------------------------

test('[2.8] import scanner reports static, re-export, require and literal dynamic imports with exact lines', async () => {
  const { importsAdapter } = await import('../../scanner/src/adapters/imports.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'src/a.js': [
      "import { b } from './b.js';",
      "export { c } from './c.js';",
      "const d = require('./d.js');",
      "const e = await import('./e.js');",
      "import fs from 'node:fs';",
      "import express from 'express';",
    ].join('\n') + '\n',
    'src/b.js': 'export const b = 1;\n',
    'src/c.js': 'export const c = 1;\n',
    'src/d.js': 'module.exports = 1;\n',
    'src/e.js': 'export default 1;\n',
  });
  const { facts, gaps } = await runAdapter(importsAdapter, { repoRoot, revision: REVISION });

  assert.deepEqual(gaps, []);
  const edges = facts.filter((f) => f.subject === 'src/a.js' && f.predicate === 'depends-on');
  const objects = edges.map((f) => f.object).sort();
  assert.deepEqual(objects, ['package:express', 'package:node:fs', 'src/b.js', 'src/c.js', 'src/d.js', 'src/e.js']);
  for (const f of edges) assert.equal(f.provenance, 'statically-derived');

  // Exact lines: the import of ./b.js is on line 1, the dynamic import on 4.
  assert.deepEqual(edges.find((f) => f.object === 'src/b.js').location.lines, [1, 1]);
  assert.deepEqual(edges.find((f) => f.object === 'src/e.js').location.lines, [4, 4]);
});

test('[2.8] a file git ignores is generated output, not source somebody wrote', async () => {
  const { importsAdapter } = await import('../../scanner/src/adapters/imports.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const { execFileSync } = await import('node:child_process');
  const repoRoot = makeRepo({
    '.gitignore': 'generated/' + NEWLINE,
    'src/a.js': "import { b } from '../generated/b.js';" + NEWLINE,
    'generated/b.js': "import { c } from './c.js';" + NEWLINE + 'export const b = c;' + NEWLINE,
    'generated/c.js': 'export const c = 1;' + NEWLINE,
  });
  execFileSync('git', ['init', '-q'], { cwd: repoRoot, stdio: 'ignore' });

  const { facts } = await runAdapter(importsAdapter, { repoRoot, revision: REVISION });
  const subjects = [...new Set(facts.map((fact) => fact.subject))].sort();

  // The generated tree is not read: a build artefact is not architecture, and
  // scanning it made this repository derive a component and an edge that
  // existed only on machines that had run the build.
  assert.ok(!subjects.some((subject) => subject.startsWith('generated/')),
    `generated/ was scanned as source: ${subjects.join(', ')}`);
  // But the hand-written file that POINTS at it is still read in full. Ignoring
  // a target must not silently drop the edge that names it.
  assert.deepEqual(subjects, ['src/a.js']);
  assert.ok(facts.some((fact) => fact.object === 'generated/b.js'),
    'the import into generated/ is still a recorded fact, citing where it came from');
});

test('[2.8] with no git repository at all, nothing is treated as ignored', async () => {
  const { importsAdapter } = await import('../../scanner/src/adapters/imports.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  // No git init here, deliberately. "I could not check" must never quietly
  // become "there was nothing there" -- that is the omission this scanner
  // exists to refuse, arriving through the back door.
  const repoRoot = makeRepo({
    '.gitignore': 'generated/' + NEWLINE,
    'src/a.js': "import { b } from '../generated/b.js';" + NEWLINE,
    'generated/b.js': "import { c } from './c.js';" + NEWLINE + 'export const b = c;' + NEWLINE,
    'generated/c.js': 'export const c = 1;' + NEWLINE,
  });
  const { facts } = await runAdapter(importsAdapter, { repoRoot, revision: REVISION });
  assert.ok(facts.some((fact) => fact.subject === 'generated/b.js'),
    'without git to ask, every file must still be scanned rather than assumed absent');
});

test('[2.8] a computed specifier is a Gap with the line, never a guessed fact', async () => {
  const { importsAdapter } = await import('../../scanner/src/adapters/imports.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'src/dynamic.js': [
      "const name = 'x';",
      "const mod = await import('./mods/' + name + '.js');",
    ].join('\n') + '\n',
  });
  const { facts, gaps } = await runAdapter(importsAdapter, { repoRoot, revision: REVISION });

  assert.equal(facts.filter((f) => f.predicate === 'depends-on').length, 0, 'a computed specifier produced a fact -- that is a guess');
  const gap = gaps.find((g) => g.path === 'src/dynamic.js');
  assert.ok(gap, 'the computed specifier did not become a Gap');
  assert.match(gap.reason, /line 2/, 'the Gap does not carry the line');
  assert.match(gap.reason, /computed|dynamic/i);
});

test('[2.8] an unresolvable relative specifier is a Gap, not a fabricated path', async () => {
  const { importsAdapter } = await import('../../scanner/src/adapters/imports.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'src/a.js': "import { gone } from './missing.js';\n",
  });
  const { facts, gaps } = await runAdapter(importsAdapter, { repoRoot, revision: REVISION });
  assert.equal(facts.filter((f) => f.predicate === 'depends-on').length, 0);
  const gap = gaps.find((g) => g.path === 'src/a.js');
  assert.ok(gap, 'the unresolvable import did not become a Gap');
  assert.match(gap.reason, /missing\.js/);
});

test('[2.8] imports inside comments and strings are not facts', async () => {
  const { importsAdapter } = await import('../../scanner/src/adapters/imports.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'src/a.js': [
      "// import { no } from './not-real.js';",
      "/* import { also } from './nope.js'; */",
      "const s = \"import { s } from './stringy.js';\";",
      "import { yes } from './real.js';",
    ].join('\n') + '\n',
    'src/real.js': 'export const yes = 1;\n',
  });
  const { facts, gaps } = await runAdapter(importsAdapter, { repoRoot, revision: REVISION });
  assert.deepEqual(gaps, []);
  const objects = facts.filter((f) => f.predicate === 'depends-on').map((f) => f.object);
  assert.deepEqual(objects, ['src/real.js'], `commented or quoted imports leaked into facts: ${JSON.stringify(objects)}`);
});

// The lexer under these tests decides which characters are code. Each case
// below once put it in the wrong state for the rest of the file, so every
// import after it was read as text, or text after it as code. The fixtures put
// a computed import AFTER the construct: if the lexer is still lost there, the
// Gap goes missing, which is exactly how a self-scan came out seven gaps short.

const BT = String.fromCharCode(96); // a backtick, kept out of this file's own templates
const BS = String.fromCharCode(92); // a backslash

/**
 * Scan one file and return its computed-import gap lines and its facts.
 *
 * @param {string[]} lines @param {Record<string, string>} [extra]
 */
async function scanLines(lines, extra = {}) {
  const { importsAdapter } = await import('../../scanner/src/adapters/imports.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({ 'src/a.js': lines.join(NEWLINE) + NEWLINE, ...extra });
  const { facts, gaps } = await runAdapter(importsAdapter, { repoRoot, revision: REVISION });
  const computed = gaps.filter((g) => g.path === 'src/a.js' && /computed import/.test(g.reason))
    .map((g) => Number(/line (\d+)/.exec(g.reason)[1]));
  const edges = facts.filter((f) => f.subject === 'src/a.js' && f.predicate === 'depends-on');
  return { computed, edges, gaps };
}

test('[2.8] an escaped backtick inside a template literal does not end it', async () => {
  const { computed } = await scanLines([
    'const help = ' + BT + 'use ' + BS + BT + 'x' + BS + BT + ' here' + BT + ';',
    'const m = await import(name);',
  ]);
  assert.deepEqual(computed, [2]);
});

test('[6.71] nested templates, strings and braces inside ${...} are read as code', async () => {
  const { computed } = await scanLines([
    'const a = ' + BT + 'outer ${ cond ? ' + BT + 'inner ${ "q\'" + { k: 1 }.k } done' + BT + " : '" + BT + "' } tail" + BT + ';',
    'const b = ' + BT + '${ import(here) }' + BT + ';',
    'const c = await import(later);',
  ]);
  assert.deepEqual(computed, [2, 3], 'an import inside a substitution is code, and so is everything after the template');
});

test('[6.71] a regex literal holding quotes or backticks is not a string', async () => {
  const { computed } = await scanLines([
    'const r1 = /' + BT + '/;',
    "const r2 = s.replace(/[\"'" + BT + "]/g, '');",
    'const r3 = /[/' + BS + "]']/.test(x) && /a" + BS + '/"/.test(y);',
    'function f(x) { return /\'/.test(x); }',
    '// the line that hid seven computed imports in mirofy.mjs: three backticks in one regex',
    'const rows = [...text.matchAll(/^' + BS + '| ' + BT + '([^' + BT + ']+)' + BT + ' ' + BS + '| (' + BS + 'd+) ' + BS + '|$/gm)];',
    'const m = await import(after);',
  ]);
  assert.deepEqual(computed, [7]);
});

test('[6.71] division is not mistaken for the start of a regex', async () => {
  const { computed } = await scanLines([
    "const half = total / 2; const s = '/';",
    'const ratio = (a + b) / c / d; const t = "x";',
    'const q = arr[0] / arr[1] / 3; const u = ' + BT + "it's" + BT + ';',
    'const m = await import(after);',
  ]);
  assert.deepEqual(computed, [4]);
});

test('[2.8] quotes and backticks inside comments are not strings', async () => {
  const { computed } = await scanLines([
    "// don't " + BT + ' quote me',
    '/* " \' ' + BT + ' */ const m1 = await import(one);',
    '#!/not/a/hashbang/after/line/one',
    'const m2 = await import(two);',
  ]);
  assert.deepEqual(computed, [2, 4]);
});

test('[2.8] escaped quotes and line continuations keep the state and the line numbers', async () => {
  const { computed } = await scanLines([
    "const a = 'it" + BS + "'s'; const b = \"say " + BS + '"hi' + BS + '"";',
    "const c = 'one" + BS,
    "two';",
    'const m = await import(after);',
  ]);
  assert.deepEqual(computed, [4]);
});

test('[2.8] an unterminated quote ends at the line, so JSX text cannot swallow the file', async () => {
  const { computed } = await scanLines([
    "const el = <p>Don't stop</p>;",
    'const m = await import(after);',
  ]);
  assert.deepEqual(computed, [2]);
});

test('[6.70] imports written over several lines are read, with the specifier line', async () => {
  const { edges, gaps } = await scanLines([
    'import {',
    '  b,',
    '  c,',
    "} from './b.js';",
    'export * from',
    "  './c.js';",
    'const e = await import(',
    "  './e.js'",
    ');',
    'const d = require(',
    "  './d.js');",
  ], {
    'src/b.js': 'export const b = 1;\n',
    'src/c.js': 'export const c = 1;\n',
    'src/d.js': 'module.exports = 1;\n',
    'src/e.js': 'export default 1;\n',
  });
  assert.deepEqual(gaps, [], 'a literal import split over lines was called computed');
  const at = Object.fromEntries(edges.map((f) => [f.object, f.location.lines[0]]));
  assert.deepEqual(at, { 'src/b.js': 4, 'src/c.js': 6, 'src/e.js': 8, 'src/d.js': 11 });
});

test('[2.8] static imports after a template, regex or comment are still facts', async () => {
  const { edges } = await scanLines([
    'const t = ' + BT + 'a ' + BS + BT + ' ${ ' + BT + 'b' + BT + ' } c' + BT + ';',
    'const r = /' + BT + "'/;",
    '/* ' + BT + ' */',
    "import { b } from './b.js';",
    "const d = require('./d.js');",
  ], { 'src/b.js': 'export const b = 1;\n', 'src/d.js': 'module.exports = 1;\n' });
  assert.deepEqual(edges.map((f) => f.object).sort(), ['src/b.js', 'src/d.js']);
});

test('[6.71] slashes that never close a regex keep the lexer linear', async () => {
  const { lexJavaScript } = await import('../../scanner/src/adapters/imports.mjs');
  // One line, as a minified file is: every slash here may open a regex and
  // none closes, which made each one rescan to the end of the line.
  for (const unit of ['x=(/[a;', 'a++/[b;', 'q=(/a;']) {
    const source = unit.repeat(Math.ceil(1_000_000 / unit.length)) + NEWLINE + "const m = await import(after);" + NEWLINE;
    const started = performance.now();
    const { code } = lexJavaScript(source);
    const took = performance.now() - started;
    assert.equal(code.length, source.length);
    assert.ok(took < 1000, `1 MB of ${unit} took ${Math.round(took)} ms`);
  }
  // ...and the memo changes no answer: a failed candidate before a real regex.
  const { computed } = await scanLines(['x = (/[a; y = /' + BT + '/; const m = await import(after);']);
  assert.deepEqual(computed, [1]);
});

test('[6.70] import matching over the whole file stays linear on code without semicolons', async () => {
  const { importsAdapter } = await import('../../scanner/src/adapters/imports.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  // A lazy span from every `export` to the next `from` rescanned the rest of
  // a file like these for each keyword: 80k such lines took over a minute.
  const constants = Array.from({ length: 20_000 }, (_, i) => `export const c${i} = ${i}`);
  const module = Array.from({ length: 8_000 }, (_, i) => [
    `export function f${i} (a, b) {`, '  if (a > b) return a - b', `  return b * ${i}`, '}', '',
  ].join(NEWLINE));
  for (const [name, lines] of [['constants', constants], ['module', module]]) {
    const repoRoot = makeRepo({
      'src/a.js': [...lines, "import { b } from './b.js'"].join(NEWLINE) + NEWLINE,
      'src/b.js': 'export const b = 1' + NEWLINE,
    });
    const started = performance.now();
    const { facts } = await runAdapter(importsAdapter, { repoRoot, revision: REVISION });
    const took = performance.now() - started;
    assert.ok(took < 1000, `${name}: ${Math.round(took)} ms`);
    assert.deepEqual(facts.filter((fact) => fact.subject === 'src/a.js').map((fact) => fact.object), ['src/b.js']);
  }
});

test('[6.71] a regex after export default, and a CRLF line continuation, keep the state', async () => {
  const { computed, gaps } = await scanLines([
    'export default /' + BT + '/;',
    "const s = 'one" + BS + String.fromCharCode(13),
    "two'; const m = await import(after);",
  ]);
  assert.deepEqual(gaps.filter((g) => !/computed import/.test(g.reason)), []);
  assert.deepEqual(computed, [3]);
});

test('[6.71] an import-shaped regex is not an import', async () => {
  // packages/judge/src/gaps.mjs:40 matches gap reasons with exactly this
  // regex, and the old filter read the `import (` inside it as a call.
  const { computed, gaps } = await scanLines([
    'const kinds = [',
    "  { kind: 'computed', re: /^computed import (?:specifier )?at line (" + BS + "d+); the target cannot be known statically$/ },",
    "  { kind: 'require', re: /require" + BS + "(x" + BS + ")/ },",
    '];',
  ]);
  assert.deepEqual(computed, []);
  assert.deepEqual(gaps, []);
});

test('[6.70] a multi-line export from and import type are read across lines', async () => {
  const { edges, gaps } = await scanLines([
    'export {',
    '  b as default,',
    "} from './b.js';",
    'import type {',
    '  C,',
    "} from './c.js';",
  ], { 'src/b.js': 'export const b = 1;\n', 'src/c.js': 'export const c = 1;\n' });
  assert.deepEqual(gaps, []);
  assert.deepEqual(Object.fromEntries(edges.map((f) => [f.object, f.location.lines[0]])), { 'src/b.js': 3, 'src/c.js': 6 });
});

test('[6.72] a file that ends inside a template literal or comment is a Gap, not a quiet stop', async () => {
  for (const [opener, kind] of [[BT + 'never closed ${ x }', 'template literal'], ['/* never closed', 'block comment']]) {
    const { gaps, edges } = await scanLines([
      "import { b } from './b.js';",
      'const t = ' + opener,
      "import { c } from './c.js';",
    ], { 'src/b.js': 'export const b = 1;\n', 'src/c.js': 'export const c = 1;\n' });
    assert.deepEqual(edges.map((f) => f.object), ['src/b.js'], 'the import before it is still a fact');
    const gap = gaps.find((g) => g.reason.includes('never closes'));
    assert.ok(gap, `no gap for an unclosed ${kind}`);
    assert.match(gap.reason, new RegExp(`^${kind} opened at line 2 never closes`));
  }
  const { gaps } = await scanLines(['const ok = ' + BT + 'closed' + BT + '; /* closed */']);
  assert.deepEqual(gaps, [], 'a closed template or comment is no gap');
});

test('[2.8] stripNonCode keeps every character position and every newline', async () => {
  const { stripNonCode } = await import('../../scanner/src/adapters/imports.mjs');
  const source = [
    'const t = ' + BT + 'x ${ y + ' + BT + 'z' + BT + ' } ' + BS + BT + BT + '; // ' + BT,
    "const s = 'a" + BS,
    "b'; const r = /'/g; /* x",
    'y */ const q = a / b;',
  ].join(NEWLINE);
  const stripped = stripNonCode(source);
  assert.equal(stripped.length, source.length);
  assert.deepEqual([...stripped].map((ch, i) => (ch === NEWLINE) === (source[i] === NEWLINE)).every(Boolean), true);
  assert.match(stripped, /const q = a \/ b;/, 'code after the comment is kept verbatim');
  assert.match(stripped, /y \+ /, 'a substitution is kept as code');
});

// ---------------------------------------------------------------------------
// Row 2.10 — HTTP routes
// ---------------------------------------------------------------------------

test('[2.10] route scanner reports Express and Fastify registrations with method, path and line', async () => {
  const { routesAdapter } = await import('../../scanner/src/adapters/routes.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'src/server.js': [
      "app.get('/users/:id', handler);",
      "router.post('/orders', createOrder);",
      "fastify.route({ method: 'PUT', url: '/items/:id' });",
    ].join('\n') + '\n',
  });
  const { facts, gaps } = await runAdapter(routesAdapter, { repoRoot, revision: REVISION });

  assert.deepEqual(gaps, []);
  const routes = facts.filter((f) => f.predicate === 'exposes').map((f) => f.object).sort();
  assert.deepEqual(routes, ['GET /users/:id', 'POST /orders', 'PUT /items/:id']);
  const get = facts.find((f) => f.object === 'GET /users/:id');
  assert.equal(get.subject, 'src/server.js');
  assert.equal(get.provenance, 'statically-derived');
  assert.deepEqual(get.location.lines, [1, 1]);
});

test('[2.10] Next.js file-based routes are config-derived facts -- the path IS the config', async () => {
  const { routesAdapter } = await import('../../scanner/src/adapters/routes.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'pages/api/users.ts': 'export default function handler() {}\n',
    'app/orders/route.ts': 'export async function POST() {}\nexport async function GET() {}\n',
  });
  const { facts } = await runAdapter(routesAdapter, { repoRoot, revision: REVISION });

  const objects = facts.filter((f) => f.predicate === 'exposes').map((f) => f.object).sort();
  assert.deepEqual(objects, ['ANY /api/users', 'GET /orders', 'POST /orders']);
  for (const f of facts) assert.equal(f.provenance, 'config-derived');
});

test('[2.10] a computed route path is a Gap, never a guessed route', async () => {
  const { routesAdapter } = await import('../../scanner/src/adapters/routes.mjs');
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const repoRoot = makeRepo({
    'src/server.js': "app.get(base + '/x', handler);\n",
  });
  const { facts, gaps } = await runAdapter(routesAdapter, { repoRoot, revision: REVISION });
  assert.equal(facts.filter((f) => f.predicate === 'exposes').length, 0);
  const gap = gaps.find((g) => g.path === 'src/server.js');
  assert.ok(gap, 'the computed route path did not become a Gap');
  assert.match(gap.reason, /line 1/);
});

// ---------------------------------------------------------------------------
// The contract itself
// ---------------------------------------------------------------------------

test('runAdapter enforces the Fact and Gap shapes, so a sloppy adapter cannot poison the graph', async () => {
  const { runAdapter } = await import('../../scanner/src/adapter.mjs');
  const sloppy = {
    id: 'sloppy',
    async scan() {
      return { facts: [{ subject: 'x' }], gaps: [], inventory: [] };
    },
  };
  await assert.rejects(
    () => runAdapter(sloppy, { repoRoot: os.tmpdir(), revision: REVISION }),
    /predicate|invalid fact/,
    'a malformed fact from an adapter reached the caller unvalidated',
  );
});
