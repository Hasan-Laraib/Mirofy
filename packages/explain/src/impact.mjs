// `impact` -- what a change reaches, read from the evidence (rows 6.50-6.53).
//
// The question every reviewer asks of a pull request is "what else does this
// touch?". Code-intelligence tools answer it with a blast radius and, usually,
// a risk score. This answers the first half from the scan and refuses the
// second: a score would be a number nobody can recompute, and whether a change
// BREAKS what imports it is a fact about running code that a static scan does
// not have.
//
// What it does establish, every step cited:
//
//   * the files that import a changed file, directly or through others, with
//     the depth and the chain of imports that leads there -- each link the
//     file, line and revision the scanner read it from;
//   * the components those files belong to, and, separately, components that
//     depend on a changed component only through files the change did not
//     reach (a coarser claim, labelled as one);
//   * the tests among those files -- import reachability, NOT coverage: a test
//     that imports a changed module may never call the changed line;
//   * the import cycles that pass through a changed file;
//   * the architecture rules that select a touched component, with their
//     outcome at both ends of the change where both were scanned;
//   * and what could make the answer short: files whose imports the scan could
//     not resolve, languages that use code with no import line, files no
//     adapter reads, and any cap that stopped the walk. Each is a named gap. A
//     file behind one is "may also be affected; not proven" -- never silently
//     added to the closure, never silently left out of the report.
//
// A pure function of its input, so the tests drive it with a hand-built graph
// and the git reading is tested separately. Ordering is by depth, then path in
// code-unit order, never the machine's locale.

import { evaluateRule, resolveSelector, ruleIds, OUTCOMES } from './assert.mjs';
import { indexModel, incompletenessFor } from './query.mjs';

const asArray = (value) => (Array.isArray(value) ? value : []);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const dirOf = (file) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');

/** The node cap when the caller names none: large enough for a real monorepo, small enough to stay bounded. */
export const DEFAULT_MAX_FILES = 5000;

/** How many cycles are reported: each costs a search, and the fiftieth adds little to the first. */
const MAX_CYCLES = 50;

/**
 * Test files, by path, in the languages the scanner reads. A repository whose
 * tests live elsewhere passes its own with --test-pattern; the patterns used
 * are always in the report, so a short list of tests can be traced to them.
 */
export const DEFAULT_TEST_PATTERNS = Object.freeze([
  '**/*.test.*', '**/*.spec.*', '**/__tests__/**', '**/test/**', '**/tests/**', '**/spec/**',
  '**/test_*.py', '**/*_test.py', '**/*_test.go', '**/*Test.java', '**/*Tests.java', '**/*Test.kt',
  '**/*Test.cs', '**/*Tests.cs', '**/*_spec.*', '**/*_test.ts', '**/*_test.js', '**/*_test.rb', '**/*Test.php',
]);

/** The longest glob compiled; agents send globs over MCP, and a longer one is refused. */
export const MAX_GLOB_LENGTH = 512;

// What each glob token matches. A glob is read left to right: `**` followed
// by `/` (DIRS) is any run of directories, or none; any other `**` (ANY) is
// any text at all, across directories; `*` (STAR) is any text within one
// directory; `?` (ONE) is one character other than `/`; anything else
// (LITERAL) is itself. So `***/` is `**` then `*/`, and needs a slash.
const LITERAL = 0;
const ONE = 1;
const STAR = 2;
const ANY = 3;
const DIRS = 4;

/**
 * A glob as a matcher over repository-relative paths: `**` spans directories
 * (and `**` followed by a slash may match none), `*` and `?` stay within one.
 * Nothing else is special, so a pattern means what it says.
 *
 * It used to compile to a regular expression, and globs now come from agents
 * over MCP: a regex backtracks, and a 72-character glob took 105 s against a
 * path 30 directories deep. The matcher runs the glob's tokens as a set of
 * live positions, one step per character of the path, so a match costs at
 * most (glob length x path length) and never backtracks. It matches exactly
 * what the regex matched.
 *
 * Throws a TypeError for a glob longer than MAX_GLOB_LENGTH characters.
 *
 * @param {string} glob
 * @returns {{glob: string, test: (path: string) => boolean}}
 */
