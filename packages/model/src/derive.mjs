// Deriving a system model from the evidence graph (row 1.19).
//
// Until now the model was built only from AUTHORED documents, and the graph was
// used solely to attach citations to names that already matched. That meant the
// headline claim -- point it at a repository and it builds a model of the
// system -- was not what happened: someone still had to write the diagram, and
// 987 scanned facts about this repository joined to nothing.
//
// This closes that. Components and relationships come out of the facts, so the
// model describes the code rather than describing a description of it.
//
// Three rules keep it honest.
//
// NOTHING IS INVENTED. A component is a package the scanner actually found a
// manifest for. A relationship is an import the scanner actually read, and it
// carries the file and line that produced it. There is no inference step where
// a plausible edge could appear.
//
// A COMPONENT'S KIND IS `package`, not a guess. The scanner knows a manifest
// exists; it does not know whether something is a "backend" or a "database",
// and labelling it would be dressing a guess as a fact. A human override can
// say so later -- that is what overrides are for.
//
// WHAT IS NOT MODELLED IS REPORTED. 769 of this repository's 974 dependency
// facts point at Node builtins, and drawing an edge to `node:fs` from every
// package would bury the architecture in noise. Leaving them out is a
// modelling decision, so it comes back in the receipt with its reason rather
// than vanishing.

import { builtinModules } from 'node:module';

const asArray = (value) => (Array.isArray(value) ? value : []);

/** Facts, whether given a raw graph object or an EvidenceGraph instance. */
function factsOf(graph) {
  if (!graph) return [];
  if (typeof graph.facts === 'function') return graph.facts({});
  return asArray(graph.facts);
}

/**
 * Where each package lives, longest directory first.
 *
 * Longest-first matters: `packages/core/test/x.mjs` must resolve to
 * `packages/core`, and with a shorter prefix checked first a nested package
 * would be attributed to its parent.
 */
export function packageIndex(facts) {
  const packages = [];
  for (const fact of facts) {
    if (fact.predicate !== 'contains-package') continue;
    const manifest = fact.location?.path ?? null;
    if (!manifest) continue;
    const dir = manifest.replace(/package\.json$/, '');
    packages.push({ name: String(fact.object), dir, manifest, root: false });
  }
  packages.sort((a, b) => b.dir.length - a.dir.length);
  return packages;
}

/**
 * Where each source MODULE lives, longest directory first.
 *
 * A repository that declares no workspaces has no `contains-package` facts at
 * all, so every import edge lands as "outside any package" and the model
 * derives nothing. That is most repositories, and it made "point Mirofy at a
 * repository" produce an empty diagram for them -- the tool working exactly as
 * built and being useless.
 *
 * At that granularity the useful unit is the source directory, which is already
 * in the evidence: every dependency fact cites the file it came from. Nothing
 * new is scanned and nothing is guessed -- the directories are read off facts
 * the graph already holds.
 */
