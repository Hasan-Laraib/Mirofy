// `gate` over MCP: a coding agent checks its own change before saying it is
// done. The same verdict `mirofy gate` gives; every argument checked before
// the repository is read; the registry, the only network access, refused
// unless the user started the server with --allow-network.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixtureEnv } from './helpers/receipt-fixture.mjs';
import { handleMessage, TOOLS } from '../../mcp/src/server.mjs';
import { gateForRepository } from '../../explain/src/gate-repo.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-mcp-gate-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const env = fixtureEnv(tmp);
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../core/bin/mirofy.mjs');

const TEST = "import { it } from 'node:test';\nimport { add } from './math.js';\nit('adds', () => {\n  if (add(1, 2) !== 3) throw new Error('no');\n});\n";

// main: a function and its test. skip: the test skipped. clean: the function edited.
const dir = path.join(tmp, 'repo');
fs.mkdirSync(dir);
const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
  { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const write = (entries) => {
  for (const [file, text] of Object.entries(entries)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
};
const commit = (message) => { git('add', '-A'); git('commit', '-q', '-m', message); };
git('init', '-q', '-b', 'main');
write({ 'src/math.js': 'export const add = (a, b) => a + b;\n', 'src/math.test.js': TEST });
commit('base');
for (const [name, entries] of /** @type {Array<[string, Record<string, string>]>} */ ([
  ['skip', { 'src/math.test.js': TEST.replace("it('adds'", "it.skip('adds'") }],
  ['clean', { 'src/math.js': 'export const add = (a, b) => b + a;\n' }],
])) {
  git('checkout', '-q', '-b', name, 'main');
  write(entries);
  commit(name);
  git('checkout', '-q', 'main');
}

/** A context whose gate reads the fixture, recording each call. */
function contextFor({ allowNetwork = false } = {}) {
  const calls = [];
  return {
    calls,
    model: { components: [], relationships: [] },
    graph: null,
    allowNetwork,
    gateFor: (options) => {
      calls.push(options);
      const { directory, policy, registry, ...rest } = options;
      return gateForRepository(path.resolve(dir, directory ?? '.'), { ...rest, policyPath: policy, registry: allowNetwork && registry === true });
    },
  };
}
/** @param {object} args @param {any} context */
const call = async (args, context) => handleMessage(
  { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'gate', arguments: args } }, context);

test('gate is the 22nd tool: listed, read-only, with a closed schema and the description an agent needs', () => {
  assert.equal(TOOLS.length, 22);
  const tool = TOOLS.find((t) => t.name === 'gate');
  assert.ok(tool, 'gate is not advertised');
  assert.ok(tool.description.startsWith("Check a change against the repository's gate policy before saying it is done"));
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ['body', 'directory', 'policy', 'range', 'registry', 'staged']);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.annotations.destructiveHint, false);
  assert.match(tool.description, /--allow-network/);

  const listed = handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, contextFor());
  assert.equal(listed.result.tools.length, 22);
  assert.ok(listed.result.tools.some((t) => t.name === 'gate'));
});

test('tools/call gate gives the text verdict and the verdict as JSON, the same as the CLI', async () => {
  const context = contextFor();
  const blocked = (await call({ range: 'main..skip' }, context)).result;
  assert.equal(blocked.isError, false, blocked.content[0].text);
  assert.match(blocked.content[0].text, /^BLOCK {2}1 reason/m);
  assert.match(blocked.content[0].text, /test-skipped/);
  const verdict = JSON.parse(blocked.content[1].text);
  assert.equal(verdict.kind, 'gate');
  assert.equal(verdict.verdict, 'block');
  assert.deepEqual(verdict.reasons.map((reason) => reason.id), ['test-skipped']);

  const fromCli = spawnSync(process.execPath, [cli, 'gate', '--range', 'main..skip', '--format', 'json'], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(fromCli.status, 0, fromCli.stderr);
  assert.deepEqual(JSON.parse(fromCli.stdout), verdict, 'the MCP verdict is the CLI verdict');

  const clean = (await call({ range: 'main..clean', body: 'Swap the operands.' }, context)).result;
  assert.equal(clean.isError, false, clean.content[0].text);
  assert.equal(JSON.parse(clean.content[1].text).verdict, 'pass');
  assert.deepEqual(context.calls.at(-1), { range: 'main..clean', body: 'Swap the operands.' });

  // The working tree, the default: nothing changed, so a pass.
  assert.equal(JSON.parse((await call({}, context)).result.content[1].text).verdict, 'pass');
});

test('registry: true without --allow-network is a tool error, and the repository is never read', async () => {
  const context = contextFor();
  const refused = (await call({ range: 'main..clean', registry: true }, context)).result;
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /--allow-network/);
  assert.deepEqual(context.calls, []);

  // With it, the flag reaches the host.
  const allowed = contextFor({ allowNetwork: true });
  const answer = (await call({ range: 'main..clean', registry: true }, allowed)).result;
  assert.equal(answer.isError, false, answer.content[0].text);
  assert.equal(allowed.calls[0].registry, true);
});

