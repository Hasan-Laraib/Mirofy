// MCP 2026-07-28 beside 2024-11-05, from one server.
//
// A 2026-07-28 client never shakes hands: each request says in `params._meta`
// which version it speaks and what it can do. Anything without that key is a
// 2024-11-05 client, and must see what it always saw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleMessage, TOOLS, ERRORS } from '../../mcp/src/server.mjs';
import {
  APP_MIME, CACHE, META, MODERN_VERSION, UI_EXTENSION, requestEra, supportsUi,
} from '../../mcp/src/protocol.mjs';

const serverInfo = { name: 'mirofy', version: '9.9.9' };
const context = {
  model: {
    components: [
      { id: 'web', kind: 'frontend', labels: ['Web'], sources: [{ path: 'src/web.js' }] },
      { id: 'api', kind: 'backend', labels: ['API'], sources: [{ path: 'src/api.js' }] },
    ],
    relationships: [{ id: 'r1', from: 'web', to: 'api' }],
  },
  graph: null,
  serverInfo,
};

const modernMeta = (extra = {}) => ({
  [META.protocolVersion]: MODERN_VERSION,
  [META.clientCapabilities]: {},
  ...extra,
});

/** @returns {any} */
const send = (method, params, ctx = context) => handleMessage({ jsonrpc: '2.0', id: 7, method, params }, ctx);
const modern = (method, params = {}) => send(method, { ...params, _meta: modernMeta() });

test('the protocol constants are the published ones', () => {
  assert.equal(MODERN_VERSION, '2026-07-28');
  assert.deepEqual(META, {
    protocolVersion: 'io.modelcontextprotocol/protocolVersion',
    clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
    clientInfo: 'io.modelcontextprotocol/clientInfo',
    serverInfo: 'io.modelcontextprotocol/serverInfo',
  });
  assert.deepEqual(CACHE, { ttlMs: 3600000, cacheScope: 'public' });
  assert.equal(UI_EXTENSION, 'io.modelcontextprotocol/ui');
  assert.equal(APP_MIME, 'text/html;profile=mcp-app');
  assert.equal(ERRORS.UNSUPPORTED_VERSION, -32022);
});

test('a message is modern only when it names a protocol version in params._meta', () => {
  assert.deepEqual(requestEra({ method: 'ping' }), { era: 'legacy' });
  assert.deepEqual(requestEra({ method: 'ping', params: { _meta: { progressToken: 1 } } }), { era: 'legacy' });
  assert.deepEqual(requestEra({ method: 'ping', params: { _meta: modernMeta() } }),
    { era: 'modern', capabilities: {}, version: MODERN_VERSION });
});

test('UI support needs the extension with the app mime type', () => {
  assert.equal(supportsUi({ extensions: { [UI_EXTENSION]: { mimeTypes: [APP_MIME] } } }), true);
  assert.equal(supportsUi({ extensions: { [UI_EXTENSION]: { mimeTypes: APP_MIME } } }), false);
  assert.equal(supportsUi({ extensions: { [UI_EXTENSION]: { mimeTypes: ['text/html'] } } }), false);
  assert.equal(supportsUi({}), false);
  assert.equal(supportsUi(undefined), false);
});

test('server/discover says what is served, cacheably', () => {
  const { result } = modern('server/discover');
  assert.deepEqual(result.supportedVersions, ['2026-07-28']);
  assert.equal(result.resultType, 'complete');
  assert.equal(result.ttlMs, 3600000);
  assert.equal(result.cacheScope, 'public');
  assert.deepEqual(result._meta[META.serverInfo], serverInfo);
  assert.deepEqual(result.capabilities, {
    tools: { listChanged: false },
    resources: {},
    extensions: { [UI_EXTENSION]: { mimeTypes: [APP_MIME] } },
  });
  assert.equal(typeof result.instructions, 'string');
  assert.match(result.instructions, /file:line/);
});

test('a modern tools/list is the legacy list, decorated and cacheable by this client alone', () => {
  const { result } = modern('tools/list');
  assert.equal(result.resultType, 'complete');
  assert.equal(result.ttlMs, 3600000);
  // Its _meta varies with each client's UI support, so no shared cache may keep it.
  assert.equal(result.cacheScope, 'private');
  assert.deepEqual(result._meta, { [META.serverInfo]: serverInfo });
  assert.deepEqual(result.tools, send('tools/list').result.tools);
});

test('a modern tools/call carries the same content and is not cacheable', () => {
  const params = { name: 'summary', arguments: {} };
  const { result } = modern('tools/call', params);
  assert.equal(result.resultType, 'complete');
  assert.deepEqual(result._meta, { [META.serverInfo]: serverInfo });
  assert.equal('ttlMs' in result, false);
  assert.equal('cacheScope' in result, false);
  assert.deepEqual(result.content, send('tools/call', params).result.content);
});

