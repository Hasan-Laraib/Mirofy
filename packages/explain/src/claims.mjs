// Structured claims (row 6.99): a statement about the architecture, answered
// pass, fail or unproven from the scan, with the citations behind the answer.
//
// An agent, a reviewer or a pull request says things like "the UI does not
// reach the database", "payments imports the ledger", "there is no cycle in
// core". Each is checkable against the evidence graph, and this checks it --
// with the same three outcomes as `assert`, for the same reason: a negative
// claim over a scan with an unread file in reach has not been shown to hold.
// The unread file could be the one that breaks it. So `unproven` is its own
// outcome, names the gaps that stand in the way, and is never counted as
// passing.
//
// Two refusals matter as much as the answers:
//
//   * A claim about something that does not exist is an error, for the whole
//     set. `no-path payments -> db` holds forever if there is no `payments`,
//     and the day a module is renamed is the day the claim silently stops
//     protecting anything. Nothing is evaluated until every endpoint resolves.
//   * A claim the scan cannot see is never guessed at. `calls` is accepted --
//     people ask it -- and always answered unproven: there is no call graph,
//     and an import is not a call.
//
// Pure: it never reads a file or runs git. The facts are indexed once per
// call (claims-scan.mjs), never per claim, and every list is sorted, so the
// same scan in any order gives the same report byte for byte.

import { evaluateRule, partitionGaps, resolveSelector } from './assert.mjs';
import {
  asArray, byText, citation, COMPOSE_FILE, ECOSYSTEM_PREFIX, indexScan, INSTALLED_UNDER_ANOTHER_NAME, relationshipCitations, routeKey, sortedCitations,
  sortedGapRefs,
} from './claims-scan.mjs';
import { compileGlob, hidesImports, MAX_GLOB_LENGTH } from './impact.mjs';

/** Claim kinds, in the order the specification lists them. */
export const CLAIM_KINDS = Object.freeze(['imports', 'depends-on', 'no-path', 'path-exists', 'no-cycle', 'route-exists',
  'uses-package', 'service-exists', 'calls']);

/** The most claims one set may hold: agents send them, and each costs a walk of the model. */
export const MAX_CLAIMS = 200;

/** The longest string a claim may hold, the glob cap, since a `file:` endpoint is a glob. */
export const MAX_CLAIM_TEXT = MAX_GLOB_LENGTH;

/** Methods a route claim may name. ALL and ANY are what Express and Fastify register for every method. */
export const ROUTE_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'ALL', 'ANY']);

/** Why `calls` is never checked. */
export const CALLS_REASON = 'Mirofy has no call graph: it reads imports, routes, packages and Compose services, not calls. '
  + 'This claim is not checked; ask imports or depends-on for what the code can show.';

/** What a claims report establishes, and what it does not. */
export const CLAIMS_CLAIM = 'Checked against the scan named: imports, model relationships and paths over them, route '
  + 'registrations, package imports and Compose services, as the scanner read them. Reachability, not behaviour: a pass '
  + 'says the code is connected so, not that it runs so. An unproven claim has not been shown either way.';

/**
 * What the route reader does not see, said whenever a route is not found: a
 * route it missed is invisible, so its silence is never evidence of absence.
 */
const ROUTE_LIMITS = 'The route reader reads registrations on the receivers app, router, server, api, fastify, express '
  + '(app.get(...), fastify.route({...})) and Next.js route files (pages/..., app/.../route), and does not compose '
  + 'mount prefixes (app.use("/api", router)), so a route it did not read may still exist. An api or server receiver '
  + 'can also be an HTTP client (api.get(url)), so a registration it did read is worth checking at its line.';

/** What a route pass rests on: the receivers are names, and an `api` or `server` object can be an HTTP client. */
const ROUTE_AS_READ = 'A registration as read: an api or server receiver can also be an HTTP client (api.get(url)), so it is '
  + 'worth checking at the cited line.';

const DOTTED = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
// A name a distribution (PEP 508) or a gem can have. Any other (`@vue/x`,
// `lodash/fp`, `com.example:lib`) is installed under no such name, so a
// Python or Ruby reader's silence about it is evidence like any reader's.
const PYTHON_DISTRIBUTION = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const GEM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/**
 * How each shortening reader spells the packages it records, and whether a
 * claimed name could be spelled so. A Composer name (`vendor/pkg`) is not a
 * PHP namespace (`Vendor\Pkg`), a Maven coordinate is not a Java package, a
 * distribution name with `-` is not a Python import: when the scan holds such
 * a reader's imports and the claim is spelled otherwise, not finding the name
 * is not evidence. A name spelled like the reader's own is compared as one,
 * except for Python and Ruby: an agent names a package as it is installed
 * (`pyyaml`, `pillow`, `activesupport`), the code imports another name
 * (`yaml`, `PIL`, `active_support`), and both are spelled alike, so a name
 * those readers did not record is never evidence of absence.
 */
const READER_SPELLING = new Map([
  ['php', { spelled: 'namespaces (Vendor\\Pkg), not Composer names (vendor/pkg)', fits: (name) => !name.includes('/') }],
  ['java', { spelled: 'packages (com.example.lib), not Maven coordinates (group:artifact) or artifact ids', fits: (name) => DOTTED.test(name) }],
  ['kotlin', { spelled: 'packages (com.example.lib), not Maven coordinates (group:artifact) or artifact ids', fits: (name) => DOTTED.test(name) }],
  ['csharp', { spelled: 'namespaces (Newtonsoft.Json), not package ids spelled otherwise', fits: (name) => DOTTED.test(name) }],
  ['python', { spelled: 'import names (yaml, PIL), not the distribution names they are installed as (pyyaml, pillow), and the two often differ',
    fits: (name) => !PYTHON_DISTRIBUTION.test(name) }],
  ['ruby', { spelled: 'the first segment of a require path (active_support), not gem names (activesupport, rspec-core), and the two often differ',
    fits: (name) => !GEM_NAME.test(name) }],
  ['rust', { spelled: 'crate code names (serde_json), not Cargo names with "-" (serde-json)', fits: (name) => !name.includes('-') }],
]);

/** The Compose files the reader opens, as its reasons name them. */
const COMPOSE_READS = 'it reads docker-compose.yml, docker-compose.yaml, compose.yml and compose.yaml at the repository root';

/** A claims file the reader refuses: the caller's input, not a fault in the scan. */
export class ClaimError extends TypeError {
  constructor(message) {
    super(message);
    this.name = 'ClaimError';
  }
}

const quote = (value) => JSON.stringify(String(value));
/** Quoted items, at most `cap` of them, then how many more. */
const listed = (items, cap = 10) => items.slice(0, cap).map(quote).join(', ')
  + (items.length > cap ? `, and ${items.length - cap} more` : '');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// The fields each kind takes, besides `id` and `kind`, in the order a claim is
// written back. Anything else is refused: `form` for `from` would otherwise be
// a claim about nothing that passes.
const FIELDS = Object.freeze({
  imports: ['from', 'to'],
  'depends-on': ['from', 'to'],
  'no-path': ['from', 'to'],
  'path-exists': ['from', 'to', 'maxHops'],
  'no-cycle': ['among'],
  'route-exists': ['path', 'method'],
  'uses-package': ['package', 'from'],
  'service-exists': ['service'],
  calls: ['from', 'to'],
});
const REQUIRED = Object.freeze({
  imports: ['from', 'to'],
  'depends-on': ['from', 'to'],
  'no-path': ['from', 'to'],
  'path-exists': ['from', 'to'],
  'no-cycle': [],
  'route-exists': ['path'],
  'uses-package': ['package'],
  'service-exists': ['service'],
  calls: ['from', 'to'],
});
/** The longest path a `path-exists` or `no-path` claim may bound itself to. */
export const MAX_HOPS = 64;

