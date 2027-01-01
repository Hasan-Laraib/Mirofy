// Resources, and the viewer page a host that supports MCP Apps shows.
//
// The server offers one resource, the viewer. The view's script is run here
// in a `node:vm` context with a fake window and document: the exact string the
// page ships, pulled out of the page, not a copy of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { handleMessage } from '../../mcp/src/server.mjs';
import { APP_MIME, META, MODERN_VERSION } from '../../mcp/src/protocol.mjs';
import { PAGE_META_KEY, VIEWER_RESOURCE, VIEWER_URI, viewerHtml } from '../../mcp/src/app-view.mjs';

const serverInfo = { name: 'mirofy', version: '9.9.9' };
const context = { model: { components: [], relationships: [] }, graph: null, serverInfo };
const modernMeta = () => ({ [META.protocolVersion]: MODERN_VERSION, [META.clientCapabilities]: {} });

/** @returns {any} */
const send = (method, params) => handleMessage({ jsonrpc: '2.0', id: 7, method, params }, context);
const modern = (method, params = {}) => send(method, { ...params, _meta: modernMeta() });

test('the viewer resource is described as the spec says', () => {
  assert.equal(VIEWER_URI, 'ui://mirofy/viewer');
  assert.equal(PAGE_META_KEY, 'io.github.hasan-laraib/page');
  assert.equal(VIEWER_RESOURCE.uri, VIEWER_URI);
  assert.equal(VIEWER_RESOURCE.name, 'mirofy-viewer');
  assert.equal(VIEWER_RESOURCE.title, 'Mirofy viewer');
  assert.equal(typeof VIEWER_RESOURCE.description, 'string');
  assert.equal(VIEWER_RESOURCE.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(VIEWER_RESOURCE._meta, { ui: { prefersBorder: true } });
});

test('resources/list offers exactly the viewer, in both eras', () => {
  for (const { result } of [send('resources/list'), modern('resources/list')]) {
    assert.equal(result.resources.length, 1);
    const [resource] = result.resources;
    assert.equal(resource.uri, 'ui://mirofy/viewer');
    assert.equal(resource.mimeType, APP_MIME);
    assert.equal(resource._meta.ui.prefersBorder, true);
  }
  assert.deepEqual(Object.keys(send('resources/list').result), ['resources']);
  const decorated = modern('resources/list').result;
  assert.equal(decorated.resultType, 'complete');
  assert.equal(decorated.ttlMs, 3600000);
  assert.equal(decorated.cacheScope, 'public');
  assert.deepEqual(decorated._meta, { [META.serverInfo]: serverInfo });
});

test('resources/read serves the viewer page, in both eras', () => {
  const legacy = send('resources/read', { uri: VIEWER_URI }).result;
  assert.deepEqual(legacy, {
    contents: [{ uri: VIEWER_URI, mimeType: APP_MIME, text: viewerHtml(), _meta: { ui: { prefersBorder: true } } }],
  });
  assert.ok(legacy.contents[0].text.startsWith('<!DOCTYPE html>'));
  assert.equal(viewerHtml(), viewerHtml());

  const decorated = modern('resources/read', { uri: VIEWER_URI }).result;
  assert.deepEqual(decorated.contents, legacy.contents);
  assert.equal(decorated.resultType, 'complete');
  assert.equal(decorated.ttlMs, 3600000);
  assert.equal(decorated.cacheScope, 'public');
  assert.deepEqual(decorated._meta, { [META.serverInfo]: serverInfo });
});

test('an unknown or missing resource is invalid params, never empty contents', () => {
  const cases = [
    [{ uri: 'ui://mirofy/other' }, 'Unknown resource "ui://mirofy/other".'],
    [{}, 'Unknown resource: resources/read needs params.uri.'],
    [undefined, 'Unknown resource: resources/read needs params.uri.'],
    [{ uri: 42 }, 'Unknown resource: params.uri must be a string.'],
  ];
  for (const [params, message] of cases) {
    for (const response of [send('resources/read', params), modern('resources/read', params ?? {})]) {
      assert.equal(response.id, 7);
      assert.equal(response.error.code, -32602);
      assert.equal('result' in response, false);
    }
    assert.equal(send('resources/read', params).error.message, message);
  }
});

test('the page loads nothing from the network and speaks the Apps protocol', () => {
  const page = viewerHtml();
  assert.doesNotMatch(page, /http:\/\//);
  assert.doesNotMatch(page, /https:\/\//);
  assert.doesNotMatch(page, /src=/i);
  for (const method of ['ui/initialize', 'ui/notifications/initialized', 'ui/notifications/tool-result',
    'ui/notifications/size-changed']) {
    assert.ok(page.includes(method), method);
  }
});

const scriptsOf = (html) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);

/** A fake window and document that record what a script does with them. */
function fakeBrowser() {
  const posts = [];
  const writes = [];
  const calls = [];
  const listeners = [];
  const observers = [];
  // Round-tripped through JSON, as postMessage clones it: objects made in the
  // vm context have that context's prototypes, which strict equality refuses.
  const parent = { postMessage: (message, origin) => posts.push({ message: JSON.parse(JSON.stringify(message)), origin }) };
  const element = (tagName) => ({
    tagName,
    className: '',
    textContent: '',
    children: [],
    appendChild(child) { this.children.push(child); return child; },
  });
  const body = {
    children: [],
    content: '',
    get textContent() { return this.content; },
    set textContent(value) { this.content = value; this.children = []; },
    appendChild(child) { this.children.push(child); return child; },
  };
  const rootElement = () => {
    const root = { box: { width: 320.4, height: 200 } };
    return { ...root, getBoundingClientRect() { return { ...this.box }; } };
  };
  const document = {
    body,
    documentElement: rootElement(),
    createElement: element,
    // As browsers do: opening the document drops every listener and starts a new root.
    open: () => {
      calls.push('open');
      listeners.length = 0;
      document.documentElement = rootElement();
    },
    write: (html) => { calls.push('write'); writes.push(html); },
    close: () => calls.push('close'),
  };
  const window = {
    parent,
    addEventListener: (type, handler) => { if (type === 'message') listeners.push(handler); },
  };
  class ResizeObserver {
    constructor(callback) { this.callback = callback; }
    observe(target) { observers.push({ callback: this.callback, target }); }
  }
  const sandbox = vm.createContext({ window, document, ResizeObserver });
  const run = (source) => vm.runInContext(source, sandbox);
  /** Deliver a message event to every registered listener. @type {(data: any, source?: object) => void} */
  const deliver = (data, source = parent) => {
    for (const listener of [...listeners]) listener({ data, source });
  };
  /** Change the current root's size and tell the observers watching it. */
  const resize = (width, height) => {
    const root = document.documentElement;
    root.box = { width, height };
    for (const { callback, target } of observers) if (target === root) callback([]);
  };
  const sent = () => posts.map((post) => post.message);
  const sizes = () => sent().filter((message) => message.method === 'ui/notifications/size-changed')
    .map((message) => message.params);
  return { posts, writes, calls, listeners, observers, body, document, run, deliver, resize, sent, sizes, parent };
}

function bootedView() {
  const [script] = scriptsOf(viewerHtml());
  const browser = fakeBrowser();
  browser.run(script);
  return browser;
}

test('the page ships exactly one script', () => {
  assert.equal(scriptsOf(viewerHtml()).length, 1);
});

test('the view introduces itself, then says it is ready once the host answers', () => {
  const browser = bootedView();
  const [first] = browser.posts;
  assert.equal(first.origin, '*');
  assert.deepEqual(first.message, {
    jsonrpc: '2.0',
    id: 1,
    method: 'ui/initialize',
    params: { appInfo: { name: 'mirofy-viewer', version: '1' }, appCapabilities: {}, protocolVersion: '2026-07-28' },
  });
  assert.equal(browser.posts.length, 1);

  browser.deliver({ jsonrpc: '2.0', id: 1, result: {} });
  const initialized = browser.sent().filter((message) => message.method === 'ui/notifications/initialized');
  assert.deepEqual(initialized, [{ jsonrpc: '2.0', method: 'ui/notifications/initialized' }]);
});

test('a result with a page replaces the document, and the view keeps answering the host', () => {
  const browser = bootedView();
  browser.deliver({ jsonrpc: '2.0', id: 1, result: {} });
  assert.deepEqual(browser.sizes(), [{ width: 321, height: 200 }]);
  const page = '<!DOCTYPE html><html><body><h1>Lanes</h1></body></html>';
  browser.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { content: [{ type: 'text', text: 'lanes text' }], _meta: { [PAGE_META_KEY]: page } },
  });
  assert.deepEqual(browser.calls, ['open', 'write', 'close']);
  assert.deepEqual(browser.writes, [page], 'the page is written exactly as it came');
  assert.equal(browser.body.children.length, 0, 'the text is not rendered beside the page');
  assert.equal(browser.listeners.length, 1, 'the listener is added again after document.open dropped it');
  assert.ok(browser.observers.some(({ target }) => target === browser.document.documentElement),
    'the new root is observed');

  // The same size as before is not reported again; a change in either direction is.
  assert.deepEqual(browser.sizes(), [{ width: 321, height: 200 }]);
  browser.resize(320.4, 200);
  assert.deepEqual(browser.sizes(), [{ width: 321, height: 200 }]);
  browser.resize(640, 900.2);
  browser.resize(300, 120);
  assert.deepEqual(browser.sizes(), [{ width: 321, height: 200 }, { width: 640, height: 901 }, { width: 300, height: 120 }]);

  browser.deliver({ jsonrpc: '2.0', id: 9, method: 'ui/resource-teardown', params: {} });
  browser.deliver({ jsonrpc: '2.0', id: 10, method: 'ping' });
  browser.deliver({ jsonrpc: '2.0', id: 11, method: 'ping' }, {});
  browser.deliver({ jsonrpc: '2.0', id: 12, method: 'ui/open-link', params: {} });
  assert.deepEqual(browser.sent().slice(-3), [
    { jsonrpc: '2.0', id: 9, result: {} },
    { jsonrpc: '2.0', id: 10, result: {} },
    { jsonrpc: '2.0', id: 12, error: { code: -32601, message: 'Method not found' } },
  ]);

  // One result per view: a later result or cancellation does not draw over the page.
  browser.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { content: [{ type: 'text', text: 'again' }], _meta: { [PAGE_META_KEY]: '<p>second</p>' } },
  });
  browser.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: 'late' } });
  assert.deepEqual(browser.writes, [page]);
  assert.equal(browser.body.children.length, 0);
});

