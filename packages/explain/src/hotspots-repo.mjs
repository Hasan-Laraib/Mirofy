// `hotspots` against a real repository: read the history, scan the code, and
// hand both to the pure analysis in hotspots.mjs.
//
// Shared by the CLI and the MCP server, so an agent and a person asking the
// same repository the same question get the same ranking -- not two
// implementations that agree until one of them is edited.

import { scanRepository, CONFIG_ADAPTERS } from '../../scanner/src/scan-repository.mjs';
import { componentIndex, deriveFromGraph, ownerOf } from '../../model/src/derive.mjs';
import { blobsAt, generatedPaths, modifiedFiles, readChangeHistory } from './git-history.mjs';
import { analyseHotspots } from './hotspots.mjs';

/**
 * @param {string} repoRoot
 * @param {{since?: string, maxCommits?: number|null, options?: object}} [settings]
 * @returns {Promise<{report: ReturnType<typeof analyseHotspots>, graph: object,
 *   componentDependencies: Array<{from: string, to: string}>, manifests: Map<string, string>}>}
 */
export async function hotspotsForRepository(repoRoot, { since = '12.months', maxCommits = null, options = {} } = {}) {
  // The scan reads the working tree, which is HEAD plus any uncommitted edits;
  // the history and the sizes are read at HEAD itself. Files where those two
  // differ are reported as a gap rather than reconciled by guessing.
  const history = readChangeHistory(repoRoot, { revision: 'HEAD', since, maxCommits });
  const { graph, inventories } = await scanRepository({ repoRoot, revision: history.revision });
  const facts = graph.facts({});

  const analysed = new Set();
  for (const [adapter, inventory] of Object.entries(inventories)) {
    if (CONFIG_ADAPTERS.has(adapter)) continue;
    for (const file of inventory) analysed.add(file);
  }
  const inTree = new Set(history.tree);
  const candidates = [...analysed].filter((file) => inTree.has(file)).sort();

  const dependencies = [];
  for (const fact of facts) {
    if (fact.predicate !== 'depends-on' || fact.provenance !== 'statically-derived') continue;
    const from = fact.location?.path ?? fact.subject;
    const to = String(fact.object ?? '');
    if (!from || to.startsWith('package:') || !inTree.has(to)) continue;
    dependencies.push({ from, to });
  }

  const { packages } = componentIndex(facts);
  const derived = deriveFromGraph(graph);
  const internal = new Set(packages.map((entry) => entry.name));
  const componentDependencies = derived.relationships
    .filter((relationship) => internal.has(relationship.from) && internal.has(relationship.to))
    .map((relationship) => ({ from: relationship.from, to: relationship.to }));

  const report = analyseHotspots({
    history,
    analysed: candidates,
    generated: generatedPaths(repoRoot, candidates),
    texts: blobsAt(repoRoot, history.revision, candidates),
    dependencies,
    scanGaps: graph.gaps().map((gap) => ({ path: gap.path ?? null, reason: gap.reason })),
    componentOf: (file) => ownerOf(file, packages)?.name ?? null,
    componentDependencies,
    modified: modifiedFiles(repoRoot),
    options,
  });
  const manifests = new Map(packages.map((entry) => [entry.name, entry.manifest]));
  return { report, graph, componentDependencies, manifests };
}
