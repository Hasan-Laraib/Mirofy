// Row 6.105. The two readers autorun reads configuration with.
//
// Every fact autorun reports cites a line, and `JSON.parse` and a YAML library
// both throw the line away, so the readers here are positional: each node
// keeps the 1-based line it was written on. They read a subset on purpose
// (zero dependencies), and what lies outside the subset is a gap naming its
// line, never a guess, with the rest of the file still read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYamlLines, yamlGet, yamlScalar, YAML_MAX_DEPTH } from '../../scanner/src/yaml-lines.mjs';
import { parseJsoncLines, jsonGet, JSONC_MAX_DEPTH } from '../../scanner/src/jsonc-lines.mjs';
import { AUTORUN_FILES } from './helpers/autorun-fixture.mjs';

const SUFFIX = 'autorun reads a YAML subset and does not guess';
const PR = AUTORUN_FILES['.github/workflows/pr.yml'];
const SETTINGS = AUTORUN_FILES['.claude/settings.json'];
const DEVCONTAINER = AUTORUN_FILES['.devcontainer/devcontainer.json'];

test("[6.105] the YAML reader keeps every node's line: block mappings and sequences, quoted and plain scalars, flow collections on one line", () => {
  const { root, gaps } = parseYamlLines(PR);
  assert.deepEqual(gaps, []);
  const on = yamlGet(root, 'on');
  assert.deepEqual(on.entries.map((e) => [e.key, e.line]), [['pull_request_target', 3], ['schedule', 5]]);
  const types = yamlGet(yamlGet(on, 'pull_request_target'), 'types');
  assert.deepEqual(types.items.map((i) => [i.value, i.line]), [['opened', 4], ['synchronize', 4]]);
  const cron = yamlGet(on, 'schedule').items[0];
  const cronValue = yamlGet(cron, 'cron');
  assert.deepEqual([cronValue.value, cronValue.style, cronValue.line], ['17 3 * * 1', 'double', 6]);
  assert.equal(yamlScalar(yamlGet(root, 'permissions')), 'write-all');
  const steps = yamlGet(yamlGet(yamlGet(root, 'jobs'), 'test'), 'steps');
  assert.equal(steps.items.length, 3);
  const uses = yamlGet(steps.items[0], 'uses');
  assert.deepEqual([uses.value, uses.line], ['actions/checkout@v4', 15]);
  assert.equal(yamlScalar(yamlGet(yamlGet(steps.items[0], 'with'), 'ref')), '${{ github.event.pull_request.head.sha }}');
  const run = yamlGet(steps.items[2], 'run');
  assert.deepEqual([run.value, run.line], ['echo "sha ${{ github.sha }}"', 22]);

  const flow = parseYamlLines('a: {b: [1, 2], c: "x, y"}');
  assert.deepEqual(flow.gaps, []);
  const a = yamlGet(flow.root, 'a');
  assert.equal(a.kind, 'map');
  const b = yamlGet(a, 'b');
  assert.deepEqual(b.items.map((i) => [i.value, i.line]), [['1', 1], ['2', 1]]);
  const c = yamlGet(a, 'c');
  assert.deepEqual([c.value, c.line], ['x, y', 1]);
});

test('[6.105] literal and folded block scalars keep their text exactly, a hash sign inside them included, with chomping and indentation indicators', () => {
  const { root } = parseYamlLines(PR);
  const steps = yamlGet(yamlGet(yamlGet(root, 'jobs'), 'test'), 'steps');
  const run = yamlGet(steps.items[1], 'run');
  assert.equal(run.style, 'literal');
  assert.equal(run.line, 19);
  assert.equal(run.endLine, 21);
  assert.equal(run.value, 'npm ci   # kept: block scalar text, not a comment\nnpm test -- --reporter=dot\n');

  const block = parseYamlLines('a: |-\n  x\n  y\n\nb: >+\n  p\n  q\n\nc: |2\n    indented\n').root;
  assert.equal(yamlScalar(yamlGet(block, 'a')), 'x\ny');
  assert.equal(yamlScalar(yamlGet(block, 'b')), 'p q\n\n');
  assert.equal(yamlScalar(yamlGet(block, 'c')), '  indented\n');

  const strip = (node) => JSON.parse(JSON.stringify(node));
  const crlf = parseYamlLines(PR.replace(/\n/g, '\r\n'));
  assert.deepEqual(crlf.gaps, []);
  assert.deepEqual(strip(crlf.root), strip(parseYamlLines(PR).root));
});