test('a result without a page is shown as text, never as markup', () => {
  const browser = bootedView();
  browser.deliver({ jsonrpc: '2.0', id: 1, result: {} });
  const hostile = '<script>alert(1)</script>';
  browser.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { content: [{ type: 'text', text: hostile }, { type: 'image', data: 'x' }] },
  });
  assert.equal(browser.writes.length, 0);
  assert.deepEqual(browser.calls, []);
  const texts = browser.body.children.map((child) => child.textContent);
  assert.deepEqual(texts, [hostile]);
  // The text is shorter than the placeholder: the view reports that it shrank.
  assert.deepEqual(browser.sizes(), [{ width: 321, height: 200 }]);
  browser.document.documentElement.box = { width: 321, height: 80 };
  browser.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [] } });
  assert.deepEqual(browser.sizes(), [{ width: 321, height: 200 }, { width: 321, height: 80 }]);
});

test('an error result is labelled as one', () => {
  const browser = bootedView();
  browser.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { content: [{ type: 'text', text: 'no repository' }], isError: true },
  });
  assert.deepEqual(browser.body.children.map((child) => child.textContent), ['error', 'no repository']);
});

test('a page under a key that is not a string is not written', () => {
  const browser = bootedView();
  browser.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { content: [{ type: 'text', text: 'plain' }], _meta: { [PAGE_META_KEY]: { html: '<b>x</b>' } } },
  });
  assert.equal(browser.writes.length, 0);
  assert.deepEqual(browser.body.children.map((child) => child.textContent), ['plain']);
});

