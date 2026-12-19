// `hotspots` against a real repository: read the history, scan the code, and
// hand both to the pure analysis in hotspots.mjs.
//
// Shared by the CLI and the MCP server, so an agent and a person asking the
// same repository the same question get the same ranking -- not two
// implementations that agree until one of them is edited.

import fs from 'node:fs';
import path from 'node:path';
import { ADAPTERS, scanRepository, CONFIG_ADAPTERS } from '../../scanner/src/scan-repository.mjs';
import { classifyTarget, componentIndex, deriveFromGraph, ownerOf } from '../../model/src/derive.mjs';
import { blobsAt, generatedPaths, readChangeHistory, withRevisionCheckout, workingTreeChanges } from './git-history.mjs';
import { analyseHotspots, LINKAGE } from './hotspots.mjs';

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

/** The npm package a bare specifier names: `@scope/name` or `name`. */
function packageNameOf(specifier) {
  const parts = String(specifier).split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/**
 * @param {string} dir the repository, or a directory inside it
 * @param {{since?: string, maxCommits?: number|null, options?: object, ownOutputs?: string[]}} [settings]
 *   ownOutputs: the exact files this command writes (absolute, or relative to `dir`). An untracked one
 *   of them is the only difference from the revision that does not force a clean checkout.
 * @returns {Promise<{report: ReturnType<typeof analyseHotspots>, graph: object,
 *   componentDependencies: Array<{from: string, to: string}>, manifests: Map<string, string>}>}
 */
export async function hotspotsForRepository(dir, { since = '12.months', maxCommits = null, options = {}, ownOutputs = [] } = {}) {
  const history = readChangeHistory(dir, { revision: 'HEAD', since, maxCommits });
  // History and sizes are read at the revision, so the structure is too. The
  // checkout is scanned in place only if it matches the revision: every path
  // that differs must be a file this command itself writes, and not one the
  // revision tracks. Anything else -- an edit, a deletion, an untracked file,
  // a changed go.mod or Cargo.toml that no inventory lists -- means a
  // temporary clean checkout of the revision. Deciding which changes "could
  // matter" was tried and missed manifests the adapters read without listing
  // them, so a renamed Go module silently dropped edges; the safe rule names
  // what cannot matter instead.
  const scan = (root) => scanRepository({ repoRoot: root, revision: history.revision });
  /** @type {string[]} */
  const warnings = [];
  const committed = new Set(history.tree);
  // Compared by canonical paths: the same file named through a symlink or an
  // 8.3 short name must still be recognised as ours.
  const real = (target) => {
    const full = path.resolve(dir, target);
    try { return path.join(fs.realpathSync.native(path.dirname(full)), path.basename(full)); } catch { return full; }
  };
  let root = path.resolve(dir);
  try { root = fs.realpathSync.native(root); } catch { /* compared as given */ }
  const own = new Set(ownOutputs.map((entry) => path.relative(root, real(entry)).split(path.sep).join('/'))
    .filter((entry) => entry && !entry.startsWith('..') && !path.isAbsolute(entry)));
  const { changed, deleted } = workingTreeChanges(dir);
  const differs = deleted.length > 0 || changed.some((file) => !own.has(file) || committed.has(file));
  const { graph, inventories } = differs
    ? await withRevisionCheckout(dir, history.revision, scan, warnings)
    : await scan(dir);
  const facts = graph.facts({});
  const inTree = committed;

  const analysed = new Set();
  /** @type {Map<string, 'file'|'package'|'implicit'>} */
  const linkage = new Map();
  for (const adapter of ADAPTERS) {
    if (CONFIG_ADAPTERS.has(adapter.id)) continue;
    for (const file of inventories[adapter.id] ?? []) {
      analysed.add(file);
      if (LINKAGE[adapter.id] && !linkage.has(file)) linkage.set(file, LINKAGE[adapter.id]);
    }
  }
  const candidates = [...analysed].filter((file) => inTree.has(file)).sort();

  // Every manifest's declared dependencies, at the revision, and the
  // workspace's own package names.
  const manifestPaths = history.tree.filter((file) => file === 'package.json' || file.endsWith('/package.json'));
  const declared = new Set();
  for (const text of blobsAt(dir, history.revision, manifestPaths).values()) {
    let manifest = null;
    try { manifest = JSON.parse(text ?? 'null'); } catch { manifest = null; }
    for (const field of DEPENDENCY_FIELDS) for (const name of Object.keys(manifest?.[field] ?? {})) declared.add(name);
  }
  const workspaceNames = new Set(facts.filter((fact) => fact.predicate === 'contains-package').map((fact) => String(fact.object)));

  const dependencies = [];
  const unresolved = [];
  for (const fact of facts) {
    if (fact.predicate !== 'depends-on' || fact.provenance !== 'statically-derived') continue;
    const from = fact.location?.path ?? fact.subject;
    const to = String(fact.object ?? '');
    // Both ends at the revision. An importer that exists only in the working
    // tree is not part of what was measured.
    if (!from || !inTree.has(from)) continue;
    if (to.startsWith('package:')) {
      // A bare JavaScript specifier that is a workspace package, or that no
      // manifest declares, names code in this repository the scan did not
      // resolve to a file: a tsconfig path alias such as @/lib/x, or a sibling
      // package imported by name. Treated as external it would make every file
      // behind an alias look unimported and every pair look hidden.
      if (fact.adapter !== 'imports') continue;
      const target = classifyTarget(to);
      if (target.kind !== 'external-package') continue;
      const name = packageNameOf(target.name);
      const alias = /^(?:@\/|~\/?|#)/.test(target.name);
      // A string that is no package name at all is the scanner reading
      // something that only looks like an import; it says nothing either way.
      const npmName = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i.test(name);
      if (alias || workspaceNames.has(name) || (npmName && !declared.has(name))) {
        unresolved.push({ path: from, specifier: target.name });
      }
      continue;
    }
    if (!inTree.has(to)) continue;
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
    generated: generatedPaths(dir, candidates, history.revision),
    texts: blobsAt(dir, history.revision, candidates),
    dependencies,
    unresolved,
    scanGaps: graph.gaps().map((gap) => ({ path: gap.path ?? null, reason: gap.reason })),
    componentOf: (file) => ownerOf(file, packages)?.name ?? null,
    linkageOf: (file) => linkage.get(file) ?? null,
    componentDependencies,
    scannedAt: differs ? 'a temporary checkout of the revision' : 'the checkout, which matches the revision',
    options,
  });
  report.warnings = warnings;
  const manifests = new Map(packages.map((entry) => [entry.name, entry.manifest]));
  return { report, graph, componentDependencies, manifests };
}
