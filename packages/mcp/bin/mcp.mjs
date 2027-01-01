#!/usr/bin/env node
// MCP server over stdio (row 6.18).
//
//   node packages/mcp/bin/mcp.mjs [--model scan/model.json] [--graph scan/evidence-graph.json]
//
// Add to an MCP client's config as a stdio server. Everything it answers comes
// from the system model built by `npm run scan` && `npm run model`.
//
// This file does nothing but move bytes: read a line, hand it to the pure
// handler, write a line. All the behaviour is in ../src/server.mjs, where it
// can be tested without a subprocess.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { MCP_MAX_IMPACT_FILES, handleLine } from '../src/server.mjs';
import { commitsForRepo } from '../../explain/src/git-log.mjs';
import { hotspotsForRepository } from '../../explain/src/hotspots-repo.mjs';
import { impactForRepository } from '../../explain/src/impact-repo.mjs';
import { lanesForRepository } from '../../explain/src/lanes-repo.mjs';
import { filesOfState } from '../../explain/src/git-history.mjs';
import { receiptForRepository } from '../../explain/src/receipt-repo.mjs';
import { autorunForRepository } from '../../explain/src/autorun-repo.mjs';
import { smell } from '../../explain/src/scent-repo.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const flags = {
  model: path.join(repoRoot, 'scan', 'model.json'),
  graph: path.join(repoRoot, 'scan', 'evidence-graph.json'),
};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i].startsWith('--')) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
}

const modelPath = path.resolve(flags.model);
if (!fs.existsSync(modelPath)) {
  // stderr, never stdout: stdout is the protocol channel, and a stray line
  // there is a parse error in the client rather than a message anyone reads.
  process.stderr.write(`mirofy-mcp: no system model at ${modelPath}. `
    + 'Run `npm run scan` then `npm run model` first.\n');
  process.exit(2);
}

const context = {
  model: JSON.parse(fs.readFileSync(modelPath, 'utf8')),
  graph: fs.existsSync(path.resolve(flags.graph))
    ? JSON.parse(fs.readFileSync(path.resolve(flags.graph), 'utf8'))
    : null,
  serverInfo: { name: 'mirofy', version: '0.1.0' },
  // The same two history readers `mirofy mcp` supplies, bound to this checkout.
  commitsFor: commitsForRepo(repoRoot),
  hotspotsFor: async ({ since, maxCommits }) => (await hotspotsForRepository(repoRoot, { since, maxCommits })).report,
  impactFor: async (options) => (await impactForRepository(repoRoot, options)).report,
  lanesFor: (options) => lanesForRepository(repoRoot, { ...options, prove: null }),
  // Never Proof, and bounded. The delta names no repository here; `mirofy mcp` names
  // it for a range, as `mirofy receipt` does.
  receiptFor: (options) => receiptForRepository(repoRoot, { ...options, prove: null, maxFiles: MCP_MAX_IMPACT_FILES }),
  // What the repository runs by itself, read on demand; nothing is run.
  autorunFor: () => autorunForRepository(repoRoot),
  // The marks reverts left, read on demand with the server's clock; nothing is written.
  scentFor: (paths, { spread }) => smell(repoRoot, paths, { spread }),
  // The repository's file list, for claims that need to know a file was never there.
  files: (() => { try { return filesOfState(repoRoot, { worktree: true }); } catch { return null; } })(),
  // What `initialize` learns about a 2024-11-05 client, for the life of this process. No pageFor here:
  // pages are drawn by `mirofy mcp`, which carries the renderers.
  session: {},
};

if (!context.graph) {
  process.stderr.write('mirofy-mcp: no evidence graph found; answers will report completeness they '
    + 'cannot verify. Run `npm run scan` to fix.\n');
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
const write = (response) => {
  if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`);
};
// Answers still in flight when stdin closes: `hotspots` answers asynchronously.
const pending = new Set();
rl.on('line', (line) => {
  let response;
  try {
    response = handleLine(line, context);
  } catch (error) {
    // A throw here would kill the server mid-session and the client would see
    // a closed pipe with no explanation. Report it as a protocol error and
    // keep serving.
    response = {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32603, message: `mirofy-mcp: ${error.message ?? error}` },
    };
  }
  if (response && typeof response.then === 'function') {
    const settled = response.then(write, (error) => write({ jsonrpc: '2.0', id: null,
      error: { code: -32603, message: `mirofy-mcp: ${error?.message ?? error}` } }))
      .finally(() => pending.delete(settled));
    pending.add(settled);
    return;
  }
  write(response);
});

// Exit only once stdout has flushed. Writes to a pipe are asynchronous on
// macOS, and exiting right after the last write dropped the last answer when a
// client closed stdin straight after its final request.
rl.on('close', () => {
  Promise.all([...pending]).then(() => process.stdout.write('', () => process.exit(0)));
});