test('a modern tool error is still a complete result, synchronous or not', async () => {
  const sync = modern('tools/call', { name: 'nonesuch' }).result;
  assert.equal(sync.isError, true);
  assert.equal(sync.resultType, 'complete');
  assert.deepEqual(sync._meta, { [META.serverInfo]: serverInfo });

  const failing = { ...context, autorunFor: async () => { throw new Error('no repository'); } };
  const params = { name: 'autorun', arguments: {} };
  const answered = (await send('tools/call', { ...params, _meta: modernMeta() }, failing)).result;
  assert.equal(answered.isError, true);
  assert.equal(answered.resultType, 'complete');
  assert.deepEqual(answered._meta, { [META.serverInfo]: serverInfo });
  assert.equal('ttlMs' in answered, false);
  assert.equal('resultType' in (await send('tools/call', params, failing)).result, false);
});

test('an asynchronous tool answer is decorated after it resolves', async () => {
  const scented = { ...context, scentFor: async () => { throw new Error('x'); } };
  const answered = (await send('tools/call', {
    name: 'scent_smell', arguments: { paths: ['a.js'] }, _meta: modernMeta(),
  }, scented)).result;
  assert.equal(answered.resultType, 'complete');
  assert.deepEqual(answered._meta, { [META.serverInfo]: serverInfo });
});

test('another version is refused with what is supported and what was asked', () => {
  for (const [sent, requested] of [['2024-11-05', '2024-11-05'], [42, '42']]) {
    const response = send('tools/list', { _meta: modernMeta({ [META.protocolVersion]: sent }) });
    assert.deepEqual(response.error, {
      code: -32022,
      message: 'Unsupported protocol version',
      data: { supported: ['2026-07-28'], requested },
    });
  }
});

test('a version that cannot be made a string is refused, not thrown on', () => {
  const response = send('ping', { _meta: modernMeta({ [META.protocolVersion]: JSON.parse('{"toString":1}') }) });
  assert.equal(response.error.code, -32022);
  assert.equal(response.error.data.requested, 'a non-string value');
});

test('a deeply nested array version is refused on the request id, not overflowed on', () => {
  let version = [];
  for (let depth = 0; depth < 100000; depth += 1) version = [version];
  const response = send('tools/list', { _meta: modernMeta({ [META.protocolVersion]: version }) });
  assert.equal(response.id, 7);
  assert.equal(response.error.code, -32022);
  assert.equal(response.error.data.requested, 'a non-string value');
});

test('a modern unknown method is not found, on the request id', () => {
  const response = modern('nonesuch/method');
  assert.equal(response.id, 7);
  assert.equal(response.error.code, -32601);
  assert.equal('result' in response, false);
});

test('a modern tools/call without a name is invalid params', () => {
  const response = modern('tools/call', { arguments: {} });
  assert.equal(response.id, 7);
  assert.equal(response.error.code, -32602);
  assert.equal('result' in response, false);
});

test('a modern request without client capabilities is never served', () => {
  for (const capabilities of [undefined, [], 'x', null]) {
    const meta = { [META.protocolVersion]: MODERN_VERSION };
    if (capabilities !== undefined) meta[META.clientCapabilities] = capabilities;
    for (const method of ['server/discover', 'tools/list', 'ping']) {
      const response = send(method, { _meta: meta });
      assert.equal(response.error?.code, -32602, `${method} with ${JSON.stringify(capabilities)}`);
      assert.equal('result' in response, false);
    }
  }
});

test('a modern notification draws no response, whatever its meta says', () => {
  const metas = [
    modernMeta(),
    modernMeta({ [META.protocolVersion]: '2024-11-05' }),
    { [META.protocolVersion]: MODERN_VERSION },
  ];
  for (const _meta of metas) {
    for (const method of ['tools/list', 'server/discover', 'notifications/cancelled']) {
      assert.equal(handleMessage({ jsonrpc: '2.0', method, params: { _meta } }, context), null);
    }
  }
});

test('server/discover without version meta is refused', () => {
  assert.deepEqual(send('server/discover').error, {
    code: -32602,
    message: 'server/discover needs io.modelcontextprotocol/protocolVersion and clientCapabilities in params._meta.',
  });
  assert.equal(handleMessage({ jsonrpc: '2.0', method: 'server/discover' }, context), null);
});

test('initialize still speaks 2024-11-05 and now offers resources', () => {
  assert.deepEqual(send('initialize', {}).result, {
    protocolVersion: '2024-11-05',
    capabilities: { tools: { listChanged: false }, resources: {} },
    serverInfo,
  });
});

test('initialize remembers UI support on the session the host passed', () => {
  const ui = { extensions: { [UI_EXTENSION]: { mimeTypes: [APP_MIME] } } };
  const withSession = { ...context, session: /** @type {{ui?: boolean}} */ ({}) };
  send('initialize', { capabilities: ui }, withSession);
  assert.equal(withSession.session.ui, true);
  send('initialize', { capabilities: {} }, withSession);
  assert.equal(withSession.session.ui, false);
});

test('legacy tools/list and ping are what they were', () => {
  assert.equal(JSON.stringify(send('tools/list')), JSON.stringify({ jsonrpc: '2.0', id: 7, result: { tools: TOOLS } }));
  assert.equal(JSON.stringify(send('ping')), '{"jsonrpc":"2.0","id":7,"result":{}}');
});

test('a modern ping is decorated only', () => {
  assert.deepEqual(modern('ping').result, { resultType: 'complete', _meta: { [META.serverInfo]: serverInfo } });
});
