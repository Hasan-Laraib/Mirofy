# mirofy mcp

The same engine as the CLI, as 22 tools a coding agent calls over the Model
Context Protocol. This page covers the protocol: which revisions the server
speaks, its resources, and the pages it shows in hosts that support MCP Apps.

## Pointing a client at it

What this page describes beyond the 2024-11-05 tools (2026-07-28, resources and
app pages) needs `mirofy-cli` 0.17.0 or later.

```json
{ "mcpServers": { "mirofy": { "command": "npx", "args": ["-y", "mirofy-cli", "mcp"] } } }
```

The server speaks JSON-RPC over stdio, one message a line. It reads
`./scan/model.json` and `./scan/evidence-graph.json`, relative to the directory
the client starts it in (`mirofy map . out.html --out ./scan` writes them);
`--model` and `--graph` override. With no model it exits 2 and says how to make
one. With a model and no evidence graph it starts, and warns on stderr.

## Two eras, told apart per request

One process serves both. There is nothing to configure.

| | 2026-07-28 | 2024-11-05 |
| --- | --- | --- |
| Recognised by | `params._meta` has `io.modelcontextprotocol/protocolVersion` | anything else |
| Handshake | none; `server/discover` says what is offered | `initialize`, `notifications/initialized` |
| Remembered between requests | nothing | whether `initialize` said the client can show a page |

A 2026-07-28 request names its version, and what the client can do, every time:

```json
{ "jsonrpc": "2.0", "id": 1, "method": "server/discover", "params": { "_meta": {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {} } } }
```

Its successful results carry `resultType: "complete"` (a tool's `isError`
result included) and the server's name and version in
`_meta["io.modelcontextprotocol/serverInfo"]`. Four are cacheable and say for
how long, `ttlMs: 3600000` (one hour):

| Method | `cacheScope` |
| --- | --- |
| `server/discover` | `public` |
| `tools/list` | `private`: what it says depends on what the client advertises |
| `resources/list` | `public` |
| `resources/read` | `public` |

A 2026-07-28 notification draws no response, and none is acted on.
`initialize` sent with 2026-07-28 `_meta` is still answered (with
`protocolVersion: "2024-11-05"`), for clients that try both.

A 2024-11-05 client sees what it saw before, except that `initialize` now
advertises `resources`, `resources/list` and `resources/read` answer,
`server/discover` without `_meta` is `-32602` rather than an unknown method,
and a client that advertises MCP Apps in `initialize` gets the page metadata
described below.

## server/discover

```json
{
  "resultType": "complete",
  "supportedVersions": ["2026-07-28"],
  "capabilities": {
    "tools": { "listChanged": false },
    "resources": {},
    "extensions": { "io.modelcontextprotocol/ui": { "mimeTypes": ["text/html;profile=mcp-app"] } }
  },
  "instructions": "Mirofy answers questions about this repository's architecture from a scanned evidence graph: ...",
  "ttlMs": 3600000,
  "cacheScope": "public",
  "_meta": { "io.modelcontextprotocol/serverInfo": { "name": "mirofy", "version": "<version>" } }
}
```

`supportedVersions` lists only 2026-07-28. A 2024-11-05 client uses
`initialize`; that version named in `_meta` is refused like any other.
`server/discover` without the `_meta` is `-32602`.

## Errors

| Code | When |
| --- | --- |
| `-32022` | `_meta` names a version other than `2026-07-28`. `data` is `{ "supported": ["2026-07-28"], "requested": "..." }` |
| `-32602` | a 2026-07-28 request without `io.modelcontextprotocol/clientCapabilities` (an object); `server/discover` without `_meta`; `resources/read` of anything but the viewer; `tools/call` with no tool name |
| `-32601` | unknown method |
| `-32600`, `-32700` | not a JSON-RPC 2.0 request, not JSON |
| `-32603` | an unexpected failure in the server. The response has `id: null`, not the request's id, and the server keeps serving |

An unknown resource is an error, never an empty `contents`: that would read as
"this resource is empty". A tool that cannot run, or is given a bad argument,
is not a protocol error: it answers with `isError: true` and says why.