// C0 controls and DEL. A newline in a selector would forge a line in the text
// report; nothing a claim names needs one.
const CONTROL = /[\u0000-\u001f\u007f]/;

/** `claims: claims[i] (id): what`, or without the id when it is not known yet. */
const at = (index, id, what) => new ClaimError(`claims: claims[${index}]${id ? ` (${id})` : ''}: ${what}`);

/** A string field: present, a string, non-empty, capped, no control character. */
function text(index, name, value) {
  if (typeof value !== 'string') throw at(index, null, `"${name}" must be a string`);
  if (value.length === 0) throw at(index, null, `"${name}" must not be empty`);
  if (value.length > MAX_CLAIM_TEXT) {
    throw at(index, null, `"${name}" is at most ${MAX_CLAIM_TEXT} characters; this one has ${value.length}`);
  }
  const control = CONTROL.exec(value);
  if (control) {
    const code = control[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
    throw at(index, null, `"${name}" holds a control character (U+${code})`);
  }
  return value;
}

/** A `file:` endpoint is written with `/`, whatever the platform the claim came from. */
const normaliseEndpoint = (value) => (value.startsWith('file:') ? `file:${value.slice(5).replace(/\\/g, '/')}` : value);

/** The id a claim is known by when it gives none, derived from what it says. */
function derivedClaimId(claim) {
  switch (claim.kind) {
    case 'no-cycle': return `no-cycle:${claim.among}`;
    case 'route-exists': return `route-exists:${claim.method ? `${claim.method} ` : ''}${claim.path}`;
    case 'uses-package': return `uses-package:${claim.package}${claim.from ? `@${claim.from}` : ''}`;
    case 'service-exists': return `service-exists:${claim.service}`;
    default: return `${claim.kind}:${claim.from}->${claim.to}`;
  }
}

/** Validate and normalise one claim; its id is assigned afterwards, over the whole set. */
function readClaim(raw, index) {
  if (!isObject(raw)) throw at(index, null, 'a claim is an object with a "kind"');
  if (!hasOwn(raw, 'kind')) throw at(index, null, `a claim needs a "kind": one of ${CLAIM_KINDS.join(', ')}`);
  const kind = raw.kind;
  if (typeof kind !== 'string' || !CLAIM_KINDS.includes(kind)) {
    throw at(index, null, `unknown claim kind ${JSON.stringify(kind)}; expected one of ${CLAIM_KINDS.join(', ')}`);
  }
  const allowed = new Set(['id', 'kind', ...FIELDS[kind]]);
  // Own keys, so a parsed "__proto__" is seen and refused like any other.
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      throw at(index, null, `unknown field ${JSON.stringify(key)} for a ${kind} claim; it takes ${FIELDS[kind].map((f) => `"${f}"`).join(', ') || 'no field'} besides "id"`);
    }
  }
  for (const name of REQUIRED[kind]) {
    if (!hasOwn(raw, name) || raw[name] === undefined || raw[name] === null) throw at(index, null, `a ${kind} claim needs "${name}"`);
  }
  /** @type {Record<string, any>} */
  const claim = { kind };
  for (const name of FIELDS[kind]) {
    if (!hasOwn(raw, name) || raw[name] === undefined || raw[name] === null) continue;
    if (name === 'maxHops') {
      const hops = raw.maxHops;
      if (!Number.isInteger(hops) || hops < 1 || hops > MAX_HOPS) {
        throw at(index, null, `"maxHops" is a whole number from 1 to ${MAX_HOPS}`);
      }
      claim.maxHops = hops;
      continue;
    }
    claim[name] = text(index, name, raw[name]);
  }
  if (kind === 'no-cycle' && claim.among === undefined) claim.among = '*';
  // `calls` names things the model never holds, so its ends are free text.
  if (kind !== 'calls') {
    for (const name of ['from', 'to']) {
      if (claim[name] === undefined) continue;
      claim[name] = normaliseEndpoint(claim[name]);
      if (claim[name].startsWith('file:') && claim[name].length === 5) throw at(index, null, `"${name}" names no file after "file:"`);
    }
  }
  if (kind === 'depends-on' || kind === 'no-cycle') {
    for (const name of ['from', 'to', 'among']) {
      if (String(claim[name] ?? '').startsWith('file:')) {
        throw at(index, null, `"${name}" of a ${kind} claim is a component selector, not a file: model relationships join components`);
      }
    }
  }
  if (kind === 'route-exists') {
    if (!claim.path.startsWith('/')) throw at(index, null, `"path" of a route starts with "/": ${quote(claim.path)}`);
    if (claim.method !== undefined) {
      claim.method = claim.method.toUpperCase();
      if (!ROUTE_METHODS.includes(claim.method)) {
        throw at(index, null, `unknown method ${quote(claim.method)}; expected one of ${ROUTE_METHODS.join(', ')}`);
      }
    }
  }
  if (hasOwn(raw, 'id') && raw.id !== undefined && raw.id !== null) return { id: text(index, 'id', raw.id), claim };
  return { id: null, claim };
}

/**
 * Read a claims document: `{schemaVersion: 1, claims: [...]}` or a bare array.
 * Every claim is validated and normalised, and every claim gets an id: the one
 * it wrote, or one derived from what it says (`imports:src/app->src/lib`), with
 * `#2`, `#3` for repeats exactly as `ruleIds` does. Two written ids alike are
 * refused: a report keyed on them would merge two claims into one.
 *
 * @param {unknown} document
 * @returns {Array<Record<string, any>>}
 */
export function readClaims(document) {
  let list;
  if (Array.isArray(document)) list = document;
  else if (isObject(document)) {
    const file = /** @type {Record<string, any>} */ (document);
    for (const key of Object.keys(file)) {
      if (key !== 'schemaVersion' && key !== 'claims') throw new ClaimError(`claims: unknown field ${JSON.stringify(key)} in the claims file`);
    }
    if (hasOwn(file, 'schemaVersion') && file.schemaVersion !== 1) {
      throw new ClaimError(`claims: schemaVersion ${JSON.stringify(file.schemaVersion)} is not supported; this reads schemaVersion 1`);
    }
    if (!Array.isArray(file.claims)) throw new ClaimError('claims: the claims file needs a "claims" array');
    list = file.claims;
  } else {
    throw new ClaimError('claims: a claims file is an array of claims or {"schemaVersion": 1, "claims": [...]}');
  }
  if (list.length === 0) throw new ClaimError('claims: a claim set with no claims checks nothing');
  if (list.length > MAX_CLAIMS) throw new ClaimError(`claims: at most ${MAX_CLAIMS} claims in one set; this one has ${list.length}`);

  const read = list.map((raw, index) => readClaim(raw, index));
  const written = new Map();
  for (const [index, entry] of read.entries()) {
    if (entry.id === null) continue;
    if (written.has(entry.id)) {
      throw at(index, entry.id, `the id ${quote(entry.id)} is already used by claims[${written.get(entry.id)}]; give each claim its own "id"`);
    }
    written.set(entry.id, index);
  }
  const used = new Set(written.keys());
  return read.map(({ id, claim }) => {
    if (id === null) {
      const base = derivedClaimId(claim);
      id = base;
      for (let n = 2; used.has(id); n += 1) id = `${base}#${n}`;
      used.add(id);
    }
    return { id, ...claim };
  });
}

