// One scan of a repository, in-process: every adapter, the facts, the gaps,
// and what each adapter looked at.
//
// Lifted out of bin/scan.mjs so that a second reader of the same evidence --
// `mirofy hotspots`, which needs fan-in AND the list of files an adapter
// actually read -- runs the same adapters in the same order rather than a copy
// of the list. Two adapter lists drift the first time someone adds a language
// to one of them, and the symptom would be a hotspot ranking that silently
// skipped Ruby while the map drew it.

import fs from 'node:fs';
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
import { autorunFacts, readAutorun, AUTORUN_ADAPTER_ID } from './adapters/autorun.mjs';

/** Every adapter, in the order the scan runs them. */
export const ADAPTERS = Object.freeze([workspaceAdapter, importsAdapter, pythonAdapter, goAdapter,
  javaAdapter, rustAdapter, kotlinAdapter, cppAdapter, csharpAdapter, phpAdapter, rubyAdapter,
  routesAdapter, composeAdapter]);

/**
 * Adapters that read configuration rather than source code. A file only these
 * looked at (a package.json, a docker-compose.yml) was read, but it is not code
 * with a size or a fan-in, so a reader ranking SOURCE files leaves it out.
 */
export const CONFIG_ADAPTERS = Object.freeze(new Set(['workspace', 'compose', 'autorun']));

/**
 * Whether a rule file asks for the autorun map: it holds a `no-new-autorun`
 * rule. False on any read or parse error, so a missing or broken file never
 * turns the reader on by accident.
 *
 * @param {string} rulesFile
 */
export function rulesAskForAutorun(rulesFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
    const rules = parsed?.rules ?? parsed;
    return Array.isArray(rules) && rules.some((rule) => rule && rule.kind === 'no-new-autorun');
  } catch {
    return false;
  }
}

/**
 * Run every adapter against `repoRoot`, pinned to `revision`. With `autorun`,
 * the autorun reader runs after them: its facts and gaps join the graph, its
 * inventory joins `inventories.autorun`, and what it read comes back as
 * `autorun`. Without it nothing about the result changes.
 *
 * @param {{repoRoot: string, revision: string, autorun?: boolean,
 *          onAdapter?: (entry: {id: string, facts: number, gaps: number, files: number, ms: number}) => void}} options
 * @returns {Promise<{graph: EvidenceGraph, inventories: Record<string, string[]>,
 *          autorun: {entries: object[], unicode: object[], ignored: string[]}|null}>}
 */
export async function scanRepository({ repoRoot, revision, onAdapter, autorun = false }) {
  const graph = new EvidenceGraph();
  /** @type {Record<string, string[]>} */
  const inventories = {};
  let autorunRead = null;
  const runOne = async (adapter) => {
    const started = Date.now();
    const { facts, gaps, inventory } = await runAdapter(adapter, { repoRoot, revision });
    for (const fact of facts) graph.append(fact);
    for (const gap of gaps) graph.addGap(gap);
    inventories[adapter.id] = inventory;
    onAdapter?.({ id: adapter.id, facts: facts.length, gaps: gaps.length, files: inventory.length,
      ms: Date.now() - started });
  };
  for (const adapter of ADAPTERS) await runOne(adapter);
  if (autorun) {
    // read once: the adapter and the caller see the same entries
    const read = readAutorun(repoRoot);
    await runOne({ id: AUTORUN_ADAPTER_ID, scan: async () => autorunFacts(read) });
    autorunRead = { entries: read.entries, unicode: read.unicode, ignored: read.ignored };
  }
  return { graph, inventories, autorun: autorunRead };
}
