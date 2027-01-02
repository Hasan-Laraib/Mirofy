// New dependencies and whether they are what they seem: a look-alike of a
// well-known name, missing from the lockfile, or (only when asked) absent from
// the registry or published days ago.
//
// Nothing here reads a file or runs a command. registryCheck is the only
// function that uses the network, and only when it is called. Text taken from
// the repository is kept raw; the renderers make it inert.

import { autorunCite } from './autorun.mjs';
import { DEPENDENCY_FIELDS } from './hotspots-repo.mjs';
import { compileGlob } from './impact.mjs';
import { POPULAR } from './popular-packages.mjs';
import { OTHER_MANIFESTS, newPackages } from './pr-facts.mjs';

const REQUIREMENTS = /^requirements.*\.txt$/;
const otherManifests = OTHER_MANIFESTS.filter((glob) => !/^(?:requirements|pyproject)/.test(glob)).map(compileGlob);

const LOCKFILES = Object.freeze({
  npm: Object.freeze(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock']),
  pypi: Object.freeze(['poetry.lock', 'uv.lock']),
});

const OFFLINE = 'not run (offline); pass --registry to read the registries';
const BRAND_NEW_DAYS = 30;
// Below this, one edit turns a name into too many others to mean anything.
const MIN_DISTANCE_LENGTH = 4;
const IN_FLIGHT = 4;

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const baseName = (file) => file.slice(file.lastIndexOf('/') + 1);
const dirName = (file) => file.slice(0, file.lastIndexOf('/') + 1);
const normalise = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const scopeOf = (name) => (name.startsWith('@') && name.includes('/') ? name.slice(0, name.indexOf('/')) : null);

// --- Reading manifests --------------------------------------------------

/** The name a PEP 508 requirement installs from the index, or null for a URL, a path or an option. */
function requirementName(text) {
  if (text.includes('://') || /\s@\s/.test(text)) return null;
  return /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?=$|[[<>=!~;(@\\]|--)/.exec(text)?.[1] ?? null;
}

function readRequirements(text) {
  const out = [];
  text.split('\n').forEach((row, index) => {
    const name = requirementName(row.replace(/(?:^|\s)#.*$/, '').trim());
    if (name) out.push({ name, line: index + 1, field: 'requirements' });
  });
  return out;
}

/** `[project] dependencies` and `[tool.poetry.dependencies]`, by scanning lines; no TOML library. */
function readPyproject(text) {
  const out = [];
  let section = '';
  let inArray = false;
  const push = (name, line, field) => { if (name && name !== 'python') out.push({ name, line, field }); };
  text.split('\n').forEach((raw, index) => {
    let row = raw.trim();
    const line = index + 1;
    if (!inArray) {
      const header = /^\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/.exec(row);
      if (header) {
        section = header[1].replace(/["'\s]/g, '');
        const sub = /^tool\.poetry\.dependencies\.(.+)$/.exec(section);
        if (sub) push(sub[1], line, 'tool.poetry.dependencies');
        return;
      }
      if (section === 'tool.poetry.dependencies') {
        const key = /^["']?([A-Za-z0-9][A-Za-z0-9._-]*)["']?\s*=\s*(.*)$/.exec(row);
        if (key && !/\b(?:path|git|url)\s*=/.test(key[2])) push(key[1], line, section);
        return;
      }
      const start = section === 'project' ? /^dependencies\s*=\s*\[/.exec(row) : null;
      if (!start) return;
      inArray = true;
      row = row.slice(start[0].length);
    }
    // Strings are taken whole, so a `]` or `#` inside one neither ends the array nor starts a comment.
    for (const token of row.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\])|(#)/g)) {
      if (token[4]) break;
      if (token[3]) { inArray = false; break; }
      push(requirementName(token[1] ?? token[2]), line, 'project.dependencies');
    }
  });
  return out;
}

const UNREAD_TABLE = /^(?:project\.optional-dependencies|dependency-groups|tool\.poetry\.(?:dev-dependencies|group\.[^.]+\.dependencies))(?=\.|$)/;

/** The tables of a pyproject.toml that hold dependencies and are not read. */
function unreadTables(text) {
  const found = new Set();
  let section = '';
  for (const raw of text.split('\n')) {
    const row = raw.trim();
    const header = /^\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/.exec(row);
    if (header) section = header[1].replace(/["'\s]/g, '');
    const table = UNREAD_TABLE.exec(section)?.[0]
      ?? (section === 'project' && /^optional-dependencies\b/.test(row) ? 'project.optional-dependencies' : null);
    if (table) found.add(table);
  }
  return [...found];
}

const pythonReader = (file) => {
  const name = baseName(file);
  if (name === 'pyproject.toml') return readPyproject;
  return REQUIREMENTS.test(name) ? readRequirements : null;
};

/** A package.json's dependency specs, by name; empty when it is not readable JSON. */
function specsOf(text) {
  const specs = new Map();
  let value = null;
  try { value = JSON.parse(text); } catch { return specs; }
  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, spec] of Object.entries(value?.[field] ?? {})) if (!specs.has(name)) specs.set(name, String(spec));
  }
  return specs;
}

/**
 * What an npm entry installs: null for a local package (nothing is fetched),
 * the real name behind an `npm:` alias, and `registry: false` for one fetched
 * from git or a URL.
 */
function npmTarget(item, spec) {
  if (/^(?:workspace|file|link|portal):|^\.{0,2}\//.test(spec)) return null;
  const alias = /^npm:((?:@[^/@]+\/)?[^@]+)/.exec(spec);
  if (alias) return { ...item, name: alias[1], alias: item.name };
  if (/^(?:git|github:|gitlab:|bitbucket:|gist:|https?:|ssh:)|^[\w-][\w.-]*\/[\w.-]+(?:#.*)?$/.test(spec)) return { ...item, registry: false };
  return item;
}

/**
 * The dependencies a change adds, from package.json, requirements*.txt and
 * pyproject.toml.
 *
 * @param {{changes: Array<{status: string, path: string, from?: string}>,
 *   manifests: Array<{path: string, before: string|null, after: string|null}>, headSha?: string}} input
 * @returns {{deps: Array<{ecosystem: 'npm'|'pypi', name: string, path: string, line: number|null, field: string,
 *   cite: string, alias?: string, registry?: false}>, declared: {npm: string[], pypi: string[]},
 *   notRead: string[], gaps: Array<{path: string, side: string, reason: string}>}}
 *   `declared` is what the manifests named at base; `notRead` is changed manifests of other ecosystems,
 *   and `<path> [<table>]` for each pyproject.toml table of optional or group dependencies.
 */
export function newDependencies({ changes, manifests, headSha }) {
  const changeByPath = new Map(changes.map((change) => [change.path, change]));
  const declared = { npm: new Set(), pypi: new Set() };
  const deps = [];
  const gaps = [];

  const packageJsons = manifests.filter((manifest) => baseName(manifest.path) === 'package.json');
  const npm = newPackages(packageJsons, changeByPath, headSha);
  gaps.push(...npm.gaps);
  const specs = new Map(packageJsons.map(({ path, after }) => [path, specsOf(after)]));
  for (const { before } of packageJsons) for (const name of specsOf(before).keys()) declared.npm.add(name);
  for (const item of npm.items) {
    const target = npmTarget({ ecosystem: 'npm', ...item }, specs.get(item.path)?.get(item.name) ?? '');
    if (target) deps.push(target);
  }

  for (const { path, before, after } of manifests) {
    const read = pythonReader(path);
    if (!read) continue;
    const status = changeByPath.get(path)?.status;
    if (before == null && status != null && status !== 'added') gaps.push({ path, side: 'base', reason: 'could not be read from git' });
    if (after == null && status != null && status !== 'deleted') gaps.push({ path, side: 'head', reason: 'could not be read from git' });
    const was = before == null ? [] : read(String(before));
    const seen = new Set(was.map((entry) => normalise(entry.name)));
    for (const entry of was) declared.pypi.add(entry.name);
    for (const entry of after == null ? [] : read(String(after))) {
      const key = normalise(entry.name);
      if (seen.has(key)) continue;
      seen.add(key);
      deps.push({ ecosystem: 'pypi', ...entry, path, cite: autorunCite(path, entry.line, headSha) });
    }
  }

  const notRead = [...new Set([
    ...changes
      .filter((change) => [change.path, change.from].some((file) => file != null && otherManifests.some((glob) => glob.test(baseName(file)))))
      .map((change) => change.path),
    ...manifests
      .filter(({ path, after }) => baseName(path) === 'pyproject.toml' && after != null)
      .flatMap(({ path, after }) => unreadTables(String(after)).map((table) => `${path} [${table}]`)),
  ])].sort(compareText);

  deps.sort((a, b) => compareText(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || compareText(a.name, b.name));
  return {
    deps,
    declared: { npm: [...declared.npm].sort(compareText), pypi: [...declared.pypi].sort(compareText) },
    notRead,
    gaps,
  };
}

// --- Look-alikes --------------------------------------------------------

/** Damerau-Levenshtein (adjacent swaps count one), giving up past `limit`. */
function distance(a, b, limit) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let before = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let cost = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cost = Math.min(cost, before[j - 2] + 1);
      row.push(cost);
      best = Math.min(best, cost);
    }
    if (best > limit) return limit + 1;
    before = previous;
    previous = row;
  }
  return previous[b.length];
}

const sortedPopular = new Map();
const popularOf = (ecosystem) => {
  if (!sortedPopular.has(ecosystem)) sortedPopular.set(ecosystem, [...POPULAR[ecosystem]].sort(compareText));
  return sortedPopular.get(ecosystem);
};
const popularScopes = new Set([...POPULAR.npm].map(scopeOf).filter(Boolean));

/** The closest of `targets` within `limit` edits, the first of the closest in order. */
function closest(name, targets, fold, limit) {
  let found = null;
  let best = limit + 1;
  for (const target of targets) {
    const other = fold(target);
    if (other === name || other.length < MIN_DISTANCE_LENGTH) continue;
    // Only a scope's owner can publish in it, so neighbours there are not squats.
    if (scopeOf(name) && scopeOf(name) === scopeOf(other)) continue;
    const d = distance(name, other, Math.min(limit, best - 1));
    if (d < best && d <= limit) { found = target; best = d; }
  }
  return found;
}

/**
 * The well-known or already declared name that `name` could be taken for, or
 * null. A name that is itself well known, or already declared, is never one.
 *
 * @param {string} name
 * @param {'npm'|'pypi'} ecosystem
 * @param {string[]} declared names the repository already depends on
 * @returns {{target: string, reason: 'edit-distance'|'scope'|'declared'}|null}
 */
export function lookalike(name, ecosystem, declared = []) {
  // PyPI ignores case and reads any run of - _ . as one -, so spellings that
  // differ only there are one project, never a look-alike.
  const fold = ecosystem === 'pypi' ? normalise : (text) => text.toLowerCase();
  const typed = fold(name);
  const popular = POPULAR[ecosystem];
  if (popular.has(typed) || declared.some((other) => fold(other) === typed)) return null;

  const targets = popularOf(ecosystem);
  const scope = scopeOf(typed);
  if (scope && scope !== '@types' && !popularScopes.has(scope) && !declared.some((other) => scopeOf(other) === scope)) {
    const bare = typed.slice(scope.length + 1);
    if (popular.has(bare)) return { target: bare, reason: 'scope' };
  }

  if (typed.length < MIN_DISTANCE_LENGTH) return null;
  const near = closest(typed, targets, fold, typed.length >= 8 ? 2 : 1);
  if (near) return { target: near, reason: 'edit-distance' };
  const own = closest(typed, [...declared].sort(compareText), fold, 1);
  return own ? { target: own, reason: 'declared' } : null;
}

// --- Lockfiles ----------------------------------------------------------

/** The lockfiles of the dependency's ecosystem in its manifest's directory or at the root. */
function locksBeside(dep, lockTexts) {
  const dirs = new Set([dirName(dep.path), '']);
  const out = [];
  for (const dir of dirs) {
    for (const lock of LOCKFILES[dep.ecosystem]) {
      if (lockTexts.has(dir + lock)) out.push({ path: dir + lock, text: lockTexts.get(dir + lock) });
    }
  }
  return out;
}

// poetry.lock and uv.lock lock a pyproject.toml, never a requirements file.
const isRequirements = (dep) => dep.ecosystem === 'pypi' && baseName(dep.path) !== 'pyproject.toml';

/** The lockfiles at head that cover a dependency. */
const locksFor = (dep, lockTexts) => (isRequirements(dep) ? [] : locksBeside(dep, lockTexts));

/** Why no dependency has a lockfile to be checked against. */
function noLockReason(deps, lockTexts) {
  const names = [...new Set(deps.filter(isRequirements).flatMap((dep) => locksBeside(dep, lockTexts).map((lock) => baseName(lock.path))))];
  return names.length ? `locked by ${names.join(', ')}; requirements files are not matched against it` : 'no lockfile';
}

function mentions(text, dep) {
  if (dep.ecosystem === 'pypi') {
    const name = escapeRegExp(normalise(dep.name));
    return new RegExp(`"${name}"|(?<![a-z0-9-])${name}(?:==|@)|^${name} = |(?<!@[a-z0-9~-]+)/${name}/`, 'm').test(normalise(String(text)));
  }
  const name = escapeRegExp(dep.name);
  // `pad@` must not be found inside `left-pad@` or `@scope/pad@`.
  return new RegExp(`"${name}"|(?<![\\w.-])(?<!@[\\w.-]+/)${name}@|(?<!@[\\w.~-]+)/${name}/`).test(String(text));
}

/** 'locked', 'missing', 'unread' (a lockfile could not be read and no other names it) or 'none'. */
function lockState(dep, lockTexts) {
  const locks = locksFor(dep, lockTexts);
  if (!locks.length) return { state: 'none', locks };
  if (locks.some((lock) => lock.text != null && mentions(lock.text, dep))) return { state: 'locked', locks };
  return { state: locks.some((lock) => lock.text == null) ? 'unread' : 'missing', locks };
}

/**
 * True when a lockfile covers the dependency and none of them names it.
 *
 * @param {{dep: {ecosystem: 'npm'|'pypi', name: string, path: string}, lockTexts: Map<string, string|null>}} input
 *   `lockTexts` holds the lockfiles that exist at head; null is one that could not be read.
 */
export function notLocked({ dep, lockTexts }) {
  return lockState(dep, lockTexts).state === 'missing';
}

// --- The registries -----------------------------------------------------

const VALID_NAME = Object.freeze({
  npm: /^(?:@[A-Za-z0-9~-][\w.~-]*\/)?[A-Za-z0-9~_-][\w.~-]*$/,
  pypi: /^[A-Za-z0-9](?:[\w.-]*[A-Za-z0-9])?$/,
});

const keyOf = (dep) => `${dep.ecosystem}:${dep.ecosystem === 'pypi' ? normalise(dep.name) : dep.name}`;

const PRIVATE = 'a private registry is configured for this name; not looked up';
// An address that is the public registry itself configures nothing private.
const PUBLIC = /^["']?https?:\/\/(?:registry\.npmjs\.org|registry\.yarnpkg\.com|pypi\.org\/simple|pypi\.python\.org\/simple)\/?["']?$/i;

/** True when a setting names addresses and every one is a public registry. */
function publicOnly(value) {
  const addresses = String(value).match(/https?:\/\/[^\s"',\]}]+/g);
  return addresses != null && addresses.every((address) => PUBLIC.test(address));
}

/** Each row of a TOML file with the table it is in; `header` rows open one. */
function* tomlRows(text) {
  let section = '';
  for (const raw of text.split('\n')) {
    const row = raw.trim();
    const header = /^\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/.exec(row);
    if (header) section = header[1].replace(/["'\s]/g, '');
    const pair = header ? null : /^("[^"]*"|'[^']*'|[\w.-]+)\s*=\s*(.*)$/.exec(row);
    yield { row, section, header: Boolean(header), key: pair?.[1].replace(/["']/g, ''), value: pair?.[2] };
  }
}

// Each reader takes a file's text and returns what it makes private: every
// npm name (`all`), some scopes, or PyPI.

function npmrc(text) {
  const out = { all: false, scopes: [] };
  for (const row of text.split('\n')) {
    const set = /^\s*(?:(@[^:=\s]+):)?registry\s*=\s*(\S+)/.exec(row);
    if (!set || PUBLIC.test(set[2])) continue;
    if (set[1]) out.scopes.push(set[1]);
    else out.all = true;
  }
  return out;
}

/** Yarn 1: `registry "url"` and `"@scope:registry" "url"`. */
function yarnrc(text) {
  const out = { all: false, scopes: [] };
  for (const row of text.split('\n')) {
    const set = /^\s*["']?(?:(@[^:"'\s]+):)?registry["']?\s*[\s:=]\s*(\S+)/.exec(row);
    if (!set || PUBLIC.test(set[2])) continue;
    if (set[1]) out.scopes.push(set[1]);
    else out.all = true;
  }
  return out;
}

/** Yarn 2+: `npmRegistryServer`, at the top or under one of `npmScopes`. */
function yarnrcYml(text) {
  const out = { all: false, scopes: [] };
  let inScopes = false;
  let depth = null;
  let scope = null;
  for (const raw of text.split('\n')) {
    const row = raw.replace(/(?:^|\s)#.*$/, '').trimEnd();
    if (!row) continue;
    const indent = row.length - row.trimStart().length;
    const server = /npmRegistryServer["']?\s*:\s*([^\s,}]+)/.exec(row)?.[1];
    const isPrivateServer = server != null && !PUBLIC.test(server);
    if (indent === 0) {
      inScopes = /^["']?npmScopes["']?\s*:/.test(row);
      depth = null;
      // Written on one line, which scope it belongs to is not read: every name counts.
      if (isPrivateServer) out.all = true;
    } else if (inScopes) {
      depth ??= indent;
      if (indent === depth) {
        scope = /^\s*["']?@?([^"':\s]+)["']?\s*:/.exec(row)?.[1] ?? null;
      }
      if (isPrivateServer && scope) out.scopes.push(`@${scope}`);
    }
  }
  return out;
}

/** bun: `[install] registry` and `[install.scopes]`. */
function bunfig(text) {
  const out = { all: false, scopes: [] };
  const scopes = new Map();
  for (const { section, header, key, value } of tomlRows(text)) {
    const own = /^install\.scopes\.@?(.+)$/.exec(section)?.[1];
    if (own && header) scopes.set(own, scopes.get(own) ?? '');
    if (key == null) continue;
    const path = section ? `${section}.${key}` : key;
    const entry = /^install\.scopes\.@?([^.]+)/.exec(path)?.[1];
    if (entry) scopes.set(entry, `${scopes.get(entry) ?? ''} ${value}`);
    else if ((path === 'install.registry' || path === 'install.registry.url') && !publicOnly(value)) out.all = true;
    else if (path === 'install.scopes') out.all = true;
  }
  for (const [scope, settings] of scopes) if (!publicOnly(settings)) out.scopes.push(`@${scope}`);
  return out;
}

function requirementsIndex(text) {
  return text.split('\n').some((row) => {
    const index = /^\s*(?:--(?:extra-)?index-url(?:\s+|\s*=\s*)|-i\s*)(\S+)/.exec(row);
    return index != null && !PUBLIC.test(index[1]);
  });
}

/** Index settings in pyproject.toml (`under` = 'tool.uv') or uv.toml (`under` = ''). */
function uvIndex(text, under) {
  const at = (name) => [under, name].filter(Boolean).join('.');
  const tables = new Set([under, at('pip')]);
  for (const { section, header, key, value } of tomlRows(text)) {
    if (header && section === at('index')) return true;
    if (under && header && section === 'tool.poetry.source') return true;
    if (!tables.has(section) || !['index', 'index-url', 'extra-index-url'].includes(key)) continue;
    if (!/^\[\s*\]/.test(value) && !publicOnly(value)) return true;
  }
  return false;
}

const NPM_CONFIGS = new Map([['.npmrc', npmrc], ['.yarnrc', yarnrc], ['.yarnrc.yml', yarnrcYml], ['bunfig.toml', bunfig]]);

const pypiConfig = (name) => {
  if (name === 'pip.conf' || name === 'pip.ini') return () => true;
  if (name === 'pyproject.toml') return (text) => uvIndex(text, 'tool.uv');
  if (name === 'uv.toml') return (text) => uvIndex(text, '');
  return REQUIREMENTS.test(name) ? requirementsIndex : null;
};

/** The root and every directory down to the file's own. */
const ancestors = (file) => ['', ...file.split('/').slice(0, -1).map((part, i, parts) => `${parts.slice(0, i + 1).join('/')}/`)];

/**
 * Which names must not be asked of the public registries, from the texts of the
 * repository's configuration files at head.
 *
 * @param {Map<string, string|null>} files .npmrc, .yarnrc, .yarnrc.yml, bunfig.toml, pip.conf, pip.ini,
 *   uv.toml, requirements*.txt and pyproject.toml by path; null is a file that exists and could not be
 *   read, which counts as configured.
 * @param {string[]} [manifestPaths] the package.json files with new dependencies: an npm, Yarn or bun
 *   file counts in any directory from the root down to one of them.
 * @returns {{npm: {all: boolean, scopes: string[]}, pypi: boolean}}
 */
export function readPrivateRegistries(files, manifestPaths = []) {
  const npmDirs = new Set(['', ...manifestPaths.flatMap(ancestors)]);
  const scopes = new Set();
  let all = false;
  let pypi = false;
  for (const [file, text] of files) {
    const name = baseName(file);
    const npm = NPM_CONFIGS.get(name);
    if (npm) {
      if (!npmDirs.has(dirName(file))) continue;
      const found = text == null ? { all: true, scopes: [] } : npm(String(text));
      all ||= found.all;
      for (const scope of found.scopes) scopes.add(scope);
    } else {
      const read = pypiConfig(name);
      if (read) pypi ||= text == null || read(String(text));
    }
  }
  return { npm: { all, scopes: [...scopes].sort(compareText) }, pypi };
}

function isPrivate({ ecosystem, name }, configured) {
  if (ecosystem === 'pypi') return Boolean(configured?.pypi);
  return Boolean(configured?.npm?.all || configured?.npm?.scopes?.includes(scopeOf(name)));
}

function registryUrl({ ecosystem, name }) {
  if (ecosystem === 'pypi') return `https://pypi.org/pypi/${encodeURIComponent(name)}/json`;
  const encoded = name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
  return `https://registry.npmjs.org/${encoded}`;
}

/** When the name was first published, as the registry gives it, or null. */
function createdOf(ecosystem, body) {
  if (ecosystem === 'npm') return typeof body?.time?.created === 'string' ? body.time.created : null;
  const times = Object.values(body?.releases ?? {}).flat()
    .map((file) => file?.upload_time_iso_8601).filter((time) => !Number.isNaN(Date.parse(time)));
  return times.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}

/**
 * One read per new name: is it there, and since when. A failed read is
 * `error`, never a pass. A name a private registry is configured for is
 * `private`: never sent out, so it neither reads as not-found nor leaks, and
 * not looked up, which the checks list apart from a failed read;
 * `privateRegistries` is what readPrivateRegistries returns.
 *
 * @param {Array<{ecosystem: 'npm'|'pypi', name: string, registry?: false}>} deps
 * @param {{fetch?: typeof globalThis.fetch, now?: number, timeoutMs?: number, max?: number,
 *   privateRegistries?: ReturnType<typeof readPrivateRegistries>}} [options]
 * @returns {Promise<Array<{ecosystem: 'npm'|'pypi', name: string, status: 'found'|'not-found'|'error'|'private',
 *   created: string|null, fetchedAt: string, reason?: string}>>}
 */
export async function registryCheck(deps, { fetch = globalThis.fetch, now = Date.now(), timeoutMs = 5000, max = 50, privateRegistries } = {}) {
  const names = [...new Map(deps.filter((dep) => dep.registry !== false).map((dep) => [keyOf(dep), dep])).values()];
  const fetchedAt = new Date(now).toISOString();
  const results = new Array(names.length);
  const read = async ({ ecosystem, name }) => {
    const row = (status, created = null, reason) => ({ ecosystem, name, status, created, fetchedAt, ...(reason ? { reason } : {}) });
    // A name such as `..` would change the address that is read.
    if (!VALID_NAME[ecosystem].test(name)) return row('error', null, 'not a valid package name');
    try {
      const response = await fetch(registryUrl({ ecosystem, name }), { signal: globalThis.AbortSignal.timeout(timeoutMs) });
      if (response.status === 404) return row('not-found');
      if (!response.ok) return row('error', null, `the registry answered ${response.status}`);
      return row('found', createdOf(ecosystem, await response.json()));
    } catch (error) {
      return row('error', null, String(error?.message ?? error));
    }
  };
  const refused = ({ ecosystem, name }, reason) => ({ ecosystem, name, status: 'error', created: null, fetchedAt, reason });
  // Private names are settled first, so they take none of the limit.
  const asked = [];
  names.forEach((dep, index) => {
    if (isPrivate(dep, privateRegistries)) results[index] = { ...refused(dep, PRIVATE), status: 'private' };
    else asked.push(index);
  });
  let next = 0;
  await Promise.all(Array.from({ length: IN_FLIGHT }, async () => {
    while (next < asked.length) {
      const turn = next++;
      const index = asked[turn];
      results[index] = turn < max ? await read(names[index]) : refused(names[index], `over the ${max}-name limit`);
    }
  }));
  return results;
}

// --- The checks ---------------------------------------------------------

/**
 * @returns {{id: string, checked: boolean, applicable: boolean, reason: string|null, items: any[],
 *   notLookedUp?: Array<{ecosystem: string, name: string, reason: string}>, notRead?: string[]}}
 */
const check = (id, items, { applicable = true, reason = null, unread = [], notLookedUp = [] } = {}) => ({
  id,
  checked: unread.length === 0,
  applicable,
  reason: unread.length ? unread.join('; ') : reason,
  items,
  ...(notLookedUp.length ? { notLookedUp } : {}),
});

const ALL_PRIVATE = 'every new name is served by a private registry';

/**
 * The four package checks, in order. Anything that had input and could not be
 * read leaves its check `checked: false`, even beside items, so allowing an
 * item never turns an unread name into a pass.
 *
 * @param {{deps: ReturnType<typeof newDependencies>['deps'], declared?: {npm?: string[], pypi?: string[]},
 *   gaps?: ReturnType<typeof newDependencies>['gaps'], lockTexts: Map<string, string|null>,
 *   registry: Awaited<ReturnType<typeof registryCheck>>|null, now?: number}} input
 */
export function packageChecks({ deps, declared = {}, gaps = [], lockTexts, registry = null, now = Date.now() }) {
  const unreadManifests = gaps.filter((gap) => gap.side === 'head').map((gap) => `could not read ${gap.path} at head: ${gap.reason}`);
  const input = deps.length > 0 || unreadManifests.length > 0;
  const empty = { applicable: false, reason: 'no new dependencies' };

  const alike = deps.flatMap((dep) => {
    const match = lookalike(dep.name, dep.ecosystem, declared[dep.ecosystem] ?? []);
    return match ? [{ ...dep, target: match.target, match: match.reason }] : [];
  });

  const states = deps.map((dep) => ({ dep, ...lockState(dep, lockTexts) }));
  const unreadLocks = [...new Set(states.filter((entry) => entry.state === 'unread')
    .flatMap((entry) => entry.locks.filter((lock) => lock.text == null).map((lock) => `could not read ${lock.path}`)))];
  const noLock = states.length > 0 && states.every((entry) => entry.state === 'none') && !unreadManifests.length;
  const unlocked = check('package-not-locked', states.filter((entry) => entry.state === 'missing').map((entry) => entry.dep), {
    unread: [...unreadManifests, ...unreadLocks],
    ...(!input ? empty : noLock ? { applicable: false, reason: noLockReason(deps, lockTexts) } : {}),
  });

  const checks = [check('package-lookalike', alike, { unread: unreadManifests, ...(input ? {} : empty) }), unlocked];

  if (registry == null) {
    const offline = { applicable: false, reason: OFFLINE };
    return [...checks, check('package-not-found', [], offline), check('package-brand-new', [], offline)];
  }
  const byKey = new Map(registry.map((result) => [keyOf(result), result]));
  const notFound = [];
  const brandNew = [];
  const failed = [];
  const undated = [];
  /** Names a private registry serves: never sent, so neither read nor unread; listed with why. */
  const notLookedUp = [];
  let looked = 0;
  for (const dep of deps) {
    if (dep.registry === false) continue;
    const result = byKey.get(keyOf(dep));
    if (result?.status === 'private') {
      if (!notLookedUp.some((entry) => keyOf(entry) === keyOf(dep))) notLookedUp.push({ ecosystem: dep.ecosystem, name: dep.name, reason: result.reason ?? PRIVATE });
      continue;
    }
    looked += 1;
    if (!result || result.status === 'error') failed.push(`could not look up ${dep.name}: ${result?.reason ?? 'not looked up'}`);
    else if (result.status === 'not-found') notFound.push(dep);
    else if (result.created == null) undated.push(`no publish date for ${dep.name}`);
    else if (now - Date.parse(result.created) < BRAND_NEW_DAYS * 86_400_000) brandNew.push({ ...dep, created: result.created });
  }
  const asked = !input ? empty : looked === 0 && notLookedUp.length ? { applicable: false, reason: ALL_PRIVATE } : {};
  return [
    ...checks,
    check('package-not-found', notFound, { unread: [...unreadManifests, ...new Set(failed)], notLookedUp, ...asked }),
    check('package-brand-new', brandNew, { unread: [...unreadManifests, ...new Set([...failed, ...undated])], notLookedUp, ...asked }),
  ];
}