export function compileGlob(glob) {
  const text = String(glob);
  if (text.length > MAX_GLOB_LENGTH) {
    throw new TypeError(`a glob is at most ${MAX_GLOB_LENGTH} characters; this one has ${text.length}: ${JSON.stringify(text.slice(0, 40))}...`);
  }
  /** @type {number[]} */
  const kinds = [];
  /** @type {string[]} */
  const literals = [];
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    let kind = LITERAL;
    if (ch === '*' && text[index + 1] === '*') {
      if (text[index + 2] === '/') { kind = DIRS; index += 2; } else { kind = ANY; index += 1; }
    } else if (ch === '*') kind = STAR;
    else if (ch === '?') kind = ONE;
    // Neighbours that mean one token become it: ANY next to ANY or DIRS is
    // ANY, and DIRS next to DIRS is DIRS. Neither matches a line break, so
    // nothing changes. (STAR does match one, so it never merges.)
    const last = kinds.length - 1;
    const loose = (k) => k === ANY || k === DIRS;
    if (last >= 0 && loose(kind) && loose(kinds[last])) {
      kinds[last] = kind === DIRS && kinds[last] === DIRS ? DIRS : ANY;
      continue;
    }
    kinds.push(kind);
    literals.push(kind === LITERAL ? ch : '');
  }
  const end = kinds.length;
  // A live position is either "before token at" (0..end) or, for DIRS,
  // "inside token at" (INSIDE + at): its directories have begun, so it ends
  // only at a slash. STAR, ANY and DIRS may match nothing, so reaching the
  // position before one also reaches the next. Each position is live at most
  // once per step, so a step costs at most 2 x (tokens + 1).
  const INSIDE = end + 1;
  const size = 2 * (end + 1);
  const optional = (at) => at < end && kinds[at] !== LITERAL && kinds[at] !== ONE;
  const seen = new Float64Array(size);
  let stamp = 0;
  let live = new Int32Array(size);
  let after = new Int32Array(size);
  let count = 0;
  /** Add the position before token `at`, and every one it reaches by matching nothing. */
  const reach = (at) => {
    for (let next = at; next <= end && seen[next] !== stamp; next += 1) {
      seen[next] = stamp;
      after[count] = next;
      count += 1;
      if (!optional(next)) break;
    }
  };
  /** Add the position inside DIRS token `at`. */
  const enter = (at) => {
    if (seen[INSIDE + at] === stamp) return;
    seen[INSIDE + at] = stamp;
    after[count] = INSIDE + at;
    count += 1;
  };
  return {
    glob: text,
    test(path) {
      const value = String(path);
      stamp += 1;
      count = 0;
      reach(0);
      for (let index = 0; index < value.length && count; index += 1) {
        const swap = live;
        live = after;
        after = swap;
        const liveCount = count;
        const ch = value[index];
        const code = value.charCodeAt(index);
        const lineBreak = code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
        stamp += 1;
        count = 0;
        for (let n = 0; n < liveCount; n += 1) {
          const position = live[n];
          if (position === end) continue;
          const at = position > end ? position - INSIDE : position;
          const kind = kinds[at];
          if (kind === LITERAL) { if (ch === literals[at]) reach(at + 1); }
          else if (kind === ONE) { if (ch !== '/') reach(at + 1); }
          else if (kind === STAR) { if (ch !== '/') reach(at); }
          else if (kind === ANY) { if (!lineBreak) reach(at); }
          else if (!lineBreak) {
            // DIRS: any text up to and including a slash, then what follows.
            enter(at);
            if (ch === '/') reach(at + 1);
          }
        }
      }
      for (let n = 0; n < count; n += 1) if (after[n] === end) return true;
      return false;
    },
  };
}

/**
 * One side of the change, as read by the scanner.
 *
 * @typedef {object} ImpactSide
 * @property {{kind: 'revision'|'index'|'working-tree', revision: string, label: string}} state
 *   revision is the commit the state is (or sits on); label is what citations say after the @
 * @property {Iterable<string>} files every file in the state
 * @property {Iterable<string>} analysed files some code adapter read
 * @property {Array<{from: string, to: string, line: number|null}>} dependencies file-to-file edges
 * @property {Array<{path: string, specifier: string, line: number|null, workspace?: boolean}>} [unresolved]
 * @property {Array<{path: string|null, reason: string, adapter?: string}>} [scanGaps]
 * @property {(file: string) => 'file'|'package'|'implicit'|null} [linkageOf]
 * @property {(file: string) => string|null} componentOf
 * @property {(file: string) => {name: string, line: number}|null} [goPackageClause] a Go file's package clause
 * @property {{components: object[], relationships: object[]}} [model] the derived model, for rules and component edges
 * @property {{inventory: string[], entries: object[], gaps: object[]}|null} [autorun] what the autorun reader read,
 *   for no-new-autorun; null (or absent) when the side was scanned without it
 */

