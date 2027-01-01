// The Lanes, Receipt and Autorun pages inside hosts that support MCP Apps.
//
// A client that can show a page (the `io.modelcontextprotocol/ui` extension
// with the app mime type: per request in 2026-07-28, in `initialize` in
// 2024-11-05) sees the four UI tools name the viewer, and their results carry
// the page in `_meta`. The text the model reads is the same either way.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleMessage, MCP_MAX_IMPACT_FILES, PAGE_LIMIT_BYTES, TOOLS, UI_TOOLS } from '../../mcp/src/server.mjs';
import { APP_MIME, META, MODERN_VERSION, UI_EXTENSION } from '../../mcp/src/protocol.mjs';
import { PAGE_META_KEY, VIEWER_URI } from '../../mcp/src/app-view.mjs';
import { makeAutorunFixture } from './helpers/autorun-fixture.mjs';
import { makeLanesFixture } from './helpers/lanes-fixture.mjs';
import { fixtureEnv, makeReceiptFixture } from './helpers/receipt-fixture.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MIROFY = path.join(ROOT, 'packages', 'core', 'bin', 'mirofy.mjs');
const PAGE = '<!DOCTYPE html><p>page</p>';
const UI_CAPABILITIES = { extensions: { [UI_EXTENSION]: { mimeTypes: [APP_MIME] } } };

const lanesReport = {
  mode: 'refs', baseRef: 'main', base: { sha: 'a'.repeat(40) }, mergeChecks: 'no merge check', lanes: [], pairs: [], hubs: [],
  order: [], notes: {}, gaps: [], claim: 'structural only',
};
const receiptReport = { change: { files: { changed: 0 } } };
const autorunReport = { entries: [], unicode: [], gaps: [] };

/**
 * A context with fake hosts, and `pageFor` recording what it was asked for.
 *
 * @param {{page?: string|null|Error, session?: object}} [options]
 * @returns {{context: any, calls: Array<[string, any]>}}
 */
function makeContext({ page = PAGE, session } = {}) {
  /** @type {Array<[string, any]>} */
  const calls = [];
  const context = {
    model: { components: [], relationships: [] },
    graph: null,
    serverInfo: { name: 'mirofy', version: '9.9.9' },
    lanesFor: async () => ({ report: lanesReport, warnings: [] }),
    receiptFor: async () => ({ receipt: receiptReport, warnings: [] }),
    autorunFor: async () => ({ report: autorunReport, warnings: ['one warning'] }),
    pageFor: async (tool, value) => {
      calls.push([tool, value]);
      if (page instanceof Error) throw page;
      return page;
    },
    ...(session ? { session } : {}),
  };
  return { context, calls };
}

/** @param {object} params @param {object} capabilities */
const modernParams = (params, capabilities) => ({
  ...params, _meta: { [META.protocolVersion]: MODERN_VERSION, [META.clientCapabilities]: capabilities },
});
/** @param {any} context @param {string} method @param {object} params @param {object} [capabilities] @returns {Promise<any>} */
const modern = async (context, method, params, capabilities = UI_CAPABILITIES) => (await handleMessage(
  { jsonrpc: '2.0', id: 1, method, params: modernParams(params, capabilities) }, context)).result;
/** @returns {Promise<any>} */
const legacy = async (context, method, params) => (await handleMessage({ jsonrpc: '2.0', id: 1, method, params }, context)).result;

const autorunCall = { name: 'autorun', arguments: {} };

test('tools/list names the viewer on exactly the four UI tools, for a client that can show it', async () => {
  assert.deepEqual(UI_TOOLS, ['lanes', 'lanes_plan', 'receipt', 'autorun']);
  assert.equal(PAGE_LIMIT_BYTES, 4 * 1024 * 1024);
  const { context } = makeContext();
  const withUi = await modern(context, 'tools/list', {});
  const marked = withUi.tools.filter((tool) => tool._meta?.ui?.resourceUri === 'ui://mirofy/viewer').map((tool) => tool.name);
  assert.deepEqual(marked.sort(), [...UI_TOOLS].sort());
  assert.equal(withUi.tools.filter((tool) => tool._meta !== undefined).length, 4);
  const without = await modern(context, 'tools/list', {}, {});
  assert.ok(without.tools.every((tool) => tool._meta === undefined));
  assert.ok(TOOLS.every((tool) => tool._meta === undefined), 'TOOLS is never changed');
  assert.equal(withUi.cacheScope, 'private');
  assert.equal(withUi.ttlMs, 3600000);
  // The copies differ from TOOLS in _meta alone.
  assert.deepEqual(withUi.tools.map(({ _meta, ...tool }) => tool), JSON.parse(JSON.stringify(TOOLS)));
});