test('[6.105] anchors, aliases, merge keys, tags, a second document and a flow collection over several lines are gaps naming the line, and the rest is read', () => {
  const anchors = parseYamlLines(AUTORUN_FILES['.github/workflows/anchors.yml']);
  assert.ok(anchors.gaps.some((g) => /anchor at line 2/.test(g.reason)), JSON.stringify(anchors.gaps));
  assert.ok(anchors.gaps.some((g) => /merge key at line 6/.test(g.reason)), JSON.stringify(anchors.gaps));
  assert.equal(yamlScalar(yamlGet(anchors.root, 'on')), 'push');
  const make = yamlGet(yamlGet(yamlGet(yamlGet(anchors.root, 'jobs'), 'a'), 'steps').items[0], 'run');
  assert.deepEqual([make.value, make.line], ['make', 8]);

  const reasonsOf = (text) => parseYamlLines(text).gaps.map((g) => g.reason);
  assert.ok(reasonsOf('a: !!str x').some((r) => /tag at line 1/.test(r)));
  const second = parseYamlLines('---\na: 1\n---\nb: 2\n');
  assert.ok(second.gaps.some((g) => /second document at line 3/.test(g.reason)));
  assert.equal(yamlScalar(yamlGet(second.root, 'a')), '1');
  // content after a document-end marker is another document too, never dropped in silence
  const ended = parseYamlLines('a: 1\n...\n\nb: 2\n');
  assert.deepEqual(ended.gaps.map((g) => g.reason), [`second document at line 4; ${SUFFIX}`]);
  assert.equal(yamlScalar(yamlGet(ended.root, 'a')), '1');
  assert.deepEqual(parseYamlLines('a: 1\n...\n# done\n').gaps, []);
  assert.ok(reasonsOf('a: [1,\n  2]\n').some((r) => /flow collection over several lines at line 1/.test(r)));
  assert.ok(reasonsOf('? k\n: v\n').some((r) => /complex key at line 1/.test(r)));
  assert.ok(reasonsOf('a:\n\tb: 1\n').some((r) => /tab at line 2/.test(r)));
  assert.ok(reasonsOf('a: *x\n').some((r) => /alias at line 1/.test(r)));

  // Each unsupported construct is an unsupported node where a value would sit.
  const tabbed = parseYamlLines('a:\n\tb: 1\n');
  assert.deepEqual(yamlGet(tabbed.root, 'a'), { kind: 'unsupported', line: 2 });
  const complex = parseYamlLines('? k\n: v\nz: 1\n');
  assert.deepEqual(complex.root.entries.map((e) => [e.key, e.value.kind]), [['?', 'unsupported'], ['z', 'scalar']]);
  assert.equal(parseYamlLines('a: !!str x').root.entries[0].value.kind, 'unsupported');

  // A flow collection that closes on a later line is one gap, and the rest is read.
  const later = parseYamlLines('on:\n  push:\n    branches: [\n      main,\n      dev\n    ]\njobs:\n  a:\n    steps:\n      - run: make\n');
  assert.deepEqual(later.gaps.map((g) => g.line), [3]);
  assert.match(later.gaps[0].reason, /^flow collection over several lines at line 3; /);
  assert.deepEqual(yamlGet(yamlGet(yamlGet(later.root, 'on'), 'push'), 'branches'), { kind: 'unsupported', line: 3 });
  const laterRun = yamlGet(yamlGet(yamlGet(yamlGet(later.root, 'jobs'), 'a'), 'steps').items[0], 'run');
  assert.deepEqual([laterRun.value, laterRun.line], ['make', 10]);

  // An unclosed flow collection is one gap and linear time, not a rescan per line.
  const began = Date.now();
  const unclosed = parseYamlLines('a: [\n'.repeat(20000));
  assert.ok(Date.now() - began < 2000, `took ${Date.now() - began} ms`);
  assert.ok(unclosed.gaps.length <= 2, String(unclosed.gaps.length));

  const dup = parseYamlLines('a: 1\na: 2\n');
  assert.ok(dup.gaps.some((g) => /line 1/.test(g.reason) && /line 2/.test(g.reason)));
  assert.equal(yamlScalar(yamlGet(dup.root, 'a')), '2');
  // a repeated key from the repository is quoted with its invisible characters spelled out
  const hostileDup = parseYamlLines('"k\u202E": 1\n"k\u202E": 2\n').gaps.map((g) => g.reason);
  assert.deepEqual(hostileDup, [`repeated key "k\\u{202E}" at line 2, first at line 1; ${SUFFIX}`]);

  const deep = Array.from({ length: 300 }, (_, i) => `${'  '.repeat(i)}a:`).join('\n');
  assert.equal(YAML_MAX_DEPTH, 256);
  let deepGaps = [];
  assert.doesNotThrow(() => { deepGaps = parseYamlLines(deep).gaps; });
  assert.ok(deepGaps.some((g) => /deeper than 256 levels at line 257/.test(g.reason)), JSON.stringify(deepGaps));
  assert.doesNotThrow(() => parseYamlLines('- '.repeat(10000)));
  assert.doesNotThrow(() => parseYamlLines('['.repeat(10000)));
  assert.doesNotThrow(() => parseYamlLines('a: ' + '['.repeat(10000)));

  for (const text of [PR, 'a: !!str x', '---\na: 1\n---\nb: 2\n', 'a: [1,\n  2]\n', '? k\n: v\n', 'a:\n\tb: 1\n', 'a: 1\na: 2\n', deep]) {
    for (const gap of parseYamlLines(text).gaps) {
      assert.ok(gap.reason.endsWith(SUFFIX), gap.reason);
      assert.ok(Number.isInteger(gap.line) && gap.line >= 1);
    }
  }
});

