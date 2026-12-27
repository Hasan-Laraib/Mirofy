// The scan as structured claims read it (rows 6.99 and 6.100): indexed once
// per check, never per claim, and every citation and gap written the same way.
//
// Split from claims.mjs, which reads and answers claims; this holds what the
// answers are read from. Pure: it never reads a file or runs git.

import { lineOfReason } from './impact.mjs';
import { indexModel } from './query.mjs';
import { classifyTarget, componentIndex, ownerOf } from '../../model/src/derive.mjs';

export const asArray = (value) => (Array.isArray(value) ? value : []);
export const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A Compose file by name, wherever it sits: `docker-compose.yml`,
 * `compose.yaml`, `docker-compose.override.yml`, `deploy/compose.prod.yml`.
 * The Compose reader opens only the four plain names at the root, so the
 * others are the files whose services a scan has not read.
 */
export const COMPOSE_FILE = /(^|\/)(docker-)?compose[^/]*\.ya?ml$/;

/** `path[:line]@revision`; a citation without a line stays a path, never a guessed line 1. */
export function citation(path, line, endLine, revision) {
  /** @type {Record<string, any>} */
  const entry = { path };
  const first = Number.isInteger(line) && line >= 1 ? line : null;
  if (first !== null) {
    entry.line = first;
    if (Number.isInteger(endLine) && endLine > first) entry.endLine = endLine;
  }
  entry.revision = revision;
  entry.cite = `${path}${first !== null ? `:${first}` : ''}${revision ? `@${revision}` : ''}`;
  return entry;
}