test('a host without pageFor never names the viewer, even to a client that can show it', async () => {
  const context = { ...makeContext().context, pageFor: undefined };
  const modernList = await modern(context, 'tools/list', {});
  assert.ok(modernList.tools.every((tool) => tool._meta === undefined));
  const session = { ...context, session: {} };
  await legacy(session, 'initialize', { capabilities: UI_CAPABILITIES });
  assert.ok((await legacy(session, 'tools/list', {})).tools.every((tool) => tool._meta === undefined));
});

test('a modern autorun call with UI support carries the page; its content is the same as without', async () => {
  const { context, calls } = makeContext();
  const withUi = await modern(context, 'tools/call', autorunCall);
  assert.equal(withUi._meta[PAGE_META_KEY], PAGE);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'autorun');
  assert.deepEqual(calls[0][1], { report: autorunReport, warnings: ['one warning'] });

  const plain = makeContext();
  const without = await modern(plain.context, 'tools/call', autorunCall, {});
  assert.equal(plain.calls.length, 0, 'pageFor is never called without UI support');
  assert.equal(PAGE_META_KEY in without._meta, false);
  assert.deepEqual(withUi.content, without.content);
  assert.equal(withUi.isError, false);
});

test('lanes, lanes_plan and receipt hand pageFor the report they rendered as text', async () => {
  const { context, calls } = makeContext();
  const lanes = await modern(context, 'tools/call', { name: 'lanes', arguments: { refs: ['a', 'b'] } });
  const plan = await modern(context, 'tools/call', { name: 'lanes_plan', arguments: { scopes: { x: ['x/**'], y: ['y/**'] } } });
  const receipt = await modern(context, 'tools/call', { name: 'receipt', arguments: {} });
  for (const answer of [lanes, plan, receipt]) assert.equal(answer._meta[PAGE_META_KEY], PAGE);
  assert.deepEqual(calls.map(([tool]) => tool), ['lanes', 'lanes_plan', 'receipt']);
  assert.equal(calls[0][1].report, lanesReport);
  assert.equal(calls[1][1].report, lanesReport);
  assert.equal(calls[2][1].receipt, receiptReport);
});

test('a refused UI tool call draws no page', async () => {
  const { context, calls } = makeContext();
  const refused = await modern(context, 'tools/call', { name: 'lanes', arguments: { refs: ['only-one'] } });
  assert.equal(refused.isError, true);
  assert.equal(PAGE_META_KEY in refused._meta, false);
  assert.equal(calls.length, 0);
});

test('legacy: initialize with UI support remembers it in the session; no session, no page', async () => {
  const { context, calls } = makeContext({ session: {} });
  await legacy(context, 'initialize', { capabilities: UI_CAPABILITIES });
  const answer = await legacy(context, 'tools/call', autorunCall);
  assert.equal(answer._meta[PAGE_META_KEY], PAGE);
  assert.equal(calls.length, 1);
  const listed = await legacy(context, 'tools/list', {});
  assert.equal(listed.tools.find((tool) => tool.name === 'autorun')._meta.ui.resourceUri, VIEWER_URI);

  const fresh = makeContext();
  await legacy(fresh.context, 'initialize', { capabilities: UI_CAPABILITIES });
  const bare = await legacy(fresh.context, 'tools/call', autorunCall);
  assert.equal(bare._meta, undefined);
  assert.equal(fresh.calls.length, 0);
  assert.deepEqual(Object.keys(bare), ['content', 'isError'], 'the 2024-11-05 result is unchanged');

  // A later initialize without the extension turns it off again.
  await legacy(context, 'initialize', { capabilities: {} });
  assert.equal((await legacy(context, 'tools/call', autorunCall))._meta, undefined);
});