/** Edges indexed for walking backwards: who imports this file. */
function reverseIndex(side) {
  const linkage = side.linkageOf ?? (() => 'file');
  /** @type {Map<string, Array<{from: string, to: string, line: number|null, via?: string}>>} */
  const byFile = new Map();
  /** @type {Map<string, Array<{from: string, to: string, line: number|null}>>} */
  const byPackage = new Map();
  /** @type {Map<string, Array<{from: string, to: string, line: number|null}>>} */
  const forward = new Map();
  for (const edge of asArray(side.dependencies)) {
    if (!edge?.from || !edge?.to || edge.from === edge.to) continue;
    if (!forward.has(edge.from)) forward.set(edge.from, []);
    forward.get(edge.from).push(edge);
    if (linkage(edge.to) === 'package') {
      // A Go import names a package; the scanner cites it against one file of
      // it. Every non-test file of that package is what the importer reaches.
      const dir = dirOf(edge.to);
      if (!byPackage.has(dir)) byPackage.set(dir, []);
      byPackage.get(dir).push(edge);
    } else {
      if (!byFile.has(edge.to)) byFile.set(edge.to, []);
      byFile.get(edge.to).push(edge);
    }
  }
  /** @type {Map<string, string[]>} files of each package-linked directory */
  const packageFiles = new Map();
  for (const file of asArray(side.files ? [...side.files] : [])) {
    if (linkage(file) !== 'package') continue;
    if (!packageFiles.has(dirOf(file))) packageFiles.set(dirOf(file), []);
    packageFiles.get(dirOf(file)).push(file);
  }
  /** Files in a changed Go file's directory whose package clause could not be read. */
  const unprovenSiblings = new Set();
  const clauseOf = (file) => (typeof side.goPackageClause === 'function' ? side.goPackageClause(file) : null);
  const importersOf = (file) => {
    const direct = byFile.get(file) ?? [];
    const packaged = linkage(file) === 'package';
    // An importer of the package reaches every non-test file of it. An
    // external test (package x_test) sits in the same directory and imports
    // the package like anyone else, so the directory is not a filter here.
    const viaPackage = packaged && !file.endsWith('_test.go')
      ? (byPackage.get(dirOf(file)) ?? []).filter((edge) => edge.from !== file)
        .map((edge) => ({ from: edge.from, to: file, line: edge.line, via: edge.to }))
      : [];
    // Files of the same package -- its internal tests included -- use a
    // changed file with no import line at all: Go compiles a package as one
    // unit. Each is cited at its own package clause, which is what makes it a
    // member. A clause that cannot be read is a gap, never assumed
    // membership. A changed _test.go file is compiled only into the
    // package's tests, so it reaches nothing this way.
    /** @type {Array<{from: string, to: string, line: number|null, samePackage: true}>} */
    const samePackage = [];
    if (packaged && !file.endsWith('_test.go')) {
      const own = clauseOf(file);
      for (const sibling of packageFiles.get(dirOf(file)) ?? []) {
        if (sibling === file) continue;
        const theirs = clauseOf(sibling);
        if (!own || !theirs) { unprovenSiblings.add(sibling); continue; }
        if (theirs.name === own.name) samePackage.push({ from: sibling, to: file, line: theirs.line, samePackage: true });
      }
    }
    // One edge per importer: an import line beats package membership, then
    // the lowest line wins, so the citation is stable.
    const rank = (edge) => (edge.samePackage ? 1 : 0);
    const best = new Map();
    for (const edge of [...direct, ...viaPackage, ...samePackage]) {
      const held = best.get(edge.from);
      if (!held || rank(edge) < rank(held)
        || (rank(edge) === rank(held) && (edge.line ?? Infinity) < (held.line ?? Infinity))) best.set(edge.from, edge);
    }
    return [...best.values()].sort((a, b) => byText(a.from, b.from));
  };
  return { importersOf, forward, unprovenSiblings };
}

/** `path:line@label`, the citation every edge carries. */
const citeOf = (side, edge) => `${edge.from}:${edge.line ?? '?'}@${side.state.label}`;

/**
 * Breadth-first, backwards from the seeds. The first chain found for a file is
 * kept, with frontiers visited in path order, so the chain is the same on
 * every run.
 */
function reverseClosure(side, seeds, { depth, maxFiles }) {
  const { importersOf, unprovenSiblings } = reverseIndex(side);
  /** @type {Map<string, {depth: number, edge: object|null}>} */
  const reached = new Map(seeds.map((file) => [file, { depth: 0, edge: null }]));
  let frontier = [...seeds].sort(byText);
  let level = 0;
  let truncated = false;
  let notFollowed = 0;
  while (frontier.length && !truncated) {
    if (depth !== null && level >= depth) {
      // Count what the depth limit stopped, so "nothing further" and "not
      // looked at" are told apart.
      const beyond = new Set();
      for (const file of frontier) for (const edge of importersOf(file)) if (!reached.has(edge.from)) beyond.add(edge.from);
      notFollowed = beyond.size;
      break;
    }
    level += 1;
    const next = [];
    for (const file of frontier) {
      for (const edge of importersOf(file)) {
        if (reached.has(edge.from)) continue;
        if (reached.size - seeds.length >= maxFiles) { truncated = true; break; }
        reached.set(edge.from, { depth: level, edge: { ...edge, cite: citeOf(side, edge) } });
        next.push(edge.from);
      }
      if (truncated) break;
    }
    frontier = next.sort(byText);
  }
  const chainOf = (file) => {
    const chain = [];
    for (let at = reached.get(file); at?.edge; at = reached.get(at.edge.to)) chain.push(at.edge);
    return chain;
  };
  const files = [...reached.entries()]
    .filter(([, entry]) => entry.depth > 0)
    .map(([file, entry]) => ({ file, depth: entry.depth }))
    .sort((a, b) => a.depth - b.depth || byText(a.file, b.file))
    .map(({ file, depth: d }) => {
      const chain = chainOf(file);
      return {
        path: file,
        depth: d,
        component: side.componentOf(file),
        reaches: chain.length ? chain[chain.length - 1].to : null,
        chain: chain.map((edge) => ({ from: edge.from, to: edge.to, line: edge.line, cite: edge.cite,
          ...(edge.via ? { viaPackageFile: edge.via } : {}), ...(edge.samePackage ? { samePackage: true } : {}) })),
      };
    });
  const unproven = [...unprovenSiblings].filter((file) => !reached.has(file)).sort(byText);
  return { files, truncated, notFollowed, reached, unprovenSiblings: unproven };
}