## Resources

There is one, in both eras: `ui://mirofy/viewer`, mimeType
`text/html;profile=mcp-app`, with `_meta.ui.prefersBorder: true`. It is the
page a host puts beside a tool result. It is one self-contained file and loads
nothing from the network.

## Pages in hosts that support MCP Apps

Four tools have a page: `lanes`, `lanes_plan`, `receipt` and `autorun`.

A page is offered when both are true:

1. The client advertises the extension `io.modelcontextprotocol/ui` with the
   mimeType `text/html;profile=mcp-app`: on each request under 2026-07-28, in
   `initialize`'s capabilities under 2024-11-05.
2. The server can draw pages. `mirofy mcp` can. The development host in this
   repository (`packages/mcp/bin/mcp.mjs`) cannot, so it never names the viewer
   on a tool, though it still serves the resource and lists the extension in
   `server/discover`.

Then `tools/list` gives those four tools
`_meta.ui.resourceUri: "ui://mirofy/viewer"`, and a successful `tools/call`
carries the page in the result:

```json
{ "content": [ "...the text, as without app support..." ],
  "_meta": { "io.github.hasan-laraib/page": "<!DOCTYPE html>..." } }
```

The page is the one `--format html` writes with its default options (English,
light), built by the same code from the same report. Over MCP, `receipt` stops
at 2000 reached files, where `mirofy receipt` defaults to 5000
(`--max-files`), so for a change that reaches more than 2000 the two differ.

**The page is never in `content`.** The text is what the model reads, and it is
the same with or without app support. A page is tens to hundreds of
kilobytes of markup and drawing that would fill the model's context and tell it nothing the
text does not; `_meta` is for the host and its view.

**A page over 4 MB** (4 × 1024 × 1024 UTF-8 bytes) is not attached. One more
text item then gives its size and says to run the command with `--format html`
to write it. This is the one case where the content differs. A refused or
failed call has no page, and if drawing fails the result is returned without
one.

Until a page has been shown, a result without one is shown as its text, as plain
text and never as markup; after a page, later results are ignored (one page per
view). The viewer answers the host's `ping` and `ui/resource-teardown`, and refuses
other requests with `-32601`.

## The gate tool

`gate` lets a coding agent check its own change before it says it is done. It
gives the verdict `mirofy gate` gives ([docs/gate.md](gate.md)): `pass`,
`block` or `unproven`, each reason cited with a fix, the text first and the
JSON beside it.

| Argument | What it does |
| --- | --- |
| `directory` | A directory inside the repository, relative to where the server was started, with no `..` segment. Defaults to it. |
| `staged` | The index against HEAD, instead of the working tree (untracked files included). Not with `range`. |
| `range` | `base..head` (or `base...head`): from their merge base to the head. The policy is read from the base side. |
| `body` | The pull-request text the change will be described with, for the linked-issue and disclosure checks. Without it those checks are not applicable. |
| `policy` | The policy file, relative to `directory`, with no `..` segment. Defaults to `mirofy-gate.json`. The caller chooses it among files committed at HEAD, so this is a self-check, not a gate. |
| `registry` | Read npm and PyPI for each new package name. Refused unless the server was started with `mirofy mcp --allow-network`. |

It is read-only (`readOnlyHint: true`): it reads files and git and never runs
anything from the repository. There is no `allow-gate-changes` argument: a
change to the gate's own files blocks, and landing one is a decision for a
person at the command line or in the Action.

## Limits

- While a page is drawn the server answers nothing else on that connection: the
  render is synchronous.
- A server killed while drawing can leave a temporary directory
  (`mirofy-lanes-map-*` or `mirofy-receipt-*`) in the system temp directory.
- The viewer has been tested in a browser against a stand-in host, not yet in a
  shipping MCP Apps host.

## Not supported

- Subscriptions and `subscriptions/listen`, multi round-trip requests
  (`input_required`), sampling, elicitation, logging, prompts, resource
  templates, the HTTP transport.
- Resources other than the viewer: the model and graph are not resources.
- Calls from the view back to the server (`tools/call` from the app).