test('gate refuses what it does not take before reading anything', async () => {
  const context = contextFor();
  const refusals = /** @type {Array<[object, RegExp]>} */ ([
    [{ prove: 'npm test' }, /never runs a command/],
    [{ verbose: true }, /unknown argument/],
    [{ directory: '../elsewhere' }, /no \.\. segment/],
    [{ directory: '/etc' }, /relative/],
    [{ directory: 'C:\\Windows' }, /relative/],
    [{ policy: '../policy.json' }, /no \.\. segment/],
    [{ staged: 'yes' }, /true or false/],
    [{ staged: true, range: 'main..skip' }, /give one, not both/],
    [{ range: '' }, /base\.\.head/],
    [{ body: 42 }, /a string/],
    [{ registry: 'true' }, /true or false/],
  ]);
  for (const [args, message] of refusals) {
    const answer = (await call(args, context)).result;
    assert.equal(answer.isError, true, JSON.stringify(args));
    assert.match(answer.content[0].text, message, JSON.stringify(args));
  }
  assert.deepEqual(context.calls, []);
  const bare = (await call({}, { model: { components: [], relationships: [] }, graph: null })).result;
  assert.equal(bare.isError, true);
  assert.match(bare.content[0].text, /no access to the repository/);
  // A range git cannot read is the gate's own error, as tool content.
  const unknown = (await call({ range: 'main..no-such-branch' }, context)).result;
  assert.equal(unknown.isError, true);
});

test('mirofy mcp serves gate from the repository it stands in; --allow-network is what lets registry through', () => {
  const model = path.join(tmp, 'mcp-model.json');
  fs.writeFileSync(model, JSON.stringify({ components: [], relationships: [] }));
  const serve = (extra, calls) => {
    const input = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      ...calls.map((args, index) => ({ jsonrpc: '2.0', id: index + 2, method: 'tools/call', params: { name: 'gate', arguments: args } })),
    ].map((message) => JSON.stringify(message)).join('\n');
    const served = spawnSync(process.execPath, [cli, 'mcp', '--model', model, '--graph', path.join(tmp, 'no-graph.json'), ...extra],
      { cwd: dir, env, encoding: 'utf8', input: `${input}\n` });
    assert.equal(served.status, 0, served.stderr);
    const lines = served.stdout.trim().split('\n').map((line) => JSON.parse(line));
    return (id) => lines.find((line) => line.id === id)?.result;
  };
  const answers = serve([], [{ range: 'main..skip', directory: 'src' }, { range: 'main..clean', registry: true }]);
  assert.equal(answers(1).tools.length, 22);
  assert.equal(answers(2).isError, false, answers(2).content[0].text);
  assert.equal(JSON.parse(answers(2).content[1].text).verdict, 'block');
  assert.equal(answers(3).isError, true);
  assert.match(answers(3).content[0].text, /--allow-network/);

  // The flag takes no value: the flag after it is still read.
  const allowed = serve(['--allow-network', '--rules', path.join(tmp, 'no-rules.json')], [{ range: 'main..clean', registry: true }]);
  assert.equal(allowed(2).isError, false, allowed(2).content[0].text);
  assert.equal(JSON.parse(allowed(2).content[1].text).verdict, 'pass');
});