/** Strongly connected components, iteratively (Tarjan), over the forward edges. */
function stronglyConnected(forward) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const component = new Map();
  let counter = 0;
  const nodes = [...forward.keys()].sort(byText);
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work = [{ node: root, edges: (forward.get(root) ?? []).map((edge) => edge.to), next: 0 }];
    index.set(root, counter); low.set(root, counter); counter += 1;
    stack.push(root); onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1];
      if (frame.next < frame.edges.length) {
        const to = frame.edges[frame.next];
        frame.next += 1;
        if (!index.has(to)) {
          index.set(to, counter); low.set(to, counter); counter += 1;
          stack.push(to); onStack.add(to);
          work.push({ node: to, edges: (forward.get(to) ?? []).map((edge) => edge.to), next: 0 });
        } else if (onStack.has(to)) {
          low.set(frame.node, Math.min(low.get(frame.node), index.get(to)));
        }
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].node;
        low.set(parent, Math.min(low.get(parent), low.get(frame.node)));
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const members = [];
        let member;
        do {
          member = stack.pop();
          onStack.delete(member);
          members.push(member);
        } while (member !== frame.node);
        const id = members.sort(byText)[0];
        for (const entry of members) component.set(entry, { id, size: members.length });
      }
    }
  }
  return component;
}

/** The shortest cycle through `start`, as cited edges, or null. */
function shortestCycle(side, forward, start, inScc) {
  const previous = new Map([[start, null]]);
  const queue = [start];
  while (queue.length) {
    const at = queue.shift();
    const edges = [...(forward.get(at) ?? [])].sort((a, b) => byText(a.to, b.to));
    for (const edge of edges) {
      if (!inScc(edge.to)) continue;
      if (edge.to === start) {
        const chain = [{ ...edge, cite: citeOf(side, edge) }];
        for (let step = previous.get(at); step; step = previous.get(step.from)) chain.unshift({ ...step, cite: citeOf(side, step) });
        return chain;
      }
      if (previous.has(edge.to)) continue;
      previous.set(edge.to, edge);
      queue.push(edge.to);
    }
  }
  return null;
}

/** Cycles through any changed file, one shortest cycle per changed file, deduplicated. */
function cyclesThrough(side, seeds) {
  const { forward } = reverseIndex(side);
  const scc = stronglyConnected(forward);
  const seen = new Set();
  const cycles = [];
  for (const file of [...seeds].sort(byText)) {
    const entry = scc.get(file);
    // Self-imports are dropped when the edges are indexed, so a cycle needs two files.
    if (!entry || entry.size < 2) continue;
    const chain = shortestCycle(side, forward, file, (other) => scc.get(other)?.id === entry.id);
    if (!chain) continue;
    const key = chain.map((edge) => edge.from).sort(byText).join(String.fromCharCode(0));
    if (seen.has(key)) continue;
    seen.add(key);
    cycles.push({ through: file, length: chain.length, chain: chain.map((edge) => ({ from: edge.from, to: edge.to, line: edge.line, cite: edge.cite })) });
    if (cycles.length >= MAX_CYCLES) break;
  }
  return cycles;
}

/** The internal component edges of a derived model, with one citation each. */
function componentEdges(model) {
  const internal = new Set(asArray(model?.components).filter((component) => component.kind !== 'external').map((component) => component.id));
  return asArray(model?.relationships)
    .filter((relationship) => internal.has(relationship.from) && internal.has(relationship.to) && relationship.from !== relationship.to)
    .map((relationship) => {
      const ref = asArray(relationship.evidenceRefs).find((entry) => entry?.path) ?? null;
      return { from: relationship.from, to: relationship.to, path: ref?.path ?? null, line: ref?.lines?.[0] ?? null,
        imports: relationship.metadata?.importCount ?? null };
    });
}

/**
 * Reasons of scan gaps that provably say nothing about what a file imports.
 * Only the routes adapter's two are listed: it reads route registrations, and
 * a computed route path or a registration spread over several lines concerns
 * the path a route exposes, not any import. Every other reason, including any
 * added later, counts as possibly hiding an import. Compose, SQL and similar
 * gaps are left off: nothing here shows they cannot sit in a file that imports.
 */
export const NEVER_HIDES_IMPORTS = Object.freeze([
  /^computed route path at line \d+/,
  /^route registration at line \d+ spreads beyond one line/,
]);

/**
 * Whether a scan gap's reason may hide an import. True unless the reason is
 * one known to be about something else (NEVER_HIDES_IMPORTS).
 * @param {string} reason
 */
export function hidesImports(reason) {
  const text = String(reason ?? '');
  return !NEVER_HIDES_IMPORTS.some((pattern) => pattern.test(text));
}

/**
 * The line a scan gap names in its reason, when it names one. A quoted string
 * in a reason is the repository's text (a key, a specifier), so an "at line"
 * inside one is not the gap's line.
 */
export const lineOfReason = (reason) => {
  const match = /\bat line (\d+)\b/.exec(String(reason ?? '').replace(/"(?:[^"\\]|\\.)*"/g, '""'));
  return match ? Number(match[1]) : null;
};