export function moduleIndex(facts) {
  const dirs = new Map();
  // Both ENDS of every edge. Taking only the importing file missed any module
  // that is imported and imports nothing itself -- a leaf: constants, types, a
  // pure helper. It never became a component, so the edge pointing at it found
  // no owner and was dropped as "outside any package": a silent omission, which
  // is the one thing this pipeline is built to refuse. The prepublish guard
  // caught it on a two-module repository.
  let rootManifest = null;
  // Root-level paths known to be FILES: the file a statically-derived fact was
  // read from, or the file an adapter resolved an import to. Only these can
  // belong to the root component. "Has no slash" is not enough: Compose's
  // `depends_on: db` names a service, and reading it as a root file drew
  // deploy -> . from deploy/docker-compose.yml.
  const rootFiles = new Set();
  const consider = (file) => {
    if (!file) return;
    const cut = String(file).lastIndexOf('/');
    // A file at the repository root belongs to no directory; whether the root
    // is a component is decided below, on stronger evidence than "a file is
    // there".
    if (cut === -1) return;
    const dir = String(file).slice(0, cut);
    if (!dirs.has(dir)) dirs.set(dir, file);
  };
  for (const fact of facts) {
    if (fact.predicate !== 'depends-on') continue;
    const from = String(fact.location?.path ?? '');
    const to = String(fact.object ?? '');
    const isStatic = fact.provenance === 'statically-derived';
    if (isStatic && from && !from.includes('/')) rootFiles.add(from);
    if (isStatic && to && !to.includes('/') && !to.startsWith('package:')) rootFiles.add(to);
    consider(from);
    // `package:...` targets are the repository's dependencies, not a directory in this tree.
    if (to.startsWith('package:')) continue;
    consider(to);
    // The root is a component when code in a subdirectory imports code that
    // sits at the root. hiredis keeps its whole library there: with no root
    // component every edge into it was dropped as "outside any package", and
    // the diagram of hiredis drew two boxes, neither of them hiredis. A root
    // holding only configuration never meets this -- vite.config.ts is
    // imported by nothing below it -- and reading `../package.json` for a
    // version string is data, not code, so data files do not count.
    if (!rootManifest && from.includes('/') && !to.includes('/') && isStatic
      && !ROOT_DATA.test(to)) {
      rootManifest = to;
    }
  }
  /** @type {{name: string, dir: string, manifest: string, root?: boolean, files?: Set<string>}[]} */
  const modules = [...dirs.entries()]
    .map(([dir, file]) => ({ name: dir, dir: `${dir}/`, manifest: file }))
    .sort((a, b) => b.dir.length - a.dir.length);
  // Id `.`: no directory is called that, so it cannot collide with a module
  // (a repository named hiredis may well hold a hiredis/ directory). Last,
  // because it is the shortest; it owns only files with no directory at all.
  if (rootManifest) modules.push({ name: '.', dir: '', manifest: rootManifest, root: true, files: rootFiles });
  return modules;
}

// Files at the root that hold data rather than code. A source file importing
// one is reading a value, which does not make the root part of the architecture.
const ROOT_DATA = /\.(?:json|jsonc|json5|ya?ml|toml|ini|txt|md|xml|lock|csv|env)$/i;

/** The package that owns a path, or null when nothing does. */
export function ownerOf(filePath, packages) {
  const text = String(filePath ?? '');
  for (const entry of packages) {
    // The root module owns the root files the evidence names as files and
    // nothing else: a file in a directory no module was derived for, or a
    // bare name like a Compose service, is still unowned.
    if (entry.root ? Boolean(entry.files?.has(text)) : (entry.dir && text.startsWith(entry.dir))) return entry;
  }
  return null;
}

const NODE_BUILTINS = new Set(builtinModules);

/**
 * A readable label for a dependency whose name is a path.
 *
 * A Go module path carries its host: `github.com/stretchr/testify/assert`.
 * The box is 180px wide, so that renders as `github.com/str...estify/assert`
 * -- the truncation keeps the part every Go dependency shares and eats the
 * part that identifies this one.
 *
 * The last two segments are what a Go developer calls it. This is a display
 * choice like the Java three-segment grouping, stated rather than implied: the
 * component keeps its full id, and the passport and citations still carry it.
 *
 * Applied only to a name shaped like a module path -- a first segment with a
 * dot in it, which is a domain -- so an npm scope like `@acme/thing` and a
 * plain package name are untouched.
 *
 * @param {string} id
 */
export function shortExternal(id) {
  const text = String(id);
  const all = text.split('/');
  if (all.length < 3 || !all[0].includes('.')) return text;
  // A Go major-version segment carries no identity. `gotest.tools/v3/assert`
  // shortened to `v3/assert`, which names the version and drops the library.
  const segments = all.filter((segment, index) => index === 0 || !/^v[0-9]+$/.test(segment));
  return segments.slice(-2).join('/');
}