test('only a legacy initialize writes the session: a modern one leaves it as it was', async () => {
  const session = {};
  const { context } = makeContext({ session });
  await legacy(context, 'initialize', { capabilities: UI_CAPABILITIES });
  assert.equal(session.ui, true);
  await modern(context, 'initialize', { capabilities: {} }, {});
  assert.equal(session.ui, true, 'a modern initialize without UI does not turn it off');
  assert.equal((await legacy(context, 'tools/call', autorunCall))._meta[PAGE_META_KEY], PAGE);

  const fresh = {};
  await modern(makeContext({ session: fresh }).context, 'initialize', { capabilities: UI_CAPABILITIES }, UI_CAPABILITIES);
  assert.deepEqual(fresh, {}, 'nor does a modern one with UI turn it on');
});

test('a page over 4 MB is not attached, and the content says so', async () => {
  const big = 'x'.repeat(PAGE_LIMIT_BYTES + 1);
  const { context } = makeContext({ page: big });
  const answer = await modern(context, 'tools/call', autorunCall);
  assert.equal(PAGE_META_KEY in answer._meta, false);
  const plain = await modern(makeContext().context, 'tools/call', autorunCall, {});
  assert.deepEqual(answer.content.slice(0, -1), plain.content);
  const last = answer.content.at(-1).text;
  assert.match(last, /--format html/);
  assert.equal(last, `The page was ${PAGE_LIMIT_BYTES + 1} bytes, over the 4 MB an app view takes; run the command with --format html to write it.`);
  // Exactly at the limit is attached.
  const edge = await modern(makeContext({ page: 'x'.repeat(PAGE_LIMIT_BYTES) }).context, 'tools/call', autorunCall);
  assert.equal(edge._meta[PAGE_META_KEY].length, PAGE_LIMIT_BYTES);
});

test('pageFor throwing, returning null or absent leaves the result as it was', async () => {
  const plain = await modern(makeContext().context, 'tools/call', autorunCall, {});
  for (const context of [
    makeContext({ page: new Error('boom') }).context,
    makeContext({ page: null }).context,
    { ...makeContext().context, pageFor: undefined },
    { ...makeContext().context, pageFor: () => { throw new Error('sync boom'); } },
  ]) {
    const answer = await modern(context, 'tools/call', autorunCall);
    assert.deepEqual(answer.content, plain.content);
    assert.equal(answer.isError, false);
    assert.equal(PAGE_META_KEY in answer._meta, false);
  }
});

test('summary with UI support carries no page and never asks for one', async () => {
  const { context, calls } = makeContext();
  const answer = await modern(context, 'tools/call', { name: 'summary', arguments: {} });
  assert.equal(PAGE_META_KEY in answer._meta, false);
  assert.equal(calls.length, 0);
});

// ---- mirofy mcp renders the page with the code --format html uses ----

let tmp;
let fixture;
let env;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mirofy-mcp-app-'));
  fixture = makeAutorunFixture(tmp);
  ({ env } = fixture);
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Run `mirofy mcp` in a repository, one modern request per call; the results by call. */
function serveAll(cwd, runEnv, calls, capabilities) {
  const model = path.join(tmp, 'model.json');
  fs.writeFileSync(model, JSON.stringify({ components: [], relationships: [] }));
  const input = calls.map((call, index) => JSON.stringify({
    jsonrpc: '2.0', id: index + 1, method: 'tools/call', params: modernParams(call, capabilities),
  })).join('\n');
  const served = spawnSync(process.execPath, [MIROFY, 'mcp', '--model', model, '--graph', path.join(tmp, 'no-graph.json')],
    { cwd, env: runEnv, encoding: 'utf8', input: `${input}\n` });
  assert.equal(served.status, 0, served.stderr);
  const lines = served.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, calls.length, 'stdout holds the responses and nothing else');
  return calls.map((_, index) => lines.find((line) => line.id === index + 1).result);
}

/** The git environment the lanes fixture was built with: no global or system config, a fixed identity. */
const lanesFixtureEnv = (dir) => ({
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dir, 'lanes-gitconfig'),
  GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
});
/** An environment whose temporary directory is `scratch` alone, so what the server leaves there can be seen. */
const privateTmp = (runEnv, scratch) => {
  fs.mkdirSync(scratch, { recursive: true });
  return { ...runEnv, TMPDIR: scratch, TEMP: scratch, TMP: scratch };
};