/**
 * The specifier and line of a scan gap that says an import resolves to no
 * file, or null for any other gap. Read here and by lanes, so both mean the
 * same gap.
 *
 * @param {unknown} reason
 * @returns {{specifier: string, line: number}|null}
 */
export function unresolvedImportOf(reason) {
  const match = /^import of "([^"]+)" at line (\d+) resolves to no file$/.exec(String(reason ?? ''));
  return match ? { specifier: match[1], line: Number(match[2]) } : null;
}

/**
 * Resolve a relative specifier against its importer the way the JS adapter
 * would, as text, to decide whether an import that resolves to no file at the
 * head named a file the change deleted.
 */
function namesDeleted(importer, specifier, deleted) {
  if (!String(specifier).startsWith('.')) return null;
  const parts = [];
  for (const part of `${dirOf(importer)}/${specifier}`.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop(); else parts.push(part);
  }
  const base = parts.join('/');
  const baseStem = base.replace(/\.[^./]+$/, '');
  for (const file of deleted) {
    const stem = file.replace(/\.[^./]+$/, '');
    // As written, without its extension, `./x.js` naming `x.ts`, or a directory's index.
    if (file === base || stem === base || (stem === baseStem && /\.(m|c)?js$/.test(base) && /\.(?:ts|tsx|mts|cts)$/.test(file)) || stem === `${base}/index`) return file;
  }
  return null;
}

/**
 * One rule's outcome on one side, or null when the side has no model.
 * An error evaluating it is an outcome (`not-evaluable`), never a throw.
 */
function outcomeOfRule(rule, side, ruleFile) {
  if (!side?.model) return null;
  try {
    const index = indexModel(side.model);
    const result = evaluateRule(rule, index, incompletenessFor({ gaps: asArray(side.scanGaps) }), asArray(ruleFile.acknowledgedGaps),
      side.autorun ?? null);
    return { outcome: result.outcome, reason: result.reason, violations: result.violations.length };
  } catch (error) {
    return { outcome: 'not-evaluable', reason: String(/** @type {any} */ (error).message ?? error), violations: 0 };
  }
}

/**
 * Every rule's outcome on one side, keyed by the ids `ruleIds` gives.
 *
 * @param {ImpactSide} side
 * @param {{rules?: object[], acknowledgedGaps?: object[]}|null} ruleFile
 * @returns {Map<string, {outcome: string, reason: string|null, violations: number}>}
 */
export function ruleOutcomes(side, ruleFile) {
  const outcomes = new Map();
  if (!ruleFile) return outcomes;
  const rules = asArray(ruleFile.rules);
  const ids = ruleIds(rules);
  for (const [position, rule] of rules.entries()) {
    const outcome = outcomeOfRule(rule, side, ruleFile);
    if (outcome) outcomes.set(ids[position], outcome);
  }
  return outcomes;
}

/** Which rules select a touched component, and their outcome on each side. */
function rulesTouched({ ruleFile, sides, changedComponents, impactedComponents }) {
  if (!ruleFile) return null;
  const rules = asArray(ruleFile.rules);
  const touched = [];
  const untouched = [];
  // Named as assert, baselines and SARIF name them: the written id, else one
  // derived from what the rule says, so the same rule is one id everywhere.
  const ids = ruleIds(rules);
  for (const [position, rule] of rules.entries()) {
    const id = ids[position];
    const outcomeAt = (side) => outcomeOfRule(rule, side, ruleFile);
    // Selected components, read at the head (or the base, for a component the
    // change removed). A selector that matches nothing is reported, not
    // treated as "selects nothing the change touched".
    const selectors = rule?.kind === 'no-cycles' ? ['*']
      : rule?.kind === 'max-fan-in' || rule?.kind === 'max-fan-out' ? [rule.select ?? '*']
        : [rule?.from, rule?.to].filter((value) => value !== undefined);
    const selected = new Set();
    const problems = [];
    for (const side of [sides.head, sides.base].filter((entry) => entry?.model)) {
      const index = indexModel(side.model);
      for (const selector of selectors) {
        try {
          for (const component of resolveSelector(selector, index)) selected.add(component);
        } catch (error) {
          problems.push(`${side === sides.head ? 'head' : 'base'}: ${String(/** @type {any} */ (error).message ?? error)}`);
        }
      }
    }
    const changed = [...changedComponents].filter((component) => selected.has(component)).sort(byText);
    const impacted = [...impactedComponents].filter((component) => selected.has(component)).sort(byText);
    if (!changed.length && !impacted.length && !problems.length) { untouched.push(id); continue; }
    const head = outcomeAt(sides.head);
    const base = outcomeAt(sides.base);
    touched.push({
      id,
      kind: rule?.kind ?? null,
      selectsChanged: changed,
      selectsImpacted: impacted,
      ...(problems.length ? { selectorProblems: [...new Set(problems)] } : {}),
      base,
      head,
      outcomeChanged: base && head ? base.outcome !== head.outcome : null,
    });
  }
  touched.sort((a, b) => byText(a.id, b.id));
  return { path: ruleFile.path ?? null, total: rules.length, touched, untouched: untouched.sort(byText) };
}