/**
 * The files of a sorted list a glob matches. The glob's text before its first
 * `*` or `?` is literal and must start every match, so only the run of the
 * list that starts with it is tested: in code order that run is contiguous,
 * found by two binary searches.
 *
 * @param {string[]} files sorted by byText
 * @param {string} glob
 * @param {{test: (path: string) => boolean}} matcher
 */
function filesMatching(files, glob, matcher) {
  const wild = glob.search(/[*?]/);
  const prefix = wild === -1 ? glob : glob.slice(0, wild);
  const firstAtLeast = (value) => {
    let low = 0;
    let high = files.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (files[middle] < value) low = middle + 1; else high = middle;
    }
    return low;
  };
  const out = [];
  for (let at = firstAtLeast(prefix); at < files.length && files[at].startsWith(prefix); at += 1) {
    if (matcher.test(files[at])) out.push(files[at]);
  }
  return out;
}

/**
 * Resolve one endpoint: a component selector exactly as `assert` reads it, or
 * `file:<path-or-glob>`. Either must match something.
 */
function resolveEndpoint(value, index, scan, label) {
  if (value.startsWith('file:')) {
    // The same glob in many claims is matched against the file list once.
    const memo = `endpoint\u0000${value}`;
    if (scan.cache.has(memo)) return scan.cache.get(memo);
    let matcher;
    try {
      matcher = compileGlob(value.slice(5));
    } catch (error) {
      throw at(index, label, String(/** @type {any} */ (error).message ?? error));
    }
    const matched = filesMatching(scan.files, value.slice(5), matcher);
    if (matched.length === 0) {
      throw at(index, label, `${quote(value)} matches no file in the scan; a claim about something that does not exist `
        + 'must never pass or fail');
    }
    const endpoint = { text: value, matcher, files: matched, components: null };
    scan.cache.set(memo, endpoint);
    return endpoint;
  }
  let ids;
  try {
    ids = resolveSelector(value, scan.modelIndex);
  } catch {
    throw at(index, label, `${quote(value)} matches no component in the model; a claim about something that does not `
      + 'exist must never pass or fail');
  }
  return { text: value, matcher: null, files: null, components: new Set(ids.map(String)) };
}

/**
 * The files an endpoint stands for in a walk over imports: the files its glob
 * matches, or every file its components own (a file of the scan's list, or
 * one an import fact was read from).
 */
function filesOfEndpoint(endpoint, scan) {
  if (endpoint.files) return endpoint.files;
  const key = `owned\u0000${endpoint.text}`;
  if (!scan.cache.has(key)) {
    // Every file's component, read once per call rather than once per claim.
    if (!scan.cache.has('files-by-component')) {
      const byComponent = new Map();
      for (const file of scan.files) {
        const id = scan.componentOf(file);
        if (id === null) continue;
        if (!byComponent.has(id)) byComponent.set(id, []);
        byComponent.get(id).push(file);
      }
      scan.cache.set('files-by-component', byComponent);
    }
    const byComponent = scan.cache.get('files-by-component');
    const owned = new Set();
    for (const id of endpoint.components) {
      for (const file of byComponent.get(id) ?? []) owned.add(file);
      for (const edge of scan.importsByComponent.get(id) ?? []) owned.add(edge.from);
    }
    scan.cache.set(key, [...owned].sort(byText));
  }
  return scan.cache.get(key);
}

/**
 * The import edges from an endpoint's files, read off the index built once per
 * call: a component's own list, or the lists of the files its glob matches.
 */
function edgesFrom(endpoint, scan) {
  if (endpoint.components) return [...endpoint.components].flatMap((id) => scan.importsByComponent.get(id) ?? []);
  const key = `edges\u0000${endpoint.text}`;
  if (!scan.cache.has(key)) {
    scan.cache.set(key, [...scan.importsByFile.keys()].filter((file) => endpoint.matcher.test(file))
      .flatMap((file) => scan.importsByFile.get(file)));
  }
  return scan.cache.get(key);
}

/** Whether a gap sits inside an endpoint: in a file its glob matches, or one its components own. */
const gapInside = (endpoint, gap) => (endpoint.matcher ? endpoint.matcher.test(gap.path)
  : gap.component !== null && endpoint.components.has(gap.component));

/**
 * The gaps that could change an answer: outstanding or acknowledged, among the
 * gaps that may hide an import, that `relevant` accepts. A gap with no path
 * could be anywhere, so it is always relevant.
 */
