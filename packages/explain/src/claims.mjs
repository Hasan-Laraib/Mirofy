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
// call, never per claim, and every list is sorted, so the same scan in any
// order gives the same report byte for byte.

import { evaluateRule, partitionGaps, resolveSelector } from './assert.mjs';
import { compileGlob, hidesImports, lineOfReason, MAX_GLOB_LENGTH } from './impact.mjs';
import { indexModel } from './query.mjs';
import { classifyTarget, componentIndex, ownerOf } from '../../model/src/derive.mjs';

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
export const CLAIMS_CLAIM = 'Checked against the scan named: imports, model relationships and paths over them, as the '
  + 'scanner read them. Reachability, not behaviour: a pass says the code is connected so, not that it runs so. '
  + 'An unproven claim has not been shown either way.';

/** Why route-exists, uses-package and service-exists answer nothing yet. */
const NOT_IMPLEMENTED = 'not implemented yet';

/** A claims file the reader refuses: the caller's input, not a fault in the scan. */
export class ClaimError extends TypeError {
  constructor(message) {
    super(message);
    this.name = 'ClaimError';
  }
}

const asArray = (value) => (Array.isArray(value) ? value : []);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const quote = (value) => JSON.stringify(String(value));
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
const MAX_HOPS = 64;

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

/** `path[:line]@revision`; a citation without a line stays a path, never a guessed line 1. */
function citation(path, line, endLine, revision) {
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
function sortedCitations(list) {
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
function relationshipCitations(relationship, revision) {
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

const sortedGapRefs = (gaps, revision) => gaps.map((gap) => gapRef(gap, revision))
  .sort((a, b) => byText(a.path ?? '', b.path ?? '') || byText(a.cite ?? '', b.cite ?? '') || byText(a.reason, b.reason));

/**
 * Everything the claims read, built once per call: the model sorted so every
 * walk is the same whatever order the scan listed things in, the components
 * files belong to, and every import statement with both ends resolved.
 */
function indexScan({ model, facts, gaps, files }) {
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
  for (const fact of asArray(facts)) {
    const where = fact?.location?.path ?? null;
    if (where) named.add(String(where));
    if (fact?.predicate !== 'depends-on' || fact.provenance !== 'statically-derived') continue;
    const from = String(where ?? fact.subject ?? '');
    if (!from) continue;
    const object = String(fact.object ?? '');
    const lines = asArray(fact.location?.lines);
    const edge = { from, fromComponent: componentOf(from), line: lines[0], endLine: lines[1], to: null, toComponent: null };
    if (object.startsWith('package:')) edge.toComponent = packageComponent(object);
    else {
      edge.to = object;
      edge.toComponent = componentOf(object);
      named.add(object);
    }
    imports.push(edge);
  }
  imports.sort((a, b) => byText(a.from, b.from) || (a.line ?? 0) - (b.line ?? 0) || byText(a.to ?? '', b.to ?? '')
    || byText(a.toComponent ?? '', b.toComponent ?? ''));
  // Indexed once, so a claim reads only the edges of the files or components it
  // names: 200 claims over 90,000 imports is 200 short lists, not 18 million tests.
  const importsByFile = new Map();
  const importsByComponent = new Map();
  for (const edge of imports) {
    if (!importsByFile.has(edge.from)) importsByFile.set(edge.from, []);
    importsByFile.get(edge.from).push(edge);
    if (edge.fromComponent === null) continue;
    if (!importsByComponent.has(edge.fromComponent)) importsByComponent.set(edge.fromComponent, []);
    importsByComponent.get(edge.fromComponent).push(edge);
  }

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

  const universe = files === null || files === undefined
    ? [...named]
    : [...files].map((file) => String(file).replace(/\\/g, '/'));
  return { model: sortedModel, modelIndex, componentOf, imports, importsByFile, importsByComponent, successors,
    gaps: gapList, files: [...new Set(universe)].sort(byText), cache: new Map() };
}

/**
 * Resolve one endpoint: a component selector exactly as `assert` reads it, or
 * `file:<path-or-glob>`. Either must match something.
 */
function resolveEndpoint(value, index, scan, label) {
  if (value.startsWith('file:')) {
    let matcher;
    try {
      matcher = compileGlob(value.slice(5));
    } catch (error) {
      throw at(index, label, String(/** @type {any} */ (error).message ?? error));
    }
    const matched = scan.files.filter((file) => matcher.test(file));
    if (matched.length === 0) {
      throw at(index, label, `${quote(value)} matches no file in the scan; a claim about something that does not exist `
        + 'must never pass or fail');
    }
    return { text: value, matcher, files: matched, components: null };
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

/** The components an endpoint stands for, for a claim about the model's paths. */
function componentsOf(endpoint, index, scan, label) {
  if (endpoint.components) return endpoint.components;
  const owners = new Set(endpoint.files.map((file) => scan.componentOf(file)).filter(Boolean));
  if (owners.size === 0) {
    throw at(index, label, `${quote(endpoint.text)} matches only files no component owns, so the model holds no path from or to it`);
  }
  return owners;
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
function gapsFor(scan, acknowledgements, relevant) {
  const candidates = scan.gaps.filter((gap) => hidesImports(gap.reason) && (gap.path === null || relevant(gap)));
  return partitionGaps(candidates, acknowledgements);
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
  // Gaps in any file a component owns: the same for every claim of a call.
  const ownedGaps = () => {
    if (!scan.cache.has('owned')) scan.cache.set('owned', gapsFor(scan, acknowledgements, (gap) => gap.component !== null));
    return scan.cache.get('owned');
  };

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
      gapsFor(scan, acknowledgements, (gap) => gapInside(from, gap)), revision) };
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
      return { citations: [], ...nothingFound({ found: 'fail',
        missing: `No relationship from ${q(claim.from)} to ${q(claim.to)} in the model.`,
        blocked: `No relationship from ${q(claim.from)} to ${q(claim.to)} in the model, but` },
      gapsFor(scan, acknowledgements, (gap) => gapInside(from, gap)), revision) };
    }
    case 'path-exists':
    case 'no-path': {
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
      ownedGaps(), revision) };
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
        blocked: `No cycle among ${q(claim.among)} was found, but` }, ownedGaps(), revision) };
    }
    case 'calls':
      return { outcome: 'unproven', reason: CALLS_REASON, citations: [], blockedBy: [] };
    default:
      // route-exists, uses-package and service-exists: answered by the next change.
      return { outcome: 'unproven', reason: NOT_IMPLEMENTED, citations: [], blockedBy: [] };
  }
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
 * @param {object[]} [input.acknowledgements] gaps a human has examined, as a rule file's acknowledgedGaps
 * @param {boolean} [input.allowUnproven]
 */
export function checkClaims({ claims, model, facts, gaps, revision = null, files = null, acknowledgements = [],
  allowUnproven = false }) {
  const list = readClaims(claims);
  const scan = indexScan({ model, facts, gaps, files });
  const acks = asArray(acknowledgements);

  const resolved = list.map((claim, index) => {
    const { id, ...rest } = claim;
    /** @type {Record<string, any>} */
    const ends = {};
    const entry = { id, claim: rest, ends, fromComponents: null, toComponents: null };
    if (claim.kind === 'calls') return entry;
    for (const name of ['from', 'to', 'among']) {
      if (claim[name] !== undefined) ends[name] = resolveEndpoint(claim[name], index, scan, id);
    }
    if (claim.kind === 'path-exists' || claim.kind === 'no-path') {
      entry.fromComponents = componentsOf(ends.from, index, scan, id);
      entry.toComponents = componentsOf(ends.to, index, scan, id);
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