test('a cancelled call says so, as text', () => {
  const browser = bootedView();
  browser.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: '<b>user</b>' } });
  assert.deepEqual(browser.body.children.map((child) => child.textContent), ['Cancelled: <b>user</b>']);
});

test('host data that is not a string is described, never handed to String()', () => {
  // {"toString": 1} makes String() throw; JSON text is shown instead.
  const hostile = JSON.parse('{"toString":1}');
  const cancelled = bootedView();
  cancelled.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: hostile } });
  assert.deepEqual(cancelled.body.children.map((child) => child.textContent), ['Cancelled: {"toString":1}']);

  const refused = bootedView();
  refused.deliver({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: hostile } });
  assert.deepEqual(refused.body.children.map((child) => child.textContent),
    ['error', 'The host did not accept the view: {"toString":1}']);
  assert.equal(refused.sent().some((message) => message.method === 'ui/notifications/initialized'), false);
});

test('the view answers ping and teardown, and refuses other requests', () => {
  const browser = bootedView();
  browser.deliver({ jsonrpc: '2.0', id: 7, method: 'ping' });
  assert.deepEqual(browser.sent().at(-1), { jsonrpc: '2.0', id: 7, result: {} });
  browser.deliver({ jsonrpc: '2.0', id: 8, method: 'ui/resource-teardown', params: {} });
  assert.deepEqual(browser.sent().at(-1), { jsonrpc: '2.0', id: 8, result: {} });
  browser.deliver({ jsonrpc: '2.0', id: 9, method: 'ui/something-else' });
  assert.equal(browser.sent().at(-1).id, 9);
  assert.equal(browser.sent().at(-1).error.code, -32601);
});

test('messages from anything but the host are ignored', () => {
  const browser = bootedView();
  const stranger = {};
  const before = browser.posts.length;
  browser.deliver({ jsonrpc: '2.0', id: 1, result: {} }, stranger);
  browser.deliver({ jsonrpc: '2.0', id: 7, method: 'ping' }, stranger);
  browser.deliver({
    jsonrpc: '2.0',
    method: 'ui/notifications/tool-result',
    params: { content: [], _meta: { [PAGE_META_KEY]: '<p>x</p>' } },
  }, stranger);
  assert.equal(browser.posts.length, before);
  assert.equal(browser.writes.length, 0);
  assert.equal(browser.body.children.length, 0);
});