function gapsFor(scan, acknowledgements, relevant, unread = []) {
  const candidates = scan.gaps.filter((gap) => hidesImports(gap.reason) && (gap.path === null || relevant(gap)));
  // A gap the caller gave and the scan found again is one gap, named once.
  const seen = new Set(candidates.map((gap) => `${gap.path}\u0000${gap.reason}`));
  const more = unread.filter((gap) => {
    const key = `${gap.path}\u0000${gap.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return partitionGaps([...candidates, ...more], acknowledgements);
}

/**
 * What a walk between components cannot see past, in files a component owns:
 * source in a language that imports but that no reader opens (a .vue, .svelte
 * or .mdx file), and imports no reader resolved (`@/lib/x`, `#lib/x`, or a
 * name the caller says no manifest declares). Either could be the import that
 * makes the path. A file no component owns lies on no path between two.
 */
function unfollowedOwned(scan) {
  if (!scan.cache.has('unfollowed-owned')) {
    scan.cache.set('unfollowed-owned', [...unreadPackageSourceIn(null, scan), ...scan.unresolvedImports]
      .filter((gap) => gap.component !== null));
  }
  return scan.cache.get('unfollowed-owned');
}

/**
 * The unfollowed files and imports that could change an answer about paths
 * leaving `starts`: those in a component the starts reach over the model's
 * relationships, the starts included. A hidden import can only add an edge
 * out of a component already reached, so one anywhere else cannot open a
 * path from the starts, nor close a cycle through them.
 *
 * @param {object} scan
 * @param {Iterable<string>} starts component ids
 */
function unfollowedReached(scan, starts) {
  const ids = [...new Set([...starts].map(String))].sort(byText);
  const key = `unfollowed-reached\u0000${ids.join('\u0000')}`;
  if (!scan.cache.has(key)) {
    const reached = new Set(ids);
    const queue = [...ids];
    while (queue.length) {
      for (const next of scan.successors.get(queue.pop()) ?? []) {
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
      }
    }
    scan.cache.set(key, unfollowedOwned(scan).filter((gap) => reached.has(gap.component)));
  }
  return scan.cache.get(key);
}

/**
 * The files of a `file:` endpoint that no import reader read, as gaps: a file
 * with no import fact because nothing opened it says nothing about what it
 * imports. A component endpoint is answered at its own grain, as `assert`
 * answers it, so it adds none.
 */
const unreadIn = (endpoint, scan) => (endpoint?.files ? scan.unreadGaps(endpoint.files) : []);

/**
 * The unread files in a uses-package scope that could import a package, as
 * gaps. Over the whole repository or a component: source in a language no
 * reader opens but that imports packages (a .vue, .svelte or .mdx file, a
 * notebook). Over a `file:` scope, which names its files: every unread file
 * there, as `imports` counts them (a .js file under a dot directory the
 * scanner skips, a script with no extension), but a shell script. Stylesheets,
 * data and documents bring in no package, so they hold nothing back.
 */
function unreadPackageSourceIn(from, scan) {
  // The whole repository has a key no selector can spell: `from: '*'` (the
  // files components own) is another scope.
  const key = from === null ? 'package-unread\u0001repository' : `package-unread\u0000${from.text}`;
  if (!scan.cache.has(key)) {
    scan.cache.set(key, scan.unreadPackageGaps(from === null ? scan.files : filesOfEndpoint(from, scan), { all: Boolean(from?.files) }));
  }
  return scan.cache.get(key);
}

/** A gap in a Compose file, or one the Compose reader recorded. */
const isComposeGap = (gap) => gap.adapter === 'compose' || (gap.path !== null && COMPOSE_FILE.test(gap.path));

/**
 * The components that are Compose services: named like a declared service,
 * or at either end of a relationship whose evidence is a Compose file. A
 * Compose file belongs to no component, so its gaps are counted for a claim
 * about these explicitly.
 */
function composeComponents(scan) {
  if (!scan.cache.has('compose')) {
    const ids = new Set();
    for (const [id, component] of scan.modelIndex.components) {
      const names = [String(id), ...asArray(component?.labels).map(String)];
      if (names.some((name) => scan.services.has(name))) ids.add(String(id));
    }
    for (const relationship of scan.model.relationships) {
      if (relationshipCitations(relationship, null).some((cite) => COMPOSE_FILE.test(cite.path))) {
        ids.add(String(relationship.from));
        ids.add(String(relationship.to));
      }
    }
    scan.cache.set('compose', ids);
  }
  return scan.cache.get('compose');
}

/** Whether either end of a component claim names a Compose service. */
function touchesCompose(scan, ...endpoints) {
  const compose = composeComponents(scan);
  return compose.size > 0 && endpoints.some((endpoint) => [...(endpoint?.components ?? [])].some((id) => compose.has(id)));
}

/**
 * The outcome when nothing was found. Nothing found is the answer only when no
 * outstanding gap could hide what was looked for; otherwise it is unproven,
 * and the gaps are named. An answer resting on acknowledged gaps says so.
 */
function nothingFound({ found, missing, blocked }, relevantGaps, revision) {
  const { acknowledged, outstanding } = relevantGaps;
  if (outstanding.length > 0) {
    return { outcome: 'unproven', reason: `${blocked} ${outstanding.length} unread file(s) could hide one, so this has `
      + 'not been shown either way.', blockedBy: sortedGapRefs(outstanding, revision) };
  }
  if (acknowledged.length > 0) {
    return { outcome: found, reason: `${missing} ${acknowledged.length} unread file(s) are acknowledged as unable to hide `
      + 'one; this rests on that judgement, not on a complete scan.', blockedBy: [], restsOnAcknowledgements: acknowledged.length };
  }
  return { outcome: found, reason: `${missing} No unread file could hide one.`, blockedBy: [] };
}

/**
 * The shortest directed path from some `from` to some `to`, never from a
 * component to itself: one breadth-first walk from every source at once, not
 * one per source, so `no-path * -> x` costs one walk of the model.
 *
 * Each component keeps the first TWO distinct sources that reach it. One is
 * not enough: when `x` is both a source and a target, a node reached first
 * from `x` itself would hide that another source reaches `x` through it. With
 * two, an edge into a target always has a source that is not that target, and
 * the walk is still at most two visits per component.
 */
function shortestPath(scan, from, to) {
  const at = (node, origin) => `${node}\u0000${origin}`;
  const origins = new Map();
  const previous = new Map();
  const queue = [];
  for (const start of [...from].sort(byText)) {
    origins.set(start, [start]);
    previous.set(at(start, start), null);
    queue.push([start, start]);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const [node, origin] = queue[head];
    for (const next of scan.successors.get(node) ?? []) {
      if (to.has(next) && next !== origin) {
        const chain = [next];
        for (let step = node; step !== null; step = previous.get(at(step, origin))) chain.unshift(step);
        return chain;
      }
      const held = origins.get(next) ?? [];
      if (held.length >= 2 || held.includes(origin)) continue;
      held.push(origin);
      origins.set(next, held);
      previous.set(at(next, origin), node);
      queue.push([next, origin]);
    }
  }
  return null;
}

/**
 * The scan's file-to-file imports as numbers, built once per call: each file
 * an index, each file's import edges with the index of the file they land on
 * (-1 for a package or an unresolved target), and the reverse, each file's and
 * each component's importers. Every file-level walk reads these arrays, so 200
 * claims over 90,000 imports cost 200 walks over integers, not 200 over
 * strings.
 */
function fileGraph(scan) {
  if (scan.cache.has('file-graph')) return scan.cache.get('file-graph');
  const ids = new Map();
  const names = [];
  const idOf = (file) => {
    let id = ids.get(file);
    if (id === undefined) {
      id = names.length;
      ids.set(file, id);
      names.push(file);
    }
    return id;
  };
  for (const file of scan.files) idOf(file);
  for (const [file, edges] of scan.importsByFile) {
    idOf(file);
    for (const edge of edges) if (edge.to !== null) idOf(edge.to);
  }
  const out = names.map(() => []);
  const intoFile = names.map(() => []);
  const intoComponent = new Map();
  for (const [file, edges] of scan.importsByFile) {
    const from = ids.get(file);
    for (const edge of edges) {
      const to = edge.to === null ? -1 : ids.get(edge.to);
      out[from].push({ edge, to });
      if (to >= 0) intoFile[to].push(from);
      if (edge.toComponent !== null) {
        if (!intoComponent.has(edge.toComponent)) intoComponent.set(edge.toComponent, []);
        intoComponent.get(edge.toComponent).push(from);
      }
    }
  }
  const graph = { ids, names, out, intoFile, intoComponent };
  scan.cache.set('file-graph', graph);
  return graph;
}

/**
 * Every file an import walk from `sources` can pass through, the sources
 * included: a mark per file and the list, cached per endpoint.
 */
function reachableFiles(scan, sources, key) {
  const cacheKey = `reach\u0000${key}`;
  if (!scan.cache.has(cacheKey)) {
    const { ids, names, out } = fileGraph(scan);
    const mark = new Uint8Array(names.length);
    const list = [];
    for (const file of sources) {
      const id = ids.get(file);
      if (id !== undefined && !mark[id]) { mark[id] = 1; list.push(id); }
    }
    for (let head = 0; head < list.length; head += 1) {
      for (const { to } of out[list[head]]) {
        if (to >= 0 && !mark[to]) { mark[to] = 1; list.push(to); }
      }
    }
    const files = list.map((id) => names[id]);
    // The sources in name order, where every walk from them starts.
    const starts = [...new Set(sources)].sort(byText).map((file) => ids.get(file)).filter((id) => id !== undefined);
    const rank = new Int32Array(names.length).fill(-1);
    starts.forEach((id, index) => { rank[id] = index; });
    scan.cache.set(cacheKey, { mark, files, starts, rank, unread: scan.unreadGaps(files) });
  }
  return scan.cache.get(cacheKey);
}

/**
 * The shortest chain of imports from some source file to an import that lands
 * on the target, as shortestPath walks the model, never a file to itself. The
 * last element is the file the import lands on, or the component of a package
 * import.
 *
 * Most answers need no walk: when no target has an importer the walk reaches,
 * there is no chain. When there is one and no source is a target, one
 * breadth-first walk from every source at once finds the shortest. Only when
 * the two sets overlap does each file keep the first two sources that reach it
 * (as shortestPath does), so an edge into a target always has a source that is
 * not that target.
 */
function shortestFilePath(scan, target, reach) {
  const { names, out, intoFile, intoComponent } = fileGraph(scan);
  // Is any target imported from a file the walk reaches (not by itself)?
  let hit = false;
  if (target.fileIds) {
    for (const t of target.fileIds) {
      if (intoFile[t].some((from) => from !== t && reach.mark[from])) { hit = true; break; }
    }
  } else {
    for (const id of target.components) {
      if ((intoComponent.get(id) ?? []).some((from) => reach.mark[from])) { hit = true; break; }
    }
  }
  if (!hit) return null;
  const isTarget = target.fileIds
    ? (edge, to) => to >= 0 && target.fileSet.has(to)
    : (edge) => edge.toComponent !== null && target.components.has(edge.toComponent);
  const { starts } = reach;
  const overlap = target.fileIds ? starts.some((id) => target.fileSet.has(id))
    : starts.some((id) => target.components.has(scan.componentOf(names[id]) ?? ''));
  const endOf = (edge) => edge.to ?? edge.toComponent;

  if (!overlap) {
    const previous = new Int32Array(names.length).fill(-2);
    for (const id of starts) previous[id] = -1;
    const queue = [...starts];
    for (let head = 0; head < queue.length; head += 1) {
      const node = queue[head];
      for (const { edge, to } of out[node]) {
        if (to === node) continue;
        if (isTarget(edge, to)) {
          const chain = [endOf(edge)];
          for (let step = node; step >= 0; step = previous[step]) chain.unshift(names[step]);
          return chain;
        }
        if (to >= 0 && previous[to] === -2) {
          previous[to] = node;
          queue.push(to);
        }
      }
    }
    return null;
  }

  // Sources and targets overlap. A one-hop chain is the first the walk below
  // would find, if there is one: the first source, in name order, that imports
  // a target other than itself, at its first such import. Read off the
  // importers of the targets, so `no-path * -> file:x` needs no walk.
  const candidates = new Set();
  if (target.fileIds) {
    for (const t of target.fileIds) for (const from of intoFile[t]) if (from !== t && reach.rank[from] >= 0) candidates.add(from);
  } else {
    for (const id of target.components) for (const from of intoComponent.get(id) ?? []) if (reach.rank[from] >= 0) candidates.add(from);
  }
  for (const node of [...candidates].sort((a, b) => reach.rank[a] - reach.rank[b])) {
    const first = out[node].find(({ edge, to }) => to !== node && isTarget(edge, to));
    if (first) return [names[node], endOf(first.edge)];
  }

  // Each file keeps the first two sources (by their place in `starts`) that reach it.
  const slot = new Map(starts.map((id, index) => [id, index]));
  const width = starts.length;
  const origins = new Map();
  const previous = new Map();
  const queue = [];
  for (const id of starts) {
    origins.set(id, [id]);
    previous.set(id * width + slot.get(id), -1);
    queue.push([id, id]);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const [node, origin] = queue[head];
    const o = slot.get(origin);
    for (const { edge, to } of out[node]) {
      if (to === node) continue;
      if (isTarget(edge, to) && to !== origin) {
        const chain = [endOf(edge)];
        for (let step = node; step >= 0; step = previous.get(step * width + o)) chain.unshift(names[step]);
        return chain;
      }
      if (to < 0) continue;
      const held = origins.get(to) ?? [];
      if (held.length >= 2 || held.includes(origin)) continue;
      held.push(origin);
      origins.set(to, held);
      previous.set(to * width + o, node);
      queue.push([to, origin]);
    }
  }
  return null;
}

/** What a walk's target is, built once per endpoint: file indices, or components. */
function walkTarget(to, scan) {
  if (to.components) return { components: to.components, fileIds: null, fileSet: null };
  const key = `target\u0000${to.text}`;
  if (!scan.cache.has(key)) {
    const { ids, names } = fileGraph(scan);
    const fileIds = to.files.map((file) => ids.get(file)).filter((id) => id !== undefined);
    // An import can land on a file the list does not hold; the glob decides those too.
    for (let id = scan.files.length; id < names.length; id += 1) if (to.matcher.test(names[id])) fileIds.push(id);
    scan.cache.set(key, { components: null, fileIds, fileSet: new Set(fileIds) });
  }
  return scan.cache.get(key);
}

/**
 * path-exists and no-path when an end is a `file:`: the walk goes over import
 * statements, each hop cited at its import line. Nothing found is the answer
 * only when no file the walk could pass through has a gap that could hide an
 * import, and none of them is a file no reader read.
 */
function fileWalk(entry, scan, { acknowledgements, revision }) {
  const { claim, ends: { from, to } } = entry;
  const q = (value) => quote(value);
  const sources = filesOfEndpoint(from, scan);
  const reach = reachableFiles(scan, sources, from.text);
  const chain = shortestFilePath(scan, walkTarget(to, scan), reach);
  const hops = chain ? chain.length - 1 : null;
  const limit = claim.maxHops ?? null;
  const holds = claim.kind === 'path-exists' && chain && (limit === null || hops <= limit);
  if (holds || (claim.kind === 'no-path' && chain)) {
    const citations = [];
    for (const [i, file] of chain.slice(0, -1).entries()) {
      const edge = (scan.importsByFile.get(file) ?? []).find((e) => (e.to ?? e.toComponent) === chain[i + 1]);
      if (edge) citations.push(citation(edge.from, edge.line, edge.endLine, revision));
    }
    return holds
      ? { outcome: 'pass', reason: `A path by imports from ${q(claim.from)} to ${q(claim.to)} in ${hops} hop(s): ${arrow(chain)}.`,
        citations, chain, blockedBy: [] }
      : { outcome: 'fail', reason: `A path by imports from ${q(claim.from)} to ${q(claim.to)} exists, in ${hops} hop(s): ${arrow(chain)}.`,
        citations, chain, blockedBy: [] };
  }
  const within = limit !== null ? ` within ${limit} hops` : '';
  const longer = chain ? ` (the shortest takes ${hops})` : '';
  const { ids } = fileGraph(scan);
  const inReach = (file) => {
    const id = ids.get(file);
    return id !== undefined && reach.mark[id] === 1;
  };
  return { citations: [], ...nothingFound({
    found: claim.kind === 'no-path' ? 'pass' : 'fail',
    missing: `No path by imports from ${q(claim.from)} to ${q(claim.to)}${within}, file by file${longer}.`,
    blocked: `No path by imports from ${q(claim.from)} to ${q(claim.to)}${within} was found, file by file${longer}, but` },
  gapsFor(scan, acknowledgements, (gap) => inReach(gap.path),
    [...reach.unread, ...scan.unresolvedImports.filter((gap) => inReach(gap.path))]), revision) };
}

/**
 * One citation per hop: the first, in path and line order, of every
 * relationship along it. A hop whose relationships record no evidence (an
 * authored one, say) is named in `uncited`, never silently dropped.
 */
function hopCitations(scan, chain, revision) {
  const citations = [];
  const uncited = [];
  for (const [i, id] of chain.slice(0, -1).entries()) {
    const along = (scan.modelIndex.outgoing.get(id) || []).filter((r) => String(r.to) === chain[i + 1]);
    const first = sortedCitations(along.flatMap((r) => relationshipCitations(r, revision)))[0];
    if (first) citations.push(first); else uncited.push(`${id} -> ${chain[i + 1]}`);
  }
  return { citations, note: uncited.length ? ` No evidence is recorded for ${uncited.length} hop(s): ${uncited.join(', ')}.` : '' };
}

/**
 * Every cycle in the model, found once per call. Only the violations are read:
 * each claim decides its own outcome over the gaps its scope makes relevant,
 * so the rule is given no gaps and no acknowledgements to weigh.
 */
function cyclesOf(scan) {
  if (!scan.cache.has('cycles')) {
    scan.cache.set('cycles', evaluateRule({ id: 'no-cycle', kind: 'no-cycles' }, scan.modelIndex,
      { complete: true, gaps: [] }).violations);
  }
  return scan.cache.get('cycles');
}

const arrow = (chain) => chain.join(' -> ');

/**
 * Evaluate one resolved claim.
 *
 * @returns {Record<string, any>} outcome, reason, citations, blockedBy, and chain, members or restsOnAcknowledgements when they apply
 */
function evaluate(entry, scan, { acknowledgements, revision }) {
  const { claim, ends } = entry;
  const q = (value) => quote(value);
  // Gaps in any file a component owns, and what no reader followed in the
  // components `starts` reach.
  const ownedGaps = (starts) => gapsFor(scan, acknowledgements, (gap) => gap.component !== null, unfollowedReached(scan, starts));

  switch (claim.kind) {
    case 'imports': {
      const { from, to } = ends;
      // Between two component selectors an import inside one component is not
      // an edge between two. Once either end is a `file:`, the files were named
      // on purpose, so an import within one component counts.
      const components = from.components && to.components;
      // A glob's answer per file is kept for the call: claims share endpoints.
      const toKey = `to\u0000${to.text}`;
      if (to.matcher && !scan.cache.has(toKey)) scan.cache.set(toKey, new Map());
      const toFile = scan.cache.get(toKey);
      const reachesTo = (edge) => {
        if (to.components) return edge.toComponent !== null && to.components.has(edge.toComponent);
        if (edge.to === null) return false;
        if (!toFile.has(edge.to)) toFile.set(edge.to, to.matcher.test(edge.to));
        return toFile.get(edge.to);
      };
      const found = edgesFrom(from, scan).filter((edge) => reachesTo(edge) && edge.from !== edge.to
        && !(components && edge.fromComponent === edge.toComponent));
      if (found.length) {
        const citations = sortedCitations(found.map((edge) => citation(edge.from, edge.line, edge.endLine, revision)));
        return { outcome: 'pass', reason: `${citations.length} import statement(s) from ${q(claim.from)} to ${q(claim.to)}, each cited.`,
          citations, blockedBy: [] };
      }
      return { citations: [], ...nothingFound({ found: 'fail',
        missing: `No import from ${q(claim.from)} to ${q(claim.to)} was found.`,
        blocked: `No import from ${q(claim.from)} to ${q(claim.to)} was found, but` },
      gapsFor(scan, acknowledgements, (gap) => gapInside(from, gap), unreadIn(from, scan)), revision) };
    }
    case 'depends-on': {
      const { from, to } = ends;
      const found = [...from.components].sort(byText).flatMap((id) => (scan.modelIndex.outgoing.get(id) || [])
        .filter((r) => to.components.has(String(r.to)) && String(r.from) !== String(r.to)));
      if (found.length) {
        const citations = sortedCitations(found.flatMap((r) => relationshipCitations(r, revision)));
        return { outcome: 'pass', reason: `${found.length} relationship(s) from ${q(claim.from)} to ${q(claim.to)} in the model, `
          + 'cited by their evidence.', citations, blockedBy: [] };
      }
      const compose = touchesCompose(scan, from, to);
      return { citations: [], ...nothingFound({ found: 'fail',
        missing: `No relationship from ${q(claim.from)} to ${q(claim.to)} in the model.`,
        blocked: `No relationship from ${q(claim.from)} to ${q(claim.to)} in the model, but` },
      gapsFor(scan, acknowledgements, (gap) => gapInside(from, gap) || (compose && isComposeGap(gap))), revision) };
    }
    case 'path-exists':
    case 'no-path': {
      // Once either end names files, the question is about those files: the
      // walk goes import by import, file by file. Turned into components, two
      // files of one component (every pair in a one-package repository) would
      // never have a path between them, and a file would inherit what its
      // neighbours import.
      if (entry.fileLevel) return fileWalk(entry, scan, { acknowledgements, revision });
      const chain = shortestPath(scan, entry.fromComponents, entry.toComponents);
      const hops = chain ? chain.length - 1 : null;
      const limit = claim.maxHops ?? null;
      const holds = claim.kind === 'path-exists' && chain && (limit === null || hops <= limit);
      if (holds || (claim.kind === 'no-path' && chain)) {
        const { citations, note } = hopCitations(scan, chain, revision);
        return holds
          ? { outcome: 'pass', reason: `A path from ${q(claim.from)} to ${q(claim.to)} in ${hops} hop(s): ${arrow(chain)}.${note}`,
            citations, chain, blockedBy: [] }
          : { outcome: 'fail', reason: `A path from ${q(claim.from)} to ${q(claim.to)} exists, in ${hops} hop(s): ${arrow(chain)}.${note}`,
            citations, chain, blockedBy: [] };
      }
      const within = limit !== null ? ` within ${limit} hops` : '';
      const longer = chain ? ` (the shortest takes ${hops})` : '';
      return { citations: [], ...nothingFound({
        found: claim.kind === 'no-path' ? 'pass' : 'fail',
        missing: `No path from ${q(claim.from)} to ${q(claim.to)}${within} in the model${longer}.`,
        blocked: `No path from ${q(claim.from)} to ${q(claim.to)}${within} was found in the model${longer}, but` },
      touchesCompose(scan, ends.from, ends.to)
        ? gapsFor(scan, acknowledgements, (gap) => gap.component !== null || isComposeGap(gap), unfollowedReached(scan, entry.fromComponents))
        : ownedGaps(entry.fromComponents), revision) };
    }
    case 'no-cycle': {
      // assert's own no-cycles rule finds the cycles, one per strongly
      // connected component; this keeps those that touch `among`. A model
      // relationship need not be an import (Compose depends_on, an authored
      // edge), so the reason says cycle, not import cycle.
      const kept = cyclesOf(scan).filter((violation) => violation.members.some((member) => ends.among.components.has(String(member))));
      if (kept.length) {
        const first = kept[0];
        const sets = kept.map((violation) => `{${violation.members.join(', ')}}`).join('; ');
        // The lines that close the cycle, not the members' manifests: a site
        // is where the reader goes to break it.
        const sites = asArray(first.edges).flatMap((edge) => asArray(edge.sites));
        return { outcome: 'fail', reason: `${kept.length} cycle(s) among ${q(claim.among)}: ${sets}. First: ${arrow(first.cycle)}.`,
          citations: sortedCitations((sites.length ? sites : asArray(first.sites))
            .map((site) => citation(site.path, site.startLine, site.endLine, revision))),
          chain: first.cycle.map(String), members: first.members.map(String), blockedBy: [] };
      }
      return { citations: [], ...nothingFound({ found: 'pass',
        missing: `No cycle among ${q(claim.among)}.`,
        blocked: `No cycle among ${q(claim.among)} was found, but` }, ownedGaps(ends.among.components), revision) };
    }
    case 'calls':
      return { outcome: 'unproven', reason: CALLS_REASON, citations: [], blockedBy: [] };
    case 'route-exists':
      return routeExists(claim, scan, acknowledgements, revision);
    case 'uses-package':
      return usesPackage(claim, ends.from ?? null, scan, acknowledgements, revision);
    case 'service-exists':
      return serviceExists(claim, scan, acknowledgements, revision);
    default:
      throw new TypeError(`claims: no evaluator for kind ${quote(claim.kind)}`);
  }
}

/**
 * route-exists: an `exposes` fact with the claimed path (a trailing `/`
 * ignored) and method, where a registration for ALL or ANY answers for every
 * method. Never a fail: the reader knows six receivers and Next.js route
 * files, and composes no mount prefix, so a route it did not read may be
 * registered all the same. Not found, the answer names those limits, the
 * registrations that could be this route under a mount prefix (a path that
 * ends the claimed one at a `/`), the same path under other methods, and the
 * route gaps.
 */
function routeExists(claim, scan, acknowledgements, revision) {
  const method = claim.method ?? null;
  const said = method ? `${method} ${claim.path}` : claim.path;
  const answers = (registered) => method === null || registered === method || registered === 'ALL' || registered === 'ANY';
  const cite = (registration) => citation(registration.path, registration.line, undefined, revision);
  const named = (list) => listed(list.map((r) => `${r.method} ${r.route}`), 5);
  const key = routeKey(claim.path);
  const atPath = scan.routes.get(key) ?? [];
  const found = atPath.filter((registration) => answers(registration.method));
  if (found.length) {
    const citations = sortedCitations(found.map(cite));
    return { outcome: 'pass', reason: `${quote(said)} is registered, as written in ${citations.length} place(s), each cited: `
      + `${named(found)}. ${ROUTE_AS_READ}`, citations, blockedBy: [] };
  }

  // Every tail of the claimed path that starts at a `/`, written with and
  // without that `/`: `/api/users/:id` looks up `/users/:id`, `users/:id`,
  // `/:id` and `:id`, and the path itself without its leading `/`.
  const suffixes = [];
  for (let at = key.indexOf('/'); at !== -1; at = key.indexOf('/', at + 1)) {
    if (at > 0) suffixes.push(key.slice(at));
    if (at + 1 < key.length) suffixes.push(key.slice(at + 1));
  }
  const mounted = suffixes.flatMap((suffix) => scan.routes.get(suffix) ?? []).filter((r) => answers(r.method));
  const otherMethods = atPath.filter((registration) => !answers(registration.method));
  const candidates = sortedCitations([...mounted, ...otherMethods].map(cite));
  const relevant = partitionGaps(scan.gaps.filter((gap) => gap.adapter === 'routes' || gap.path === null), acknowledgements);
  const parts = [`No registration of ${quote(said)} was read.`];
  if (mounted.length) {
    parts.push(`${mounted.length} registration(s) end its path and could be it under a mount prefix: ${named(mounted)}.`);
  }
  if (otherMethods.length) parts.push(`The same path is registered for other methods: ${named(otherMethods)}.`);
  parts.push(ROUTE_LIMITS);
  if (relevant.outstanding.length) parts.push(`${relevant.outstanding.length} route gap(s) could hide it.`);
  return { outcome: 'unproven', reason: parts.join(' '), citations: [],
    ...(candidates.length ? { candidates } : {}), blockedBy: sortedGapRefs(relevant.outstanding, revision) };
}

/**
 * uses-package: an import whose specifier is the package or a part of it at
 * the reader's separator (`lodash` for `lodash/fp`, never for `lodash-es`;
 * `Newtonsoft.Json` for `Newtonsoft.Json.Linq`), from a file in scope
 * (`from`, or every file). Nothing found fails only when the scan could have
 * shown it: no gap that could hide an import sits in scope, as `imports`
 * decides; no reader that shortens what it records recorded a name the claim
 * extends (`com.fasterxml.jackson` for `com.fasterxml.jackson.databind`); and
 * no reader in scope spells its packages so that the claimed name cannot be
 * compared with them (a Composer `vendor/pkg` against PHP namespaces).
 */
function usesPackage(claim, from, scan, acknowledgements, revision) {
  const inScope = from === null ? () => true
    : from.components ? (edge) => edge.fromComponent !== null && from.components.has(edge.fromComponent)
      : (edge) => from.matcher.test(edge.from);
  const found = (scan.importsByPackage.get(claim.package) ?? []).filter(inScope);
  const where = from === null ? '' : ` from ${quote(claim.from)}`;
  const cite = (edge) => citation(edge.from, edge.line, edge.endLine, revision);
  if (found.length) {
    const citations = sortedCitations(found.map(cite));
    // As the scan wrote each one: a short name can match another ecosystem's
    // (`fmt` is Go's standard library `go:fmt`), and this shows which.
    const recorded = [...new Set(found.map((edge) => String(edge.package).slice('package:'.length)))].sort(byText);
    return { outcome: 'pass', reason: `${citations.length} import statement(s) of ${quote(claim.package)}${where}, each cited, `
      + `recorded as ${listed(recorded, 5)}.`, citations, blockedBy: [] };
  }

  // The claimed name cut at each `.`, `/` or `\`, looked up among the names
  // shortening readers recorded exactly.
  const name = claim.package;
  const shortened = [];
  for (let at = 1; at < name.length; at += 1) {
    if (!'./\\'.includes(name[at])) continue;
    const prefix = name.slice(0, at);
    const edges = (scan.shortenedByName.get(prefix) ?? []).filter(inScope);
    if (edges.length) shortened.push({ prefix, edges });
  }
  const readers = from === null ? scan.packageReaders
    : new Set(edgesFrom(from, scan).filter((edge) => edge.package !== null
      && (edge.external || !INSTALLED_UNDER_ANOTHER_NAME.has(edge.adapter))).map((edge) => edge.adapter));
  const bare = name.replace(ECOSYSTEM_PREFIX, '');
  const unlike = [...readers].filter((reader) => READER_SPELLING.has(reader) && !READER_SPELLING.get(reader).fits(bare))
    .sort(byText);
  const gaps = gapsFor(scan, acknowledgements, (gap) => from === null || gapInside(from, gap), unreadPackageSourceIn(from, scan));
  if (shortened.length === 0 && unlike.length === 0) {
    return { citations: [], ...nothingFound({ found: 'fail',
      missing: `No import of ${quote(name)}${where} was found.`,
      blocked: `No import of ${quote(name)}${where} was found, but` }, gaps, revision) };
  }
  const reasons = [];
  if (shortened.length) {
    reasons.push(`the scan records ${listed(shortened.map((entry) => entry.prefix))} only that far (the reader shortens `
      + `what it records), so whether ${quote(name)} itself is imported cannot be told; the import(s) are the candidates`);
  }
  for (const reader of unlike) {
    reasons.push(`the ${reader} reader records ${READER_SPELLING.get(reader).spelled}, which cannot be compared with a name `
      + `spelled ${quote(name)}`);
  }
  if (gaps.outstanding.length) reasons.push(`${gaps.outstanding.length} unread file(s) could hide one`);
  const candidates = sortedCitations(shortened.flatMap((entry) => entry.edges).map(cite));
  return { outcome: 'unproven', reason: `No import of ${quote(name)}${where} was found, but ${reasons.join(', and ')}, so `
    + 'this has not been shown either way.', citations: [], ...(candidates.length ? { candidates } : {}),
  blockedBy: sortedGapRefs(gaps.outstanding, revision) };
}

/**
 * service-exists: a `declares-service` fact, cited `file:line@commit`. Not
 * declared is a fail only when the absence is evidence: the repository's file
 * list is known, every Compose-named file in it was read, and none has a gap.
 * A file with no Compose file is a fail too: nothing declares any service.
 */
function serviceExists(claim, scan, acknowledgements, revision) {
  const name = quote(claim.service);
  const declared = scan.services.get(claim.service) ?? [];
  if (declared.length) {
    const citations = sortedCitations(declared.map((entry) => citation(entry.path, entry.line, undefined, revision)));
    return { outcome: 'pass', reason: `${name} is declared as a Compose service in ${citations.length} place(s), each cited.`,
      citations, blockedBy: [] };
  }
  const composeGaps = scan.gaps.filter((gap) => (gap.path === null ? gap.adapter === 'compose' : COMPOSE_FILE.test(gap.path)));
  const { acknowledged, outstanding } = partitionGaps(composeGaps, acknowledgements);
  const blockedBy = sortedGapRefs(outstanding, revision);
  const hiding = outstanding.length ? `${outstanding.length} gap(s) in Compose files could hide it` : null;
  const unproven = (reasons, read) => ({ outcome: 'unproven', citations: [], blockedBy,
    reason: `${name} is not declared in ${read.length ? `the Compose file(s) read, ${listed(read)}` : 'any Compose file read'}, `
      + `but ${reasons.filter(Boolean).join(', and ')}, so this has not been shown either way.` });

  if (!scan.filesKnown) {
    return unproven(['the repository\'s file list is not known, so a Compose file the reader did not open cannot be ruled out',
      hiding], [...scan.declaringFiles].sort(byText));
  }
  const composeFiles = scan.files.filter((file) => COMPOSE_FILE.test(file));
  const gapped = new Set(composeGaps.map((gap) => gap.path));
  const unread = composeFiles.filter((file) => !scan.declaringFiles.has(file) && !gapped.has(file));
  const read = composeFiles.filter((file) => !unread.includes(file));
  if (unread.length || outstanding.length) {
    return unproven([unread.length ? `${listed(unread)} ${unread.length === 1 ? 'declares' : 'declare'} no service the `
      + `reader recorded: the reader did not open ${unread.length === 1 ? 'it' : 'them'} (${COMPOSE_READS}), or the scan `
      + 'predates service declarations' : null, hiding], read);
  }
  if (composeFiles.length === 0) {
    // Services declared in files the list does not name: the list and the scan disagree.
    if (scan.declaringFiles.size) {
      return unproven([`the repository's file list names no Compose file, while the scan has services declared in `
        + `${listed([...scan.declaringFiles].sort(byText))}, so the list does not describe this scan`], []);
    }
    return { outcome: 'fail', reason: `${name} is not declared: there is no Compose file in the repository.`,
      citations: [], blockedBy: [] };
  }
  if (acknowledged.length) {
    return { outcome: 'fail', reason: `${name} is not declared in ${listed(read)}; ${acknowledged.length} gap(s) in them are `
      + 'acknowledged as unable to hide a service, so this rests on that judgement, not on a complete read.',
    citations: [], blockedBy: [], restsOnAcknowledgements: acknowledged.length };
  }
  return { outcome: 'fail', reason: `${name} is not declared in ${listed(read)}, each read with no gap.`,
    citations: [], blockedBy: [] };
}

/**
 * Check a set of claims against one scan.
 *
 * Every endpoint is resolved before any claim is evaluated, so one claim about
 * a component that does not exist rejects the set with a ClaimError naming it.
 *
 * @param {object} input
 * @param {unknown} input.claims a claims document or array, as readClaims takes
 * @param {{components?: object[], relationships?: object[]}} input.model
 * @param {object[]} input.facts the evidence graph's facts
 * @param {object[]} input.gaps the evidence graph's gaps
 * @param {string|null} [input.revision] what citations say after the @
 * @param {Iterable<string>|null} [input.files] every file in the repository, when known
 * @param {Iterable<string>|null} [input.analysed] the files the scan's import readers analysed, when the
 *   scan recorded them; without it, a file is read when a reader opens files named like it
 * @param {object[]} [input.acknowledgements] gaps a human has examined, as a rule file's acknowledgedGaps
 * @param {boolean} [input.allowUnproven]
 * @param {Array<{path: string, specifier: string, line: number|null, workspace?: boolean}>} [input.unresolved] imports the
 *   scan did not resolve to a file (a scan side's `unresolved`); each one but a workspace package imported by name can
 *   hide a path, in the components the tail of a path claim reaches
 */
export function checkClaims({ claims, model, facts, gaps, revision = null, files = null, analysed = null,
  acknowledgements = [], allowUnproven = false, unresolved = [] }) {
  const list = readClaims(claims);
  const scan = indexScan({ model, facts, gaps, files, analysed, unresolved });
  const acks = asArray(acknowledgements);

  const resolved = list.map((claim, index) => {
    const { id, ...rest } = claim;
    /** @type {Record<string, any>} */
    const ends = {};
    const entry = { id, claim: rest, ends, fromComponents: null, toComponents: null, fileLevel: false };
    if (claim.kind === 'calls') return entry;
    for (const name of ['from', 'to', 'among']) {
      if (claim[name] !== undefined) ends[name] = resolveEndpoint(claim[name], index, scan, id);
    }
    if (claim.kind === 'path-exists' || claim.kind === 'no-path') {
      entry.fileLevel = Boolean(ends.from.files || ends.to.files);
      if (!entry.fileLevel) {
        entry.fromComponents = ends.from.components;
        entry.toComponents = ends.to.components;
      }
    }
    return entry;
  });

  const results = resolved.map((entry) => {
    const answer = evaluate(entry, scan, { acknowledgements: acks, revision });
    return {
      id: entry.id,
      kind: entry.claim.kind,
      claim: entry.claim,
      outcome: answer.outcome,
      reason: answer.reason,
      citations: answer.citations,
      ...(answer.chain ? { chain: answer.chain } : {}),
      ...(answer.members ? { members: answer.members } : {}),
      ...(answer.candidates ? { candidates: answer.candidates } : {}),
      blockedBy: answer.blockedBy,
      ...(answer.restsOnAcknowledgements ? { restsOnAcknowledgements: answer.restsOnAcknowledgements } : {}),
    };
  });
  const counted = (outcome) => results.filter((result) => result.outcome === outcome).length;
  const failed = counted('fail');
  const unproven = counted('unproven');
  return {
    schemaVersion: 1,
    revision,
    total: results.length,
    passed: counted('pass'),
    failed,
    unproven,
    // Unproven fails by default, as in `assert`: an unread file must not turn
    // an unchecked claim into a green check.
    ok: failed === 0 && (allowUnproven || unproven === 0),
    allowUnproven,
    outstandingGaps: partitionGaps(scan.gaps, acks).outstanding.length,
    results,
    claim: CLAIMS_CLAIM,
  };
}