/**
 * The impact of a change.
 *
 * @param {object} input
 * @param {Array<{status: string, path: string, from?: string, similarity?: number, untracked?: boolean}>} input.changes
 * @param {ImpactSide} input.head
 * @param {ImpactSide|null} [input.base] the state before the change, for deleted and renamed-away files
 * @param {{rules?: object[], acknowledgedGaps?: object[], path?: string}|null} [input.ruleFile]
 * @param {ReadonlyArray<string>} [input.testPatterns]
 * @param {{depth?: number|null, maxFiles?: number}} [input.options]
 * @param {object} [input.range] how the change set was chosen, carried into the report verbatim
 */
export function analyseImpact({ changes, head, base = null, ruleFile = null, testPatterns = DEFAULT_TEST_PATTERNS,
  options = {}, range = {} }) {
  const depth = options.depth === undefined || options.depth === null ? null : Number(options.depth);
  if (depth !== null && (!Number.isInteger(depth) || depth < 1)) throw new TypeError('impact: depth must be a whole number of at least 1');
  const maxFiles = options.maxFiles === undefined || options.maxFiles === null ? DEFAULT_MAX_FILES : Number(options.maxFiles);
  if (!Number.isInteger(maxFiles) || maxFiles < 1) throw new TypeError('impact: maxFiles must be a whole number of at least 1');
  const testMatchers = asArray(testPatterns).map(compileGlob);
  const isTest = (file) => testMatchers.some((pattern) => pattern.test(file));

  const headFiles = new Set(head.files);
  const headAnalysed = new Set(head.analysed);
  const baseFiles = base ? new Set(base.files) : new Set();
  const linkage = head.linkageOf ?? (() => 'file');
  const baseLinkage = base?.linkageOf ?? (() => 'file');

  // The change set, one entry per path, in path order. A rename is one entry
  // at its new path carrying the old one; the old path is walked at the base.
  const gaps = [];
  const changed = [];
  const headSeeds = [];
  const baseSeeds = [];
  const notInState = [];
  for (const change of [...asArray(changes)].sort((a, b) => byText(a.path, b.path))) {
    const gone = change.status === 'deleted';
    const present = !gone && headFiles.has(change.path);
    if (!gone && !present) notInState.push(change.path);
    if (present) headSeeds.push(change.path);
    if (gone) baseSeeds.push(change.path);
    if (change.status === 'renamed' && change.from) baseSeeds.push(change.from);
    const side = present ? head : (gone && base ? base : null);
    changed.push({
      path: change.path,
      status: change.status,
      ...(change.from ? { from: change.from } : {}),
      ...(change.similarity !== undefined ? { similarity: change.similarity } : {}),
      ...(change.untracked ? { untracked: true } : {}),
      component: side ? side.componentOf(change.path) : null,
      analysed: present ? headAnalysed.has(change.path) : (gone && base ? new Set(base.analysed).has(change.path) : false),
      test: isTest(change.path),
    });
  }

  const headWalk = reverseClosure(head, headSeeds, { depth, maxFiles });
  const baseWalk = base && baseSeeds.length
    ? reverseClosure(base, baseSeeds.filter((file) => baseFiles.has(file)), { depth, maxFiles })
    : null;
  const changedPaths = new Set(changed.map((entry) => entry.path));
  // A base importer of a deleted file is listed only if it is not itself part
  // of the change: an importer the change edited is in the change set already.
  const removedReach = baseWalk
    ? baseWalk.files.filter((file) => !changedPaths.has(file.path)).map((file) => ({
      ...file,
      atHead: headFiles.has(file.path) ? (headWalk.reached.has(file.path) ? 'still reaches the change' : 'present') : 'absent',
    }))
    : [];

  // Components.
  const changedComponents = new Set(changed.map((entry) => entry.component).filter(Boolean));
  for (const file of baseSeeds) { const owner = base?.componentOf(file); if (owner) changedComponents.add(owner); }
  /** @type {Map<string, {id: string, depth: number, files: number, firstFile: string}>} */
  const impactedComponents = new Map();
  for (const file of [...headWalk.files, ...removedReach]) {
    const owner = file.component;
    if (!owner || changedComponents.has(owner)) continue;
    const held = impactedComponents.get(owner);
    if (!held) impactedComponents.set(owner, { id: owner, depth: file.depth, files: 1, firstFile: file.path });
    else {
      held.files += 1;
      if (file.depth < held.depth) { held.depth = file.depth; held.firstFile = file.path; }
    }
  }
  // Coarser, and labelled so: a component that imports SOMETHING in a
  // changed component, reached over component edges, through files the
  // file-level walk did not reach.
  const edges = componentEdges(head.model);
  const importersOfComponent = new Map();
  for (const edge of edges) {
    if (!importersOfComponent.has(edge.to)) importersOfComponent.set(edge.to, []);
    importersOfComponent.get(edge.to).push(edge);
  }
  const componentOnly = [];
  {
    const seen = new Map([...changedComponents].map((id) => [id, null]));
    let frontier = [...changedComponents].sort(byText);
    let level = 0;
    while (frontier.length && (depth === null || level < depth)) {
      level += 1;
      const next = [];
      for (const id of frontier) {
        for (const edge of [...(importersOfComponent.get(id) ?? [])].sort((a, b) => byText(a.from, b.from))) {
          if (seen.has(edge.from)) continue;
          seen.set(edge.from, edge);
          next.push(edge.from);
          if (!impactedComponents.has(edge.from)) {
            const chain = [];
            for (let step = edge; step; step = seen.get(step.to)) chain.push(step);
            componentOnly.push({ id: edge.from, depth: level, chain: chain.map((link) => ({ from: link.from, to: link.to,
              cite: link.path ? `${link.path}:${link.line ?? '?'}@${head.state.label}` : null })) });
          }
        }
      }
      frontier = next.sort(byText);
    }
  }
  componentOnly.sort((a, b) => a.depth - b.depth || byText(a.id, b.id));

  // Tests: changed tests at depth 0, then every test the walk reached.
  const tests = [
    ...changed.filter((entry) => entry.test).map((entry) => ({ path: entry.path, depth: 0, side: entry.status === 'deleted' ? 'base' : 'head', chain: [] })),
    ...headWalk.files.filter((file) => isTest(file.path)).map((file) => ({ path: file.path, depth: file.depth, side: 'head', chain: file.chain })),
    ...removedReach.filter((file) => isTest(file.path)).map((file) => ({ path: file.path, depth: file.depth, side: 'base', chain: file.chain })),
  ].sort((a, b) => a.depth - b.depth || byText(a.path, b.path) || byText(a.side, b.side));

  const cycles = cyclesThrough(head, headSeeds);

  // Imports at the head that resolve to no file, and that named a file the
  // change deleted: the importer was not updated.
  const deletedPaths = baseSeeds;
  const dangling = [];
  if (deletedPaths.length) {
    for (const gap of asArray(head.scanGaps)) {
      const found = unresolvedImportOf(gap.reason);
      if (!found || !gap.path) continue;
      const target = namesDeleted(gap.path, found.specifier, deletedPaths);
      if (target) dangling.push({ path: gap.path, line: found.line, specifier: found.specifier, named: target,
        cite: `${gap.path}:${found.line}@${head.state.label}` });
    }
    dangling.sort((a, b) => byText(a.path, b.path) || a.line - b.line);
  }

  // Gaps: what could make this answer short.
  if (notInState.length) {
    gaps.push({ kind: 'not-in-state', count: notInState.length, paths: notInState,
      reason: `${notInState.length} named file(s) are not in ${head.state.kind === 'revision' ? `the tree at ${head.state.label}` : `the ${head.state.kind}`}, `
        + 'so nothing can import them there. A deleted file is walked at the base, which needs --base.' });
  }
  if (baseSeeds.length && !base) {
    gaps.push({ kind: 'deleted-without-base', count: baseSeeds.length, paths: [...baseSeeds].sort(byText),
      reason: `${baseSeeds.length} deleted or renamed-away file(s), and no base was scanned, so who imported them is not known.` });
  }
  const notAnalysed = changed.filter((entry) => entry.status !== 'deleted' && !entry.analysed && headFiles.has(entry.path)
    && !headWalk.files.some((file) => file.reaches === entry.path));
  if (notAnalysed.length) {
    gaps.push({ kind: 'not-analysed', count: notAnalysed.length, paths: notAnalysed.map((entry) => entry.path),
      reason: `${notAnalysed.length} changed file(s) are read by no code adapter and no scanned import names them. `
        + 'A file read at run time (configuration, templates, data) has dependents a static import scan cannot see.' });
  }
  const implicit = [...new Set([...headSeeds, ...headWalk.files.map((file) => file.path)])]
    .filter((file) => linkage(file) === 'implicit');
  for (const file of baseSeeds) if (baseLinkage(file) === 'implicit' && !implicit.includes(file)) implicit.push(file);
  if (implicit.length) {
    gaps.push({ kind: 'implicit-dependencies', count: implicit.length, paths: implicit.sort(byText),
      reason: `${implicit.length} changed or reached file(s) are in languages that can use code with no import line `
        + '(Java, Kotlin, C# in one package or namespace; Rust crate paths; PHP and Ruby autoloading). '
        + 'Their importers here are the ones the scan recorded; others are not proven absent.' });
  }
  // Files whose imports the scan could not resolve: any of them may reach a
  // changed file. Listed, never folded into the closure.
  const inClosure = new Set([...headSeeds, ...headWalk.files.map((file) => file.path)]);
  const touchedComponents = new Set([...changedComponents, ...impactedComponents.keys()]);
  const mayAffect = new Map();
  // The specifier is repository text, kept in its own field so a view can
  // quote it as code rather than splice it into prose: a scoped package name
  // is a live mention in a pull-request comment.
  const note = (file, line, reason, specifier = null) => {
    if (!file || inClosure.has(file)) return;
    const key = [file, line ?? '', reason, specifier ?? ''].join(String.fromCharCode(0));
    if (!mayAffect.has(key)) {
      mayAffect.set(key, { path: file, line, reason, ...(specifier === null ? {} : { specifier }),
        cite: `${file}:${line ?? '?'}@${head.state.label}` });
    }
  };
  for (const gap of asArray(head.scanGaps)) {
    const reason = String(gap.reason ?? '');
    if (/computed import specifier|^unreadable/.test(reason) || /could not (?:be )?(?:read|parse)/i.test(reason)) {
      note(gap.path, lineOfReason(reason), reason);
    }
  }
  for (const entry of asArray(head.unresolved)) {
    // A sibling workspace package imported by name matters only when that
    // package is touched; an alias or undeclared name could be anything.
    if (entry.workspace) {
      const name = entry.specifier.startsWith('@') ? entry.specifier.split('/').slice(0, 2).join('/') : entry.specifier.split('/')[0];
      if (!touchedComponents.has(name)) continue;
      note(entry.path, entry.line, 'imports a workspace package by name; which file it reaches is not resolved', entry.specifier);
    } else {
      note(entry.path, entry.line, 'an import names code in this repository the scan did not resolve to a file', entry.specifier);
    }
  }
  const mayAlsoAffect = [...mayAffect.values()].sort((a, b) => byText(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0) || byText(a.reason, b.reason));
  if (mayAlsoAffect.length) {
    gaps.push({ kind: 'may-also-affect', count: new Set(mayAlsoAffect.map((entry) => entry.path)).size,
      reason: `${new Set(mayAlsoAffect.map((entry) => entry.path)).size} file(s) outside the closure have an import the scan could not resolve. `
        + 'Any of them may also reach a changed file; that is not proven either way. Listed under mayAlsoAffect.' });
  }
  if (headWalk.unprovenSiblings.length) {
    gaps.push({ kind: 'same-package-unproven', count: headWalk.unprovenSiblings.length, paths: headWalk.unprovenSiblings,
      reason: `${headWalk.unprovenSiblings.length} file(s) sit in the directory of a changed Go file, but a package clause `
        + 'could not be read, so whether they are compiled with it is not proven.' });
  }
  const changedGaps = asArray(head.scanGaps).filter((gap) => gap.path && headSeeds.includes(gap.path) && hidesImports(String(gap.reason ?? '')));
  if (changedGaps.length) {
    gaps.push({ kind: 'changed-file-gaps', count: changedGaps.length,
      paths: [...new Set(changedGaps.map((gap) => gap.path))].sort(byText),
      reason: `${changedGaps.length} scan gap(s) are in changed files themselves: what those files import is not fully known.` });
  }
  if (headWalk.truncated || baseWalk?.truncated) {
    gaps.push({ kind: 'truncated', count: maxFiles,
      reason: `The walk stopped at ${maxFiles} reached file(s) (--max-files). Files beyond it are not listed, and their absence says nothing.` });
  }
  if (headWalk.notFollowed || baseWalk?.notFollowed) {
    gaps.push({ kind: 'depth-limit', count: (headWalk.notFollowed ?? 0) + (baseWalk?.notFollowed ?? 0),
      reason: `--depth ${depth} stopped the walk with ${(headWalk.notFollowed ?? 0) + (baseWalk?.notFollowed ?? 0)} importer(s) one step further not followed.` });
  }
  if (head.state.kind !== 'revision') {
    gaps.push({ kind: 'uncommitted-state', count: 0,
      reason: `The head is the ${head.state.kind} on top of ${head.state.revision.slice(0, 12)}, which no commit records. `
        + `Citations say @${head.state.label}; they cannot be checked against a public revision.` });
  }

  const rules = rulesTouched({ ruleFile, sides: { head, base }, changedComponents, impactedComponents: new Set(impactedComponents.keys()) });

  const impactedList = [...impactedComponents.values()].sort((a, b) => a.depth - b.depth || byText(a.id, b.id));
  return {
    schemaVersion: 1,
    range,
    head: { ...head.state },
    base: base ? { ...base.state } : null,
    options: { depth, maxFiles },
    testPatterns: [...asArray(testPatterns)],
    summary: {
      changed: changed.length,
      reached: headWalk.files.length,
      reachedAtBase: removedReach.length,
      maxDepth: headWalk.files.reduce((most, file) => Math.max(most, file.depth), 0),
      changedComponents: changedComponents.size,
      impactedComponents: impactedList.length,
      componentOnly: componentOnly.length,
      tests: tests.length,
      cycles: cycles.length,
      rulesTouched: rules ? rules.touched.length : null,
      mayAlsoAffect: new Set(mayAlsoAffect.map((entry) => entry.path)).size,
      gaps: gaps.length,
    },
    changed,
    files: headWalk.files,
    removedReach,
    danglingImports: dangling,
    components: {
      changed: [...changedComponents].sort(byText),
      impacted: impactedList,
      componentOnly,
    },
    tests,
    cycles,
    rules,
    mayAlsoAffect,
    gaps,
    claim: 'Import reachability, read from the scan. A file listed here imports a changed file, directly or through '
      + 'the chain shown; whether the change breaks it is not established, and no risk score is given. A test listed '
      + 'here reaches a changed file by imports, which is not coverage: it may never run the changed lines.',
  };
}

export { OUTCOMES };