test('[6.105] the JSONC reader reads comments and trailing commas and gives every key and value its line', () => {
  const settings = parseJsoncLines(SETTINGS);
  assert.equal(settings.error, null);
  const root = settings.root;
  const allow = jsonGet(jsonGet(root, 'permissions'), 'allow');
  assert.deepEqual(allow.items.map((i) => [i.value, i.line]), [['Bash(npm run test:*)', 5], ['Bash(git push:*)', 6]]);
  assert.equal(jsonGet(jsonGet(root, 'permissions'), 'defaultMode').line, 8);
  assert.deepEqual(jsonGet(root, 'enableAllProjectMcpServers'), { kind: 'boolean', value: true, line: 10 });
  const hooks = jsonGet(root, 'hooks');
  const post = jsonGet(jsonGet(hooks, 'PostToolUse').items[0], 'hooks').items[0];
  const postEntry = post.entries.find((e) => e.key === 'command');
  assert.equal(postEntry.line, 16);
  const start = jsonGet(jsonGet(hooks, 'SessionStart').items[0], 'hooks').items[0];
  assert.equal(start.entries.find((e) => e.key === 'command').line, 22);

  const dev = parseJsoncLines(DEVCONTAINER).root;
  assert.equal(jsonGet(dev, 'postStartCommand'), undefined);
  assert.equal(dev.entries.find((e) => e.key === 'postAttachCommand').line, 12);
  assert.deepEqual(jsonGet(dev, 'postCreateCommand').entries.map((e) => [e.key, e.line]), [['deps', 8], ['hooks', 9]]);

  const strings = parseJsoncLines('{"u": "https://x.invalid/a//b", "c": "/* no */"}').root;
  assert.equal(jsonGet(strings, 'u').value, 'https://x.invalid/a//b');
  assert.equal(jsonGet(strings, 'c').value, '/* no */');
  assert.equal(jsonGet(parseJsoncLines('{"a": 1, "a": 2}').root, 'a').value, 2);
});

test('[6.105] malformed JSON, CRLF files, a byte-order mark and 10,000 levels of nesting give a line, never a crash', () => {
  const missing = parseJsoncLines('{\n  "a": 1\n  "b": 2\n}');
  assert.equal(missing.root, null);
  assert.equal(missing.error.line, 3);
  assert.match(missing.error.reason, /^JSON syntax error at line 3: /);

  const bom = parseJsoncLines('\uFEFF{"a": 1}');
  assert.equal(bom.error, null);
  assert.equal(jsonGet(bom.root, 'a').value, 1);

  const strip = (node) => JSON.parse(JSON.stringify(node));
  const crlf = parseJsoncLines(SETTINGS.replace(/\n/g, '\r\n'));
  assert.equal(crlf.error, null);
  assert.deepEqual(strip(crlf.root), strip(parseJsoncLines(SETTINGS).root));

  assert.equal(JSONC_MAX_DEPTH, 256);
  let deep = { error: { line: 0, reason: '' } };
  assert.doesNotThrow(() => { deep = parseJsoncLines('['.repeat(10000)); });
  assert.match(deep.error?.reason ?? '', /deeper than 256 levels at line 1/);
  assert.equal(deep.error?.line, 1);

  assert.equal(parseJsoncLines('{\n"a": "abc').error.line, 2);
  assert.equal(parseJsoncLines('{\n"a": 1,\n/* never closed\n').error.line, 3);
  assert.equal(parseJsoncLines('').error.line, 1);
  // no value at all (empty, blank or comments only) says so, for a reader that takes it as an empty object
  for (const blank of ['', '  \r\n', '\uFEFF', '// x\n/* y */\n']) assert.equal(parseJsoncLines(blank).error.empty, true, JSON.stringify(blank));
  for (const broken of ['{', '// x\n[1,', '/* never closed']) assert.equal(parseJsoncLines(broken).error.empty, undefined, broken);

  for (const text of ['', '{', '[1,', '{"a":', '"\\u12', '1e', '-', '/', '{"a" 1}', '\u0000', '{}{}', 'nul', '[1 2]', '\uD800']) {
    assert.doesNotThrow(() => parseJsoncLines(text), JSON.stringify(text));
    assert.doesNotThrow(() => parseYamlLines(text), JSON.stringify(text));
  }
  assert.doesNotThrow(() => parseJsoncLines(null));
  assert.doesNotThrow(() => parseYamlLines(undefined));
});
