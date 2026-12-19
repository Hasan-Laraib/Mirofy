// One scan of a repository, in-process: every adapter, the facts, the gaps,
// and what each adapter looked at.
//
// Lifted out of bin/scan.mjs so that a second reader of the same evidence --
// `mirofy hotspots`, which needs fan-in AND the list of files an adapter
// actually read -- runs the same adapters in the same order rather than a copy
// of the list. Two adapter lists drift the first time someone adds a language
// to one of them, and the symptom would be a hotspot ranking that silently
// skipped Ruby while the map drew it.

import { EvidenceGraph } from '../../evidence/src/graph.mjs';
import { runAdapter } from './adapter.mjs';
import { workspaceAdapter } from './adapters/workspace.mjs';
import { importsAdapter } from './adapters/imports.mjs';
import { pythonAdapter } from './adapters/python.mjs';
import { goAdapter } from './adapters/go.mjs';
import { javaAdapter } from './adapters/java.mjs';
import { rustAdapter } from './adapters/rust.mjs';
import { kotlinAdapter } from './adapters/kotlin.mjs';
import { cppAdapter } from './adapters/cpp.mjs';
import { csharpAdapter } from './adapters/csharp.mjs';
import { phpAdapter } from './adapters/php.mjs';
import { rubyAdapter } from './adapters/ruby.mjs';
import { routesAdapter } from './adapters/routes.mjs';
import { composeAdapter } from './adapters/compose.mjs';

/** Every adapter, in the order the scan runs them. */
export const ADAPTERS = Object.freeze([workspaceAdapter, importsAdapter, pythonAdapter, goAdapter,
  javaAdapter, rustAdapter, kotlinAdapter, cppAdapter, csharpAdapter, phpAdapter, rubyAdapter,
  routesAdapter, composeAdapter]);

/**
 * Adapters that read configuration rather than source code. A file only these
 * looked at (a package.json, a docker-compose.yml) was read, but it is not code
 * with a size or a fan-in, so a reader ranking SOURCE files leaves it out.
 */
export const CONFIG_ADAPTERS = Object.freeze(new Set(['workspace', 'compose']));

/**
 * Run every adapter against `repoRoot`, pinned to `revision`.
 *
 * @param {{repoRoot: string, revision: string,
 *          onAdapter?: (entry: {id: string, facts: number, gaps: number, files: number, ms: number}) => void}} options
 * @returns {Promise<{graph: EvidenceGraph, inventories: Record<string, string[]>}>}
 */
export async function scanRepository({ repoRoot, revision, onAdapter }) {
  const graph = new EvidenceGraph();
  /** @type {Record<string, string[]>} */
  const inventories = {};
  for (const adapter of ADAPTERS) {
    const started = Date.now();
    const { facts, gaps, inventory } = await runAdapter(adapter, { repoRoot, revision });
    for (const fact of facts) graph.append(fact);
    for (const gap of gaps) graph.addGap(gap);
    inventories[adapter.id] = inventory;
    onAdapter?.({ id: adapter.id, facts: facts.length, gaps: gaps.length, files: inventory.length,
      ms: Date.now() - started });
  }
  return { graph, inventories };
}