const serve = (capabilities) => serveAll(fixture.dir, env, [autorunCall], capabilities)[0];

/** The page `mirofy <args> --format html` writes, run in `cwd`. */
function cliPage(cwd, runEnv, args, name) {
  const out = path.join(tmp, `cli-${name}.html`);
  // A temporary directory of its own: lanes-map.test.mjs, running beside this file, counts the scratch
  // directories in the shared one.
  const cli = spawnSync(process.execPath, [MIROFY, ...args, '--format', 'html', '--out', out],
    { cwd, env: privateTmp(runEnv, path.join(tmp, `cli-scratch-${name}`)), encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  return fs.readFileSync(out, 'utf8');
}

test('mirofy mcp attaches the autorun page --format html writes, only for a client that can show it', () => {
  const withUi = serve(UI_CAPABILITIES);
  assert.equal(withUi.isError, false, withUi.content?.[0]?.text);
  const page = withUi._meta[PAGE_META_KEY];
  assert.equal(typeof page, 'string');
  assert.ok(page.startsWith('<!DOCTYPE html>'));
  assert.ok(page.includes('<meta name="generator" content="mirofy autorun">'));
  assert.ok(page.includes(`<title>`) && page.includes(path.basename(fixture.dir)), 'titled after the repository directory');

  assert.equal(page, cliPage(fixture.dir, env, ['autorun'], 'autorun'), 'the same bytes the CLI writes');

  const without = serve({});
  assert.equal(PAGE_META_KEY in without._meta, false);
  assert.deepEqual(without.content, withUi.content);
});

test('mirofy mcp attaches the lanes, lanes_plan and receipt pages their --format html writes', async () => {
  const lanes = makeLanesFixture(tmp);
  const lanesEnv = { ...process.env, ...lanesFixtureEnv(tmp) };
  const lanesScratch = path.join(tmp, 'lanes-scratch');
  const [refsPage, planPage] = serveAll(lanes.dir, privateTmp(lanesEnv, lanesScratch), [
    { name: 'lanes', arguments: { refs: ['report', 'docs', 'rename'], base: 'main' } },
    { name: 'lanes_plan', arguments: { scopes: { lib: ['src/lib/**'], app: ['src/app.js'] }, base: 'main' } },
  ], UI_CAPABILITIES).map((answer) => {
    assert.equal(answer.isError, false, answer.content?.[0]?.text);
    return answer._meta[PAGE_META_KEY];
  });
  assert.equal(refsPage, cliPage(lanes.dir, lanesEnv, ['lanes', 'report', 'docs', 'rename', '--base', 'main'], 'lanes'));
  assert.equal(planPage, cliPage(lanes.dir, lanesEnv, ['lanes', '--scope', 'lib=src/lib/**', '--scope', 'app=src/app.js', '--base', 'main'], 'plan'));

  const receipt = await makeReceiptFixture(tmp);
  const receiptEnv = fixtureEnv(tmp);
  const receiptScratch = path.join(tmp, 'receipt-scratch');
  const [answer] = serveAll(receipt.dir, privateTmp(receiptEnv, receiptScratch), [{ name: 'receipt', arguments: { range: 'main..feature' } }], UI_CAPABILITIES);
  assert.equal(answer.isError, false, answer.content?.[0]?.text);
  assert.ok(answer._meta[PAGE_META_KEY].startsWith('<!DOCTYPE html>'));
  assert.equal(answer._meta[PAGE_META_KEY],
    cliPage(receipt.dir, receiptEnv, ['receipt', '--range', 'main..feature', '--max-files', String(MCP_MAX_IMPACT_FILES)], 'receipt'));
  assert.ok(refsPage.includes('<svg'), 'the lanes page draws its diagram, through a scratch directory');
  assert.deepEqual(fs.readdirSync(lanesScratch), [], 'every lanes scratch directory is removed');
  assert.deepEqual(fs.readdirSync(receiptScratch), [], 'every receipt scratch directory is removed');
});
