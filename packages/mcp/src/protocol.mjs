// The two MCP eras, told apart per request.
//
// A 2026-07-28 request says in `params._meta` which version it speaks and what
// the client can do; nothing is remembered between requests. A request without
// that key belongs to the 2024-11-05 handshake and is answered as before.
// Everything here is pure.

/** The stateless MCP revision served beside the handshake one. */
export const MODERN_VERSION = '2026-07-28';

/** The `_meta` keys of the stateless protocol. */
export const META = Object.freeze({
  protocolVersion: 'io.modelcontextprotocol/protocolVersion',
  clientCapabilities: 'io.modelcontextprotocol/clientCapabilities',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
});

/**
 * How long a client may keep a cacheable result: the lists are static per server version.
 * A result that varies with the client's own capabilities passes `cacheScope: 'private'`.
 */
export const CACHE = Object.freeze({ ttlMs: 3600000, cacheScope: 'public' });

/** The MCP Apps extension, and the mime type a host must accept to show a page. */
export const UI_EXTENSION = 'io.modelcontextprotocol/ui';
export const APP_MIME = 'text/html;profile=mcp-app';

const INVALID_PARAMS = -32602;
const UNSUPPORTED_VERSION = -32022;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * A version as text. Objects and arrays are not described: `String` can throw
 * on one (`{"toString": 1}`) and overflow the stack on a deeply nested array.
 */
function versionText(value) {
  return value !== null && typeof value === 'object' ? 'a non-string value' : String(value);
}

/**
 * Which protocol a request speaks.
 *
 * @param {any} message
 * @returns {{era: 'legacy'} | {era: 'modern', capabilities: object, version: string}
 *   | {era: 'invalid', code: number, message: string, data?: object}}
 */
export function requestEra(message) {
  const meta = message?.params?._meta;
  if (!isObject(meta) || !Object.hasOwn(meta, META.protocolVersion)) return { era: 'legacy' };
  const version = meta[META.protocolVersion];
  if (version !== MODERN_VERSION) {
    return {
      era: 'invalid',
      code: UNSUPPORTED_VERSION,
      message: 'Unsupported protocol version',
      data: { supported: [MODERN_VERSION], requested: versionText(version) },
    };
  }
  const capabilities = meta[META.clientCapabilities];
  if (!isObject(capabilities)) {
    return {
      era: 'invalid',
      code: INVALID_PARAMS,
      message: `params._meta needs ${META.clientCapabilities}, an object.`,
    };
  }
  return { era: 'modern', capabilities, version };
}

/** Whether a client with these capabilities can show an MCP App page. */
export function supportsUi(capabilities) {
  const mimeTypes = capabilities?.extensions?.[UI_EXTENSION]?.mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes(APP_MIME);
}

/**
 * Shape a successful result for the stateless protocol.
 *
 * @param {any} resultObject
 * @param {object} serverInfo
 * @param {{cacheable?: boolean, cacheScope?: 'public'|'private'}} [options]
 */
export function decorate(resultObject, serverInfo, { cacheable, cacheScope } = {}) {
  return {
    resultType: 'complete',
    ...resultObject,
    ...(cacheable ? { ...CACHE, ...(cacheScope ? { cacheScope } : {}) } : {}),
    _meta: { ...resultObject._meta, [META.serverInfo]: serverInfo },
  };
}