/** Citations in path then line order, each once. */
export function sortedCitations(list) {
  const seen = new Set();
  return list
    .filter((entry) => {
      const key = `${entry.cite}\u0000${entry.endLine ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => byText(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || (a.endLine ?? 0) - (b.endLine ?? 0));
}

/** A relationship's citations: its evidence, then its sources, as assert's sites read them. */
export function relationshipCitations(relationship, revision) {
  const out = [];
  for (const ref of [...asArray(relationship?.evidenceRefs), ...asArray(relationship?.sources)]) {
    if (!ref) continue;
    const file = typeof ref === 'string' ? ref : (ref.path ?? ref.document ?? null);
    if (!file) continue;
    const lines = typeof ref === 'string' ? null
      : Array.isArray(ref.lines) ? ref.lines : (Number.isInteger(ref.line) ? [ref.line, ref.line] : null);
    out.push(citation(String(file), lines?.[0], lines?.[1], revision));
  }
  return sortedCitations(out);
}

/** A gap as a claim names it: where, why, and the line its reason gives, never a guessed one. */
function gapRef(gap, revision) {
  if (!gap.path) return { path: null, reason: gap.reason, adapter: gap.adapter, cite: null };
  const line = lineOfReason(gap.reason);
  return { path: gap.path, reason: gap.reason, adapter: gap.adapter,
    cite: `${gap.path}${line !== null ? `:${line}` : ''}${revision ? `@${revision}` : ''}` };
}

export const sortedGapRefs = (gaps, revision) => gaps.map((gap) => gapRef(gap, revision))
  .sort((a, b) => byText(a.path ?? '', b.path ?? '') || byText(a.cite ?? '', b.cite ?? '') || byText(a.reason, b.reason));

/**
 * The prefixes the scanner writes before a standard library's or a language
 * ecosystem's own names (`node:fs`, `python:os`, `jdk:java.util`, `gem:rails`).
 */
export const ECOSYSTEM_PREFIX = /^(node|python|go|jdk|rust|kotlin|cpp|dotnet|php|gem):/;

/**
 * The readers that write a package import's specifier as the code wrote it.
 * Every other reader shortens it: Java and Kotlin to three dotted segments
 * (`com.fasterxml.jackson`), PHP to two namespace segments
 * (`Illuminate\Support`), Python, Ruby and Rust to the top-level name. So
 * when one of those records `com.fasterxml.jackson`, whether the code imports
 * `com.fasterxml.jackson.databind` cannot be told from the scan. A fact with
 * no reader named is taken as shortened: the cautious reading.
 */
export const FULL_SPECIFIER_READERS = Object.freeze(new Set(['imports', 'go', 'cpp']));

/** Where a reader's package names break into parts: Java, Kotlin, C# and Python at `.`, PHP at `\`, the rest at `/`. */
const SEPARATORS = new Map([['java', '.'], ['kotlin', '.'], ['csharp', '.'], ['python', '.'], ['php', '\\']]);
const separatorOf = (adapter, name) => SEPARATORS.get(adapter) ?? (adapter === null && name.includes('\\') ? '\\' : '/');

/**
 * The names a package import answers to. The specifier as the scanner wrote
 * it after `package:` (`gem:rails`, `node:fs`, `lodash/fp`); the name the
 * model's derivation gives it (classifyTarget: `rails` for `gem:rails`); the
 * name without its ecosystem prefix (`fs` for `node:fs`, `System.Text.Json`
 * for `dotnet:System.Text.Json`), since a claim names the package as its
 * users write it; and `node:fs` for a bare `fs`, the same module, as derive
 * treats them.
 */
export function packageNames(object) {
  const spec = object.slice('package:'.length);
  const target = classifyTarget(object);
  const names = new Set([spec, target.name]);
  const prefix = ECOSYSTEM_PREFIX.exec(spec);
  if (prefix) names.add(spec.slice(prefix[0].length));
  else if (target.kind === 'node-builtin') names.add(`node:${spec}`);
  return [...names].filter(Boolean);
}

/**
 * Every name a package import answers to, with each of its prefixes at the
 * reader's separator, so a claim about `lodash` finds `lodash/fp`,
 * `Newtonsoft.Json` finds `Newtonsoft.Json.Linq` and `Illuminate` finds
 * `Illuminate\Support`, while `lod` finds nothing. Only at the reader's own
 * separator: an npm name may hold a `.` (`lodash.debounce` is not `lodash`).
 * A scoped npm name's first prefix is the package (`@scope/pkg`), never the
 * bare scope.
 */
function packageKeys(object, adapter) {
  const keys = new Set();
  for (const name of packageNames(object)) {
    const separator = separatorOf(adapter, name);
    const segments = name.split(separator);
    const first = separator === '/' && name.startsWith('@') ? 2 : 1;
    for (let i = Math.min(first, segments.length); i <= segments.length; i += 1) keys.add(segments.slice(0, i).join(separator));
  }
  return [...keys];
}

/**
 * The file names each import reader opens, as the scanner's adapters list
 * them: imports (JavaScript and TypeScript), Python, Go, Java, Rust, Kotlin,
 * C and C++, C#, PHP and Ruby. A file named otherwise (a .lua, a .vue, a
 * .svelte) is opened by none, so it has no import fact whatever it imports.
 * Kept here rather than imported from the adapters, so claims stay a pure
 * module; a conformance test holds the two lists equal.
 */
export const IMPORT_READER_EXTENSIONS = Object.freeze(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx',
  '.py', '.pyi', '.go', '.java', '.rs', '.kt', '.kts', '.cs', '.csproj', '.rb', '.rake', '.gemspec']);
/** The C and C++ and PHP readers compare extensions in lower case. */
export const IMPORT_READER_EXTENSIONS_ANY_CASE = Object.freeze(['.c', '.h', '.cc', '.cpp', '.cxx', '.hh', '.hpp', '.hxx',
  '.ipp', '.inl', '.php']);
/** Ruby files known by name. */
export const IMPORT_READER_FILENAMES = Object.freeze(['Rakefile', 'Gemfile', 'config.ru']);
/** Directories the scanner never walks into (scanner/src/files.mjs SKIP_DIRS), and any dot-named entry. */
export const UNWALKED_DIRS = Object.freeze(['node_modules', '.git', 'coverage', 'preview', 'scan']);

/** The extension of a '/'-separated path's last segment, with its dot, or '' when it has none. */
const extensionOf = (base) => {
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
};

/**
 * Whether some import reader would open this file, judged by its name alone:
 * outside a directory the scanner skips and not dot-named, with an extension
 * or a name a reader lists. Used when the scan did not record which files it
 * analysed, as an evidence graph does not.
 */
export function readByName(file) {
  const segments = String(file).split('/');
  const base = segments[segments.length - 1];
  if (segments.some((segment) => segment.startsWith('.') && segment !== '.' && segment !== '..')) return false;
  if (segments.slice(0, -1).some((segment) => UNWALKED_DIRS.includes(segment))) return false;
  const extension = extensionOf(base);
  return IMPORT_READER_FILENAMES.includes(base) || IMPORT_READER_EXTENSIONS.includes(extension)
    || IMPORT_READER_EXTENSIONS_ANY_CASE.includes(extension.toLowerCase());
}

/** Why a file no reader read is a gap: what it imports is not known. */
export function unreadReason(file) {
  const extension = extensionOf(String(file).split('/').pop() ?? '');
  return `no import reader reads this file (${extension || 'no extension'}), so what it imports is not known`;
}

/** A route path as registrations and claims compare: a trailing `/` ignored, except the root's. */
export function routeKey(route) {
  const text = String(route);
  const trimmed = text.replace(/\/+$/, '');
  return trimmed === '' && text !== '' ? '/' : trimmed;
}

/**
 * Everything the claims read, built once per call: the model sorted so every
 * walk is the same whatever order the scan listed things in, the components
 * files belong to, every import statement with both ends resolved, and the
 * package imports, route registrations and Compose services by name.
 */
export function indexScan({ model, facts, gaps, files, analysed = null }) {
  const sortedModel = {
    ...model,
    components: [...asArray(model?.components)].sort((a, b) => byText(String(a.id), String(b.id))),
    relationships: [...asArray(model?.relationships)].sort((a, b) => byText(String(a.from), String(b.from))
      || byText(String(a.to), String(b.to)) || byText(String(a.id ?? ''), String(b.id ?? ''))),
  };
  const modelIndex = indexModel(sortedModel);
  const { packages } = componentIndex(asArray(facts));
  // ownerOf walks every package; a scan names the same file thousands of times.
  const owners = new Map();
  const componentOf = (file) => {
    if (!owners.has(file)) owners.set(file, ownerOf(file, packages)?.name ?? null);
    return owners.get(file);
  };

  // A package import lands where the model's own derivation puts it:
  // classifyTarget reads every ecosystem prefix (`gem:rails` is `rails`) and
  // names builtins, which are no component even beside a directory called
  // `fs`. Then the component with that id, or the longest id that prefixes it
  // at a `/` (`lodash` for `lodash/fp`).
  const componentIds = [...modelIndex.components.keys()].map(String).sort((a, b) => b.length - a.length || byText(a, b));
  const targets = new Map();
  const packageComponent = (object) => {
    if (!targets.has(object)) {
      const target = classifyTarget(object);
      targets.set(object, target.kind !== 'external-package' ? null
        : componentIds.find((id) => target.name === id || target.name.startsWith(`${id}/`)) ?? null);
    }
    return targets.get(object);
  };

  const imports = [];
  const named = new Set();
  /** @type {Map<string, Array<{path: string, line: number|undefined, method: string, route: string}>>} */
  const routes = new Map();
  /** @type {Map<string, Array<{path: string, line: number|undefined}>>} */
  const services = new Map();
  const declaringFiles = new Set();
  for (const fact of asArray(facts)) {
    const where = fact?.location?.path ?? null;
    if (where) named.add(String(where));
    const lines = asArray(fact?.location?.lines);
    if (fact?.predicate === 'exposes') {
      // The routes reader writes `METHOD path`; anything else is not a registration it made.
      const object = String(fact.object ?? '');
      const space = object.indexOf(' ');
      const path = String(where ?? fact.subject ?? '');
      if (space > 0 && path) {
        const route = object.slice(space + 1);
        const key = routeKey(route);
        if (!routes.has(key)) routes.set(key, []);
        routes.get(key).push({ path, line: lines[0], method: object.slice(0, space).toUpperCase(), route });
      }
      continue;
    }
    if (fact?.predicate === 'declares-service') {
      const path = String(where ?? fact.object ?? '');
      const name = String(fact.subject ?? '');
      if (path && name) {
        if (!services.has(name)) services.set(name, []);
        services.get(name).push({ path, line: lines[0] });
        declaringFiles.add(path);
      }
      continue;
    }
    if (fact?.predicate !== 'depends-on' || fact.provenance !== 'statically-derived') continue;
    const from = String(where ?? fact.subject ?? '');
    if (!from) continue;
    const object = String(fact.object ?? '');
    const edge = { from, fromComponent: componentOf(from), line: lines[0], endLine: lines[1], to: null, toComponent: null,
      package: null, adapter: typeof fact.adapter === 'string' ? fact.adapter : null };
    if (object.startsWith('package:')) {
      edge.toComponent = packageComponent(object);
      edge.package = object;
    } else {
      edge.to = object;
      edge.toComponent = componentOf(object);
      named.add(object);
    }
    imports.push(edge);
  }
  imports.sort((a, b) => byText(a.from, b.from) || (a.line ?? 0) - (b.line ?? 0) || byText(a.to ?? '', b.to ?? '')
    || byText(a.toComponent ?? '', b.toComponent ?? '') || byText(a.package ?? '', b.package ?? ''));
  // Indexed once, so a claim reads only the edges of the files or components it
  // names: 200 claims over 90,000 imports is 200 short lists, not 18 million tests.
  const importsByFile = new Map();
  const importsByComponent = new Map();
  const importsByPackage = new Map();
  // The names a shortening reader recorded, exactly: a claim that extends one
  // (`com.fasterxml.jackson.databind` over `com.fasterxml.jackson`) is beyond
  // what the scan can tell.
  const shortenedByName = new Map();
  const packageReaders = new Set();
  const keyCache = new Map();
  const push = (map, key, edge) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(edge);
  };
  for (const edge of imports) {
    push(importsByFile, edge.from, edge);
    if (edge.package !== null) {
      packageReaders.add(edge.adapter);
      const cacheKey = `${edge.adapter}\u0000${edge.package}`;
      if (!keyCache.has(cacheKey)) {
        keyCache.set(cacheKey, { keys: packageKeys(edge.package, edge.adapter),
          names: FULL_SPECIFIER_READERS.has(edge.adapter) ? [] : packageNames(edge.package) });
      }
      const { keys, names } = keyCache.get(cacheKey);
      for (const key of keys) push(importsByPackage, key, edge);
      for (const name of names) push(shortenedByName, name, edge);
    }
    if (edge.fromComponent === null) continue;
    if (!importsByComponent.has(edge.fromComponent)) importsByComponent.set(edge.fromComponent, []);
    importsByComponent.get(edge.fromComponent).push(edge);
  }
  const byPlace = (a, b) => byText(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0);
  for (const list of routes.values()) list.sort((a, b) => byPlace(a, b) || byText(a.method, b.method) || byText(a.route, b.route));
  for (const list of services.values()) list.sort(byPlace);

  const gapList = asArray(gaps).map((gap) => {
    const path = gap?.path ?? gap?.location?.path ?? null;
    return {
      path,
      reason: String(gap?.reason ?? gap?.message ?? 'unanalysable'),
      adapter: gap?.adapter ?? null,
      component: path ? componentOf(path) : null,
    };
  });
  for (const gap of gapList) if (gap.path) named.add(gap.path);

  // Each component's distinct successors, sorted, so every walk is the same.
  const successors = new Map();
  for (const [id, relationships] of modelIndex.outgoing) {
    successors.set(String(id), [...new Set(relationships.map((r) => String(r.to)))].sort(byText));
  }

  // A file is read when it holds an import fact, when the scan's own list of
  // analysed files names it, or, with no such list, when a reader opens files
  // named like it. Anything else is unread: its silence is not evidence.
  const importers = new Set(importsByFile.keys());
  const analysedSet = analysed === null || analysed === undefined ? null
    : new Set([...analysed].map((file) => String(file).replace(/\\/g, '/')));
  const isUnread = (file) => !importers.has(file) && (analysedSet ? !analysedSet.has(file) : !readByName(file));
  /** Each unread file among `list`, as a gap: what it imports is not known. */
  const unreadGaps = (list) => [...new Set(list)].filter((file) => file && isUnread(file)).sort(byText)
    .map((file) => ({ path: file, reason: unreadReason(file), adapter: null, component: componentOf(file) }));

  const filesKnown = files !== null && files !== undefined;
  const universe = filesKnown ? [...files].map((file) => String(file).replace(/\\/g, '/')) : [...named];
  return { model: sortedModel, modelIndex, componentOf, imports, importsByFile, importsByComponent, importsByPackage,
    shortenedByName, packageReaders, routes, services, declaringFiles, successors, gaps: gapList, files: [...new Set(universe)].sort(byText), filesKnown,
    isUnread, unreadGaps, cache: new Map() };
}