/** Classify a dependency target without guessing what it is. */
export function classifyTarget(object) {
  const text = String(object ?? '');
  if (text.startsWith('package:node:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  // Python's standard library, for the same reason as node's: every file
  // imports os and typing, and drawing those buries the architecture.
  if (text.startsWith('package:python:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  // Go's standard library and the JDK, for the same reason: every file in the
  // language imports some of it, so drawing those edges buries the architecture.
  if (text.startsWith('package:go:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  if (text.startsWith('package:jdk:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  if (text.startsWith('package:rust:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  if (text.startsWith('package:kotlin:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  // C and C++ angle-bracket headers not found in the repository. The source
  // cannot say whether <boost/asio.hpp> is the system's or a vendored
  // library's -- that is the include path, which is compiler flags -- so they
  // are all counted and named together rather than drawn.
  if (text.startsWith('package:cpp:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  // .NET namespaces under System and Microsoft that this repository does not
  // declare itself: they ship with the runtime or the SDK, so they are counted
  // and named rather than drawn, like the JDK.
  if (text.startsWith('package:dotnet:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  // PHP's own classes and functions: an unqualified `use DateTime;` or
  // `use function strlen;` that nothing in the repository declares.
  if (text.startsWith('package:php:')) return { kind: 'node-builtin', name: text.slice('package:'.length) };
  // Ruby gems and Ruby's standard library (which ships as gems). Prefixed so
  // that `net`, `http` and `zlib` are not read as Node builtins below, and
  // kept external: a gem is a fetched package, like any npm one.
  if (text.startsWith('package:gem:')) return { kind: 'external-package', name: text.slice('package:gem:'.length) };
  if (text.startsWith('package:')) {
    const name = text.slice('package:'.length);
    // `import fs from 'fs'` is the same builtin as `import fs from 'node:fs'`,
    // and only the prefixed spelling was recognised. Pointed at shadcn-ui/ui,
    // Mirofy drew `fs`, `path` and `crypto` as architecture components -- while
    // the README promises builtins are "counted and named, not drawn". Both
    // spellings appear in the same evidence graph, so half the builtins were
    // being excluded and half were being drawn.
    //
    // Checked against Node's own list rather than a set maintained here: that
    // list is the authority on what resolves to a builtin, and a hand-written
    // copy goes stale the first time Node adds a module. A bare name that is
    // also a builtin resolves to the builtin in Node too, unless something has
    // gone out of its way to shadow it -- so this matches what actually runs.
    if (NODE_BUILTINS.has(name)) return { kind: 'node-builtin', name };
    return { kind: 'external-package', name };
  }
  return { kind: 'path', name: text };
}

/**
 * Build components and relationships from an evidence graph.
 *
 * @param {object} graph an evidence graph, raw or EvidenceGraph
 * @param {{includeExternal?: boolean, rootLabel?: string}} [options] `rootLabel`
 *   names the repository-root module, when there is one: the repository's
 *   directory name, which only the caller knows
 * @returns {{components: object[], relationships: object[], notModelled: object[]}}
 */
/**
 * The units a repository's files are grouped into, and which kind they are.
 *
 * Exported so that a second reader of the same evidence -- `mirofy hotspots`,
 * which ranks components as well as files -- groups files exactly as the map
 * does. A second copy of this choice would let a hotspot report name a
 * component the diagram does not draw.
 *
 * @param {object[]} facts
 * @returns {{byModule: boolean, packages: Array<{name: string, dir: string, manifest: string, root?: boolean, files?: Set<string>}>}}
 */
export function componentIndex(facts) {
  const declared = packageIndex(facts);
  // One package is the same problem as none: the whole repository collapses to a
  // single node with every edge suppressed as internal. Both fall back to
  // modules. A workspace with two or more packages keeps package granularity,
  // so this repository's own model -- and every golden digest -- is untouched.
  const byModule = declared.length <= 1;
  return { byModule, packages: byModule ? moduleIndex(facts) : declared };
}

export function deriveFromGraph(graph, { includeExternal = true, rootLabel = '(repository root)' } = {}) {
  const facts = factsOf(graph);
  const { byModule, packages } = componentIndex(facts);

  /** @type {Map<string, object>} */
  const components = new Map();
  for (const entry of packages) {
    components.set(entry.name, {
      id: entry.name,
      authoredId: false,
      kind: byModule ? 'module' : 'package',
      labels: [byModule
        ? (entry.root ? rootLabel : entry.name.slice(entry.name.lastIndexOf('/') + 1))
        : entry.name.replace(/^@[^/]+\//, '')],
      // The evidence is the manifest for a package, and a real file inside it
      // for a module. Either way a component here can be checked, never taken
      // on trust.
      sources: [{ path: entry.manifest }],
      evidenceRefs: [{ path: entry.manifest }],
      // A manifest is configuration; a directory read off import statements is
      // not. Labelling a module config-derived would overstate what is known.
      provenance: byModule ? 'statically-derived' : 'config-derived',
      metadata: byModule
        ? (entry.root ? { modulePath: '', repositoryRoot: true } : { modulePath: entry.name })
        : { packageName: entry.name },
    });
  }

  /** @type {Map<string, object>} */
  const edges = new Map();
  const externals = new Map();
  let nodeBuiltins = 0;
  let unowned = 0;
  let internal = 0;

  for (const fact of facts) {
    if (fact.predicate !== 'depends-on') continue;
    const from = ownerOf(fact.location?.path ?? fact.subject, packages);
    if (!from) { unowned += 1; continue; }
    // The root component rests on statically-derived imports alone. A config
    // fact (a Compose `depends_on: hiredis.h`, say) may name a root file, but
    // it is not an import of it, so neither end of one resolves to the root.
    const notStatic = fact.provenance !== 'statically-derived';
    if (notStatic && from.root) { unowned += 1; continue; }

    const target = classifyTarget(fact.object);
    if (target.kind === 'node-builtin') { nodeBuiltins += 1; continue; }

    let toId = null;
    if (target.kind === 'external-package') {
      toId = target.name;
      // A sibling workspace package is not a third-party dependency.
      //
      // In a monorepo you import your neighbour BY ITS PACKAGE NAME, which is
      // indistinguishable from an npm specifier until you check the manifests
      // this scan already read. vercel/next.js drew `next`, `@next/env` and
      // `@next/mdx` as dashed third-party boxes -- all three are in its own
      // packages/ directory, and the workspace adapter had already found all
      // twenty of them.
      if (components.has(toId)) {
        // Fall through to the internal branch below: the edge points at the
        // package this repository builds, not at a published copy of it.
      } else {
        if (!includeExternal) continue;
        if (!externals.has(toId)) {
          externals.set(toId, {
            id: toId,
            authoredId: false,
            kind: 'external',
            labels: [shortExternal(toId)],
            sources: [],
            evidenceRefs: [],
            provenance: 'statically-derived',
            metadata: { external: true },
          });
        }
        externals.get(toId).evidenceRefs.push({ path: fact.location?.path, lines: fact.location?.lines });
      }
    } else {
      const owner = ownerOf(target.name, packages);
      if (!owner || (notStatic && owner.root)) { unowned += 1; continue; }
      // A package importing its own files is not an architecture edge; it is
      // the inside of one component.
      if (owner.name === from.name) { internal += 1; continue; }
      toId = owner.name;
    }

    const key = `${from.name} -> ${toId}`;
    if (!edges.has(key)) {
      edges.set(key, {
        id: `derived-${key.replace(/[^a-zA-Z0-9]+/g, '-')}`,
        authoredId: false,
        kind: 'relationship',
        from: from.name,
        to: toId,
        labels: ['imports'],
        sources: [],
        evidenceRefs: [],
        provenance: 'statically-derived',
        metadata: { importCount: 0 },
      });
    }
    const edge = edges.get(key);
    edge.metadata.importCount += 1;
    // Every citing line, so a reader can check any edge rather than trust it.
    edge.evidenceRefs.push({ path: fact.location?.path, lines: fact.location?.lines });
    if (!edge.sources.some((source) => source.path === fact.location?.path)) {
      edge.sources.push({ path: fact.location?.path, line: fact.location?.lines?.[0] });
    }
  }

  for (const external of externals.values()) {
    external.sources = external.evidenceRefs
      .filter((ref, index, all) => all.findIndex((other) => other.path === ref.path) === index)
      .map((ref) => ({ path: ref.path, line: ref.lines?.[0] }));
    // Never overwrite. A workspace package and an import of its name are the
    // same thing, and the map wrote the external over the package -- which is
    // how a repository ended up depending on packages it builds itself.
    if (!components.has(external.id)) components.set(external.id, external);
  }

  // Two boxes reading the same word are worse than one long one.
  //
  // A workspace package drops its npm scope, because a monorepo where every
  // box says `@next/` has spent its width on the part that is the same. An
  // external keeps its full name. So `@shadcn/react` and the `react` on npm
  // both came out as "react" -- two boxes, one word, in the same diagram, and
  // no way for a reader to tell which was theirs.
  //
  // The scope comes back only where it is doing work. Shortening stays the
  // default and the exception is the collision, so the common case is
  // unchanged and the ambiguous one is impossible.
  const byLabel = new Map();
  for (const component of components.values()) {
    const label = component.labels?.[0];
    if (!label) continue;
    if (!byLabel.has(label)) byLabel.set(label, []);
    byLabel.get(label).push(component);
  }
  // Lengthened by the SHORTEST suffix that tells them apart, not replaced by
  // the whole id.
  //
  // Falling back to the full id is fine when two names collide and terrible
  // when a hundred do. A Java repository mirrors its package tree under
  // src/main/java and src/test/java, so every package collides with itself and
  // every box became a path: `gson/src/main/java/com/google/gson`, which the
  // renderer then middle-truncates to `gson/src/main/...m/google/gson`. The
  // distinguishing part is one segment; the rest is what they have in common.
  for (const sharing of byLabel.values()) {
    if (sharing.length < 2) continue;
    for (const component of sharing) {
      const segments = String(component.id).split('/');
      let label = component.labels?.[0] ?? component.id;
      for (let take = 2; take <= segments.length; take += 1) {
        label = segments.slice(-take).join('/');
        const clash = sharing.some((other) => other !== component
          && String(other.id).split('/').slice(-take).join('/') === label);
        if (!clash) break;
      }
      // Keep the two segments that carry meaning and elide the shared middle.
      // `main/java/com/google/gson` and `test/java/com/google/gson` differ in
      // one segment five deep; spelling out the four they share to reach it
      // spends the whole box on the part that is the same.
      const parts = label.split('/');
      component.labels = [parts.length > 2
        ? `${parts[0]}/…/${parts[parts.length - 1]}`
        : label];
    }
  }

  const notModelled = [];
  if (nodeBuiltins > 0) {
    notModelled.push({
      what: 'Node builtin imports',
      count: nodeBuiltins,
      reason: 'Every package imports node:fs and node:path. Drawing those edges would bury the '
        + 'architecture in noise, so they are counted here rather than represented.',
    });
  }
  if (internal > 0) {
    notModelled.push({
      what: 'imports within one package',
      count: internal,
      reason: 'A package importing its own files is the inside of a component, not an edge between two.',
    });
  }
  if (unowned > 0) {
    notModelled.push({
      what: 'dependencies outside any package',
      count: unowned,
      reason: 'The importing or imported file sits under no manifest the scanner found, so there is '
        + 'no component to attach the edge to.',
    });
  }

  return {
    components: [...components.values()],
    relationships: [...edges.values()],
    notModelled,
  };
}
