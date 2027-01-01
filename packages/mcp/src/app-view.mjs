// The viewer: one self-contained page a host that supports MCP Apps shows
// beside a tool result.
//
// The page speaks the MCP Apps protocol to its host: JSON-RPC 2.0 over
// `postMessage` to `window.parent`. It introduces itself (`ui/initialize`),
// says when it is ready, and waits for the tool result. A result that carries
// a rendered Mirofy page in `_meta` replaces this document with that page; any
// other result is shown as its text, through `textContent`, so text from a tool
// is never run as markup.
//
// Nothing is loaded from the network: the host's default policy forbids it,
// and the pages Mirofy draws are already self-contained.

import { APP_MIME } from './protocol.mjs';

/** The one resource this server offers. */
export const VIEWER_URI = 'ui://mirofy/viewer';

/** Where a tool result carries its rendered page; never in the content the model reads. */
export const PAGE_META_KEY = 'io.github.hasan-laraib/page';

/** What `resources/list` says about the viewer. */
export const VIEWER_RESOURCE = Object.freeze({
  uri: VIEWER_URI,
  name: 'mirofy-viewer',
  title: 'Mirofy viewer',
  description: 'Shows the offline page of a Lanes, Receipt or Autorun result inside hosts that support MCP Apps.',
  mimeType: APP_MIME,
  _meta: Object.freeze({ ui: Object.freeze({ prefersBorder: true }) }),
});

// The view's own script. Kept as one string so the page ships exactly what the
// tests run.
//
// A rendered page replaces this document through `document.open`, which drops
// every listener the view registered, but the script's closure survives: the
// same listener and size observer are added again once the page is written.
const SCRIPT = `(function () {
  var PAGE_KEY = ${JSON.stringify(PAGE_META_KEY)};
  var host = window.parent;
  var INITIALIZE_ID = 1;
  var initialized = false;
  var rendered = false;
  var lastSize = null;

  function post(message) { host.postMessage(message, '*'); }
  function notify(method, params) {
    var message = { jsonrpc: '2.0', method: method };
    if (params !== undefined) message.params = params;
    post(message);
  }
  // Host data is never handed to String(): an object can make it throw.
  function describe(value) {
    if (typeof value === 'string') return value;
    try {
      var text = JSON.stringify(value);
      return typeof text === 'string' ? text : 'no reason given';
    } catch (error) {
      return 'an unreadable value';
    }
  }
  // Sizes are sent only once the host has answered ui/initialize, and never twice the same.
  function size() {
    if (!initialized) return;
    var box = document.documentElement.getBoundingClientRect();
    var width = Math.ceil(box.width);
    var height = Math.ceil(box.height);
    if (lastSize && lastSize.width === width && lastSize.height === height) return;
    lastSize = { width: width, height: height };
    notify('ui/notifications/size-changed', { width: width, height: height });
  }
  function observe() {
    if (typeof ResizeObserver === 'function') new ResizeObserver(size).observe(document.documentElement);
  }
  function show(label, text) {
    var body = document.body;
    body.textContent = '';
    if (label) {
      var mark = document.createElement('p');
      mark.className = 'label';
      mark.textContent = label;
      body.appendChild(mark);
    }
    var pre = document.createElement('pre');
    pre.textContent = text;
    body.appendChild(pre);
    size();
  }
  function render(result) {
    var meta = result && result._meta;
    var page = meta && typeof meta === 'object' ? meta[PAGE_KEY] : undefined;
    if (typeof page === 'string') {
      rendered = true;
      document.open();
      document.write(page);
      document.close();
      window.addEventListener('message', onMessage);
      observe();
      size();
      return;
    }
    var content = result && Array.isArray(result.content) ? result.content : [];
    var texts = [];
    for (var i = 0; i < content.length; i += 1) {
      var item = content[i];
      if (item && item.type === 'text' && typeof item.text === 'string') texts.push(item.text);
    }
    show(result && result.isError ? 'error' : '', texts.join('\\n\\n'));
  }

  function onMessage(event) {
    if (event.source !== host) return;
    var message = event.data;
    if (!message || message.jsonrpc !== '2.0') return;
    var hasId = message.id !== undefined && message.id !== null;
    if (typeof message.method !== 'string') {
      if (hasId && message.id === INITIALIZE_ID && !initialized && !rendered) {
        if (message.error) {
          show('error', 'The host did not accept the view: ' + describe(message.error.message));
          return;
        }
        initialized = true;
        notify('ui/notifications/initialized');
        observe();
        size();
      }
      return;
    }
    if (hasId) {
      if (message.method === 'ping' || message.method === 'ui/resource-teardown') {
        post({ jsonrpc: '2.0', id: message.id, result: {} });
      } else {
        post({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
      }
      return;
    }
    // One result per view: once a page has replaced the view, later results are not drawn over it.
    if (rendered) return;
    if (message.method === 'ui/notifications/tool-result') {
      render(message.params);
    } else if (message.method === 'ui/notifications/tool-cancelled') {
      var reason = message.params && message.params.reason;
      show('', 'Cancelled: ' + (reason === undefined || reason === null ? 'no reason given' : describe(reason)));
    }
  }

  window.addEventListener('message', onMessage);
  post({ jsonrpc: '2.0', id: INITIALIZE_ID, method: 'ui/initialize', params: {
    appInfo: { name: 'mirofy-viewer', version: '1' },
    appCapabilities: {},
    protocolVersion: '2026-07-28'
  } });
})();`;

const STYLE = `:root { color-scheme: light dark; }
body { margin: 0; padding: 12px; font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
  background: #ffffff; color: #1f2328; }
pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere;
  font: 13px/1.5 ui-monospace, "Cascadia Mono", Consolas, monospace; }
.label { display: inline-block; margin: 0 0 8px; padding: 1px 8px; border-radius: 4px;
  background: #ffebe9; color: #a40e26; font-weight: 600; }
@media (prefers-color-scheme: dark) {
  body { background: #0d1117; color: #e6edf3; }
  .label { background: #490202; color: #ffa198; }
}`;

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mirofy viewer</title>
<style>
${STYLE}
</style>
</head>
<body>
<pre>Waiting for the tool result.</pre>
<script>
${SCRIPT}
</script>
</body>
</html>
`;

/** The viewer page: the same string on every call. */
export function viewerHtml() {
  return PAGE;
}
